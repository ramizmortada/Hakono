//! TTS cache keys, text normalization and on-disk WAV layout.
//!
//! Normalization must match `normalizeSpeechText` in the frontend sentence
//! model (NFC, trimmed, whitespace runs collapsed to single spaces).

use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use unicode_normalization::UnicodeNormalization;

pub const TTS_ENGINE: &str = "piper";

/// Engine tag embedded in cache keys: `piper:<runtime version>`.
pub fn engine_tag() -> String {
    format!("{}:{}", TTS_ENGINE, super::catalog::catalog().runtime.version)
}

pub fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

/// Unicode NFC, trimmed, all whitespace runs collapsed to one space.
pub fn normalize_text(text: &str) -> String {
    let nfc: String = text.nfc().collect();
    nfc.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Cache key: sha256(normalized + US + lang + US + voice_id + US + engine tag).
pub fn cache_key(normalized: &str, lang: &str, voice_id: &str) -> String {
    let material = format!(
        "{}\u{1f}{}\u{1f}{}\u{1f}{}",
        normalized,
        lang.trim(),
        voice_id.trim(),
        engine_tag()
    );
    sha256_hex(&material)
}

/// Hash of the normalized sentence text stored alongside the cache row.
pub fn text_hash(normalized: &str) -> String {
    sha256_hex(normalized)
}

/// `<cache_dir>/tts-cache/<voice-id>/<key>.wav`
pub fn wav_path(cache_dir: &Path, voice_id: &str, key: &str) -> PathBuf {
    super::download::voice_cache_dir(cache_dir, voice_id).join(format!("{key}.wav"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalization_collapses_whitespace_and_composes_unicode() {
        assert_eq!(normalize_text("  Hello\n world  "), "Hello world");
        assert_eq!(normalize_text("\t a   b\r\n c "), "a b c");
        assert_eq!(normalize_text(""), "");
        assert_eq!(normalize_text("   "), "");
        // NFD "e" + combining acute normalizes to the single NFC character.
        assert_eq!(normalize_text("cafe\u{301}"), "caf\u{e9}");
    }

    #[test]
    fn cache_key_is_deterministic_and_depends_on_voice_lang_and_engine() {
        let a = cache_key("Hello world", "en-US", "en_US-lessac-medium");
        let b = cache_key("Hello world", "en-US", "en_US-lessac-medium");
        assert_eq!(a, b);
        assert_eq!(a.len(), 64);
        assert_ne!(a, cache_key("Hello world", "en-GB", "en_US-lessac-medium"));
        assert_ne!(a, cache_key("Hello world", "en-US", "en_US-amy-medium"));
        assert_ne!(a, cache_key("Hello world!", "en-US", "en_US-lessac-medium"));
        // Whitespace differences vanish after normalization.
        assert_eq!(
            cache_key(&normalize_text("  Hello\n world "), "en-US", "en_US-lessac-medium"),
            a
        );
        assert_eq!(text_hash("Hello world").len(), 64);
    }

    #[test]
    fn wav_path_lives_under_the_tts_cache_for_the_voice() {
        assert_eq!(
            wav_path(Path::new("/data/cache"), "en_US-lessac-medium", "abc123"),
            Path::new("/data/cache/tts-cache/en_US-lessac-medium/abc123.wav")
        );
    }
}
