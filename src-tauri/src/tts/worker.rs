//! Persistent Piper worker: one quiet \`--json-input\` child process per voice,
//! serialized requests, crash retry, idle and voice-change shutdown.

use super::catalog::VoiceSpec;
use super::download;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// A worker idle for this long is shut down before the next request.
pub const WORKER_IDLE_TIMEOUT: Duration = Duration::from_secs(60);
/// Upper bound for one sentence synthesis (including a cold model load).
const SYNTH_TIMEOUT: Duration = Duration::from_secs(20);
const STDERR_TAIL_LIMIT: usize = 4096;
const POLL_INTERVAL: Duration = Duration::from_millis(50);
const STABLE_FILE_AGE: Duration = Duration::from_millis(80);

pub struct PiperWorker {
    voice_id: String,
    child: Child,
    stdin: ChildStdin,
    lines: Receiver<String>,
    stderr_tail: Arc<Mutex<String>>,
    last_used: Instant,
}

impl PiperWorker {
    pub fn voice_id(&self) -> &str {
        &self.voice_id
    }

    fn idle_for(&self) -> Duration {
        self.last_used.elapsed()
    }

    fn spawn(data_dir: &Path, spec: &VoiceSpec) -> Result<Self, String> {
        if !download::runtime_installed(data_dir) {
            return Err(
                "The local Piper runtime is not installed. Open Manage voices to download it."
                    .to_string(),
            );
        }
        if !download::voice_installed(data_dir, spec) {
            return Err(format!(
                "The voice \"{}\" is not installed. Open Manage voices to download it.",
                spec.name
            ));
        }
        let exe = download::runtime_exe(data_dir);
        let model = download::voice_model_path(data_dir, &spec.id);
        let config = download::voice_config_path(data_dir, &spec.id);
        let espeak = download::runtime_espeak_dir(data_dir);

        let mut cmd = Command::new(&exe);
        cmd.arg("-m")
            .arg(&model)
            .arg("-c")
            .arg(&config)
            .arg("--espeak_data")
            .arg(&espeak)
            .args(["--json-input", "--sentence_silence", "0", "-q"])
            .current_dir(download::runtime_dir(data_dir))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd.spawn().map_err(|e| {
            format!(
                "Piper could not start: {e}. The Microsoft Visual C++ runtime may be missing; you can use a system voice instead."
            )
        })?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Piper stdin was unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Piper stdout was unavailable".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "Piper stderr was unavailable".to_string())?;

        // Drain stderr so the child can never block on a full pipe; keep the
        // tail for error messages.
        let stderr_tail = Arc::new(Mutex::new(String::new()));
        {
            let tail = Arc::clone(&stderr_tail);
            std::thread::spawn(move || {
                let mut reader = stderr;
                let mut buf = [0u8; 1024];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            if let Ok(mut text) = tail.lock() {
                                text.push_str(&String::from_utf8_lossy(&buf[..n]));
                                if text.len() > STDERR_TAIL_LIMIT {
                                    let mut cut = text.len() - STDERR_TAIL_LIMIT;
                                    while cut < text.len() && !text.is_char_boundary(cut) {
                                        cut += 1;
                                    }
                                    let trimmed = text[cut..].to_string();
                                    *text = trimmed;
                                }
                            }
                        }
                    }
                }
            });
        }

        // Piper prints the output path line on stdout when a request is done.
        let (tx, rx) = mpsc::channel::<String>();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                match line {
                    Ok(line) => {
                        if tx.send(line).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        });

        Ok(Self {
            voice_id: spec.id.clone(),
            child,
            stdin,
            lines: rx,
            stderr_tail,
            last_used: Instant::now(),
        })
    }

    fn stderr_summary(&self) -> String {
        let text = self
            .stderr_tail
            .lock()
            .map(|t| t.trim().to_string())
            .unwrap_or_default();
        if text.is_empty() {
            "No diagnostic output was reported.".to_string()
        } else {
            let last_line = text.lines().last().unwrap_or(&text).trim().to_string();
            last_line
        }
    }

    fn kill(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }

    fn synthesize(&mut self, text: &str, out_path: &Path) -> Result<(), String> {
        let payload = serde_json::json!({
            "text": text,
            "output_file": out_path.to_string_lossy(),
        });
        let line = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
        self.stdin
            .write_all(line.as_bytes())
            .and_then(|_| self.stdin.write_all(b"\n"))
            .and_then(|_| self.stdin.flush())
            .map_err(|e| format!("Piper worker is not accepting input: {e}"))?;

        let deadline = Instant::now() + SYNTH_TIMEOUT;
        let mut stable: Option<(u64, Instant)> = None;
        loop {
            if let Ok(Some(status)) = self.child.try_wait() {
                return Err(format!(
                    "Piper stopped unexpectedly ({status}). {}",
                    self.stderr_summary()
                ));
            }
            let now = Instant::now();
            if now >= deadline {
                return Err("Piper timed out while synthesizing this sentence.".to_string());
            }
            let wait = (deadline - now).min(POLL_INTERVAL);
            match self.lines.recv_timeout(wait) {
                Ok(line) if lines_match(&line, out_path) => {
                    return validate_output(out_path);
                }
                Ok(_) => {}
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => {
                    // stdout closed: the child may be exiting with an error.
                    if let Ok(Some(status)) = self.child.try_wait() {
                        return Err(format!(
                            "Piper stopped unexpectedly ({status}). {}",
                            self.stderr_summary()
                        ));
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
            }

            // Poll fallback: a complete WAV whose size has stopped changing.
            if let Ok(meta) = std::fs::metadata(out_path) {
                if meta.is_file() && meta.len() > 44 && validate_output(out_path).is_ok() {
                    match stable {
                        Some((len, since))
                            if len == meta.len() && now.duration_since(since) >= STABLE_FILE_AGE =>
                        {
                            return Ok(());
                        }
                        Some((len, _)) if len == meta.len() => {}
                        _ => stable = Some((meta.len(), now)),
                    }
                } else {
                    stable = None;
                }
            }
        }
    }
}

impl Drop for PiperWorker {
    fn drop(&mut self) {
        self.kill();
    }
}

fn normalize_path_str(value: &str) -> String {
    value.trim().replace('\\', "/").to_ascii_lowercase()
}

fn lines_match(line: &str, out_path: &Path) -> bool {
    let trimmed = line.trim().trim_matches('"');
    if trimmed.is_empty() {
        return false;
    }
    normalize_path_str(trimmed) == normalize_path_str(&out_path.to_string_lossy())
}

fn validate_output(out_path: &Path) -> Result<(), String> {
    let bytes = std::fs::read(out_path)
        .map_err(|e| format!("Piper did not write the audio file: {e}"))?;
    super::words::wav_duration_ms(&bytes).map(|_| ())
}

/// Synthesize one sentence through the shared worker slot. Reuses the running
/// worker for the same voice, recycles it after the idle timeout, and retries
/// once with a fresh process after a crash or timeout.
pub fn synthesize_with_pool(
    slot: &mut Option<PiperWorker>,
    data_dir: &Path,
    spec: &VoiceSpec,
    text: &str,
    out_path: &Path,
) -> Result<(), String> {
    let needs_fresh = match slot.as_ref() {
        Some(w) => w.voice_id() != spec.id || w.idle_for() >= WORKER_IDLE_TIMEOUT,
        None => true,
    };
    if needs_fresh {
        if let Some(mut old) = slot.take() {
            old.kill();
        }
    }

    let mut last_err = String::new();
    for attempt in 0..2 {
        let _ = std::fs::remove_file(out_path);
        if slot.is_none() {
            match PiperWorker::spawn(data_dir, spec) {
                Ok(worker) => *slot = Some(worker),
                Err(e) => return Err(e),
            }
        }
        let result = match slot.as_mut() {
            Some(worker) => worker.synthesize(text, out_path),
            None => Err("Piper worker is unavailable".to_string()),
        };
        match result {
            Ok(()) => {
                if let Some(worker) = slot.as_mut() {
                    worker.last_used = Instant::now();
                }
                return Ok(());
            }
            Err(e) => {
                last_err = e;
                if let Some(mut dead) = slot.take() {
                    dead.kill();
                }
                let _ = std::fs::remove_file(out_path);
                if attempt == 1 {
                    break;
                }
            }
        }
    }
    Err(last_err)
}

/// Stop the running worker if it belongs to `voice_id` (used on removal).
pub fn stop_worker_for_voice(slot: &mut Option<PiperWorker>, voice_id: &str) {
    let matches = slot
        .as_ref()
        .is_some_and(|worker| worker.voice_id() == voice_id);
    if matches {
        if let Some(mut worker) = slot.take() {
            worker.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stdout_line_matching_accepts_forward_and_back_slashes() {
        let out = Path::new("C:\\Users\\book\\tts.wav");
        assert!(lines_match("C:/Users/book/tts.wav", out));
        assert!(lines_match("  c:\\users\\book\\tts.wav\r\n", out));
        assert!(lines_match("\"C:\\Users\\book\\tts.wav\"", out));
        assert!(!lines_match("", out));
        assert!(!lines_match("C:\\Users\\book\\other.wav", out));
    }

    #[test]
    fn stop_worker_for_voice_is_a_noop_without_a_worker() {
        let mut slot: Option<PiperWorker> = None;
        stop_worker_for_voice(&mut slot, "en_US-lessac-medium");
        assert!(slot.is_none());
    }

    /// Real end-to-end smoke test against an installed runtime + voice.
    /// Ignored by default; run with `TTS_SMOKE_DATA_DIR=<app data dir>`:
    ///   cargo test --lib tts::worker -- --ignored
    #[test]
    #[ignore]
    fn real_piper_worker_synthesizes_two_sentences() {
        let Ok(data_dir) = std::env::var("TTS_SMOKE_DATA_DIR") else {
            return;
        };
        let data_dir = Path::new(&data_dir);
        let spec = super::super::catalog::validate_voice_id("en_US-lessac-medium").unwrap();
        assert!(download::runtime_installed(data_dir), "runtime missing");
        assert!(download::voice_installed(data_dir, spec), "voice missing");

        let out_dir = std::env::temp_dir().join("watchflow_tts_smoke_out");
        let _ = std::fs::create_dir_all(&out_dir);
        let mut slot: Option<PiperWorker> = None;

        let first = out_dir.join("first.wav");
        synthesize_with_pool(&mut slot, data_dir, spec, "Hello from Watchflow.", &first).unwrap();
        let first_bytes = std::fs::read(&first).unwrap();
        let first_ms = super::super::words::wav_duration_ms(&first_bytes).unwrap();
        assert!(first_ms > 300, "unexpectedly short audio: {first_ms} ms");
        assert!(slot.is_some(), "worker should stay alive between sentences");
        assert_eq!(slot.as_ref().unwrap().voice_id(), spec.id);

        let second = out_dir.join("second.wav");
        synthesize_with_pool(&mut slot, data_dir, spec, "The second sentence is shorter.", &second)
            .unwrap();
        let second_bytes = std::fs::read(&second).unwrap();
        let second_ms = super::super::words::wav_duration_ms(&second_bytes).unwrap();
        assert!(second_ms > 300);
        assert!(slot.is_some(), "the same persistent worker should be reused");

        let timings = super::super::words::estimate_word_timings("Hello from Watchflow.", first_ms);
        assert_eq!(timings.len(), 3);
        assert_eq!(timings.last().unwrap().end_ms, first_ms);

        // Idle recycling: a worker older than the timeout is replaced.
        if let Some(worker) = slot.as_mut() {
            worker.last_used = Instant::now() - WORKER_IDLE_TIMEOUT - Duration::from_secs(1);
        }
        let third = out_dir.join("third.wav");
        synthesize_with_pool(&mut slot, data_dir, spec, "After an idle pause.", &third).unwrap();
        assert!(super::super::words::wav_duration_ms(&std::fs::read(&third).unwrap()).unwrap() > 300);
        drop(slot);

        let _ = std::fs::remove_dir_all(&out_dir);
        println!("first={first_ms}ms second={second_ms}ms");
    }
}
