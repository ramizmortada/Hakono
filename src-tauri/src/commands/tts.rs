//! TTS commands (Phase 2): component status/downloads, synthesis, cache
//! maintenance and the per-document read-aloud resume anchor.

use crate::models::{
    BookTtsProgress, SaveBookTtsProgressInput, TtsAudio, TtsCacheEntry, TtsRuntimeStatus,
    TtsStatus, TtsVoiceStatus, TtsWordTiming,
};
use crate::tts::catalog::{self, VoiceSpec};
use crate::tts::download;
use crate::tts::{cache, worker, words, TtsState};
use crate::AppState;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State};

/// Assemble the runtime/voice/cache status returned by every TTS command.
pub(crate) fn build_tts_status(state: &AppState) -> Result<TtsStatus, String> {
    let data_dir = &state.data_dir;
    let runtime_spec = &catalog::catalog().runtime;
    let runtime = TtsRuntimeStatus {
        installed: download::runtime_installed(data_dir),
        version: runtime_spec.version.clone(),
        zip_bytes: runtime_spec.zip_bytes,
        installed_bytes: runtime_spec.installed_bytes,
    };
    let voices = catalog::catalog()
        .voices
        .iter()
        .map(|spec| TtsVoiceStatus {
            id: spec.id.clone(),
            name: spec.name.clone(),
            language_tag: spec.language_tag.clone(),
            language_name: spec.language_name.clone(),
            accent: spec.accent.clone(),
            gender: spec.gender.clone(),
            quality: spec.quality.clone(),
            sample_rate: spec.sample_rate,
            download_bytes: spec.download_bytes(),
            installed: download::voice_installed(data_dir, spec),
            installed_bytes: download::voice_installed_bytes(data_dir, spec),
        })
        .collect();
    let cache_bytes = state.db.tts_cache_total_bytes()?;
    Ok(TtsStatus {
        runtime,
        voices,
        cache_bytes,
        cache_limit_bytes: crate::db::tts::TTS_CACHE_LIMIT_BYTES,
    })
}

fn remove_cache_files(rows: &[TtsCacheEntry]) {
    for row in rows {
        let path = Path::new(&row.file_path);
        if path.exists() {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Run LRU eviction and delete the evicted files (the freshly used key is
/// never deleted even if it somehow appears in the victim list).
fn evict_cache_files(db: &crate::db::Database, protected_key: Option<&str>) {
    if let Ok(rows) = db.evict_tts_cache(crate::db::tts::TTS_CACHE_LIMIT_BYTES) {
        for row in rows {
            if Some(row.key.as_str()) == protected_key {
                continue;
            }
            let path = Path::new(&row.file_path);
            if path.is_file() {
                let _ = std::fs::remove_file(path);
            }
        }
    }
}

fn synthesize_blocking(
    app: &AppHandle,
    spec: &VoiceSpec,
    normalized: &str,
    lang: &str,
) -> Result<TtsAudio, String> {
    let state = app.state::<AppState>();
    let tts_state = app.state::<TtsState>();
    let data_dir = state.data_dir.as_path();
    let cache_dir = state.cache_dir.as_path();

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

    let key = cache::cache_key(normalized, lang, &spec.id);
    let now = chrono::Utc::now().to_rfc3339();

    // Cache hit: the WAV must still exist on disk, otherwise re-synthesize.
    if let Some(row) = state.db.get_tts_cache_entry(&key)? {
        let path = PathBuf::from(&row.file_path);
        if path.is_file() {
            let _ = state.db.touch_tts_cache_entry(&key, &now);
            evict_cache_files(&state.db, Some(&key));
            app.asset_protocol_scope()
                .allow_file(&path)
                .map_err(|e| e.to_string())?;
            let word_timings: Vec<TtsWordTiming> =
                serde_json::from_str(&row.word_timings_json).unwrap_or_default();
            return Ok(TtsAudio {
                key,
                file_path: row.file_path,
                duration_ms: row.duration_ms,
                word_timings,
                cached: true,
                size_bytes: row.size_bytes,
            });
        }
    }

    // Cache miss: synthesize into a temp WAV in the voice's cache folder.
    let voice_cache = download::voice_cache_dir(cache_dir, &spec.id);
    std::fs::create_dir_all(&voice_cache)
        .map_err(|e| format!("Could not create the TTS cache folder: {e}"))?;
    let short_key: String = key.chars().take(12).collect();
    let tmp_path = voice_cache.join(format!(".tmp-{}-{short_key}.wav", std::process::id()));

    {
        let mut slot = tts_state
            .worker
            .lock()
            .map_err(|_| "The TTS worker state is unavailable.".to_string())?;
        worker::synthesize_with_pool(&mut slot.worker, data_dir, spec, normalized, &tmp_path)?;
    }

    let bytes = match std::fs::read(&tmp_path) {
        Ok(b) => b,
        Err(e) => {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!("Could not read synthesized audio: {e}"));
        }
    };
    let duration_ms = match words::wav_duration_ms(&bytes) {
        Ok(ms) => ms,
        Err(e) => {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!("Speech synthesis produced invalid audio: {e}"));
        }
    };

    let final_path = cache::wav_path(cache_dir, &spec.id, &key);
    if final_path.exists() {
        let _ = std::fs::remove_file(&final_path);
    }
    if let Err(e) = std::fs::rename(&tmp_path, &final_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("Could not store synthesized audio: {e}"));
    }

    let size_bytes = bytes.len() as i64;
    let word_timings = words::estimate_word_timings(normalized, duration_ms);
    let timings_json = serde_json::to_string(&word_timings).unwrap_or_else(|_| "[]".to_string());
    let runtime_version = catalog::catalog().runtime.version.clone();
    let entry = TtsCacheEntry {
        key: key.clone(),
        text_hash: cache::text_hash(normalized),
        lang: lang.to_string(),
        voice_id: spec.id.clone(),
        engine: cache::TTS_ENGINE.to_string(),
        engine_version: runtime_version,
        file_path: final_path.to_string_lossy().to_string(),
        duration_ms,
        word_timings_json: timings_json,
        size_bytes,
        last_used_at: now,
        pinned: false,
    };
    if let Err(e) = state.db.upsert_tts_cache_entry(&entry) {
        let _ = std::fs::remove_file(&final_path);
        return Err(format!("Could not index synthesized audio: {e}"));
    }
    evict_cache_files(&state.db, Some(&key));

    app.asset_protocol_scope()
        .allow_file(&final_path)
        .map_err(|e| e.to_string())?;

    Ok(TtsAudio {
        key,
        file_path: final_path.to_string_lossy().to_string(),
        duration_ms,
        word_timings,
        cached: false,
        size_bytes,
    })
}

#[tauri::command]
pub(crate) fn tts_get_status(state: State<'_, AppState>) -> Result<TtsStatus, String> {
    build_tts_status(&state)
}

#[tauri::command]
pub(crate) async fn tts_prepare_runtime(
    app: AppHandle,
    state: State<'_, AppState>,
    tts: State<'_, TtsState>,
) -> Result<TtsStatus, String> {
    let _guard = tts.download_lock.lock().await;
    download::prepare_runtime(&app, &state.data_dir).await?;
    build_tts_status(&state)
}

#[tauri::command]
pub(crate) async fn tts_download_voice(
    app: AppHandle,
    state: State<'_, AppState>,
    tts: State<'_, TtsState>,
    voice_id: String,
) -> Result<TtsStatus, String> {
    let spec = catalog::validate_voice_id(&voice_id)?;
    let _guard = tts.download_lock.lock().await;
    download::download_voice(&app, &state.data_dir, spec).await?;
    build_tts_status(&state)
}

#[tauri::command]
pub(crate) async fn tts_remove_voice(
    state: State<'_, AppState>,
    tts: State<'_, TtsState>,
    voice_id: String,
) -> Result<TtsStatus, String> {
    let spec = catalog::validate_voice_id(&voice_id)?;
    let _download_guard = tts.download_lock.lock().await;
    let _synth_guard = tts.synth_lock.lock().await;
    tts.stop_worker(Some(&spec.id));
    download::remove_voice_files(&state.data_dir, &spec.id)?;
    let rows = state.db.delete_tts_cache_for_voice(&spec.id)?;
    remove_cache_files(&rows);
    let dir = download::voice_cache_dir(&state.cache_dir, &spec.id);
    if dir.exists() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    build_tts_status(&state)
}

#[tauri::command]
pub(crate) fn tts_clear_cache(state: State<'_, AppState>) -> Result<TtsStatus, String> {
    let rows = state.db.clear_tts_cache()?;
    remove_cache_files(&rows);
    build_tts_status(&state)
}

/// Synthesize one sentence with the chosen Piper voice (or return the cached
/// WAV). Requests are serialized; speed/pitch are playback-only and never
/// part of the cache key.
#[tauri::command]
pub(crate) async fn tts_synthesize(
    app: AppHandle,
    tts: State<'_, TtsState>,
    text: String,
    lang: String,
    voice_id: String,
) -> Result<TtsAudio, String> {
    let spec = catalog::validate_voice_id(&voice_id)?.clone();
    let normalized = cache::normalize_text(&text);
    if normalized.is_empty() {
        return Err("There is no text to read aloud.".to_string());
    }
    let lang = if lang.trim().is_empty() {
        spec.language_tag.clone()
    } else {
        lang.trim().to_string()
    };
    let _guard = tts.synth_lock.lock().await;
    let app_for_task = app.clone();
    tokio::task::spawn_blocking(move || {
        synthesize_blocking(&app_for_task, &spec, &normalized, &lang)
    })
    .await
    .map_err(|e| format!("Speech synthesis task failed: {e}"))?
}

#[tauri::command]
pub(crate) fn get_book_tts_progress(
    state: State<'_, AppState>,
    media_id: i64,
    file_path: String,
) -> Result<Option<BookTtsProgress>, String> {
    state.db.get_book_tts_progress(media_id, &file_path)
}

#[tauri::command]
pub(crate) fn save_book_tts_progress(
    state: State<'_, AppState>,
    input: SaveBookTtsProgressInput,
) -> Result<(), String> {
    state.db.save_book_tts_progress(&input).map(|_| ())
}
