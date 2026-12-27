import type { ReactNode } from "react";
import {
  AudioLines,
  Camera,
  Check,
  FastForward,
  FolderOpen,
  Loader2,
  Pause,
  Play,
  Repeat,
  Rewind,
  RotateCcw,
  RotateCw,
  Scissors,
  StepBack,
  StepForward,
  SlidersHorizontal,
  Square,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { AudioTrack } from "@/lib/player/tracks";
import { PLAYER_SPEEDS, formatSpeed } from "@/lib/player/prefs";
import { Select } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import type { ClipExportProgress } from "@/types";
import PlayerDockedPanel from "./PlayerDockedPanel";

interface PlaybackPanelProps {
  tracks: AudioTrack[];
  /** Currently selected audio track id (`null` = none reported yet). */
  selectedAid: number | null;
  onSelectAudio: (id: number) => void;
  /** Current playback speed multiplier. */
  speed: number;
  onSpeedChange: (speed: number) => void;
  /** Seeks relative to the current position (seconds; negative = back). */
  onSeekBy: (seconds: number) => void;
  /** Steps one frame forward (`1`) or back (`-1`); pauses playback. */
  onFrameStep: (direction: 1 | -1) => void;
  /** Chosen base screenshot folder (D6/D8); empty = the video's folder. */
  screenshotDir: string;
  /** Resolved per-title folder name, e.g. "Movie Screenshots" (D8). */
  screenshotFolderName: string;
  /** Full target folder path when it can be worked out; shown in the tooltip. */
  screenshotFolderPath: string | null;
  /** True while a screenshot is being written. */
  screenshotBusy: boolean;
  /** Whether the next capture burns in the active subtitles. */
  screenshotWithSubtitles: boolean;
  onScreenshotWithSubtitlesChange: (withSubtitles: boolean) => void;
  onTakeScreenshot: () => void;
  onChooseScreenshotDir: () => void;
  onResetScreenshotDir: () => void;
  clipStartMs: number | null;
  clipEndMs: number | null;
  onSetClipStart: () => void;
  onSetClipEnd: () => void;
  onNudgeClipStart: (deltaMs: number) => void;
  onNudgeClipEnd: (deltaMs: number) => void;
  onJumpToClipPoint: (ms: number) => void;
  onClearClipRange: () => void;
  clipLoop: boolean;
  onClipLoopChange: (loop: boolean) => void;
  clipPreviewPlaying: boolean;
  onClipPlayPause: () => void;
  onClipStop: () => void;
  clipWithSubtitles: boolean;
  onClipWithSubtitlesChange: (withSubtitles: boolean) => void;
  clipHasSubtitleTrack: boolean;
  clipExportBusy: boolean;
  clipExportProgress: ClipExportProgress | null;
  onExportClip: () => void;
  onCancelClipExport: () => void;
  screenshotShortcut?: string;
  clipStartShortcut?: string;
  clipEndShortcut?: string;
  disabled: boolean;
  onClose: () => void;
}

function formatClipTime(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "--:--";
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const tenths = Math.floor((ms % 1000) / 100);
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}.${tenths}` : `${mm}:${ss}.${tenths}`;
}

const nudgeButton =
  "inline-flex h-7 cursor-pointer items-center justify-center rounded-md border border-white/5 bg-white/[0.04] px-2 text-[11px] font-medium tabular-nums text-zinc-200 transition-colors hover:border-white/10 hover:bg-white/[0.08] hover:text-white focus-visible:outline-none disabled:cursor-default disabled:opacity-40";

const seekButton =
  "inline-flex h-9 w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-white/5 bg-white/[0.03] px-3 text-xs font-medium tabular-nums text-zinc-200 transition-colors hover:border-white/10 hover:bg-white/[0.06] hover:text-white focus-visible:outline-none disabled:cursor-default disabled:opacity-40 disabled:hover:border-white/5 disabled:hover:bg-white/[0.03] disabled:hover:text-zinc-200";

function SectionLabel({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-2 flex items-center justify-between gap-2">
      <h3 className="text-xs font-medium text-zinc-400">{children}</h3>
      {aside}
    </div>
  );
}

/**
 * Playback docked panel: audio tracks, playback speed, seek shortcuts
 * (5 seconds, 1 minute, one frame) and screenshots. Choosing anything here
 * keeps the panel open, so tracks and positions can be compared while the
 * video stays visible.
 */
export default function PlaybackPanel({
  tracks,
  selectedAid,
  onSelectAudio,
  speed,
  onSpeedChange,
  onSeekBy,
  onFrameStep,
  screenshotDir,
  screenshotFolderName,
  screenshotFolderPath,
  screenshotBusy,
  screenshotWithSubtitles,
  onScreenshotWithSubtitlesChange,
  onTakeScreenshot,
  onChooseScreenshotDir,
  onResetScreenshotDir,
  clipStartMs,
  clipEndMs,
  onSetClipStart,
  onSetClipEnd,
  onNudgeClipStart,
  onNudgeClipEnd,
  onJumpToClipPoint,
  onClearClipRange,
  clipLoop,
  onClipLoopChange,
  clipPreviewPlaying,
  onClipPlayPause,
  onClipStop,
  clipWithSubtitles,
  onClipWithSubtitlesChange,
  clipHasSubtitleTrack,
  clipExportBusy,
  clipExportProgress,
  onExportClip,
  onCancelClipExport,
  screenshotShortcut,
  clipStartShortcut,
  clipEndShortcut,
  disabled,
  onClose,
}: PlaybackPanelProps) {
  const clipDurationMs =
    clipStartMs != null && clipEndMs != null && clipEndMs > clipStartMs
      ? clipEndMs - clipStartMs
      : null;
  const canExportClip = !disabled && !clipExportBusy && clipDurationMs != null;
  const speedPresets = PLAYER_SPEEDS.some((p) => Math.abs(p - speed) < 0.005)
    ? [...PLAYER_SPEEDS]
    : [...PLAYER_SPEEDS, speed].sort((a, b) => a - b);
  const selectedSpeedValue =
    speedPresets.find((p) => Math.abs(p - speed) < 0.005) ?? speed;
  return (
    <PlayerDockedPanel
      onClose={onClose}
      closeLabel="Close playback panel"
      bodyRole="dialog"
      bodyLabel="Playback"
      header={
        <h2 className="flex min-w-0 items-center gap-2 px-1.5 text-[13px] font-medium text-zinc-100">
          <SlidersHorizontal className="h-4 w-4 shrink-0 text-zinc-400" strokeWidth={1.75} />
          <span className="truncate">Playback</span>
        </h2>
      }
    >
      <SectionLabel>
        <span className="inline-flex items-center gap-2">
          <AudioLines className="h-4 w-4 text-zinc-500" strokeWidth={1.75} />
          Audio tracks
        </span>
      </SectionLabel>

      {tracks.length === 0 ? (
        <p className="rounded-lg border border-white/5 bg-white/[0.03] px-3 py-3 text-xs text-zinc-400">
          No audio tracks for this video.
        </p>
      ) : (
        <div
          role="listbox"
          aria-label="Audio tracks"
          aria-activedescendant={selectedAid != null ? `audio-track-${selectedAid}` : undefined}
          className="flex flex-col gap-1"
        >
          {tracks.map((track) => {
            const selected = selectedAid === track.id;
            return (
              <button
                key={track.id}
                id={`audio-track-${track.id}`}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => onSelectAudio(track.id)}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-none",
                  selected
                    ? "border-emerald-500/40 bg-emerald-500/10"
                    : "border-white/5 bg-white/[0.03] hover:border-white/10 hover:bg-white/[0.06]",
                )}
              >
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      "block truncate text-[13px] font-medium",
                      selected ? "text-emerald-200" : "text-zinc-100",
                    )}
                  >
                    {track.name}
                  </span>
                  <span className="mt-0.5 block truncate text-[11px] text-zinc-400">
                    {track.detail}
                  </span>
                </span>
                {selected && <Check className="h-4 w-4 shrink-0 text-emerald-400" strokeWidth={2} />}
              </button>
            );
          })}
        </div>
      )}

      <div className="mt-5">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-xs font-medium text-zinc-400">Playback speed</h3>
          <Select
            size="sm"
            align="right"
            value={String(selectedSpeedValue)}
            disabled={disabled}
            onChange={(e) => onSpeedChange(Number(e.target.value))}
            className="w-24 border-white/10 bg-white/[0.04] text-zinc-100 hover:bg-white/[0.08]"
            menuClassName="border-white/10 bg-[#141416] text-zinc-100"
          >
            {speedPresets.map((preset) => (
              <option key={preset} value={String(preset)}>
                {formatSpeed(preset)}×
              </option>
            ))}
          </Select>
        </div>
      </div>

      <div className="mt-5">
        <SectionLabel>Seek</SectionLabel>
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => onSeekBy(-60)}
            disabled={disabled}
            className={seekButton}
          >
            <Rewind className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
            -1 min
          </button>
          <button
            type="button"
            onClick={() => onSeekBy(60)}
            disabled={disabled}
            className={seekButton}
          >
            +1 min
            <FastForward className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={() => onSeekBy(-30)}
            disabled={disabled}
            className={seekButton}
          >
            <Rewind className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
            -30 s
          </button>
          <button
            type="button"
            onClick={() => onSeekBy(30)}
            disabled={disabled}
            className={seekButton}
          >
            +30 s
            <FastForward className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={() => onSeekBy(-10)}
            disabled={disabled}
            className={seekButton}
          >
            <RotateCcw className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
            -10 s
          </button>
          <button
            type="button"
            onClick={() => onSeekBy(10)}
            disabled={disabled}
            className={seekButton}
          >
            +10 s
            <RotateCw className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={() => onSeekBy(-1)}
            disabled={disabled}
            className={seekButton}
          >
            <RotateCcw className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
            -1 s
          </button>
          <button
            type="button"
            onClick={() => onSeekBy(1)}
            disabled={disabled}
            className={seekButton}
          >
            +1 s
            <RotateCw className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={() => onFrameStep(-1)}
            disabled={disabled}
            className={seekButton}
          >
            <StepBack className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
            Prev frame
          </button>
          <button
            type="button"
            onClick={() => onFrameStep(1)}
            disabled={disabled}
            className={seekButton}
          >
            Next frame
            <StepForward className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
          </button>
        </div>
        <p className="mt-2 text-[11px] text-zinc-500">Frame steps pause playback.</p>
      </div>

      <div className="mt-5">
        <SectionLabel>Screenshot</SectionLabel>
        <div className="mb-2 flex w-full items-center justify-between gap-2 rounded-lg border border-white/5 bg-white/[0.03] px-2.5 py-2 text-xs">
          <span className="text-zinc-200">Include subtitles</span>
          <button
            type="button"
            role="switch"
            aria-checked={screenshotWithSubtitles}
            aria-label="Include subtitles in screenshot"
            disabled={disabled || screenshotBusy}
            onClick={() => onScreenshotWithSubtitlesChange(!screenshotWithSubtitles)}
            className={cn(
              "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline-none disabled:cursor-default disabled:opacity-40",
              screenshotWithSubtitles
                ? "border-emerald-500/60 bg-emerald-500"
                : "border-white/15 bg-white/10",
            )}
          >
            <span
              className={cn(
                "pointer-events-none block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform",
                screenshotWithSubtitles ? "translate-x-4" : "translate-x-0.5",
              )}
            />
          </button>
        </div>
          <button
            type="button"
            onClick={onTakeScreenshot}
            disabled={disabled || screenshotBusy}
            className="inline-flex h-9 w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-white/10 bg-white/[0.06] px-3 text-xs font-medium text-zinc-100 transition-colors hover:border-white/15 hover:bg-white/[0.1] hover:text-white focus-visible:outline-none disabled:cursor-default disabled:opacity-40 disabled:hover:border-white/10 disabled:hover:bg-white/[0.06] disabled:hover:text-zinc-100"
          >
            {screenshotBusy ? (
              <Loader2 className="h-4 w-4 animate-spin text-zinc-300" strokeWidth={1.75} />
            ) : (
              <Camera className="h-4 w-4 text-zinc-300" strokeWidth={1.75} />
            )}
            {screenshotBusy ? "Saving screenshot…" : "Take screenshot"}
            {!screenshotBusy && screenshotShortcut && (
              <kbd className="ml-auto rounded border border-white/10 bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                {screenshotShortcut}
              </kbd>
            )}
          </button>
        <div className="mt-2 rounded-lg border border-white/5 bg-white/[0.03] p-2.5">
          <div className="flex items-start gap-2">
            <FolderOpen className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" strokeWidth={1.75} />
            <div className="min-w-0 flex-1">
              <p className="text-[11px] text-zinc-500">Save to</p>
              <Tooltip
                content={
                  <span className="block max-w-[16rem] whitespace-normal break-all">
                    {screenshotFolderPath ?? screenshotFolderName}
                  </span>
                }
                side="top"
                className="flex w-full min-w-0"
              >
                <p
                  className={cn(
                    "w-full truncate text-xs",
                    screenshotDir || screenshotFolderPath ? "text-zinc-200" : "text-zinc-400",
                  )}
                >
                  {screenshotFolderName}
                </p>
              </Tooltip>
              <p className="mt-0.5 text-[11px] text-zinc-500">
                {screenshotDir
                  ? "Title folder in your chosen location"
                  : screenshotFolderPath
                    ? "Title folder beside the video"
                    : "Choose a folder for stream screenshots"}
              </p>
            </div>
          </div>
          <div className="mt-2 flex items-center gap-1.5">
            <Tooltip
              content="Choose the folder that holds the title's screenshot folder"
              side="top"
              className="flex min-w-0 flex-1"
            >
              <button
                type="button"
                onClick={onChooseScreenshotDir}
                className="inline-flex h-7 w-full cursor-pointer items-center justify-center rounded-md border border-white/10 bg-white/[0.04] px-2 text-[11px] font-medium text-zinc-200 transition-colors hover:border-white/15 hover:bg-white/[0.08] hover:text-white focus-visible:outline-none"
              >
                Choose folder…
              </button>
            </Tooltip>
            {screenshotDir && (
              <Tooltip content="Use the video's folder" side="top">
                <button
                  type="button"
                  onClick={onResetScreenshotDir}
                  className="inline-flex h-7 shrink-0 cursor-pointer items-center justify-center rounded-md px-2 text-[11px] font-medium text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 focus-visible:outline-none"
                >
                  Reset
                </button>
              </Tooltip>
            )}
          </div>
        </div>
      </div>

      <div className="mt-5">
        <SectionLabel
          aside={
            clipDurationMs != null ? (
              <span className="text-[11px] tabular-nums text-emerald-400">
                {formatClipTime(clipDurationMs)}
              </span>
            ) : (clipStartMs != null || clipEndMs != null) && !clipExportBusy ? (
              <button
                type="button"
                onClick={onClearClipRange}
                className="cursor-pointer text-[11px] font-medium text-zinc-400 hover:text-zinc-200"
              >
                Clear
              </button>
            ) : null
          }
        >
          Export clip
        </SectionLabel>

        <div className="space-y-1.5">
          <div className="rounded-lg border border-white/5 bg-white/[0.03] p-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-zinc-400">Start</span>
              <button
                type="button"
                disabled={clipStartMs == null || disabled}
                onClick={() => clipStartMs != null && onJumpToClipPoint(clipStartMs)}
                className="cursor-pointer text-xs font-medium tabular-nums text-emerald-400 hover:text-emerald-300 disabled:cursor-default disabled:text-zinc-500"
              >
                {formatClipTime(clipStartMs)}
              </button>
            </div>
            <div className="mt-1.5 flex items-center gap-1">
              <button
                type="button"
                onClick={onSetClipStart}
                disabled={disabled || clipExportBusy}
                className={cn(nudgeButton, "flex-1 justify-between border-white/10 bg-white/[0.06]")}
              >
                <span>Set current</span>
                {clipStartShortcut && (
                  <kbd className="rounded border border-white/10 bg-white/[0.06] px-1 py-0.2 font-mono text-[10px] text-zinc-400">
                    {clipStartShortcut}
                  </kbd>
                )}
              </button>
              <button
                type="button"
                onClick={() => onNudgeClipStart(-500)}
                disabled={disabled || clipExportBusy || clipStartMs == null}
                className={nudgeButton}
              >
                −0.5 s
              </button>
              <button
                type="button"
                onClick={() => onNudgeClipStart(500)}
                disabled={disabled || clipExportBusy || clipStartMs == null}
                className={nudgeButton}
              >
                +0.5 s
              </button>
            </div>
          </div>

          <div className="rounded-lg border border-white/5 bg-white/[0.03] p-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-zinc-400">End</span>
              <button
                type="button"
                disabled={clipEndMs == null || disabled}
                onClick={() => clipEndMs != null && onJumpToClipPoint(clipEndMs)}
                className="cursor-pointer text-xs font-medium tabular-nums text-emerald-400 hover:text-emerald-300 disabled:cursor-default disabled:text-zinc-500"
              >
                {formatClipTime(clipEndMs)}
              </button>
            </div>
            <div className="mt-1.5 flex items-center gap-1">
              <button
                type="button"
                onClick={onSetClipEnd}
                disabled={disabled || clipExportBusy}
                className={cn(nudgeButton, "flex-1 justify-between border-white/10 bg-white/[0.06]")}
              >
                <span>Set current</span>
                {clipEndShortcut && (
                  <kbd className="rounded border border-white/10 bg-white/[0.06] px-1 py-0.2 font-mono text-[10px] text-zinc-400">
                    {clipEndShortcut}
                  </kbd>
                )}
              </button>
              <button
                type="button"
                onClick={() => onNudgeClipEnd(-500)}
                disabled={disabled || clipExportBusy || clipEndMs == null}
                className={nudgeButton}
              >
                −0.5 s
              </button>
              <button
                type="button"
                onClick={() => onNudgeClipEnd(500)}
                disabled={disabled || clipExportBusy || clipEndMs == null}
                className={nudgeButton}
              >
                +0.5 s
              </button>
            </div>
          </div>
        </div>

        <div className="mt-2 flex items-center gap-1.5">
          <button
            type="button"
            onClick={onClipPlayPause}
            disabled={disabled || clipDurationMs == null}
            className={cn(
              "inline-flex h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border text-xs font-medium transition-colors focus-visible:outline-none disabled:cursor-default disabled:opacity-40",
              clipPreviewPlaying
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/20"
                : "border-white/10 bg-white/[0.06] text-zinc-100 hover:border-white/15 hover:bg-white/[0.1]",
            )}
          >
            {clipPreviewPlaying ? (
              <>
                <Pause className="h-3.5 w-3.5 fill-current" strokeWidth={1.75} />
                Pause
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.75} />
                Play clip
              </>
            )}
          </button>

          <Tooltip content="Stop and jump back to Start" side="top">
            <button
              type="button"
              onClick={onClipStop}
              disabled={disabled || clipStartMs == null}
              aria-label="Stop clip preview"
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-zinc-200 transition-colors hover:border-white/15 hover:bg-white/[0.08] hover:text-white focus-visible:outline-none disabled:cursor-default disabled:opacity-40"
            >
              <Square className="h-3.5 w-3.5 fill-current" strokeWidth={1.75} />
            </button>
          </Tooltip>

          <Tooltip
            content={
              clipDurationMs == null
                ? "Set valid start and end points to loop"
                : clipLoop
                  ? "Looping enabled"
                  : "Loop clip continuously"
            }
            side="top"
          >
            <button
              type="button"
              onClick={() => onClipLoopChange(!clipLoop)}
              disabled={disabled || clipDurationMs == null}
              aria-label="Toggle clip loop"
              aria-pressed={clipLoop && clipDurationMs != null}
              className={cn(
                "inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border transition-colors focus-visible:outline-none disabled:cursor-default disabled:opacity-40",
                clipLoop && clipDurationMs != null
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                  : "border-white/10 bg-white/[0.04] text-zinc-300 hover:border-white/15 hover:bg-white/[0.08] hover:text-white",
              )}
            >
              <Repeat className="h-3.5 w-3.5" strokeWidth={1.75} />
            </button>
          </Tooltip>
        </div>

        <Tooltip
          content={
            clipHasSubtitleTrack
              ? "Hardcode the active subtitle track into the exported MP4"
              : "Select a text subtitle track to burn subtitles"
          }
          side="top"
          className="mt-2 w-full"
        >
          <div className="flex w-full items-center justify-between gap-2 rounded-lg border border-white/5 bg-white/[0.03] px-2.5 py-2 text-xs">
            <span className={cn(clipHasSubtitleTrack ? "text-zinc-200" : "text-zinc-500")}>
              Burn active subtitles
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={clipWithSubtitles && clipHasSubtitleTrack}
              aria-label="Burn active subtitles"
              disabled={!clipHasSubtitleTrack || clipExportBusy}
              onClick={() => onClipWithSubtitlesChange(!clipWithSubtitles)}
              className={cn(
                "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline-none disabled:cursor-default disabled:opacity-40",
                clipWithSubtitles && clipHasSubtitleTrack
                  ? "border-emerald-500/60 bg-emerald-500"
                  : "border-white/15 bg-white/10",
              )}
            >
              <span
                className={cn(
                  "pointer-events-none block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform",
                  clipWithSubtitles && clipHasSubtitleTrack ? "translate-x-4" : "translate-x-0.5",
                )}
              />
            </button>
          </div>
        </Tooltip>

        {clipExportBusy ? (
          <div className="mt-2 space-y-2 rounded-lg border border-white/5 bg-white/[0.03] p-2.5">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="flex items-center gap-1.5 text-zinc-200">
                <Loader2 className="h-3 w-3 animate-spin text-emerald-400" strokeWidth={2} />
                {clipExportProgress?.detail ?? "Exporting clip…"}
              </span>
              <span className="tabular-nums text-zinc-400">
                {clipExportProgress ? `${clipExportProgress.percent}%` : ""}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-emerald-500 transition-all duration-200"
                style={{ width: `${Math.max(4, clipExportProgress?.percent ?? 0)}%` }}
              />
            </div>
            <button
              type="button"
              onClick={onCancelClipExport}
              className="inline-flex h-7 w-full cursor-pointer items-center justify-center rounded-md border border-amber-500/30 bg-amber-500/10 text-[11px] font-medium text-amber-200 transition-colors hover:bg-amber-500/15"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onExportClip}
            disabled={!canExportClip}
            className="mt-2 inline-flex h-9 w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-white/10 bg-white/[0.06] px-3 text-xs font-medium text-zinc-100 transition-colors hover:border-white/15 hover:bg-white/[0.1] hover:text-white focus-visible:outline-none disabled:cursor-default disabled:opacity-40"
          >
            <Scissors className="h-4 w-4 text-zinc-300" strokeWidth={1.75} />
            Export clip…
          </button>
        )}
      </div>

      <p className="mt-auto pt-4 text-[11px] text-zinc-500">
        Press V to toggle this panel · Esc to close
      </p>
    </PlayerDockedPanel>
  );
}
