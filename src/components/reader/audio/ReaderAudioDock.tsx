import {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  AudioLines,
  ChevronDown,
  ChevronUp,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  AUDIO_RATES,
  clampAudioRate,
  formatAudioRate,
  formatAudioTime,
  formatAudioTimeOrUnknown,
} from "@/lib/reader/audio/format";
import type { ReaderAudioSource } from "@/lib/reader/audio/types";
import { cn } from "@/lib/utils";
import { useDismiss } from "./useDismiss";

export interface ReaderAudioDockProps {
  /** Active audio source (audiobook in Phase 1, TTS in Phase 2). */
  source: ReaderAudioSource;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  /** Chapter jump/select control shown in row 1 (supplied by the reader). */
  chapterControl?: ReactNode;
  /** True when the active source finished and play restarts from the start. */
  finished?: boolean;
  /** Row-1 identity controls (source / part pickers) supplied by the reader. */
  identity?: ReactNode;
  /** Read-aloud voice control shown next to the speed menu. */
  voiceControl?: ReactNode;
  onRetry?: () => void;
}

const iconButton =
  "inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--foreground)/0.08)] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] disabled:cursor-not-allowed disabled:opacity-35";

const primaryButton =
  "inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] transition-colors hover:bg-[hsl(var(--primary)/0.88)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] focus-visible:ring-offset-2 focus-visible:ring-offset-[hsl(var(--background))]";

const rangeClass =
  "h-1.5 min-w-0 cursor-pointer accent-[hsl(var(--primary))] disabled:cursor-default disabled:opacity-40";

/** Speed picker: themed listbox opening above the dock row. */
function SpeedMenu({ source }: { source: ReaderAudioSource }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const dismiss = useCallback(() => setOpen(false), []);
  useDismiss(open, rootRef, dismiss);

  const current = clampAudioRate(source.rate);

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={`Playback speed ${formatAudioRate(current)}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="inline-flex h-8 min-w-11 cursor-pointer items-center justify-center rounded-md px-2 font-mono text-[11px] text-[hsl(var(--foreground)/0.85)] tabular-nums transition-colors hover:bg-[hsl(var(--foreground)/0.08)] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
      >
        {formatAudioRate(current)}
      </button>
      {open && (
        <div
          role="listbox"
          aria-label="Playback speed"
          className="absolute bottom-10 right-0 z-40 flex w-24 flex-col rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-1 shadow-lg"
        >
          {AUDIO_RATES.map((rate) => {
            const active = Math.abs(current - rate) < 0.001;
            return (
              <button
                key={rate}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  source.setRate(rate);
                  setOpen(false);
                }}
                className={cn(
                  "cursor-pointer rounded-lg px-2.5 py-1.5 text-left font-mono text-[11px] tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]",
                  active
                    ? "bg-[hsl(var(--foreground)/0.1)] text-[hsl(var(--foreground))]"
                    : "text-[hsl(var(--foreground)/0.72)] hover:bg-[hsl(var(--foreground)/0.06)] hover:text-[hsl(var(--foreground))]",
                )}
              >
                {formatAudioRate(rate)}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Audio transport dock shared by audiobooks (Phase 1) and TTS (Phase 2).
 * Source-agnostic: everything it shows comes from the ReaderAudioSource.
 */
export function ReaderAudioDock({
  source,
  collapsed,
  onCollapsedChange,
  chapterControl,
  finished = false,
  identity,
  voiceControl,
  onRetry,
}: ReaderAudioDockProps) {
  // Local scrub value keeps the thumb steady while the source keeps playing.
  const [scrub, setScrub] = useState<number | null>(null);

  const hasRealChapters = source.chapters.length > 1;
  const maxDuration = source.duration != null && source.duration > 0 ? source.duration : 0;
  const canSeek = maxDuration > 0 && !source.error;
  const shownPosition = scrub != null ? scrub : Math.max(0, source.position);
  // Chapter ticks only make sense once the full timeline is seekable.
  const chapterTicks =
    canSeek && source.chapters.length > 1
      ? source.chapters
          .map((ch) => ch.startSecs)
          .filter((start) => start > 0.5 && start < maxDuration - 0.5)
      : [];
  const playLabel = source.playing
    ? "Pause"
    : finished
      ? "Play from start"
      : "Play";

  const commitScrub = () => {
    if (scrub == null) return;
    const target = scrub;
    setScrub(null);
    source.seek(target);
  };

  // Keyboard shortcuts only fire while focus is inside the dock. Native
  // controls (buttons, range sliders, open listboxes) keep their own keys.
  const handleKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    const tag = target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (target.closest('[role="listbox"]')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    if (e.key === " " || e.code === "Space") {
      if (tag === "BUTTON") return; // native button activation
      e.preventDefault();
      e.stopPropagation();
      if (!source.error) source.toggle();
      return;
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      const dir = e.key === "ArrowRight" ? 1 : -1;
      if (e.shiftKey) {
        if (source.chapters.length > 1) source.skipChapter(dir);
        else source.seekBy(dir * 30);
      } else {
        source.seekBy(dir * 10);
      }
      return;
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      const delta = e.key === "ArrowUp" ? 0.05 : -0.05;
      const next = Math.min(1, Math.max(0, Math.round((source.volume + delta) * 100) / 100));
      source.setVolume(next);
      if (e.key === "ArrowUp" && source.muted) source.toggleMute();
    }
  };

  if (collapsed) {
    return (
      <section
        aria-label="Audio player"
        onKeyDown={handleKeyDown}
        className="shrink-0 border-t border-[hsl(var(--border))] bg-[hsl(var(--background))] text-[hsl(var(--foreground))]"
      >
        <div className="flex h-11 items-center gap-2 px-3">
          <AudioLines
            className="h-4 w-4 shrink-0 text-[hsl(var(--muted-foreground))]"
            strokeWidth={1.75}
          />
          <span className="min-w-0 flex-1 truncate text-xs text-[hsl(var(--foreground)/0.78)]">
            {source.label}
          </span>
          {source.loading && (
            <Loader2
              className="h-3.5 w-3.5 shrink-0 animate-spin text-[hsl(var(--muted-foreground))]"
              aria-hidden
            />
          )}
          <button
            type="button"
            onClick={source.toggle}
            disabled={!!source.error}
            aria-label={playLabel}
            className={cn(primaryButton, "h-8 w-8 disabled:opacity-40")}
          >
            {source.playing ? (
              <Pause className="h-3.5 w-3.5" strokeWidth={2} />
            ) : (
              <Play className="ml-0.5 h-3.5 w-3.5" strokeWidth={2} />
            )}
          </button>
          <button
            type="button"
            onClick={() => onCollapsedChange(false)}
            aria-label="Expand audio dock"
            className={iconButton}
          >
            <ChevronUp className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="Audio player"
      onKeyDown={handleKeyDown}
      className="shrink-0 border-t border-[hsl(var(--border))] bg-[hsl(var(--background))] text-[hsl(var(--foreground))]"
    >
      {/* Row 1: identity — source / part pickers, current chapter, collapse. */}
      <div className="flex min-h-9 items-center gap-2 px-3 pt-2">
        <AudioLines
          className="h-4 w-4 shrink-0 text-[hsl(var(--muted-foreground))]"
          strokeWidth={1.75}
        />
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {identity ?? (
            <span className="min-w-0 truncate text-xs font-medium text-[hsl(var(--foreground))]">
              {source.label}
            </span>
          )}
        </div>
        {chapterControl && (
          <div className="flex min-w-0 max-w-[46%] shrink items-center">{chapterControl}</div>
        )}
        {source.loading && (
          <span className="flex shrink-0 items-center text-[hsl(var(--muted-foreground))]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            <span className="sr-only">Loading audio</span>
          </span>
        )}
        <button
          type="button"
          onClick={() => onCollapsedChange(true)}
          aria-label="Collapse audio dock"
          className={iconButton}
        >
          <ChevronDown className="h-4 w-4" strokeWidth={1.75} />
        </button>
      </div>

      {source.error ? (
        <div className="flex flex-wrap items-center gap-2 px-3 pb-2.5 pt-1 md:pl-9">
          <p role="alert" className="min-w-0 flex-1 text-xs text-[hsl(var(--destructive))]">
            {source.error}
          </p>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--foreground)/0.06)] px-2.5 text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--foreground)/0.1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
              Retry
            </button>
          )}
        </div>
      ) : (
        /* Row 2: transport — skip, play/pause, seek bar, times, speed, volume. */
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3 pb-2.5 pt-1 md:pl-9">
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={() => (hasRealChapters ? source.skipChapter(-1) : source.seekBy(-15))}
              aria-label={hasRealChapters ? "Previous chapter" : "Back 15 seconds"}
              className={iconButton}
            >
              {hasRealChapters ? (
                <SkipBack className="h-4 w-4" strokeWidth={1.75} />
              ) : (
                <RotateCcw className="h-4 w-4" strokeWidth={1.75} />
              )}
            </button>
            <button
              type="button"
              onClick={source.toggle}
              aria-label={playLabel}
              className={primaryButton}
            >
              {source.playing ? (
                <Pause className="h-4 w-4" strokeWidth={2} />
              ) : (
                <Play className="ml-0.5 h-4 w-4" strokeWidth={2} />
              )}
            </button>
            <button
              type="button"
              onClick={() => (hasRealChapters ? source.skipChapter(1) : source.seekBy(30))}
              aria-label={hasRealChapters ? "Next chapter" : "Forward 30 seconds"}
              className={iconButton}
            >
              {hasRealChapters ? (
                <SkipForward className="h-4 w-4" strokeWidth={1.75} />
              ) : (
                <RotateCw className="h-4 w-4" strokeWidth={1.75} />
              )}
            </button>
          </div>

          <div className="flex min-w-[200px] flex-1 items-center gap-2">
            <span className="w-11 shrink-0 text-right font-mono text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
              {formatAudioTime(shownPosition)}
            </span>
            <div className="relative flex min-w-0 flex-1 items-center">
              <input
                type="range"
                min={0}
                max={canSeek ? maxDuration : 1}
                step={0.1}
                value={canSeek ? Math.min(maxDuration, Math.max(0, shownPosition)) : 0}
                disabled={!canSeek}
                aria-label="Seek audio"
                aria-valuetext={`${formatAudioTime(shownPosition)} of ${formatAudioTimeOrUnknown(source.duration)}`}
                onChange={(e) => setScrub(Number(e.target.value))}
                onPointerUp={commitScrub}
                onKeyUp={commitScrub}
                onBlur={commitScrub}
                onPointerCancel={() => setScrub(null)}
                className={cn(rangeClass, "relative w-full")}
              />
              {chapterTicks.length > 0 && (
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0 top-1/2 z-10 h-2 -translate-y-1/2"
                >
                  {chapterTicks.map((start) => (
                    <span
                      key={start}
                      className="absolute top-0 h-full w-px bg-[hsl(var(--foreground)/0.5)]"
                      style={{ left: `${(start / maxDuration) * 100}%` }}
                    />
                  ))}
                </span>
              )}
            </div>
            <span className="w-11 shrink-0 font-mono text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
              {formatAudioTimeOrUnknown(source.duration)}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            <SpeedMenu source={source} />
            {voiceControl}
            <button
              type="button"
              onClick={source.toggleMute}
              aria-label={source.muted || source.volume <= 0 ? "Unmute" : "Mute"}
              aria-pressed={source.muted}
              className={iconButton}
            >
              {source.muted || source.volume <= 0 ? (
                <VolumeX className="h-4 w-4" strokeWidth={1.75} />
              ) : (
                <Volume2 className="h-4 w-4" strokeWidth={1.75} />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={source.muted ? 0 : source.volume}
              onChange={(e) => source.setVolume(Number(e.target.value))}
              aria-label="Audio volume"
              className={cn(rangeClass, "hidden w-16 sm:block")}
            />
          </div>
        </div>
      )}
    </section>
  );
}
