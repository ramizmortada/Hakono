//! WAV duration parsing and word-timing estimation for local TTS.
//!
//! Piper does not emit word timestamps, so word timings are estimated from
//! the measured WAV duration and the relative character length of each word.

use crate::models::TtsWordTiming;

/// Parse a RIFF/WAVE buffer and return its duration in milliseconds.
/// Validates that the declared data chunk is fully present so a partially
/// written file is rejected.
pub fn wav_duration_ms(bytes: &[u8]) -> Result<i64, String> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("Audio output is not a RIFF/WAVE file".to_string());
    }
    let mut pos: usize = 12;
    let mut byte_rate: Option<u64> = None;
    let mut data_len: Option<usize> = None;
    while pos + 8 <= bytes.len() {
        let id = &bytes[pos..pos + 4];
        let declared = u32::from_le_bytes([
            bytes[pos + 4],
            bytes[pos + 5],
            bytes[pos + 6],
            bytes[pos + 7],
        ]) as usize;
        let body = pos + 8;
        let is_streaming_len = declared == 0 || declared == usize::MAX || declared == u32::MAX as usize;
        let effective = if is_streaming_len && id == b"data" {
            bytes.len().saturating_sub(body)
        } else {
            declared
        };
        if body.checked_add(effective).is_none_or(|end| end > bytes.len()) {
            return Err("Audio output is truncated".to_string());
        }
        match id {
            b"fmt " => {
                if effective < 16 {
                    return Err("WAV format chunk is too short".to_string());
                }
                let sample_rate = u32::from_le_bytes([
                    bytes[body + 4],
                    bytes[body + 5],
                    bytes[body + 6],
                    bytes[body + 7],
                ]) as u64;
                let block_align = u16::from_le_bytes([bytes[body + 12], bytes[body + 13]]) as u64;
                let stream_rate = u32::from_le_bytes([
                    bytes[body + 8],
                    bytes[body + 9],
                    bytes[body + 10],
                    bytes[body + 11],
                ]) as u64;
                let rate = if stream_rate > 0 {
                    stream_rate
                } else {
                    sample_rate.saturating_mul(block_align)
                };
                if rate == 0 {
                    return Err("WAV has no usable byte rate".to_string());
                }
                byte_rate = Some(rate);
            }
            b"data" => {
                data_len = Some(effective);
            }
            _ => {}
        }
        let advance = body
            .checked_add(effective)
            .and_then(|end| end.checked_add(effective & 1))
            .ok_or_else(|| "WAV chunk size overflow".to_string())?;
        if advance <= pos {
            break;
        }
        pos = advance;
    }
    let rate = byte_rate.ok_or_else(|| "WAV has no format chunk".to_string())?;
    let data = data_len.ok_or_else(|| "WAV has no data chunk".to_string())?;
    if data == 0 {
        return Ok(0);
    }
    let ms = ((data as u128) * 1000 + (rate as u128) / 2) / (rate as u128);
    Ok(ms.max(1) as i64)
}

/// Split text into display words (whitespace-separated tokens with leading and
/// trailing punctuation stripped). Tokens that are only punctuation vanish.
fn timing_words(text: &str) -> Vec<&str> {
    text.split_whitespace()
        .map(|token| token.trim_matches(|c: char| !c.is_alphanumeric()))
        .filter(|token| !token.is_empty())
        .collect()
}

/// Estimate contiguous word timings covering `[0, duration_ms]` from word
/// character lengths. Never returns timings outside the duration.
pub fn estimate_word_timings(text: &str, duration_ms: i64) -> Vec<TtsWordTiming> {
    let duration = duration_ms.max(0);
    let words = timing_words(text);
    if words.is_empty() {
        return Vec::new();
    }
    let weights: Vec<u64> = words
        .iter()
        .map(|w| (w.chars().filter(|c| c.is_alphanumeric()).count() as u64).max(1))
        .collect();
    let total: u64 = weights.iter().sum();
    let mut timings = Vec::with_capacity(words.len());
    let mut start: i64 = 0;
    let mut cumulative: u64 = 0;
    for (i, word) in words.iter().enumerate() {
        cumulative += weights[i];
        let end = if i + 1 == words.len() {
            duration
        } else {
            ((cumulative as f64 / total as f64) * duration as f64).round() as i64
        };
        let end = end.clamp(start, duration);
        timings.push(TtsWordTiming {
            text: (*word).to_string(),
            start_ms: start,
            end_ms: end,
        });
        start = end;
    }
    timings
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synth_wav(sample_rate: u32, channels: u16, bits: u16, frames: u32) -> Vec<u8> {
        let block_align = channels * (bits / 8);
        let byte_rate = sample_rate * block_align as u32;
        let data_len = frames * block_align as u32;
        let mut out = Vec::new();
        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&(36 + data_len).to_le_bytes());
        out.extend_from_slice(b"WAVE");
        out.extend_from_slice(b"fmt ");
        out.extend_from_slice(&16u32.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes()); // PCM
        out.extend_from_slice(&channels.to_le_bytes());
        out.extend_from_slice(&sample_rate.to_le_bytes());
        out.extend_from_slice(&byte_rate.to_le_bytes());
        out.extend_from_slice(&block_align.to_le_bytes());
        out.extend_from_slice(&bits.to_le_bytes());
        out.extend_from_slice(b"data");
        out.extend_from_slice(&data_len.to_le_bytes());
        out.resize(out.len() + data_len as usize, 0);
        out
    }

    #[test]
    fn wav_duration_reads_mono_and_stereo_headers() {
        // 22050 Hz mono 16-bit: 22050 frames = 1 second.
        let mono = synth_wav(22050, 1, 16, 22050);
        assert_eq!(wav_duration_ms(&mono).unwrap(), 1000);
        // 44100 Hz stereo 16-bit: 11025 frames = 0.25 seconds.
        let stereo = synth_wav(44100, 2, 16, 11025);
        assert_eq!(wav_duration_ms(&stereo).unwrap(), 250);
    }

    #[test]
    fn wav_duration_handles_odd_chunk_padding() {
        // Insert an odd-sized unknown chunk (3 bytes + 1 pad) before "data".
        let base = synth_wav(22050, 1, 16, 11025);
        let mut out = Vec::new();
        out.extend_from_slice(&base[0..4]);
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&base[8..36]);
        out.extend_from_slice(b"LIST");
        out.extend_from_slice(&3u32.to_le_bytes());
        out.extend_from_slice(b"abc");
        out.push(0);
        out.extend_from_slice(b"data");
        let payload = 22050u32 * 2;
        out.extend_from_slice(&payload.to_le_bytes());
        out.resize(out.len() + payload as usize, 0);
        let riff_len = (out.len() - 8) as u32;
        out[4..8].copy_from_slice(&riff_len.to_le_bytes());
        assert_eq!(wav_duration_ms(&out).unwrap(), 1000);
    }

    #[test]
    fn wav_duration_rejects_non_riff_and_truncated_data() {
        assert!(wav_duration_ms(b"not a wav file at all").is_err());
        assert!(wav_duration_ms(b"RIFF").is_err());
        let mut wav = synth_wav(22050, 1, 16, 22050);
        wav.truncate(wav.len() - 100);
        assert!(wav_duration_ms(&wav).is_err());
    }

    #[test]
    fn word_timings_are_ordered_contiguous_and_cover_the_duration() {
        let timings = estimate_word_timings("Hello, brave new world!", 1200);
        assert_eq!(
            timings.iter().map(|t| t.text.as_str()).collect::<Vec<_>>(),
            vec!["Hello", "brave", "new", "world"]
        );
        assert_eq!(timings.first().unwrap().start_ms, 0);
        assert_eq!(timings.last().unwrap().end_ms, 1200);
        for pair in timings.windows(2) {
            assert_eq!(pair[0].end_ms, pair[1].start_ms);
            assert!(pair[0].start_ms <= pair[0].end_ms);
        }
        assert!(timings.windows(2).all(|p| p[1].start_ms >= p[0].start_ms));
    }

    #[test]
    fn word_timings_handle_single_word_punctuation_and_zero_duration() {
        let one = estimate_word_timings("Alone", 800);
        assert_eq!(one.len(), 1);
        assert_eq!(one[0].start_ms, 0);
        assert_eq!(one[0].end_ms, 800);
        assert!(estimate_word_timings(" -- ... ", 800).is_empty());
        assert!(estimate_word_timings("", 800).is_empty());
        let zero = estimate_word_timings("two words", 0);
        assert_eq!(zero.len(), 2);
        assert!(zero.iter().all(|t| t.start_ms == 0 && t.end_ms == 0));
        let negative = estimate_word_timings("two words", -50);
        assert!(negative.iter().all(|t| t.start_ms == 0 && t.end_ms == 0));
    }
}
