/**
 * Skip Intro / Recap / Credits (B2) — pure logic so it can be checked in Node.
 *
 * Segment sources, in priority order:
 * 1. MKV chapters (classified by title)
 * 2. IntroDB (Rust command get_skip_segments)
 * 3. AniSkip (same command, season-1 TV fallback)
 *
 * Per-playable state lives in the caller: once a segment is skipped or
 * dismissed it is added to `skippedIds` / `dismissedKinds` and never offered
 * again for that playable in the session. Segments whose end is behind the
 * resume position are pre-marked skipped so returning viewers never see a
 * flash of the card.
 */
import type { Chapter } from "./chapters.ts";

export type SkipSegmentKind = "intro" | "recap" | "credits";
export type SkipSegmentSource = "chapters" | "introdb" | "aniskip";

export interface SkipSegment {
  kind: SkipSegmentKind;
  startMs: number;
  endMs: number;
  source: SkipSegmentSource;
}

/** Auto-skip switches from settings (all off by default). */
export interface SkipAutoSettings {
  autoSkipIntro: boolean;
  autoSkipRecap: boolean;
  autoSkipCredits: boolean;
}

export const SKIP_AUTO_DEFAULTS: SkipAutoSettings = {
  autoSkipIntro: false,
  autoSkipRecap: false,
  autoSkipCredits: false,
};

/** A segment longer than this fraction of the file is treated as a cut mismatch. */
const MAX_SEGMENT_FRACTION = 0.35;
/** Intro / recap chapters are only accepted near the start of the file. */
const START_LIMIT_FRACTION = 0.25;
/** Credits chapters are only accepted in the final part of the file. */
const CREDITS_START_FRACTION = 0.7;
/** Credits chapters must end within this distance of EOF. */
const CREDITS_EOF_TOLERANCE_MS = 120_000;
/** Source timestamps may overshoot EOF by rounding; ends are clamped. */
const END_TOLERANCE_MS = 2_000;

export const SKIP_LABELS: Record<SkipSegmentKind, string> = {
  intro: "Skip Intro",
  recap: "Skip Recap",
  credits: "Skip Credits",
};

export function skipLabel(kind: SkipSegmentKind): string {
  return SKIP_LABELS[kind];
}

/** Short OSD confirmation shown after a segment is skipped (manual or auto). */
export function skipDoneMessage(kind: SkipSegmentKind): string {
  if (kind === "intro") return "Intro skipped";
  if (kind === "recap") return "Recap skipped";
  return "Credits skipped";
}

export function skipSegmentId(segment: SkipSegment): string {
  return `${segment.kind}:${Math.round(segment.startMs)}-${Math.round(segment.endMs)}`;
}

function isKind(value: unknown): value is SkipSegmentKind {
  return value === "intro" || value === "recap" || value === "credits";
}

function isSource(value: unknown): value is SkipSegmentSource {
  return value === "chapters" || value === "introdb" || value === "aniskip";
}

/** Coerces the command response into well-formed segments, dropping junk. */
export function normalizeSkipSegments(raw: unknown): SkipSegment[] {
  if (!Array.isArray(raw)) return [];
  const out: SkipSegment[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    if (!isKind(record.kind)) continue;
    const startMs = Number(record.startMs);
    const endMs = Number(record.endMs);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
    out.push({
      kind: record.kind,
      startMs,
      endMs,
      source: isSource(record.source) ? record.source : "introdb",
    });
  }
  return out;
}

/**
 * Drops reversed / out-of-range / implausibly long segments and clamps ends
 * that overshoot EOF by rounding. Mirrors `skip::validate_segments` in Rust.
 */
export function validateSkipSegments(segments: SkipSegment[], durationMs: number): SkipSegment[] {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return [];
  const out: SkipSegment[] = [];
  for (const segment of segments) {
    if (!isKind(segment.kind)) continue;
    if (!Number.isFinite(segment.startMs) || !Number.isFinite(segment.endMs)) continue;
    if (segment.startMs < 0 || segment.endMs <= segment.startMs) continue;
    // A "credits" segment near the start of the file is opening credits.
    let kind: SkipSegmentKind = segment.kind;
    if (kind === "credits" && segment.startMs < durationMs * START_LIMIT_FRACTION) {
      kind = "intro";
    }
    if (segment.endMs > durationMs + END_TOLERANCE_MS) {
      // Movie outro timings often end past EOF (different cut). Accept them
      // when the segment starts before the end; the end is clamped below.
      if (kind !== "credits" || segment.startMs >= durationMs) continue;
    }
    const clampedEnd = Math.min(segment.endMs, durationMs);
    if (clampedEnd <= segment.startMs) continue;
    const length = clampedEnd - segment.startMs;
    if (length > MAX_SEGMENT_FRACTION * durationMs) continue;
    out.push({
      ...segment,
      kind,
      startMs: Math.round(segment.startMs),
      endMs: Math.round(clampedEnd),
    });
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

/** Keeps the first segment of each kind; input order is source priority. */
export function dedupeSkipKinds(segments: SkipSegment[]): SkipSegment[] {
  const seen = new Set<SkipSegmentKind>();
  const out: SkipSegment[] = [];
  for (const segment of segments) {
    if (seen.has(segment.kind)) continue;
    seen.add(segment.kind);
    out.push(segment);
  }
  return out;
}

const RECAP_TITLE_RE = /\b(recap|previously on)\b/i;
const INTRO_TITLE_RE = /\b(intro|opening)\b|\bop(?:\d+)?\b/i;
const CREDITS_TITLE_RE = /\b(credits|ending|outro)\b|\bed(?:\d+)?\b/i;

/** Classifies an MKV chapter title into a skip kind (or null for regular chapters). */
export function classifyChapterTitle(title: string): SkipSegmentKind | null {
  const text = (title || "").trim();
  if (!text) return null;
  if (RECAP_TITLE_RE.test(text)) return "recap";
  if (INTRO_TITLE_RE.test(text)) return "intro";
  if (CREDITS_TITLE_RE.test(text)) return "credits";
  return null;
}

/**
 * Builds chapter-backed segments: each recognised chapter runs until the next
 * chapter starts (or EOF). Intro/recap must start before 25% of the file;
 * credits must start past 70% and end within 2 minutes of EOF.
 */
export function segmentsFromChapters(chapters: Chapter[], durationMs: number): SkipSegment[] {
  if (!Number.isFinite(durationMs) || durationMs <= 0 || chapters.length === 0) return [];
  const sorted = chapters
    .filter((chapter) => Number.isFinite(chapter.timeMs) && chapter.timeMs >= 0)
    .slice()
    .sort((a, b) => a.timeMs - b.timeMs);
  const candidates: SkipSegment[] = [];
  sorted.forEach((chapter, index) => {
    const startMs = chapter.timeMs;
    let kind = classifyChapterTitle(chapter.title);
    if (!kind) return;
    // A "Credits" chapter near the start of a film is opening credits, not
    // end credits: treat it as an intro segment.
    if (kind === "credits" && startMs < durationMs * START_LIMIT_FRACTION) {
      kind = "intro";
    }
    const nextStart = sorted.slice(index + 1).find((c) => c.timeMs > startMs)?.timeMs;
    const endMs = Math.min(durationMs, nextStart ?? durationMs);
    if (endMs <= startMs) return;
    if (kind === "credits") {
      if (startMs < durationMs * CREDITS_START_FRACTION) return;
      if (durationMs - endMs > CREDITS_EOF_TOLERANCE_MS) return;
    } else if (startMs >= durationMs * START_LIMIT_FRACTION) {
      return;
    }
    candidates.push({ kind, startMs, endMs, source: "chapters" });
  });
  return validateSkipSegments(dedupeSkipKinds(candidates), durationMs);
}

/**
 * Merges segment sources by priority: chapters first, then IntroDB, then
 * AniSkip. The first source that supplies a kind wins for that kind. Result is
 * sorted by start time.
 */
export function mergeSkipSegments(layers: {
  chapters?: SkipSegment[];
  introdb?: SkipSegment[];
  aniskip?: SkipSegment[];
}): SkipSegment[] {
  const ordered = [layers.chapters ?? [], layers.introdb ?? [], layers.aniskip ?? []];
  const out: SkipSegment[] = [];
  for (const layer of ordered) out.push(...dedupeSkipKinds(layer));
  return dedupeSkipKinds(out).sort((a, b) => a.startMs - b.startMs);
}

/** Segments already past at the resume position are marked skipped silently. */
export function initialSkippedIds(segments: SkipSegment[], resumeMs: number): Set<string> {
  const skipped = new Set<string>();
  if (!Number.isFinite(resumeMs) || resumeMs <= 0) return skipped;
  for (const segment of segments) {
    if (resumeMs >= segment.endMs) skipped.add(skipSegmentId(segment));
  }
  return skipped;
}

export interface PickActiveSegmentOptions {
  /** Ids of segments already skipped or dismissed (see `skipSegmentId`). */
  skippedIds: ReadonlySet<string>;
  /** Kinds the user dismissed for this playable (shown again never). */
  dismissedKinds?: ReadonlySet<string>;
  /** Optional lead-in so the card can appear slightly before the segment starts. */
  windowMs?: number;
}

/**
 * Returns the segment containing `positionMs` (within `windowMs` before its
 * start), skipping already skipped / dismissed ones. The card never shows once
 * playback is past the segment end.
 */
export function pickActiveSegment(
  segments: SkipSegment[],
  positionMs: number,
  opts: PickActiveSegmentOptions,
): SkipSegment | null {
  if (!Number.isFinite(positionMs)) return null;
  const windowMs = Math.max(0, opts.windowMs ?? 0);
  const dismissed = opts.dismissedKinds;
  let active: SkipSegment | null = null;
  for (const segment of segments) {
    if (opts.skippedIds.has(skipSegmentId(segment))) continue;
    if (dismissed?.has(segment.kind)) continue;
    if (positionMs < segment.startMs - windowMs || positionMs >= segment.endMs) continue;
    // Prefer the segment that starts latest when several overlap.
    if (!active || segment.startMs > active.startMs) active = segment;
  }
  return active;
}

/** True when auto-skip is enabled for this segment kind. */
export function shouldAutoSkip(segment: SkipSegment, settings: SkipAutoSettings): boolean {
  if (segment.kind === "intro") return settings.autoSkipIntro;
  if (segment.kind === "recap") return settings.autoSkipRecap;
  return settings.autoSkipCredits;
}

/**
 * Seek target when skipping. Credits land one second before EOF so mpv
 * completes the file normally and the existing completion / up-next path
 * runs instead of stranding the user at the very end.
 */
export function skipSeekTargetMs(segment: SkipSegment, durationMs: number): number {
  if (segment.kind === "credits" && Number.isFinite(durationMs) && durationMs > 0) {
    const beforeEnd = Math.max(0, durationMs - 1000);
    return Math.min(durationMs, Math.max(segment.startMs, beforeEnd));
  }
  return segment.endMs;
}
