//! Reader audio dock commands (Phase 1): audiobook playback progress and
//! ffmpeg metadata probing (duration + embedded chapters). File listing and
//! asset-scope preparation join this module in later steps.

use crate::db::book_audio::StoredBookAudioMetadata;
use crate::models::{
    BookAudioChapter, BookAudioMetadata, BookAudioProgress, SaveBookAudioProgressInput,
};
use crate::subtitle_sync::find_ffmpeg_bin;
use crate::AppState;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::State;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const PROBE_TIMEOUT: Duration = Duration::from_secs(10);

#[tauri::command]
pub(crate) fn get_book_audio_progress(
    state: State<'_, AppState>,
    media_id: i64,
    file_path: String,
) -> Result<Option<BookAudioProgress>, String> {
    state.db.get_book_audio_progress(media_id, &file_path)
}

/// Where playback should start for a file: the saved position, or 0 for
/// finished files, near-end positions, tiny positions, and no saved row.
#[tauri::command]
pub(crate) fn get_book_audio_resume_position(
    state: State<'_, AppState>,
    media_id: i64,
    file_path: String,
) -> Result<f64, String> {
    let progress = state.db.get_book_audio_progress(media_id, &file_path)?;
    Ok(progress
        .map(|p| crate::db::book_audio::book_audio_resume_position(&p))
        .unwrap_or(0.0))
}

#[tauri::command]
pub(crate) fn list_book_audio_progress(
    state: State<'_, AppState>,
    media_id: i64,
) -> Result<Vec<BookAudioProgress>, String> {
    state.db.list_book_audio_progress(media_id)
}

#[tauri::command]
pub(crate) fn save_book_audio_progress(
    state: State<'_, AppState>,
    input: SaveBookAudioProgressInput,
) -> Result<BookAudioProgress, String> {
    state.db.save_book_audio_progress(&input)
}

/// Grant the asset protocol read access to one audiobook file so the reader
/// window can stream it through an `<audio>` element. The file must be
/// attached to the given book and have an audiobook extension; the frontend
/// then builds the URL with `assetUrl(filePath)`.
#[tauri::command]
pub(crate) fn prepare_book_audio_file(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    media_id: i64,
    file_path: String,
) -> Result<(), String> {
    use tauri::Manager;

    let fp = file_path.trim();
    if fp.is_empty() {
        return Err("Audiobook file path is required".to_string());
    }
    if !state.db.book_file_is_attached(media_id, fp)? {
        return Err("This audio file is not attached to the selected book.".to_string());
    }
    let path = PathBuf::from(fp);
    if !crate::parser::is_audiobook_file(&path) {
        return Err("Only audiobook files can be played in the audio dock.".to_string());
    }
    if !path.is_file() {
        return Err(format!("Audio file not found: {}", fp));
    }
    app.asset_protocol_scope()
        .allow_file(&path)
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Read duration and embedded chapters for one audiobook file. Results are
/// cached in `book_audio_metadata` and reused until the file's size or mtime
/// changes. Probe failures are cached too (and returned as `probe_error`) so
/// playback can still proceed with part-only chapters.
#[tauri::command]
pub(crate) async fn probe_book_audio_file(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<BookAudioMetadata, String> {
    let fp = file_path.trim().to_string();
    if fp.is_empty() {
        return Err("Audiobook file path is required".to_string());
    }
    let path = PathBuf::from(&fp);
    let meta = std::fs::metadata(&path).map_err(|_| format!("Audio file not found: {}", fp))?;
    if !meta.is_file() {
        return Err(format!("Audio file not found: {}", fp));
    }
    let file_size = meta.len() as i64;
    let file_mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64);

    let db = state.db.clone();
    if let Some(row) = db.get_book_audio_metadata(&fp)? {
        if row.file_size == Some(file_size) && row.file_mtime == file_mtime {
            let chapters: Vec<BookAudioChapter> =
                serde_json::from_str(&row.chapters_json).unwrap_or_default();
            return Ok(BookAudioMetadata {
                file_path: fp,
                duration_ms: row.duration_ms,
                chapters,
                probe_error: row.probe_error,
            });
        }
    }

    let probe_path = path.clone();
    let (duration_ms, chapters, probe_error) =
        tokio::task::spawn_blocking(move || run_probe(&probe_path))
            .await
            .map_err(|e| e.to_string())?;
    let chapters_json = serde_json::to_string(&chapters).unwrap_or_else(|_| "[]".to_string());
    let now = chrono::Utc::now().to_rfc3339();
    let _ = db.save_book_audio_metadata(&StoredBookAudioMetadata {
        file_path: fp.clone(),
        duration_ms,
        chapters_json,
        file_size: Some(file_size),
        file_mtime,
        probed_at: now,
        probe_error: probe_error.clone(),
    });

    Ok(BookAudioMetadata {
        file_path: fp,
        duration_ms,
        chapters,
        probe_error,
    })
}

/// Run ffmpeg against the file and parse its ffmetadata output (stdout) and
/// banner (stderr). Never panics; failures come back as `probe_error`.
fn run_probe(path: &Path) -> (Option<i64>, Vec<BookAudioChapter>, Option<String>) {
    let ffmpeg = match find_ffmpeg_bin() {
        Ok(ffmpeg) => ffmpeg,
        Err(err) => return (None, Vec::new(), Some(err)),
    };
    let mut cmd = Command::new(&ffmpeg);
    cmd.args(["-hide_banner", "-nostdin", "-i"])
        .arg(path)
        .args(["-f", "ffmetadata", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(err) => {
            return (
                None,
                Vec::new(),
                Some(format!("ffmpeg could not start: {err}")),
            )
        }
    };
    let Some(mut stdout) = child.stdout.take() else {
        let _ = child.kill();
        return (None, Vec::new(), Some("ffmpeg stdout was unavailable".to_string()));
    };
    let Some(mut stderr) = child.stderr.take() else {
        let _ = child.kill();
        return (None, Vec::new(), Some("ffmpeg stderr was unavailable".to_string()));
    };
    // Drain both pipes on reader threads so a large banner or metadata dump
    // can never fill a pipe buffer and stall the process.
    let out_thread = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        buf
    });
    let err_thread = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stderr.read_to_string(&mut text);
        text
    });

    let deadline = Instant::now() + PROBE_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(_) => {
                let _ = child.kill();
                break None;
            }
        }
    };
    let out_bytes = out_thread.join().unwrap_or_default();
    let err_text = err_thread.join().unwrap_or_default();

    let Some(status) = status else {
        return (
            None,
            Vec::new(),
            Some("ffmpeg timed out while reading audio metadata".to_string()),
        );
    };

    let out_text = String::from_utf8_lossy(&out_bytes);
    let duration_ms = parse_ffmpeg_duration_ms(&err_text);
    let mut chapters = parse_ffmetadata_chapters(&out_text);

    if !status.success() && chapters.is_empty() && duration_ms.is_none() {
        return (
            None,
            Vec::new(),
            Some("ffmpeg could not read this audio file's metadata".to_string()),
        );
    }

    // Last chapter with no real end runs to the end of the file when the
    // duration is known.
    if let (Some(last), Some(duration)) = (chapters.last_mut(), duration_ms) {
        if last.end_ms <= last.start_ms {
            last.end_ms = duration.max(last.start_ms);
        }
    }
    (duration_ms, chapters, None)
}

/// Parse the `Duration: HH:MM:SS.cc` field from ffmpeg's stderr banner.
pub(crate) fn parse_ffmpeg_duration_ms(stderr: &str) -> Option<i64> {
    let idx = stderr.find("Duration:")?;
    let rest = stderr[idx + "Duration:".len()..].trim_start();
    let token = rest
        .split(|c| c == ',' || c == '\n' || c == '\r')
        .next()?
        .trim();
    if token.is_empty() || token.eq_ignore_ascii_case("N/A") {
        return None;
    }
    let mut parts = token.split(':');
    let hours: i64 = parts.next()?.trim().parse().ok()?;
    let minutes: i64 = parts.next()?.trim().parse().ok()?;
    let seconds_part = parts.next()?.trim();
    let (seconds_str, frac_str) = seconds_part.split_once('.')?;
    let seconds: i64 = seconds_str.parse().ok()?;
    if hours < 0 || minutes < 0 || seconds < 0 || minutes >= 60 || seconds >= 60 {
        return None;
    }
    let frac: i64 = frac_str.trim().parse().ok()?;
    Some(((hours * 60 + minutes) * 60 + seconds) * 1000 + frac * 10)
}

/// Parse chapter markers out of ffmpeg's `-f ffmetadata` output. Timebases are
/// `num/den` rationals; the default when omitted is 1/1000. Chapters are
/// sorted by start time, missing or invalid ends are filled from the next
/// chapter, and untitled chapters become "Chapter N". The final chapter's end
/// is left as-is (the probe fills it from the duration when needed).
pub(crate) fn parse_ffmetadata_chapters(text: &str) -> Vec<BookAudioChapter> {
    struct Raw {
        timebase_num: i128,
        timebase_den: i128,
        start: Option<i64>,
        end: Option<i64>,
        title: String,
    }
    let mut raw: Vec<Raw> = Vec::new();
    let mut current: Option<Raw> = None;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
            continue;
        }
        if line.eq_ignore_ascii_case("[CHAPTER]") {
            if let Some(chapter) = current.take() {
                raw.push(chapter);
            }
            current = Some(Raw {
                timebase_num: 1,
                timebase_den: 1000,
                start: None,
                end: None,
                title: String::new(),
            });
            continue;
        }
        let Some(chapter) = current.as_mut() else {
            continue;
        };
        if line.starts_with('[') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let value = value.trim();
        match key.trim().to_ascii_lowercase().as_str() {
            "timebase" => {
                if let Some((num, den)) = value.split_once('/') {
                    if let (Ok(num), Ok(den)) = (
                        num.trim().parse::<i128>(),
                        den.trim().parse::<i128>(),
                    ) {
                        if num > 0 && den > 0 {
                            chapter.timebase_num = num;
                            chapter.timebase_den = den;
                        }
                    }
                }
            }
            "start" => chapter.start = value.parse::<i64>().ok(),
            "end" => chapter.end = value.parse::<i64>().ok(),
            "title" => chapter.title = value.to_string(),
            _ => {}
        }
    }
    if let Some(chapter) = current.take() {
        raw.push(chapter);
    }

    let to_ms = |ticks: i64, num: i128, den: i128| -> i64 {
        let ticks = ticks as i128;
        let value = (ticks * num * 1000 + den / 2) / den;
        value.clamp(0, i64::MAX as i128) as i64
    };

    let mut chapters: Vec<BookAudioChapter> = raw
        .into_iter()
        .filter_map(|chapter| {
            let start_ticks = chapter.start?;
            let start_ms = to_ms(start_ticks, chapter.timebase_num, chapter.timebase_den);
            let end_ms = chapter
                .end
                .filter(|end| *end > start_ticks)
                .map(|end| to_ms(end, chapter.timebase_num, chapter.timebase_den))
                .unwrap_or(start_ms);
            Some(BookAudioChapter {
                title: chapter.title.trim().to_string(),
                start_ms,
                end_ms,
            })
        })
        .collect();

    chapters.sort_by_key(|chapter| chapter.start_ms);
    for i in 0..chapters.len() {
        if chapters[i].title.is_empty() {
            chapters[i].title = format!("Chapter {}", i + 1);
        }
        if chapters[i].end_ms <= chapters[i].start_ms {
            if let Some(next_start) = chapters.get(i + 1).map(|next| next.start_ms) {
                chapters[i].end_ms = next_start.max(chapters[i].start_ms);
            }
        }
    }
    chapters
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duration_parses_ffmpeg_banner() {
        let banner = "  Duration: 01:02:03.45, start: 0.000000, bitrate: 64 kb/s";
        assert_eq!(parse_ffmpeg_duration_ms(banner), Some(((1 * 60 + 2) * 60 + 3) * 1000 + 450));
        assert_eq!(
            parse_ffmpeg_duration_ms("Duration: 00:00:05.07, bitrate: 128 kb/s"),
            Some(5070)
        );
        assert_eq!(parse_ffmpeg_duration_ms("Duration: N/A, start: 0.000000"), None);
        assert_eq!(parse_ffmpeg_duration_ms("no duration here"), None);
        assert_eq!(parse_ffmpeg_duration_ms("Duration: 00:61:00.00, x"), None);
    }

    #[test]
    fn chapters_parse_timebases_and_titles() {
        let text = ";FFMETADATA1\n\
title=Dune\n\
[CHAPTER]\n\
TIMEBASE=1/1000\n\
START=0\n\
END=60000\n\
title=Opening\n\
[CHAPTER]\n\
TIMEBASE=1/10000000\n\
START=600000000\n\
END=1200000000\n\
title=Chapter 2\n\
";
        let chapters = parse_ffmetadata_chapters(text);
        assert_eq!(
            chapters,
            vec![
                BookAudioChapter {
                    title: "Opening".to_string(),
                    start_ms: 0,
                    end_ms: 60_000,
                },
                BookAudioChapter {
                    title: "Chapter 2".to_string(),
                    start_ms: 60_000,
                    end_ms: 120_000,
                },
            ]
        );
    }

    #[test]
    fn chapters_default_timebase_and_fill_missing_end_and_title() {
        let text = "[CHAPTER]\nSTART=1000\nEND=5000\n[CHAPTER]\nSTART=9000\nTIMEBASE=1/1000\nTITLE=Second\n";
        let chapters = parse_ffmetadata_chapters(text);
        assert_eq!(chapters.len(), 2);
        assert_eq!(chapters[0].title, "Chapter 1");
        assert_eq!(chapters[0].start_ms, 1000);
        assert_eq!(chapters[0].end_ms, 5000);
        assert_eq!(chapters[1].title, "Second");
        assert_eq!(chapters[1].start_ms, 9000);
        assert_eq!(chapters[1].end_ms, 9000, "last end is filled by the probe");
    }

    #[test]
    fn chapters_sort_and_fill_zero_end_from_next_start() {
        let text = "[CHAPTER]\nSTART=5000\nEND=9000\ntitle=Later\n[CHAPTER]\nSTART=1000\nEND=1000\ntitle=Earlier\n";
        let chapters = parse_ffmetadata_chapters(text);
        assert_eq!(chapters.len(), 2);
        assert_eq!(chapters[0].title, "Earlier");
        assert_eq!(chapters[0].start_ms, 1000);
        assert_eq!(chapters[0].end_ms, 5000, "invalid end is filled from the next chapter");
        assert_eq!(chapters[1].title, "Later");
        assert_eq!(chapters[1].start_ms, 5000);
        assert_eq!(chapters[1].end_ms, 9000);
    }

    #[test]
    fn chapters_ignore_global_metadata_and_malformed_blocks() {
        let text = ";FFMETADATA1\ntitle=No Chapters\nartist=Someone\n[CHAPTER]\nTIMEBASE=garbage\ntitle=Broken\n";
        assert!(parse_ffmetadata_chapters(text).is_empty());
        assert!(parse_ffmetadata_chapters("").is_empty());
    }
}
