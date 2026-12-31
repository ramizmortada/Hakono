// Pure time/rate formatting for the reader audio dock.

export const AUDIO_RATES = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;

export const MIN_AUDIO_RATE = 0.5;
export const MAX_AUDIO_RATE = 3;

export function clampAudioRate(rate: number): number {
  if (!Number.isFinite(rate) || rate <= 0) return 1;
  return Math.min(MAX_AUDIO_RATE, Math.max(MIN_AUDIO_RATE, rate));
}

/** "m:ss" under an hour, "h:mm:ss" from an hour up. Invalid/negative input is "0:00". */
export function formatAudioTime(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${minutes}:${String(secs).padStart(2, "0")}`;
}

/** Like formatAudioTime, but shows "--:--" when the value is unknown. */
export function formatAudioTimeOrUnknown(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "--:--";
  return formatAudioTime(seconds);
}

export function formatAudioRate(rate: number): string {
  const clamped = clampAudioRate(rate);
  return `${Number.isInteger(clamped) ? clamped.toFixed(0) : String(clamped)}x`;
}
