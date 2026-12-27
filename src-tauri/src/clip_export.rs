use crate::subtitle_sync::find_ffmpeg_bin;
use regex::Regex;
use serde::Serialize;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipExportProgress {
    pub percent: u8,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipExportResult {
    pub output_path: String,
    pub duration_ms: i64,
    pub with_subtitles: bool,
}

pub fn format_ffmpeg_time(ms: i64) -> String {
    let clamped = ms.max(0);
    let total_secs = clamped / 1000;
    let rem_ms = clamped % 1000;
    let h = total_secs / 3600;
    let m = (total_secs % 3600) / 60;
    let s = total_secs % 60;
    format!("{h:02}:{m:02}:{s:02}.{rem_ms:03}")
}

fn format_srt_time(ms: i64) -> String {
    let clamped = ms.max(0);
    let total_secs = clamped / 1000;
    let rem_ms = clamped % 1000;
    let h = total_secs / 3600;
    let m = (total_secs % 3600) / 60;
    let s = total_secs % 60;
    format!("{h:02}:{m:02}:{s:02},{rem_ms:03}")
}

pub fn escape_ffmpeg_filter_path(path: &Path) -> String {
    let s = path.to_string_lossy().replace('\\', "/");
    s.replace(':', "\\:").replace('\'', "\\'")
}

fn srt_time_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"^\s*(?:(\d{1,3}):)?(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(?:(\d{1,3}):)?(\d{2}):(\d{2})[,.](\d{3})",
        )
        .expect("valid srt timestamp regex")
    })
}

fn parse_hms_ms(
    hours: Option<regex::Match<'_>>,
    mins: &str,
    secs: &str,
    millis: &str,
) -> Option<i64> {
    let h: i64 = match hours {
        Some(m) => m.as_str().parse().ok()?,
        None => 0,
    };
    let m: i64 = mins.parse().ok()?;
    let s: i64 = secs.parse().ok()?;
    let ms: i64 = millis.parse().ok()?;
    Some(((h * 3600 + m * 60 + s) * 1000) + ms)
}

/// Filters and shifts `.srt`/`.vtt` cues into `[0, end_ms - start_ms]` so fast `-ss` seeking
/// stays frame-accurate with burned-in subtitles and honors `sub_delay_ms`.
fn build_trimmed_srt(
    raw: &str,
    start_ms: i64,
    end_ms: i64,
    sub_delay_ms: i64,
) -> String {
    let normalized = raw.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let lines: Vec<&str> = normalized.split('\n').collect();
    let re = srt_time_regex();
    let clip_dur = (end_ms - start_ms).max(0);

    let mut out = String::new();
    let mut cue_idx = 1usize;
    let mut i = 0;

    while i < lines.len() {
        if lines[i].trim().is_empty() {
            i += 1;
            continue;
        }
        let timing_idx = if re.is_match(lines[i]) {
            i
        } else if i + 1 < lines.len() && re.is_match(lines[i + 1]) {
            i + 1
        } else {
            while i < lines.len() && !lines[i].trim().is_empty() {
                i += 1;
            }
            continue;
        };

        let caps = match re.captures(lines[timing_idx]) {
            Some(c) => c,
            None => {
                i = timing_idx + 1;
                continue;
            }
        };

        let cue_start = parse_hms_ms(caps.get(1), &caps[2], &caps[3], &caps[4]).unwrap_or(0)
            + sub_delay_ms;
        let cue_end = parse_hms_ms(caps.get(5), &caps[6], &caps[7], &caps[8]).unwrap_or(cue_start)
            + sub_delay_ms;

        let mut body_lines = Vec::new();
        let mut j = timing_idx + 1;
        while j < lines.len() && !lines[j].trim().is_empty() {
            body_lines.push(lines[j]);
            j += 1;
        }

        if cue_end > start_ms && cue_start < end_ms && !body_lines.is_empty() {
            let rel_start = (cue_start - start_ms).clamp(0, clip_dur);
            let rel_end = (cue_end - start_ms).clamp(0, clip_dur);
            if rel_end > rel_start {
                out.push_str(&format!(
                    "{cue_idx}\n{} --> {}\n{}\n\n",
                    format_srt_time(rel_start),
                    format_srt_time(rel_end),
                    body_lines.join("\n")
                ));
                cue_idx += 1;
            }
        }
        i = j + 1;
    }

    out
}

fn extract_embedded_srt(
    ffmpeg: &Path,
    video_path: &str,
    sub_stream_index: usize,
) -> Result<String, String> {
    let mut cmd = Command::new(ffmpeg);
    cmd.args([
        "-v",
        "error",
        "-i",
        video_path,
        "-map",
        &format!("0:s:{sub_stream_index}"),
        "-f",
        "srt",
        "pipe:1",
    ])
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd
        .output()
        .map_err(|e| format!("Failed to extract embedded subtitle: {e}"))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("ffmpeg could not extract embedded subtitle: {}", err.trim()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

pub fn parse_ffmpeg_progress_us(line: &str) -> Option<i64> {
    if let Some(val) = line.strip_prefix("out_time_us=") {
        return val.trim().parse::<i64>().ok();
    }
    if let Some(val) = line.strip_prefix("out_time_ms=") {
        // Note: ffmpeg's `out_time_ms` in `-progress` is actually microseconds in many builds
        return val.trim().parse::<i64>().ok();
    }
    None
}

#[allow(clippy::too_many_arguments)]
pub fn export_clip_blocking<F: Fn(ClipExportProgress)>(
    cache_dir: &Path,
    video_path: &str,
    output_path: &str,
    start_ms: i64,
    end_ms: i64,
    audio_stream_index: Option<usize>,
    include_subtitles: bool,
    subtitle_path: Option<&str>,
    embedded_sub_index: Option<usize>,
    subtitle_delay_ms: i64,
    cancel_flag: Arc<AtomicBool>,
    on_progress: F,
) -> Result<ClipExportResult, String> {
    cancel_flag.store(false, Ordering::SeqCst);

    if end_ms <= start_ms {
        return Err("End time must be after start time.".to_string());
    }
    let duration_ms = end_ms - start_ms;
    let ffmpeg = find_ffmpeg_bin()?;

    let mut temp_sub_file: Option<PathBuf> = None;
    let mut filter_sub_path: Option<PathBuf> = None;
    let mut use_ass_slow_seek = false;

    if include_subtitles {
        on_progress(ClipExportProgress {
            percent: 2,
            detail: "Preparing subtitles…".to_string(),
        });

        let raw_sub = if let Some(path) = subtitle_path {
            let p = Path::new(path);
            let is_ass = p
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| matches!(e.to_ascii_lowercase().as_str(), "ass" | "ssa"))
                .unwrap_or(false);
            if is_ass && subtitle_delay_ms == 0 {
                use_ass_slow_seek = true;
                filter_sub_path = Some(p.to_path_buf());
                None
            } else {
                let bytes = std::fs::read(p)
                    .map_err(|e| format!("Failed to read subtitle file: {e}"))?;
                Some(String::from_utf8_lossy(&bytes).to_string())
            }
        } else if let Some(idx) = embedded_sub_index {
            Some(extract_embedded_srt(&ffmpeg, video_path, idx)?)
        } else {
            return Err("No subtitle track available to burn into the clip.".to_string());
        };

        if let Some(raw) = raw_sub {
            let trimmed = build_trimmed_srt(&raw, start_ms, end_ms, subtitle_delay_ms);
            let temp_dir = cache_dir.join("clip_export");
            let _ = std::fs::create_dir_all(&temp_dir);
            let temp_path = temp_dir.join(format!(
                "clip_sub_{}.srt",
                std::process::id()
            ));
            // Write at least a valid empty-ish or trimmed SRT; if no cues fall in range,
            // we can skip the subtitle filter so ffmpeg doesn't error on an empty SRT.
            if !trimmed.trim().is_empty() {
                std::fs::write(&temp_path, trimmed.as_bytes())
                    .map_err(|e| format!("Failed to write temporary subtitle file: {e}"))?;
                filter_sub_path = Some(temp_path.clone());
                temp_sub_file = Some(temp_path);
            }
        }
    }

    let start_str = format_ffmpeg_time(start_ms);
    let dur_str = format_ffmpeg_time(duration_ms);
    let audio_map = match audio_stream_index {
        Some(idx) => format!("0:a:{idx}?"),
        None => "0:a:0?".to_string(),
    };

    let mut args: Vec<String> = vec![
        "-y".to_string(),
        "-v".to_string(),
        "error".to_string(),
        "-progress".to_string(),
        "pipe:1".to_string(),
        "-nostats".to_string(),
    ];

    if use_ass_slow_seek {
        args.extend([
            "-i".to_string(),
            video_path.to_string(),
            "-ss".to_string(),
            start_str,
            "-t".to_string(),
            dur_str,
        ]);
    } else {
        args.extend([
            "-ss".to_string(),
            start_str,
            "-t".to_string(),
            dur_str,
            "-i".to_string(),
            video_path.to_string(),
        ]);
    }

    args.extend([
        "-map".to_string(),
        "0:v:0".to_string(),
        "-map".to_string(),
        audio_map,
    ]);

    if let Some(ref sub_p) = filter_sub_path {
        let escaped = escape_ffmpeg_filter_path(sub_p);
        args.extend([
            "-vf".to_string(),
            format!("subtitles='{escaped}'"),
            "-c:v".to_string(),
            "libx264".to_string(),
            "-preset".to_string(),
            "veryfast".to_string(),
            "-crf".to_string(),
            "18".to_string(),
            "-c:a".to_string(),
            "aac".to_string(),
            "-b:a".to_string(),
            "192k".to_string(),
            "-movflags".to_string(),
            "+faststart".to_string(),
        ]);
    } else {
        args.extend([
            "-c".to_string(),
            "copy".to_string(),
            "-avoid_negative_ts".to_string(),
            "make_zero".to_string(),
        ]);
    }

    args.push(output_path.to_string());

    on_progress(ClipExportProgress {
        percent: 5,
        detail: if filter_sub_path.is_some() {
            "Encoding clip with subtitles…".to_string()
        } else {
            "Exporting clip…".to_string()
        },
    });

    let mut cmd = Command::new(&ffmpeg);
    cmd.args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start ffmpeg clip export: {e}"))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture ffmpeg progress.".to_string())?;

    let reader = BufReader::new(stdout);
    let total_us = (duration_ms.max(1) as f64) * 1000.0;
    let mut last_pct: u8 = 5;

    for line_res in reader.lines() {
        if cancel_flag.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(ref p) = temp_sub_file {
                let _ = std::fs::remove_file(p);
            }
            let _ = std::fs::remove_file(output_path);
            return Err("Clip export cancelled.".to_string());
        }
        if let Ok(line) = line_res {
            if let Some(out_us) = parse_ffmpeg_progress_us(&line) {
                let frac = (out_us as f64 / total_us).clamp(0.0, 1.0);
                let pct = (5.0 + frac * 94.0).round() as u8;
                if pct > last_pct {
                    last_pct = pct;
                    on_progress(ClipExportProgress {
                        percent: pct,
                        detail: if filter_sub_path.is_some() {
                            "Encoding clip with subtitles…".to_string()
                        } else {
                            "Exporting clip…".to_string()
                        },
                    });
                }
            }
        }
    }

    let status = child
        .wait()
        .map_err(|e| format!("Failed waiting for ffmpeg: {e}"))?;

    if let Some(ref p) = temp_sub_file {
        let _ = std::fs::remove_file(p);
    }

    if !status.success() {
        let _ = std::fs::remove_file(output_path);
        return Err("ffmpeg failed to export the clip.".to_string());
    }

    on_progress(ClipExportProgress {
        percent: 100,
        detail: "Complete".to_string(),
    });

    Ok(ClipExportResult {
        output_path: output_path.to_string(),
        duration_ms,
        with_subtitles: include_subtitles,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_windows_filter_paths() {
        let p = Path::new(r"C:\Users\Ramiz\sub's\movie.srt");
        assert_eq!(
            escape_ffmpeg_filter_path(p),
            r"C\:/Users/Ramiz/sub\'s/movie.srt"
        );
    }

    #[test]
    fn trims_and_shifts_srt_cues_with_delay() {
        let srt = "1\n00:00:05,000 --> 00:00:08,000\nToo early\n\n2\n00:00:12,000 --> 00:00:15,000\nInside\n\n3\n00:00:25,000 --> 00:00:28,000\nToo late\n";
        let trimmed = build_trimmed_srt(srt, 10_000, 20_000, 500);
        assert!(!trimmed.contains("Too early"));
        assert!(!trimmed.contains("Too late"));
        assert!(trimmed.contains("00:00:02,500 --> 00:00:05,500"));
        assert!(trimmed.contains("Inside"));
    }

    #[test]
    fn parses_ffmpeg_out_time_us() {
        assert_eq!(parse_ffmpeg_progress_us("out_time_us=1250000"), Some(1_250_000));
        assert_eq!(parse_ffmpeg_progress_us("bitrate=1200kbits/s"), None);
    }
}
