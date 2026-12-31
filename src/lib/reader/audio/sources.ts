// Pure classification and ordering of a book's attached files.

import type { BookAudioFileEntry } from "./types.ts";

/** Mirrors `AUDIOBOOK_EXTS` in `src-tauri/src/parser.rs`. */
export const AUDIOBOOK_EXTS = ["m4b", "mp3", "m4a", "opus", "flac"] as const;
/** Mirrors `EBOOK_EXTS` in `src-tauri/src/parser.rs`. */
export const EBOOK_EXTS = ["pdf", "epub", "cbz", "cbr", "mobi", "azw3", "docx", "txt"] as const;

export function fileExtension(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function isAudiobookPath(path: string): boolean {
  return (AUDIOBOOK_EXTS as readonly string[]).includes(fileExtension(path));
}

export function isEbookPath(path: string): boolean {
  return (EBOOK_EXTS as readonly string[]).includes(fileExtension(path));
}

const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * Natural file-name order so "Part 2" sorts before "Part 10" and Arabic
 * filenames keep a stable, human order. Path is the deterministic tiebreaker.
 */
export function compareAudioFileNames(
  a: { file_name: string; file_path: string },
  b: { file_name: string; file_path: string },
): number {
  const byName = nameCollator.compare(a.file_name, b.file_name);
  if (byName !== 0) return byName;
  return a.file_path < b.file_path ? -1 : a.file_path > b.file_path ? 1 : 0;
}

export function sortAudioFiles<T extends { file_name: string; file_path: string }>(
  files: readonly T[],
): T[] {
  return [...files].sort(compareAudioFileNames);
}

export interface SplitBookFilesResult<T> {
  audioFiles: T[];
  documentFiles: T[];
}

/** Split a book's `media_files` rows into ordered audio parts and ebook documents. */
export function splitBookFiles<T extends { file_path: string; file_name: string }>(
  files: readonly T[],
): SplitBookFilesResult<T> {
  const audioFiles: T[] = [];
  const documentFiles: T[] = [];
  for (const file of files) {
    if (isAudiobookPath(file.file_path)) audioFiles.push(file);
    else if (isEbookPath(file.file_path)) documentFiles.push(file);
  }
  return { audioFiles: sortAudioFiles(audioFiles), documentFiles };
}

/** Convert `probe_book_audio_file` chapters (milliseconds) to second ranges. */
export function chaptersFromProbe(
  chapters: readonly { title: string; start_ms: number; end_ms: number }[] | null | undefined,
): { title: string; startSecs: number; endSecs: number }[] {
  if (!chapters || chapters.length === 0) return [];
  const out = chapters
    .filter((ch) => Number.isFinite(ch.start_ms) && ch.start_ms >= 0)
    .map((ch, index) => ({
      title: ch.title.trim() || `Chapter ${index + 1}`,
      startSecs: ch.start_ms / 1000,
      endSecs: Number.isFinite(ch.end_ms) ? Math.max(ch.start_ms, ch.end_ms) / 1000 : ch.start_ms / 1000,
    }));
  return out.sort((a, b) => a.startSecs - b.startSecs);
}

export type { BookAudioFileEntry };
