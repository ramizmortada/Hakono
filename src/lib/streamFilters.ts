import type { StreamExclusions, UnifiedTorrentOption } from "../types";

/**
 * Pure remote-stream quality classifier/filter.
 *
 * Alias-free at runtime (the type import is erased) so the
 * `node --experimental-strip-types` check harness can load it directly.
 */

export type StreamExclusionKey = keyof StreamExclusions;

export const STREAM_EXCLUSION_KEYS: readonly StreamExclusionKey[] = [
  "cam_ts",
  "three_d",
  "dolby_vision",
];

export const STREAM_EXCLUSION_LABELS: Record<StreamExclusionKey, string> = {
  cam_ts: "CAM/TS",
  three_d: "3D",
  dolby_vision: "Dolby Vision",
};

export const DEFAULT_STREAM_EXCLUSIONS: StreamExclusions = {
  cam_ts: false,
  three_d: false,
  dolby_vision: false,
};

export function normalizeStreamExclusions(
  value: Partial<StreamExclusions> | null | undefined,
): StreamExclusions {
  return {
    cam_ts: Boolean(value?.cam_ts),
    three_d: Boolean(value?.three_d),
    dolby_vision: Boolean(value?.dolby_vision),
  };
}

export function hasActiveStreamExclusions(exclusions: StreamExclusions): boolean {
  return STREAM_EXCLUSION_KEYS.some((key) => exclusions[key]);
}

// Word-boundary token matching (ASCII alnum) so "DTS" does not match TS,
// "DVDRip" does not match DV, and "H.264" does not match anything.
const CAM_TS_PATTERN =
  /(?:^|[^a-z0-9])(cam(?:rip)?|hdcam|hqcam|ts|telesync|hdts|telecine)(?=$|[^a-z0-9])/i;
const THREE_D_PATTERN = /(?:^|[^a-z0-9])(3d|hsbs|hou|h-sbs|h-ou)(?=$|[^a-z0-9])/i;
const DOLBY_VISION_PATTERN =
  /(?:^|[^a-z0-9])(dolby[ ._-]?vision|dovi|dv)(?=$|[^a-z0-9])/i;

export interface StreamQualityFlags {
  cam_ts: boolean;
  three_d: boolean;
  dolby_vision: boolean;
}

/** Detects excluded qualities from a stream's title and quality label. */
export function classifyStream(option: {
  title?: string | null;
  quality?: string | null;
}): StreamQualityFlags {
  const text = `${option.title ?? ""} ${option.quality ?? ""}`;
  return {
    cam_ts: CAM_TS_PATTERN.test(text),
    three_d: THREE_D_PATTERN.test(text),
    dolby_vision: DOLBY_VISION_PATTERN.test(text),
  };
}

/** Active exclusion keys that match the given stream (empty when kept). */
export function matchedExclusions(
  option: { title?: string | null; quality?: string | null },
  exclusions: StreamExclusions,
): StreamExclusionKey[] {
  const flags = classifyStream(option);
  return STREAM_EXCLUSION_KEYS.filter((key) => exclusions[key] && flags[key]);
}

export interface FilteredStreams<T extends Pick<UnifiedTorrentOption, "title" | "quality">> {
  /** Streams that pass the active exclusions (all streams when `showAll`). */
  visible: T[];
  /** How many streams the exclusions would hide (regardless of `showAll`). */
  hiddenCount: number;
  /** Labels of the exclusion categories that matched hidden streams. */
  hiddenReasons: string[];
}

/**
 * Filters remote stream options by the user's quality exclusions.
 * `showAll` (the per-view "Show anyway" toggle) reveals everything while still
 * reporting the hidden count.
 */
export function filterStreamOptions<
  T extends Pick<UnifiedTorrentOption, "title" | "quality">,
>(
  options: readonly T[],
  exclusions: StreamExclusions,
  showAll = false,
): FilteredStreams<T> {
  const normalized = normalizeStreamExclusions(exclusions);
  if (!hasActiveStreamExclusions(normalized)) {
    return { visible: [...options], hiddenCount: 0, hiddenReasons: [] };
  }
  const visible: T[] = [];
  const reasons = new Set<StreamExclusionKey>();
  let hiddenCount = 0;
  for (const option of options) {
    const matched = matchedExclusions(option, normalized);
    if (matched.length === 0) {
      visible.push(option);
    } else {
      hiddenCount += 1;
      for (const key of matched) reasons.add(key);
    }
  }
  return {
    visible: showAll ? [...options] : visible,
    hiddenCount,
    hiddenReasons: STREAM_EXCLUSION_KEYS.filter((key) => reasons.has(key)).map(
      (key) => STREAM_EXCLUSION_LABELS[key],
    ),
  };
}
