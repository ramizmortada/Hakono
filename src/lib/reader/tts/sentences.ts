// Shared sentence/word model for read-aloud (pure, no DOM).
// Used by the TTS queue, highlighting, resume anchor and progress.
// Offsets are UTF-16 code-unit indices into the original string.

export interface SentenceSegment {
  text: string;
  /** Start offset in the original text (trimmed, so this is the first visible char). */
  start: number;
  /** End offset in the original text (exclusive, trimmed of trailing whitespace). */
  end: number;
}

export interface WordSpan {
  text: string;
  start: number;
  end: number;
}

type SegmenterLike = {
  segment(input: string): Iterable<{ segment: string; index: number }>;
};
type SegmenterCtor = new (
  locales?: string | string[],
  options?: { granularity: "sentence" },
) => SegmenterLike;

/** Unicode NFC, trimmed, whitespace runs collapsed to single spaces. Must match Rust `normalize_text`. */
export function normalizeSpeechText(text: string): string {
  return (text || "").normalize("NFC").trim().replace(/\s+/g, " ");
}

function pushTrimmed(out: SentenceSegment[], text: string, rawStart: number, rawEnd: number): void {
  let start = rawStart;
  let end = rawEnd;
  while (start < end && /\s/.test(text[start])) start += 1;
  while (end > start && /\s/.test(text[end - 1])) end -= 1;
  if (end <= start) return;
  out.push({ text: text.slice(start, end), start, end });
}

function getSegmenter(lang: string): SegmenterLike | null {
  const ctor = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter;
  if (typeof ctor !== "function") return null;
  try {
    return new ctor(lang || "en", { granularity: "sentence" });
  } catch {
    try {
      return new ctor("en", { granularity: "sentence" });
    } catch {
      return null;
    }
  }
}

function fallbackSegments(text: string): SentenceSegment[] {
  const out: SentenceSegment[] = [];
  const re = /[^.!?\u2026\n]+(?:[.!?\u2026]+["'\u201d\u2019\u00bb)\]]*|$)\s*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    pushTrimmed(out, text, m.index, m.index + m[0].length);
  }
  return out;
}

/**
 * Split text into sentences with offsets into the original text. Uses
 * Intl.Segmenter when available (with a punctuation fallback); whitespace-only
 * segments are dropped and offsets are trimmed to the visible sentence.
 */
export function segmentSentences(text: string, lang = "en"): SentenceSegment[] {
  if (!text || !text.trim()) return [];
  const segmenter = getSegmenter(lang);
  if (!segmenter) return fallbackSegments(text);
  const out: SentenceSegment[] = [];
  for (const part of segmenter.segment(text)) {
    const rawStart = part.index;
    const rawEnd = part.index + part.segment.length;
    if (rawEnd <= rawStart) continue;
    pushTrimmed(out, text, rawStart, Math.min(rawEnd, text.length));
  }
  return out;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * Split a sentence into word tokens with offsets into the sentence. Tokens
 * are non-space runs trimmed of leading/trailing punctuation so highlight
 * ranges land on the word itself.
 */
export function splitWords(sentence: string): WordSpan[] {
  const out: WordSpan[] = [];
  if (!sentence) return out;
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sentence)) !== null) {
    const tokenStart = m.index;
    const tokenEnd = m.index + m[0].length;
    // Walk code points (not code units) so astral characters trim correctly.
    let start = tokenStart;
    let end = tokenEnd;
    while (start < end) {
      const cp = sentence.codePointAt(start) as number;
      const ch = String.fromCodePoint(cp);
      if (WORD_CHAR.test(ch)) break;
      start += ch.length;
    }
    while (end > start) {
      // Find the start of the last code point before `end`.
      let prev = end - 1;
      const unit = sentence.charCodeAt(prev);
      if (unit >= 0xdc00 && unit <= 0xdfff && prev > start) prev -= 1;
      const ch = String.fromCodePoint(sentence.codePointAt(prev) as number);
      if (WORD_CHAR.test(ch)) break;
      end = prev;
    }
    if (end > start) out.push({ text: sentence.slice(start, end), start, end });
  }
  return out;
}

/** Estimated speaking duration at 1.0x: max(300 ms, 52 ms per character). */
export function estimateSentenceDurationMs(text: string): number {
  const chars = (text || "").trim().length;
  return Math.max(300, Math.round(52 * chars));
}

function fnv1a32(input: string): number {
  const bytes = new TextEncoder().encode(input);
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Stable 8-char hex FNV-1a 32-bit hash of the normalized sentence text.
 * Used only to validate the resume anchor (the cache key is computed in Rust).
 */
export function hashTextAnchor(text: string): string {
  return fnv1a32(normalizeSpeechText(text)).toString(16).padStart(8, "0");
}
