use alass_core::{
    align, align_nosplit, overlap_scoring, standard_scoring, NoProgressHandler, ProgressHandler,
    TimePoint, TimeSpan,
};
use regex::Regex;
use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Resolution used by `alass_core` (10 ms per unit = fast & accurate).
const ALASS_UNIT_MS: i64 = 10;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleSyncProgress {
    pub stage: String,
    pub percent: u8,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleSyncResult {
    pub subtitle_path: String,
    pub mode: String, // "embedded" | "audio"
    pub average_shift_ms: i64,
    pub split_count: usize,
    pub cue_count: usize,
    pub can_revert: bool,
}

#[derive(Debug, Clone)]
struct SubtitleCue {
    start_ms: i64,
    end_ms: i64,
    /// Everything after the timestamp line (payload lines), preserved verbatim.
    body: String,
    /// Optional identifier line before the timestamp (for VTT cues or SRT index).
    prefix: Option<String>,
    /// Optional trailing settings on the VTT timestamp line (e.g. `align:start`).
    timing_suffix: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SubFormat {
    Srt,
    Vtt,
}

struct ParsedSubtitles {
    format: SubFormat,
    vtt_header: String,
    cues: Vec<SubtitleCue>,
}

fn time_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"^\s*(?:(\d{1,3}):)?(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(?:(\d{1,3}):)?(\d{2}):(\d{2})[,.](\d{3})(.*)$",
        )
        .expect("valid subtitle timestamp regex")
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

fn format_timestamp(ms: i64, sep: char) -> String {
    let clamped = ms.max(0);
    let total_secs = clamped / 1000;
    let rem_ms = clamped % 1000;
    let h = total_secs / 3600;
    let m = (total_secs % 3600) / 60;
    let s = total_secs % 60;
    format!("{h:02}:{m:02}:{s:02}{sep}{rem_ms:03}")
}

fn parse_subtitles(raw: &str) -> Result<ParsedSubtitles, String> {
    let normalized = raw.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let lines: Vec<&str> = normalized.split('\n').collect();
    let is_vtt = lines
        .first()
        .map(|l| l.trim_start().starts_with("WEBVTT"))
        .unwrap_or(false);
    let format = if is_vtt { SubFormat::Vtt } else { SubFormat::Srt };

    let re = time_regex();
    let mut cues = Vec::new();
    let mut vtt_header = String::new();
    let mut i = 0;

    if is_vtt {
        let mut header_lines = Vec::new();
        while i < lines.len() && !lines[i].trim().is_empty() {
            header_lines.push(lines[i]);
            i += 1;
        }
        vtt_header = header_lines.join("\n");
    }

    while i < lines.len() {
        // Skip blank lines
        if lines[i].trim().is_empty() {
            i += 1;
            continue;
        }

        // Check if current line is a timestamp, or if the next line is a timestamp
        let (prefix, timing_idx) = if re.is_match(lines[i]) {
            (None, i)
        } else if i + 1 < lines.len() && re.is_match(lines[i + 1]) {
            (Some(lines[i].to_string()), i + 1)
        } else {
            // Skip VTT NOTE / STYLE / REGION blocks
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

        let start_ms = parse_hms_ms(caps.get(1), &caps[2], &caps[3], &caps[4]).unwrap_or(0);
        let end_ms = parse_hms_ms(caps.get(5), &caps[6], &caps[7], &caps[8]).unwrap_or(start_ms);
        let timing_suffix = caps.get(9).map(|m| m.as_str().to_string()).unwrap_or_default();

        let mut body_lines = Vec::new();
        let mut j = timing_idx + 1;
        while j < lines.len() && !lines[j].trim().is_empty() {
            body_lines.push(lines[j]);
            j += 1;
        }

        if end_ms >= start_ms {
            cues.push(SubtitleCue {
                start_ms,
                end_ms: end_ms.max(start_ms + 100),
                body: body_lines.join("\n"),
                prefix,
                timing_suffix,
            });
        }
        i = j + 1;
    }

    if cues.is_empty() {
        return Err("No valid subtitle cues found in file.".to_string());
    }

    Ok(ParsedSubtitles {
        format,
        vtt_header,
        cues,
    })
}

fn serialize_subtitles(parsed: &ParsedSubtitles) -> String {
    let sep = match parsed.format {
        SubFormat::Srt => ',',
        SubFormat::Vtt => '.',
    };
    let mut out = String::new();
    if parsed.format == SubFormat::Vtt {
        let header = if parsed.vtt_header.trim().is_empty() {
            "WEBVTT"
        } else {
            parsed.vtt_header.trim_end()
        };
        out.push_str(header);
        out.push_str("\n\n");
    }

    for (idx, cue) in parsed.cues.iter().enumerate() {
        match parsed.format {
            SubFormat::Srt => {
                out.push_str(&(idx + 1).to_string());
                out.push('\n');
            }
            SubFormat::Vtt => {
                if let Some(ref p) = cue.prefix {
                    if !p.trim().is_empty() {
                        out.push_str(p);
                        out.push('\n');
                    }
                }
            }
        }
        out.push_str(&format!(
            "{} --> {}{}\n",
            format_timestamp(cue.start_ms, sep),
            format_timestamp(cue.end_ms, sep),
            cue.timing_suffix
        ));
        if !cue.body.is_empty() {
            out.push_str(&cue.body);
            out.push('\n');
        }
        out.push('\n');
    }

    out
}

fn cues_to_alass_spans(cues: &[SubtitleCue]) -> Vec<TimeSpan> {
    cues.iter()
        .map(|c| {
            let s = c.start_ms / ALASS_UNIT_MS;
            let e = (c.end_ms / ALASS_UNIT_MS).max(s + 1);
            TimeSpan::new(TimePoint::from(s), TimePoint::from(e))
        })
        .collect()
}

pub fn find_ffmpeg_bin() -> Result<PathBuf, String> {
    // 1. Check next to current executable (bundled NSIS sidecar or manual drop-in)
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for name in ["ffmpeg.exe", "ffmpeg"] {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Ok(candidate);
                }
            }
            // 2. Dev mode: exe is in target/debug or target/release, sidecar is in src-tauri/binaries/
            if let Some(target_dir) = dir.parent().and_then(|p| p.parent()) {
                for name in [
                    "ffmpeg-x86_64-pc-windows-msvc.exe",
                    "ffmpeg.exe",
                    "ffmpeg",
                ] {
                    let candidate = target_dir.join("binaries").join(name);
                    if candidate.is_file() {
                        return Ok(candidate);
                    }
                }
            }
        }
    }

    // 3. Check PATH
    let mut probe = Command::new("ffmpeg");
    probe.arg("-version").stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    probe.creation_flags(CREATE_NO_WINDOW);

    if probe.status().map(|s| s.success()).unwrap_or(false) {
        return Ok(PathBuf::from("ffmpeg"));
    }

    Err("ffmpeg was not found on your system PATH. Install ffmpeg to use automatic subtitle sync.".to_string())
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
        .map_err(|e| format!("Failed to run ffmpeg for embedded subtitle: {e}"))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("ffmpeg could not extract embedded subtitle: {}", err.trim()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

struct AlassProgress<'a, F: Fn(SubtitleSyncProgress)> {
    total: f64,
    done: f64,
    last_pct: u8,
    on_progress: &'a F,
}

impl<'a, F: Fn(SubtitleSyncProgress)> ProgressHandler for AlassProgress<'a, F> {
    fn init(&mut self, steps: i64) {
        self.total = (steps.max(1)) as f64;
        self.done = 0.0;
        self.last_pct = 70;
        (self.on_progress)(SubtitleSyncProgress {
            stage: "aligning".to_string(),
            percent: 70,
            detail: "Aligning subtitles…".to_string(),
        });
    }

    fn inc(&mut self) {
        self.done += 1.0;
        let frac = (self.done / self.total).clamp(0.0, 1.0);
        let pct = (70.0 + frac * 28.0).round() as u8;
        if pct > self.last_pct {
            self.last_pct = pct;
            (self.on_progress)(SubtitleSyncProgress {
                stage: "aligning".to_string(),
                percent: pct,
                detail: "Aligning subtitles…".to_string(),
            });
        }
    }

    fn finish(&mut self) {
        (self.on_progress)(SubtitleSyncProgress {
            stage: "saving".to_string(),
            percent: 98,
            detail: "Saving synced subtitles…".to_string(),
        });
    }
}

/// Extracts 8 kHz mono s16le PCM via ffmpeg and converts speech activity into `alass_core::TimeSpan`s.
fn extract_audio_speech_spans<F: Fn(SubtitleSyncProgress)>(
    ffmpeg: &Path,
    video_path: &str,
    audio_stream_index: Option<usize>,
    duration_ms: Option<i64>,
    cancel_flag: &AtomicBool,
    on_progress: &F,
) -> Result<Vec<TimeSpan>, String> {
    let map_arg = match audio_stream_index {
        Some(idx) => format!("0:a:{idx}"),
        None => "0:a:0".to_string(),
    };

    let mut cmd = Command::new(ffmpeg);
    cmd.args([
        "-v",
        "error",
        "-i",
        video_path,
        "-vn",
        "-sn",
        "-dn",
        "-map",
        &map_arg,
        "-af",
        "highpass=f=200,lowpass=f=3400",
        "-ac",
        "1",
        "-ar",
        "8000",
        "-f",
        "s16le",
        "pipe:1",
    ])
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start ffmpeg audio extraction: {e}"))?;

    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture ffmpeg audio stream.".to_string())?;

    // 20 ms frames at 8000 Hz = 160 i16 samples = 320 bytes per frame
    const FRAME_SAMPLES: usize = 160;
    const FRAME_BYTES: usize = FRAME_SAMPLES * 2;
    const READ_FRAMES: usize = 256; // ~5.12s per read chunk
    let mut buf = vec![0u8; FRAME_BYTES * READ_FRAMES];
    let mut leftover = Vec::<u8>::new();
    let mut frame_rms: Vec<f32> = Vec::with_capacity(65_536);
    let mut last_pct: u8 = 0;

    on_progress(SubtitleSyncProgress {
        stage: "audio".to_string(),
        percent: 2,
        detail: "Analyzing audio…".to_string(),
    });

    loop {
        if cancel_flag.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Subtitle sync cancelled.".to_string());
        }

        let n = stdout
            .read(&mut buf)
            .map_err(|e| format!("Error reading ffmpeg audio: {e}"))?;
        if n == 0 {
            break;
        }

        leftover.extend_from_slice(&buf[..n]);
        let full_frames = leftover.len() / FRAME_BYTES;
        for f in 0..full_frames {
            let start = f * FRAME_BYTES;
            let mut sum_sq: f64 = 0.0;
            for s in 0..FRAME_SAMPLES {
                let lo = leftover[start + s * 2];
                let hi = leftover[start + s * 2 + 1];
                let sample = i16::from_le_bytes([lo, hi]) as f64;
                sum_sq += sample * sample;
            }
            let rms = (sum_sq / FRAME_SAMPLES as f64).sqrt() as f32;
            frame_rms.push(rms);
        }
        let consumed = full_frames * FRAME_BYTES;
        leftover.drain(..consumed);

        if let Some(dur) = duration_ms.filter(|&d| d > 0) {
            let processed_ms = (frame_rms.len() as i64) * 20;
            let frac = (processed_ms as f64 / dur as f64).clamp(0.0, 1.0);
            let pct = (2.0 + frac * 66.0).round() as u8;
            if pct > last_pct {
                last_pct = pct;
                on_progress(SubtitleSyncProgress {
                    stage: "audio".to_string(),
                    percent: pct,
                    detail: "Analyzing audio…".to_string(),
                });
            }
        }
    }

    let status = child
        .wait()
        .map_err(|e| format!("Failed waiting for ffmpeg: {e}"))?;
    if !status.success() && frame_rms.is_empty() {
        let mut err_msg = String::new();
        if let Some(mut stderr) = child.stderr.take() {
            let _ = stderr.read_to_string(&mut err_msg);
        }
        return Err(format!(
            "ffmpeg audio extraction failed: {}",
            err_msg.trim()
        ));
    }

    if frame_rms.is_empty() {
        return Err("No audio frames found in media file.".to_string());
    }

    Ok(vad_frames_to_alass_spans(&frame_rms, 20))
}

/// Converts per-frame RMS energy into merged speech `TimeSpan`s using a windowed adaptive noise floor.
fn vad_frames_to_alass_spans(frame_rms: &[f32], frame_ms: i64) -> Vec<TimeSpan> {
    if frame_rms.is_empty() {
        return Vec::new();
    }

    let mut sorted = frame_rms.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));

    // Global baseline noise floor (20th percentile).
    let global_p20 = sorted[(sorted.len() * 20 / 100).min(sorted.len() - 1)];

    // Evaluate local thresholds over ~30-second windows so loud scenes don't drown out quiet dialogue.
    let window_frames = ((30_000 / frame_ms.max(1)) as usize).max(1);
    let mut active = vec![false; frame_rms.len()];

    for (win_idx, chunk) in frame_rms.chunks(window_frames).enumerate() {
        let mut win_sorted = chunk.to_vec();
        win_sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let win_p20 = win_sorted[(win_sorted.len() * 20 / 100).min(win_sorted.len() - 1)];
        let win_p90 = win_sorted[(win_sorted.len() * 90 / 100).min(win_sorted.len() - 1)];

        // Clamp local noise floor against global baseline to handle all-speech or all-silent windows.
        let local_noise = win_p20.min(global_p20 * 1.8).max(global_p20 * 0.5);
        let threshold = (local_noise * 2.2)
            .max(local_noise + (win_p90 - local_noise).max(0.0) * 0.14)
            .max(120.0);

        let base = win_idx * window_frames;
        for (offset, &r) in chunk.iter().enumerate() {
            active[base + offset] = r >= threshold;
        }
    }

    // Build raw intervals
    let mut raw_intervals: Vec<(i64, i64)> = Vec::new();
    let mut in_speech = false;
    let mut start_idx = 0usize;
    for (idx, &is_active) in active.iter().enumerate() {
        if is_active && !in_speech {
            in_speech = true;
            start_idx = idx;
        } else if !is_active && in_speech {
            in_speech = false;
            raw_intervals.push((start_idx as i64 * frame_ms, idx as i64 * frame_ms));
        }
    }
    if in_speech {
        raw_intervals.push((start_idx as i64 * frame_ms, active.len() as i64 * frame_ms));
    }

    // Merge short silences (< 260 ms) and drop tiny noise spikes (< 100 ms)
    let mut merged: Vec<(i64, i64)> = Vec::with_capacity(raw_intervals.len());
    for (s, e) in raw_intervals {
        if let Some(last) = merged.last_mut() {
            if s - last.1 <= 260 {
                last.1 = e;
                continue;
            }
        }
        merged.push((s, e));
    }

    merged
        .into_iter()
        .filter(|(s, e)| (e - s) >= 100)
        .map(|(s, e)| {
            let sa = s / ALASS_UNIT_MS;
            let ea = (e / ALASS_UNIT_MS).max(sa + 1);
            TimeSpan::new(TimePoint::from(sa), TimePoint::from(ea))
        })
        .collect()
}

pub fn backup_path_for(cache_dir: &Path, subtitle_path: &str) -> PathBuf {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in subtitle_path.trim().to_lowercase().as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    cache_dir
        .join("subtitle_sync_backups")
        .join(format!("{hash:016x}.bak"))
}

pub fn has_backup(cache_dir: &Path, subtitle_path: &str) -> bool {
    backup_path_for(cache_dir, subtitle_path).is_file()
}

pub fn revert_subtitle_sync(cache_dir: &Path, subtitle_path: &str) -> Result<(), String> {
    let bak = backup_path_for(cache_dir, subtitle_path);
    if !bak.is_file() {
        return Err("No backup found for this subtitle file.".to_string());
    }
    let bytes = std::fs::read(&bak).map_err(|e| format!("Failed to read subtitle backup: {e}"))?;
    std::fs::write(subtitle_path, bytes)
        .map_err(|e| format!("Failed to restore subtitle file: {e}"))?;
    let _ = std::fs::remove_file(&bak);
    Ok(())
}

fn scale_cues(cues: &mut [SubtitleCue], scale: f64) {
    if (scale - 1.0).abs() < 1e-6 {
        return;
    }
    for cue in cues.iter_mut() {
        let dur = (cue.end_ms - cue.start_ms).max(100);
        let scaled_start = ((cue.start_ms as f64) * scale).round() as i64;
        let scaled_dur = ((dur as f64) * scale).round() as i64;
        cue.start_ms = scaled_start.max(0);
        cue.end_ms = cue.start_ms + scaled_dur.max(100);
    }
}

/// Tests common cinema/TV framerate ratios (23.976, 24, 25 fps) and returns the best scale if it
/// beats 1.0x by a clear margin.
fn detect_best_fps_scale(ref_spans: &[TimeSpan], cues: &[SubtitleCue]) -> f64 {
    const NTSC_FILM: f64 = 24000.0 / 1001.0;
    const CANDIDATE_SCALES: [f64; 6] = [
        25.0 / NTSC_FILM,
        NTSC_FILM / 25.0,
        25.0 / 24.0,
        24.0 / 25.0,
        24.0 / NTSC_FILM,
        NTSC_FILM / 24.0,
    ];

    if ref_spans.is_empty() || cues.len() < 10 {
        return 1.0;
    }

    let base_spans = cues_to_alass_spans(cues);
    let (_, base_score) = align_nosplit(ref_spans, &base_spans, overlap_scoring, NoProgressHandler);
    if base_score <= 0.0 {
        return 1.0;
    }

    let mut best_scale = 1.0;
    let mut best_score = base_score;

    for &scale in &CANDIDATE_SCALES {
        let scaled_spans: Vec<TimeSpan> = cues
            .iter()
            .map(|c| {
                let s = (((c.start_ms as f64) * scale).round() as i64) / ALASS_UNIT_MS;
                let e = ((((c.end_ms as f64) * scale).round() as i64) / ALASS_UNIT_MS).max(s + 1);
                TimeSpan::new(TimePoint::from(s), TimePoint::from(e))
            })
            .collect();
        let (_, score) =
            align_nosplit(ref_spans, &scaled_spans, overlap_scoring, NoProgressHandler);
        if score > best_score {
            best_score = score;
            best_scale = scale;
        }
    }

    // Require at least 5% improvement over 1.0x to avoid false-positive speed warping.
    if best_score > base_score * 1.05 {
        best_scale
    } else {
        1.0
    }
}

pub fn sync_subtitle_blocking<F: Fn(SubtitleSyncProgress)>(
    cache_dir: &Path,
    video_path: &str,
    subtitle_path: &str,
    audio_stream_index: Option<usize>,
    reference_sub_stream_index: Option<usize>,
    duration_ms: Option<i64>,
    cancel_flag: Arc<AtomicBool>,
    on_progress: F,
) -> Result<SubtitleSyncResult, String> {
    cancel_flag.store(false, Ordering::SeqCst);

    let sub_path = Path::new(subtitle_path);
    if !sub_path.is_file() {
        return Err("Subtitle file does not exist on disk.".to_string());
    }

    // Always start from the preserved original backup if one already exists so re-syncing doesn't
    // compound a previous bad shift.
    let bak = backup_path_for(cache_dir, subtitle_path);
    let raw_bytes = if bak.is_file() {
        std::fs::read(&bak).map_err(|e| format!("Failed to read subtitle backup: {e}"))?
    } else {
        std::fs::read(sub_path).map_err(|e| format!("Failed to read subtitle file: {e}"))?
    };
    let raw_text = String::from_utf8_lossy(&raw_bytes).to_string();
    let mut parsed = parse_subtitles(&raw_text)?;

    let ffmpeg = find_ffmpeg_bin()?;

    let (ref_spans, mode) = if let Some(ref_idx) = reference_sub_stream_index {
        on_progress(SubtitleSyncProgress {
            stage: "embedded".to_string(),
            percent: 30,
            detail: "Reading embedded subtitle track…".to_string(),
        });
        let ref_srt = extract_embedded_srt(&ffmpeg, video_path, ref_idx)?;
        let ref_parsed = parse_subtitles(&ref_srt)?;
        (cues_to_alass_spans(&ref_parsed.cues), "embedded".to_string())
    } else {
        let spans = extract_audio_speech_spans(
            &ffmpeg,
            video_path,
            audio_stream_index,
            duration_ms,
            &cancel_flag,
            &on_progress,
        )?;
        (spans, "audio".to_string())
    };

    if cancel_flag.load(Ordering::SeqCst) {
        return Err("Subtitle sync cancelled.".to_string());
    }

    if ref_spans.is_empty() {
        return Err("Could not detect any speech intervals in the reference track.".to_string());
    }

    let fps_scale = detect_best_fps_scale(&ref_spans, &parsed.cues);
    scale_cues(&mut parsed.cues, fps_scale);
    let in_spans = cues_to_alass_spans(&parsed.cues);

    // Align using alass-core: split_penalty=7.0, speed_optimization=3.0 (recommended defaults)
    let progress = AlassProgress {
        total: 1.0,
        done: 0.0,
        last_pct: 69,
        on_progress: &on_progress,
    };
    let (deltas, _score) = align(
        &ref_spans,
        &in_spans,
        7.0,
        Some(3.0),
        standard_scoring,
        progress,
    );

    if deltas.len() != parsed.cues.len() {
        return Err("Alignment returned mismatched cue count.".to_string());
    }

    // Save backup only if we don't already have one (preserve the true original)
    if !bak.is_file() {
        if let Some(parent) = bak.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        std::fs::write(&bak, &raw_bytes)
            .map_err(|e| format!("Failed to save subtitle backup: {e}"))?;
    }

    let mut total_shift_ms: i64 = 0;
    let mut distinct_deltas = std::collections::HashSet::new();

    for (cue, delta) in parsed.cues.iter_mut().zip(deltas.iter()) {
        let shift_ms = delta.as_i64() * ALASS_UNIT_MS;
        distinct_deltas.insert(shift_ms);
        total_shift_ms += shift_ms;
        let duration = (cue.end_ms - cue.start_ms).max(100);
        cue.start_ms = (cue.start_ms + shift_ms).max(0);
        cue.end_ms = cue.start_ms + duration;
    }

    let cue_count = parsed.cues.len();
    let average_shift_ms = if cue_count > 0 {
        total_shift_ms / cue_count as i64
    } else {
        0
    };
    let split_count = distinct_deltas.len().saturating_sub(1);

    let updated = serialize_subtitles(&parsed);
    std::fs::write(sub_path, updated.as_bytes())
        .map_err(|e| format!("Failed to write synced subtitle file: {e}"))?;

    on_progress(SubtitleSyncProgress {
        stage: "done".to_string(),
        percent: 100,
        detail: "Complete".to_string(),
    });

    Ok(SubtitleSyncResult {
        subtitle_path: subtitle_path.to_string(),
        mode,
        average_shift_ms,
        split_count,
        cue_count,
        can_revert: true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use alass_core::NoProgressHandler;

    #[test]
    fn parses_and_serializes_srt_preserving_body() {
        let srt = "1\n00:00:01,000 --> 00:00:03,500\nHello <i>world</i>!\nSecond line\n\n2\n00:00:05,250 --> 00:00:07,000\nBye\n";
        let parsed = parse_subtitles(srt).expect("should parse srt");
        assert_eq!(parsed.format, SubFormat::Srt);
        assert_eq!(parsed.cues.len(), 2);
        assert_eq!(parsed.cues[0].start_ms, 1000);
        assert_eq!(parsed.cues[0].end_ms, 3500);
        assert_eq!(parsed.cues[0].body, "Hello <i>world</i>!\nSecond line");
        let out = serialize_subtitles(&parsed);
        assert!(out.contains("00:00:01,000 --> 00:00:03,500"));
        assert!(out.contains("Hello <i>world</i>!\nSecond line"));
    }

    #[test]
    fn aligns_shifted_cues_with_alass() {
        let ref_cues = vec![
            SubtitleCue {
                start_ms: 5000,
                end_ms: 7000,
                body: "a".into(),
                prefix: None,
                timing_suffix: String::new(),
            },
            SubtitleCue {
                start_ms: 12000,
                end_ms: 15000,
                body: "b".into(),
                prefix: None,
                timing_suffix: String::new(),
            },
            SubtitleCue {
                start_ms: 20000,
                end_ms: 22500,
                body: "c".into(),
                prefix: None,
                timing_suffix: String::new(),
            },
        ];
        // Shifted 3 seconds early
        let in_cues: Vec<SubtitleCue> = ref_cues
            .iter()
            .map(|c| SubtitleCue {
                start_ms: c.start_ms - 3000,
                end_ms: c.end_ms - 3000,
                body: c.body.clone(),
                prefix: None,
                timing_suffix: String::new(),
            })
            .collect();

        let (deltas, _) = align(
            &cues_to_alass_spans(&ref_cues),
            &cues_to_alass_spans(&in_cues),
            7.0,
            Some(3.0),
            standard_scoring,
            NoProgressHandler,
        );
        assert_eq!(deltas.len(), 3);
        for d in deltas {
            let shift_ms = d.as_i64() * ALASS_UNIT_MS;
            assert!((shift_ms - 3000).abs() <= 50, "expected ~3000ms, got {shift_ms}ms");
        }
    }

    #[test]
    fn vad_detects_speech_bursts() {
        // 1s silence, 1s speech, 1s silence (at 20ms/frame -> 50 frames/sec)
        let mut frames = vec![20.0f32; 50];
        frames.extend(vec![3000.0f32; 50]);
        frames.extend(vec![20.0f32; 50]);
        let spans = vad_frames_to_alass_spans(&frames, 20);
        assert_eq!(spans.len(), 1);
        let start_ms = i64::from(spans[0].start) * ALASS_UNIT_MS;
        let end_ms = i64::from(spans[0].end) * ALASS_UNIT_MS;
        assert!((start_ms - 1000).abs() <= 40);
        assert!((end_ms - 2000).abs() <= 40);
    }

    #[test]
    fn vad_detects_quiet_dialogue_despite_loud_scene() {
        // Window 1 (30s = 1500 frames): very loud action/music at 15000 RMS
        let mut frames = vec![30.0f32; 1000];
        frames.extend(vec![15000.0f32; 500]);
        // Window 2 (30s = 1500 frames): quiet dialogue at 450 RMS over 30 RMS noise floor
        frames.extend(vec![30.0f32; 500]);
        frames.extend(vec![450.0f32; 100]); // 2s quiet dialogue
        frames.extend(vec![30.0f32; 900]);

        let spans = vad_frames_to_alass_spans(&frames, 20);
        assert_eq!(spans.len(), 2, "expected both loud and quiet dialogue spans, got {spans:?}");
        let quiet_start_ms = i64::from(spans[1].start) * ALASS_UNIT_MS;
        assert!(
            (quiet_start_ms - 40_000).abs() <= 100,
            "expected quiet dialogue at ~40000ms, got {quiet_start_ms}ms"
        );
    }

    #[test]
    fn fps_scale_detection_fixes_25_to_23976_drift() {
        let ntsc = 24000.0 / 1001.0;
        let true_scale = 25.0 / ntsc; // Sub was 25fps, reference video is 23.976fps
        let ref_cues: Vec<SubtitleCue> = (0..25)
            .map(|i| {
                let start = 10_000 + i * 60_000;
                SubtitleCue {
                    start_ms: start,
                    end_ms: start + 2500,
                    body: format!("line {i}"),
                    prefix: None,
                    timing_suffix: String::new(),
                }
            })
            .collect();
        let in_cues: Vec<SubtitleCue> = ref_cues
            .iter()
            .map(|c| SubtitleCue {
                start_ms: ((c.start_ms as f64) / true_scale).round() as i64,
                end_ms: ((c.end_ms as f64) / true_scale).round() as i64,
                body: c.body.clone(),
                prefix: None,
                timing_suffix: String::new(),
            })
            .collect();

        let ref_spans = cues_to_alass_spans(&ref_cues);
        let detected = detect_best_fps_scale(&ref_spans, &in_cues);
        assert!(
            (detected - true_scale).abs() < 1e-4,
            "expected ~{true_scale}, got {detected}"
        );
    }
}
