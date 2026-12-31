// TTS sentence timeline: sentence start/end accumulation, time -> sentence
// seek mapping, section chapters and resume-anchor resolution.

import type { TimelineChapter } from "../audio/types.ts";
import type { TtsDocument, TtsSentence } from "./document.ts";
import { estimateSentenceDurationMs, hashTextAnchor } from "./sentences.ts";

export interface SentenceTiming {
  sentence: TtsSentence;
  startSecs: number;
  endSecs: number;
}

export interface TtsTimeline {
  timings: SentenceTiming[];
  chapters: TimelineChapter[];
  /** Total timeline duration in seconds (estimated/measured at 1.0x). */
  duration: number;
}

/** Estimated duration of one sentence at 1.0x (52 ms/char, min 300 ms). */
export function estimateSentenceSeconds(text: string): number {
  return estimateSentenceDurationMs(text) / 1000;
}

/**
 * Build the sentence timeline. `knownDurationsMs` maps sentence globalIndex to
 * a measured WAV duration in ms; missing entries use the estimate.
 */
export function buildTtsTimeline(
  doc: TtsDocument,
  knownDurationsMs?: ReadonlyMap<number, number>,
): TtsTimeline {
  const timings: SentenceTiming[] = [];
  const chapters: TimelineChapter[] = [];
  let cursor = 0;
  let currentSection = -1;
  let chapterStart = 0;

  const closeChapter = () => {
    if (currentSection < 0) return;
    const section = doc.sections[currentSection];
    chapters.push({
      title: section?.title || `Section ${currentSection + 1}`,
      startSecs: chapterStart,
      endSecs: cursor,
      partIndex: 0,
    });
  };

  for (const sentence of doc.sentences) {
    if (sentence.sectionIndex !== currentSection) {
      closeChapter();
      currentSection = sentence.sectionIndex;
      chapterStart = cursor;
    }
    const known = knownDurationsMs?.get(sentence.globalIndex);
    const durationSecs =
      known !== undefined && Number.isFinite(known) && known > 0
        ? known / 1000
        : estimateSentenceSeconds(sentence.text);
    const startSecs = cursor;
    const endSecs = cursor + durationSecs;
    timings.push({ sentence, startSecs, endSecs });
    cursor = endSecs;
  }
  closeChapter();

  return { timings, chapters, duration: cursor };
}

/**
 * Timeline index of the sentence containing `seconds`. Boundaries belong to
 * the later sentence; before the start returns 0, after the end returns the
 * last sentence, empty timelines return -1.
 */
export function timelineIndexAtTime(timeline: TtsTimeline, seconds: number): number {
  const count = timeline.timings.length;
  if (count === 0) return -1;
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  if (seconds >= timeline.duration) return count - 1;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (timeline.timings[mid].endSecs > seconds) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export interface SeekTarget {
  /** Global sentence index to play next. */
  globalIndex: number;
  /** Media-time start of that sentence. */
  startSecs: number;
}

/** Map a seek time to the sentence that should play from that point. */
export function seekTargetSentence(timeline: TtsTimeline, seconds: number): SeekTarget | null {
  const index = timelineIndexAtTime(timeline, seconds);
  if (index < 0) return null;
  const timing = timeline.timings[index];
  return { globalIndex: timing.sentence.globalIndex, startSecs: timing.startSecs };
}

export function sentenceStartSecs(timeline: TtsTimeline, globalIndex: number): number {
  const direct = timeline.timings[globalIndex];
  if (direct && direct.sentence.globalIndex === globalIndex) return direct.startSecs;
  const found = timeline.timings.find((t) => t.sentence.globalIndex === globalIndex);
  return found ? found.startSecs : 0;
}

export function sentenceEndSecs(timeline: TtsTimeline, globalIndex: number): number {
  const direct = timeline.timings[globalIndex];
  if (direct && direct.sentence.globalIndex === globalIndex) return direct.endSecs;
  const found = timeline.timings.find((t) => t.sentence.globalIndex === globalIndex);
  return found ? found.endSecs : 0;
}

/** First sentence global index belonging to a section, or -1 when empty. */
export function sectionFirstSentenceIndex(doc: TtsDocument, sectionIndex: number): number {
  const section = doc.sections[sectionIndex];
  if (!section || section.sentences.length === 0) return -1;
  return section.sentences[0].globalIndex;
}

export interface TtsAnchor {
  /** 1-based section number (page or chapter). */
  page: number;
  /** Sentence index within the section (0-based). */
  sentenceIndex: number;
  sentenceTextHash: string;
}

/** Anchor saved on each sentence start / pause for resume. */
export function anchorForSentence(sentence: TtsSentence): TtsAnchor {
  return {
    page: sentence.sectionIndex + 1,
    sentenceIndex: sentence.indexInSection,
    sentenceTextHash: hashTextAnchor(sentence.text),
  };
}

/**
 * Resolve a saved anchor to a sentence global index. A matching hash resumes
 * at that sentence; a mismatched hash, an empty hash or an out-of-range index
 * falls back to the first sentence of the anchored section (or the next
 * non-empty section when that section has no readable text).
 */
export function resolveResumeSentenceIndex(
  doc: TtsDocument,
  anchor: TtsAnchor | null,
): number {
  if (doc.sentences.length === 0) return -1;
  if (!anchor || !Number.isFinite(anchor.page)) return doc.sentences[0].globalIndex;

  const sectionCount = doc.sections.length;
  const requested = Math.max(0, Math.min(sectionCount - 1, Math.floor(anchor.page) - 1));
  let section = doc.sections[requested];
  if (!section || section.sentences.length === 0) {
    let fallback: typeof section | undefined;
    for (let i = requested + 1; i < sectionCount; i += 1) {
      if (doc.sections[i].sentences.length > 0) {
        fallback = doc.sections[i];
        break;
      }
    }
    if (!fallback) {
      for (let i = requested - 1; i >= 0; i -= 1) {
        if (doc.sections[i].sentences.length > 0) {
          fallback = doc.sections[i];
          break;
        }
      }
    }
    if (!fallback) return doc.sentences[0].globalIndex;
    section = fallback;
  }

  const idx = Math.floor(anchor.sentenceIndex);
  if (idx >= 0 && idx < section.sentences.length) {
    const candidate = section.sentences[idx];
    if (anchor.sentenceTextHash && hashTextAnchor(candidate.text) === anchor.sentenceTextHash) {
      return candidate.globalIndex;
    }
  }
  return section.sentences[0].globalIndex;
}
