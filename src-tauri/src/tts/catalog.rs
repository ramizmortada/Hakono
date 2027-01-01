//! Curated TTS voice catalog and pinned runtime spec (bundled JSON).

use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct VoiceCatalogFile {
    pub runtime: RuntimeSpec,
    pub voices: Vec<VoiceSpec>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeSpec {
    pub id: String,
    pub version: String,
    pub url: String,
    pub sha256: String,
    pub zip_bytes: u64,
    pub installed_bytes: u64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSpec {
    pub id: String,
    pub name: String,
    pub language_tag: String,
    pub language_name: String,
    pub accent: String,
    pub gender: String,
    pub quality: String,
    pub sample_rate: u32,
    pub onnx_url: String,
    pub onnx_sha256: String,
    pub onnx_bytes: u64,
    pub config_url: String,
    pub config_sha256: String,
    pub config_bytes: u64,
}

impl VoiceSpec {
    /// Total bytes the voice download reports as its progress total.
    pub fn download_bytes(&self) -> u64 {
        self.onnx_bytes + self.config_bytes
    }
}

static CATALOG: LazyLock<VoiceCatalogFile> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../resources/tts-voices.json"))
        .expect("bundled tts-voices.json must be valid")
});

pub fn catalog() -> &'static VoiceCatalogFile {
    &CATALOG
}

/// Look up a voice by exact id (the allow-list for all voice commands).
pub fn find_voice(id: &str) -> Option<&'static VoiceSpec> {
    let id = id.trim();
    catalog().voices.iter().find(|v| v.id == id)
}

pub fn validate_voice_id(id: &str) -> Result<&'static VoiceSpec, String> {
    let id = id.trim();
    if id.is_empty() {
        return Err("A voice id is required".to_string());
    }
    find_voice(id).ok_or_else(|| format!("Unknown TTS voice: {id}"))
}

/// Lowercase hex SHA-256 (64 chars).
#[cfg(test)]
pub fn is_valid_sha256_hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_catalog_has_valid_pinned_entries() {
        let c = catalog();
        assert!(is_valid_sha256_hex(&c.runtime.sha256));
        assert!(c.runtime.url.starts_with("https://"));
        assert!(c.runtime.zip_bytes > 0);
        assert!(c.runtime.installed_bytes >= c.runtime.zip_bytes);

        let mut ids = Vec::new();
        for v in &c.voices {
            assert!(!v.id.is_empty());
            assert!(!ids.contains(&v.id), "duplicate voice id {}", v.id);
            ids.push(v.id.clone());
            assert!(is_valid_sha256_hex(&v.onnx_sha256), "bad onnx hash {}", v.id);
            assert!(
                is_valid_sha256_hex(&v.config_sha256),
                "bad config hash {}",
                v.id
            );
            assert!(v.onnx_url.starts_with("https://"));
            assert!(v.config_url.starts_with("https://"));
            assert!(v.onnx_bytes > 0 && v.config_bytes > 0);
            assert!(v.sample_rate > 0);
            assert!(v.id.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_'));
        }
        assert!(c.voices.iter().any(|v| v.id == "en_US-lessac-medium"));
    }

    #[test]
    fn validate_voice_id_uses_the_catalog_allow_list() {
        assert_eq!(
            validate_voice_id(" en_US-lessac-medium ").unwrap().id,
            "en_US-lessac-medium"
        );
        assert!(validate_voice_id("").is_err());
        assert!(validate_voice_id("../en_US-lessac-medium").is_err());
        assert!(validate_voice_id("en_US-lessac-medium/../../x").is_err());
        assert!(validate_voice_id("not-a-voice").is_err());
    }
}
