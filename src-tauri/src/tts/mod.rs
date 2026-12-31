//! Local text-to-speech (Phase 2): component catalog/downloads, Piper worker,
//! sentence cache and word-timing estimation.

pub mod cache;
pub mod catalog;
pub mod download;
pub mod worker;
pub mod words;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Mutex as AsyncMutex;
use worker::PiperWorker;

pub const TTS_PROGRESS_EVENT: &str = "tts-component-progress";

/// Managed state shared by the TTS commands. `download_lock` serializes
/// runtime/voice installs and `synth_lock` serializes synthesis requests;
/// `worker` holds the single persistent Piper child process.
#[derive(Default)]
pub struct TtsState {
    pub download_lock: AsyncMutex<()>,
    pub synth_lock: AsyncMutex<()>,
    pub worker: std::sync::Mutex<WorkerSlot>,
}

#[derive(Default)]
pub struct WorkerSlot {
    pub worker: Option<PiperWorker>,
}

impl TtsState {
    /// Stop the running Piper child (app exit, voice removal).
    pub fn stop_worker(&self, voice_id: Option<&str>) {
        if let Ok(mut slot) = self.worker.lock() {
            match voice_id {
                Some(id) => worker::stop_worker_for_voice(&mut slot.worker, id),
                None => {
                    if let Some(running) = slot.worker.take() {
                        drop(running); // Drop kills and reaps the child
                    }
                }
            }
        }
    }
}

/// Last-resort cleanup: no Piper child may outlive the app.
pub fn shutdown_workers(app: &AppHandle) {
    if let Some(state) = app.try_state::<TtsState>() {
        state.stop_worker(None);
    }
}

/// Payload of the `tts-component-progress` event emitted during downloads.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsComponentProgress {
    pub kind: String,
    pub id: String,
    pub phase: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub error: Option<String>,
}

pub fn emit_progress(
    app: &AppHandle,
    kind: &str,
    id: &str,
    phase: &str,
    downloaded_bytes: u64,
    total_bytes: u64,
    error: Option<&str>,
) {
    let _ = app.emit(
        TTS_PROGRESS_EVENT,
        TtsComponentProgress {
            kind: kind.to_string(),
            id: id.to_string(),
            phase: phase.to_string(),
            downloaded_bytes,
            total_bytes,
            error: error.map(str::to_string),
        },
    );
}
