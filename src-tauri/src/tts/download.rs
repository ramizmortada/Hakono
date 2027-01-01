//! On-demand component downloads for local TTS: Piper runtime zip and voice
//! models. Files are verified against pinned SHA-256 hashes and installed
//! atomically into the app data directory.

use super::catalog::{self, VoiceSpec};
use super::emit_progress;
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tokio::io::AsyncWriteExt;

pub const PIPER_VERSION_MARKER: &str = ".piper-version";
const MAX_RUNTIME_UNCOMPRESSED_BYTES: u64 = 128 * 1024 * 1024;
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(150);

// ----- paths -----------------------------------------------------------------

pub fn runtime_root(data_dir: &Path) -> PathBuf {
    data_dir.join("components").join("piper")
}

pub fn runtime_dir(data_dir: &Path) -> PathBuf {
    runtime_root(data_dir).join(&catalog::catalog().runtime.version)
}

pub fn runtime_exe(data_dir: &Path) -> PathBuf {
    runtime_dir(data_dir).join("piper.exe")
}

pub fn runtime_espeak_dir(data_dir: &Path) -> PathBuf {
    runtime_dir(data_dir).join("espeak-ng-data")
}

pub fn voices_root(data_dir: &Path) -> PathBuf {
    data_dir.join("tts-voices")
}

pub fn voice_dir(data_dir: &Path, voice_id: &str) -> PathBuf {
    voices_root(data_dir).join(voice_id)
}

pub fn voice_model_path(data_dir: &Path, voice_id: &str) -> PathBuf {
    voice_dir(data_dir, voice_id).join(format!("{voice_id}.onnx"))
}

pub fn voice_config_path(data_dir: &Path, voice_id: &str) -> PathBuf {
    voice_dir(data_dir, voice_id).join(format!("{voice_id}.onnx.json"))
}

pub fn tts_cache_root(cache_dir: &Path) -> PathBuf {
    cache_dir.join("tts-cache")
}

pub fn voice_cache_dir(cache_dir: &Path, voice_id: &str) -> PathBuf {
    tts_cache_root(cache_dir).join(voice_id)
}

// ----- install state ---------------------------------------------------------

fn file_len(path: &Path) -> Option<u64> {
    std::fs::metadata(path).ok().filter(|m| m.is_file()).map(|m| m.len())
}

pub fn runtime_installed(data_dir: &Path) -> bool {
    let spec = &catalog::catalog().runtime;
    let dir = runtime_dir(data_dir);
    let marker_ok = std::fs::read_to_string(dir.join(PIPER_VERSION_MARKER))
        .map(|v| v.trim() == spec.version)
        .unwrap_or(false);
    marker_ok && dir.join("piper.exe").is_file() && dir.join("espeak-ng-data").is_dir()
}

pub fn voice_installed(data_dir: &Path, spec: &VoiceSpec) -> bool {
    file_len(&voice_model_path(data_dir, &spec.id)) == Some(spec.onnx_bytes)
        && file_len(&voice_config_path(data_dir, &spec.id)) == Some(spec.config_bytes)
}

pub fn voice_installed_bytes(data_dir: &Path, spec: &VoiceSpec) -> u64 {
    file_len(&voice_model_path(data_dir, &spec.id)).unwrap_or(0)
        + file_len(&voice_config_path(data_dir, &spec.id)).unwrap_or(0)
}

// ----- archive safety --------------------------------------------------------

/// Reject absolute paths, drive prefixes and parent-directory traversal in
/// archive entry names.
pub fn is_safe_zip_entry(name: &str) -> bool {
    let normalized = name.replace('\\', "/");
    if normalized.is_empty() || normalized.starts_with('/') {
        return false;
    }
    let mut saw_component = false;
    for part in normalized.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." || part.contains(':') {
            return false;
        }
        saw_component = true;
    }
    saw_component
}

/// Extract the Piper runtime zip into `temp_root` and return the directory
/// that directly contains `piper.exe`.
fn extract_zip_safe(zip_path: &Path, temp_root: &Path) -> Result<PathBuf, String> {
    let file = std::fs::File::open(zip_path)
        .map_err(|e| format!("Could not open Piper archive: {e}"))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|e| format!("Invalid Piper archive: {e}"))?;
    let mut total: u64 = 0;
    let mut exe_path: Option<PathBuf> = None;

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().to_string();
        if !is_safe_zip_entry(&name) {
            return Err(format!("Refusing unsafe archive entry: {name}"));
        }
        let Some(enclosed) = entry.enclosed_name() else {
            return Err(format!("Refusing unsafe archive entry: {name}"));
        };
        let rel: PathBuf = enclosed.to_path_buf();
        let out_path = temp_root.join(&rel);
        if entry.is_dir() {
            std::fs::create_dir_all(&out_path).map_err(|e| e.to_string())?;
            continue;
        }
        total = total.saturating_add(entry.size());
        if total > MAX_RUNTIME_UNCOMPRESSED_BYTES {
            return Err("Piper archive expands to more data than expected".to_string());
        }
        if let Some(parent) = out_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let mut out = std::fs::File::create(&out_path).map_err(|e| e.to_string())?;
        std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
        out.flush().map_err(|e| e.to_string())?;
        if rel
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.eq_ignore_ascii_case("piper.exe"))
        {
            exe_path = Some(out_path);
        }
    }

    let exe = exe_path.ok_or_else(|| "Piper archive did not contain piper.exe".to_string())?;
    exe.parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| "Piper archive layout was unexpected".to_string())
}

fn extract_runtime_zip(zip_path: &Path, data_dir: &Path, version: &str) -> Result<(), String> {
    let root = runtime_root(data_dir);
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let temp = root.join(format!(".extract-{}", std::process::id()));
    if temp.exists() {
        let _ = std::fs::remove_dir_all(&temp);
    }
    std::fs::create_dir_all(&temp).map_err(|e| e.to_string())?;

    let extracted = match extract_zip_safe(zip_path, &temp) {
        Ok(p) => p,
        Err(e) => {
            let _ = std::fs::remove_dir_all(&temp);
            return Err(e);
        }
    };
    let target = runtime_dir(data_dir);
    if target.exists() {
        let _ = std::fs::remove_dir_all(&target);
    }
    let moved = if extracted == temp {
        std::fs::rename(&temp, &target)
    } else {
        std::fs::rename(&extracted, &target)
    };
    if let Err(e) = moved {
        let _ = std::fs::remove_dir_all(&temp);
        return Err(format!("Could not install Piper runtime: {e}"));
    }
    let _ = std::fs::remove_dir_all(&temp);
    std::fs::write(target.join(PIPER_VERSION_MARKER), version)
        .map_err(|e| format!("Could not mark Piper runtime as installed: {e}"))?;
    Ok(())
}

// ----- downloads -------------------------------------------------------------

fn download_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .user_agent(format!("{}/1.0", crate::APP_NAME))
        .build()
        .map_err(|e| format!("Could not create download client: {e}"))
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

#[allow(clippy::too_many_arguments)]
async fn download_to_file(
    app: &AppHandle,
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    expected_sha256: &str,
    expected_bytes: u64,
    kind: &str,
    id: &str,
    progress_offset: u64,
    progress_total: u64,
) -> Result<u64, String> {
    let mut resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Download failed for {id}: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "Download failed for {id}: HTTP {}",
            resp.status().as_u16()
        ));
    }
    if let Some(parent) = dest.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("Could not create download folder: {e}"))?;
    }
    let mut file = tokio::fs::File::create(dest)
        .await
        .map_err(|e| format!("Could not create download file: {e}"))?;
    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();
    emit_progress(app, kind, id, "downloading", progress_offset, progress_total, None);

    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Download failed for {id}: {e}"))?
    {
        hasher.update(&chunk);
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("Could not write download: {e}"))?;
        downloaded += chunk.len() as u64;
        if last_emit.elapsed() >= PROGRESS_EMIT_INTERVAL {
            emit_progress(
                app,
                kind,
                id,
                "downloading",
                progress_offset + downloaded,
                progress_total,
                None,
            );
            last_emit = Instant::now();
        }
    }
    file.flush()
        .await
        .map_err(|e| format!("Could not finish download: {e}"))?;
    drop(file);
    emit_progress(
        app,
        kind,
        id,
        "downloading",
        progress_offset + downloaded,
        progress_total,
        None,
    );

    let actual = sha256_hex(&hasher.finalize());
    if !actual.eq_ignore_ascii_case(expected_sha256) {
        let _ = tokio::fs::remove_file(dest).await;
        return Err(format!("Checksum mismatch for {id}; download was discarded"));
    }
    if expected_bytes > 0 && downloaded != expected_bytes {
        let _ = tokio::fs::remove_file(dest).await;
        return Err(format!(
            "Unexpected size for {id}: got {downloaded} bytes, expected {expected_bytes}"
        ));
    }
    Ok(downloaded)
}

/// Download and install the pinned Piper runtime into the app data dir.
/// Emits `tts-component-progress` events. Callers serialize with the TTS
/// download lock.
pub async fn prepare_runtime(app: &AppHandle, data_dir: &Path) -> Result<(), String> {
    let spec = &catalog::catalog().runtime;
    if runtime_installed(data_dir) {
        emit_progress(app, "runtime", &spec.id, "done", spec.zip_bytes, spec.zip_bytes, None);
        return Ok(());
    }
    let root = runtime_root(data_dir);
    tokio::fs::create_dir_all(&root)
        .await
        .map_err(|e| format!("Could not create components folder: {e}"))?;
    let zip_path = root.join(format!("piper-{}.zip", spec.version));
    let result: Result<(), String> = async {
        let client = download_client()?;
        download_to_file(
            app,
            &client,
            &spec.url,
            &zip_path,
            &spec.sha256,
            spec.zip_bytes,
            "runtime",
            &spec.id,
            0,
            spec.zip_bytes,
        )
        .await?;
        emit_progress(app, "runtime", &spec.id, "extracting", spec.zip_bytes, spec.zip_bytes, None);
        let zip_for_task = zip_path.clone();
        let dir_for_task = data_dir.to_path_buf();
        let version = spec.version.clone();
        tokio::task::spawn_blocking(move || extract_runtime_zip(&zip_for_task, &dir_for_task, &version))
            .await
            .map_err(|e| format!("Runtime extraction failed: {e}"))??;
        Ok(())
    }
    .await;
    let _ = tokio::fs::remove_file(&zip_path).await;
    match result {
        Ok(()) => {
            emit_progress(app, "runtime", &spec.id, "done", spec.zip_bytes, spec.zip_bytes, None);
            Ok(())
        }
        Err(e) => {
            emit_progress(app, "runtime", &spec.id, "error", 0, spec.zip_bytes, Some(&e));
            Err(e)
        }
    }
}

/// Download and install one catalog voice (model + config). Emits
/// `tts-component-progress` events. Callers serialize with the TTS download
/// lock.
pub async fn download_voice(
    app: &AppHandle,
    data_dir: &Path,
    spec: &VoiceSpec,
) -> Result<(), String> {
    let total = spec.download_bytes();
    if voice_installed(data_dir, spec) {
        emit_progress(app, "voice", &spec.id, "done", total, total, None);
        return Ok(());
    }
    let root = voices_root(data_dir);
    tokio::fs::create_dir_all(&root)
        .await
        .map_err(|e| format!("Could not create voices folder: {e}"))?;
    let temp = root.join(format!(".tmp-{}-{}", spec.id, std::process::id()));
    if temp.exists() {
        let _ = tokio::fs::remove_dir_all(&temp).await;
    }
    tokio::fs::create_dir_all(&temp)
        .await
        .map_err(|e| format!("Could not create voice folder: {e}"))?;

    let result: Result<(), String> = async {
        let client = download_client()?;
        let model_dest = temp.join(format!("{}.onnx", spec.id));
        let config_dest = temp.join(format!("{}.onnx.json", spec.id));
        download_to_file(
            app,
            &client,
            &spec.onnx_url,
            &model_dest,
            &spec.onnx_sha256,
            spec.onnx_bytes,
            "voice",
            &spec.id,
            0,
            total,
        )
        .await?;
        download_to_file(
            app,
            &client,
            &spec.config_url,
            &config_dest,
            &spec.config_sha256,
            spec.config_bytes,
            "voice",
            &spec.id,
            spec.onnx_bytes,
            total,
        )
        .await?;
        Ok(())
    }
    .await;

    match result {
        Ok(()) => {
            let target = voice_dir(data_dir, &spec.id);
            if target.exists() {
                let _ = tokio::fs::remove_dir_all(&target).await;
            }
            if let Err(e) = tokio::fs::rename(&temp, &target).await {
                let _ = tokio::fs::remove_dir_all(&temp).await;
                let msg = format!("Could not install voice {}: {e}", spec.id);
                emit_progress(app, "voice", &spec.id, "error", 0, total, Some(&msg));
                return Err(msg);
            }
            emit_progress(app, "voice", &spec.id, "done", total, total, None);
            Ok(())
        }
        Err(e) => {
            let _ = tokio::fs::remove_dir_all(&temp).await;
            emit_progress(app, "voice", &spec.id, "error", 0, total, Some(&e));
            Err(e)
        }
    }
}

/// Remove an installed voice's files (cache cleanup is handled with the DB).
pub fn remove_voice_files(data_dir: &Path, voice_id: &str) -> Result<(), String> {
    let dir = voice_dir(data_dir, voice_id);
    if dir.exists() {
        std::fs::remove_dir_all(&dir)
            .map_err(|e| format!("Could not remove voice {voice_id}: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zip_entry_guard_rejects_traversal_and_absolute_paths() {
        assert!(is_safe_zip_entry("piper/piper.exe"));
        assert!(is_safe_zip_entry("piper/espeak-ng-data/en_dict"));
        assert!(is_safe_zip_entry("piper\\piper.exe"));
        assert!(is_safe_zip_entry("piper/"));
        assert!(!is_safe_zip_entry("../evil.txt"));
        assert!(!is_safe_zip_entry("piper/../../evil.txt"));
        assert!(!is_safe_zip_entry("/etc/passwd"));
        assert!(!is_safe_zip_entry("C:/Windows/system32/evil.dll"));
        assert!(!is_safe_zip_entry("C:\\Windows\\evil.dll"));
        assert!(!is_safe_zip_entry(""));
        assert!(!is_safe_zip_entry("."));
        assert!(!is_safe_zip_entry("./"));
    }

    #[test]
    fn paths_live_under_app_data_and_cache_dirs() {
        let data = Path::new("/appdata");
        let cache = Path::new("/appdata/cache");
        assert_eq!(
            runtime_dir(data),
            Path::new("/appdata/components/piper/2023.11.14-2")
        );
        assert_eq!(
            voice_model_path(data, "en_US-lessac-medium"),
            Path::new("/appdata/tts-voices/en_US-lessac-medium/en_US-lessac-medium.onnx")
        );
        assert_eq!(
            voice_config_path(data, "en_US-lessac-medium"),
            Path::new("/appdata/tts-voices/en_US-lessac-medium/en_US-lessac-medium.onnx.json")
        );
        assert_eq!(
            voice_cache_dir(cache, "en_US-lessac-medium"),
            Path::new("/appdata/cache/tts-cache/en_US-lessac-medium")
        );
    }
}
