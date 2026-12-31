// Pure continuous-timeline logic for multipart audiobooks.

import type {
  AudioChapterRange,
  PlaylistPart,
  PlaylistPartTiming,
  TimelineChapter,
} from "./types.ts";

function knownDuration(durationSecs: number | null | undefined): number | null {
  return durationSecs != null && Number.isFinite(durationSecs) && durationSecs > 0
    ? durationSecs
    : null;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** Place every part on one timeline using cumulative known durations. */
export function buildTimeline(parts: readonly PlaylistPart[]): PlaylistPartTiming[] {
  let cursor = 0;
  return parts.map((part) => {
    const duration = knownDuration(part.durationSecs);
    const startSecs = cursor;
    cursor += duration ?? 0;
    return { ...part, durationSecs: duration, startSecs, endSecs: cursor };
  });
}

export function timelineTotal(timeline: readonly PlaylistPartTiming[]): number {
  return timeline.length === 0 ? 0 : timeline[timeline.length - 1].endSecs;
}

/** True when every part has a positive known duration (seek bar can be continuous). */
export function timelineIsComplete(timeline: readonly PlaylistPartTiming[]): boolean {
  return timeline.length > 0 && timeline.every((part) => part.durationSecs != null);
}

export interface TimelineLocation {
  /** Index into the timeline, or -1 when the timeline is empty. */
  index: number;
  localSecs: number;
}

/**
 * Map a global timeline position to (part index, seconds inside that part).
 * Positions beyond the total clamp to the end of the last timed part; zero
 * duration parts are skipped because no position can land inside them.
 */
export function locateGlobalTime(
  timeline: readonly PlaylistPartTiming[],
  globalSecs: number,
): TimelineLocation {
  if (timeline.length === 0) return { index: -1, localSecs: 0 };
  const total = timelineTotal(timeline);
  const t = Number.isFinite(globalSecs) ? clamp(globalSecs, 0, total) : 0;

  for (let i = 0; i < timeline.length; i++) {
    const part = timeline[i];
    if (part.endSecs > part.startSecs && t < part.endSecs) {
      return { index: i, localSecs: t - part.startSecs };
    }
  }
  for (let i = timeline.length - 1; i >= 0; i--) {
    if (timeline[i].endSecs > timeline[i].startSecs) {
      return { index: i, localSecs: timeline[i].durationSecs ?? 0 };
    }
  }
  return { index: timeline.length - 1, localSecs: 0 };
}

/** Map (part index, seconds inside the part) back to a global position. */
export function toGlobalTime(
  timeline: readonly PlaylistPartTiming[],
  index: number,
  localSecs: number,
): number {
  const part = timeline[index];
  if (!part) return 0;
  const local = Number.isFinite(localSecs) ? Math.max(0, localSecs) : 0;
  const bounded = part.durationSecs != null ? Math.min(local, part.durationSecs) : local;
  return part.startSecs + bounded;
}

/** Global start position of part `index` (for jumping between parts). */
export function partStartGlobalSecs(
  timeline: readonly PlaylistPartTiming[],
  index: number,
): number {
  return timeline[index]?.startSecs ?? 0;
}

/**
 * Place probe chapters onto the global timeline. A part with chapters uses
 * them (clamped to the part and kept ordered); a part without chapters gets a
 * single entry titled with its file name covering the part.
 */
export function buildTimelineChapters(
  timeline: readonly PlaylistPartTiming[],
  chaptersByPart: readonly (readonly AudioChapterRange[] | null | undefined)[],
): TimelineChapter[] {
  const out: TimelineChapter[] = [];
  timeline.forEach((part, partIndex) => {
    const partDuration = part.endSecs - part.startSecs;
    const own = chaptersByPart[partIndex];
    const usable = (own ?? [])
      .filter((ch) => Number.isFinite(ch.startSecs))
      .slice()
      .sort((a, b) => a.startSecs - b.startSecs);

    if (usable.length === 0) {
      out.push({
        title: part.fileName || `Part ${partIndex + 1}`,
        startSecs: part.startSecs,
        endSecs: part.endSecs,
        partIndex,
      });
      return;
    }

    usable.forEach((ch, ownIndex) => {
      const rawStart = Math.max(0, ch.startSecs);
      const rawEnd = Number.isFinite(ch.endSecs) ? ch.endSecs : rawStart;
      const startLocal = partDuration > 0 ? clamp(rawStart, 0, partDuration) : rawStart;
      const endLocal = partDuration > 0
        ? clamp(Math.max(rawEnd, rawStart), startLocal, partDuration)
        : Math.max(rawEnd, rawStart);
      const next = usable[ownIndex + 1];
      let endSecs = part.startSecs + endLocal;
      if (endSecs <= part.startSecs + startLocal) {
        if (next && Number.isFinite(next.startSecs)) {
          const nextLocal = partDuration > 0 ? clamp(next.startSecs, 0, partDuration) : Math.max(0, next.startSecs);
          endSecs = part.startSecs + Math.max(startLocal, nextLocal);
        } else {
          endSecs = part.startSecs + (partDuration > 0 ? partDuration : startLocal);
        }
      }
      out.push({
        title: ch.title.trim() || `Chapter ${ownIndex + 1}`,
        startSecs: part.startSecs + startLocal,
        endSecs,
        partIndex,
      });
    });
  });
  return out;
}
