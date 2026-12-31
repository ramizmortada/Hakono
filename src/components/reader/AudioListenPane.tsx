import { AudioLines, Headphones, Loader2 } from "lucide-react";
import { formatAudioTime, formatAudioTimeOrUnknown } from "@/lib/reader/audio/format";

interface AudioListenPaneProps {
  bookTitle: string;
  partName: string | null;
  chapterTitle: string | null;
  position: number;
  duration: number | null;
  playing: boolean;
  loading: boolean;
  finished: boolean;
  error: string | null;
}

/**
 * Listen-mode main area shown when the window has no text document open:
 * a quiet now-playing panel without the text reader chrome.
 */
export function AudioListenPane({
  bookTitle,
  partName,
  chapterTitle,
  position,
  duration,
  playing,
  loading,
  finished,
  error,
}: AudioListenPaneProps) {
  const progressPct =
    duration != null && duration > 0
      ? Math.min(100, Math.max(0, (position / duration) * 100))
      : 0;
  const status = error
    ? "Playback stopped."
    : loading
      ? "Preparing audio."
      : playing
        ? "Playing."
        : finished
          ? "Finished."
          : "Paused.";

  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 py-10">
      <div className="flex w-full max-w-md flex-col items-center gap-5 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--foreground)/0.04)] text-[hsl(var(--muted-foreground))]">
          {loading ? (
            <Loader2 className="h-6 w-6 animate-spin" strokeWidth={1.5} aria-hidden />
          ) : (
            <Headphones className="h-6 w-6" strokeWidth={1.5} aria-hidden />
          )}
        </div>

        <div className="w-full min-w-0 space-y-1.5">
          <p className="truncate text-xs text-[hsl(var(--muted-foreground))]">{bookTitle}</p>
          <h1 className="break-words text-xl font-medium leading-snug text-[hsl(var(--foreground))]">
            {chapterTitle ?? partName ?? "Audiobook"}
          </h1>
          {chapterTitle && partName && (
            <p className="flex items-center justify-center gap-1.5 truncate text-xs text-[hsl(var(--foreground)/0.55)]">
              <AudioLines className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
              <span className="truncate">{partName}</span>
            </p>
          )}
        </div>

        <div className="w-full space-y-2.5">
          <div className="h-1 w-full overflow-hidden rounded-full bg-[hsl(var(--foreground)/0.08)]">
            <div
              className="h-full rounded-full bg-[hsl(var(--primary))]"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <div className="flex items-baseline justify-between font-mono text-sm text-[hsl(var(--foreground)/0.85)] tabular-nums">
            <span>{formatAudioTime(position)}</span>
            <span className="text-xs text-[hsl(var(--muted-foreground))]">
              {formatAudioTimeOrUnknown(duration)}
            </span>
          </div>
        </div>

        <p className="text-xs text-[hsl(var(--muted-foreground))]" role="status" aria-live="polite">
          {status}
        </p>
        {error && (
          <p role="alert" className="text-xs leading-relaxed text-[hsl(var(--destructive))]">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
