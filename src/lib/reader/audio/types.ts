// Shared types for the reader audio dock (Phase 1: audiobooks, Phase 2: TTS).

export interface AudioChapterRange {
  title: string;
  startSecs: number;
  endSecs: number;
}

/** One file of an audiobook (single-file book or one part of a multipart book). */
export interface PlaylistPart {
  filePath: string;
  fileName: string;
  /** null when the duration is not known yet (probe pending/failed). */
  durationSecs: number | null;
}

/** A part placed on the continuous global timeline (seconds from the start of part 1). */
export interface PlaylistPartTiming extends PlaylistPart {
  startSecs: number;
  endSecs: number;
}

/** A chapter placed on the global timeline; `partIndex` points into the timeline. */
export interface TimelineChapter extends AudioChapterRange {
  partIndex: number;
}

/** Minimal shape of a `MediaFile` row used by the audio dock. */
export interface BookAudioFileEntry {
  file_path: string;
  file_name: string;
  file_size?: number | null;
  duration_secs?: number | null;
  episode?: number | null;
}

export type ReaderAudioSourceKind = "audiobook" | "tts";

/**
 * Transport contract shared by the audio dock. The audiobook engine implements
 * it in Phase 1; the TTS engine implements it in Phase 2 so both reuse the
 * same dock controls.
 */
export interface ReaderAudioSource {
  kind: ReaderAudioSourceKind;
  /** Stable source id (audio file path for audiobooks, voice id for TTS). */
  id: string;
  label: string;
  duration: number | null;
  position: number;
  playing: boolean;
  rate: number;
  volume: number;
  muted: boolean;
  loading: boolean;
  error: string | null;
  chapters: TimelineChapter[];
  play(): void;
  pause(): void;
  toggle(): void;
  seek(seconds: number): void;
  seekBy(deltaSeconds: number): void;
  skipChapter(direction: -1 | 1): void;
  setRate(rate: number): void;
  setVolume(volume: number): void;
  toggleMute(): void;
}
