// Pure chapter navigation helpers over a sorted chapter list.

import type { AudioChapterRange } from "./types.ts";

/**
 * Index of the chapter containing `timeSecs`: the last chapter whose start is
 * at or before the time. Returns -1 when the time is before the first chapter
 * or the list is empty.
 */
export function findChapterIndexAtTime(
  chapters: readonly AudioChapterRange[],
  timeSecs: number,
): number {
  if (chapters.length === 0 || !Number.isFinite(timeSecs)) return -1;
  let index = -1;
  for (let i = 0; i < chapters.length; i++) {
    if (timeSecs >= chapters[i].startSecs) index = i;
    else break;
  }
  return index;
}

export function currentChapter(
  chapters: readonly AudioChapterRange[],
  timeSecs: number,
): AudioChapterRange | null {
  const index = findChapterIndexAtTime(chapters, timeSecs);
  return index >= 0 ? chapters[index] : null;
}

/** Start of the first chapter after `timeSecs`, or null when already in the last one. */
export function nextChapterStartSecs(
  chapters: readonly AudioChapterRange[],
  timeSecs: number,
): number | null {
  if (!Number.isFinite(timeSecs)) return null;
  for (const chapter of chapters) {
    if (chapter.startSecs > timeSecs + 0.25) return chapter.startSecs;
  }
  return null;
}

/**
 * Previous-chapter target: restart the current chapter when more than
 * `restartThresholdSecs` into it, otherwise go to the previous chapter (or
 * back to the start of the first).
 */
export function previousChapterStartSecs(
  chapters: readonly AudioChapterRange[],
  timeSecs: number,
  restartThresholdSecs = 3,
): number {
  const index = findChapterIndexAtTime(chapters, timeSecs);
  if (index < 0) return 0;
  const chapter = chapters[index];
  if (timeSecs - chapter.startSecs > restartThresholdSecs) return chapter.startSecs;
  return index > 0 ? chapters[index - 1].startSecs : chapter.startSecs;
}
