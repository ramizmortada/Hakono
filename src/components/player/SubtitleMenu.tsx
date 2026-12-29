import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Captions,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  FilePlus,
  FolderOpen,
  Loader2,
  Palette,
  RefreshCw,
  RotateCcw,
  Search,
  Wand2,
} from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { SubtitleChoice, SubtitleTrack } from "@/lib/player/tracks";
import { SubtitleStyleControls } from "@/components/SubtitleStyleControls";
import { Tooltip } from "@/components/ui/tooltip";
import { hasOpenPicker } from "@/lib/ui/pickers";
import type { SubtitleStyle } from "@/lib/subtitles/style";
import type { SubtitleOption, SubtitleSyncProgress } from "@/types";
import PlayerDockedPanel from "./PlayerDockedPanel";

interface SubtitleMenuProps {
  tracks: SubtitleTrack[];
  /** Currently selected track id (`null` = subtitles off). */
  selectedSid: number | null;
  onSelect: (choice: SubtitleChoice) => void;
  /** Opens the file picker and adds the chosen subtitle file (C3). */
  onAddFile: () => void;
  /** Runs the SubDL search for the loaded playable; rejects with a message. */
  onSearch: (forceRefresh: boolean) => Promise<SubtitleOption[]>;
  /** Downloads a result, adds it to mpv and selects it; resolves to the saved path. */
  onDownload: (option: SubtitleOption) => Promise<string>;
  /** Local video path for checking already-downloaded subtitle files. */
  videoPath?: string | null;
  /** Why online search is unavailable for this playable, or `null` when it is. */
  searchDisabledReason: string | null;
  /** Current subtitle delay in milliseconds (C4; positive = subtitles shown later). */
  delayMs: number;
  /** Shifts the delay by `deltaMs` (the buttons send ±100 / ±1000). */
  onDelayChange: (deltaMs: number) => void;
  /** Sets the delay back to 0. */
  onDelayReset: () => void;
  /** Auto-sync props for external .srt/.vtt tracks. */
  canSyncSubtitle: boolean;
  syncDisabledReason: string | null;
  hasEmbeddedReference: boolean;
  syncingSubtitle: boolean;
  syncProgress: SubtitleSyncProgress | null;
  canRevertSync: boolean;
  lastSyncSummary: string | null;
  onAutoSync: (preferEmbedded?: boolean) => void;
  onCancelSync: () => void;
  onRevertSync: () => void;
  /** Global subtitle style (C5); `null` while loading or when unavailable. */
  style: SubtitleStyle | null;
  /** Applies a style change live and persists it globally. */
  onStyleChange: (patch: Partial<SubtitleStyle>) => void;
  /** Restores the default subtitle style. */
  onStyleReset: () => void;
  /** Configured "Primary,Secondary" subtitle languages for the preview. */
  languageSetting: string;
  onClose: () => void;
}

const DELAY_LIMIT_MS = 60_000;

const delayStepButton =
  "inline-flex h-8 cursor-pointer items-center justify-center rounded-md border border-white/5 bg-white/[0.04] px-2 text-xs font-medium tabular-nums text-zinc-200 transition-colors hover:border-white/10 hover:bg-white/[0.08] hover:text-white focus-visible:outline-none disabled:cursor-default disabled:opacity-40";

/** "+1.0 s" / "−0.5 s" / "0.0 s". */
function formatDelay(ms: number): string {
  if (ms === 0) return "0.0 s";
  return `${ms > 0 ? "+" : "−"}${Math.abs(ms / 1000).toFixed(1)} s`;
}

const actionButton =
  "inline-flex h-9 cursor-pointer items-center justify-center gap-2 rounded-lg border border-white/5 bg-white/[0.03] px-3 text-xs font-medium text-zinc-200 transition-colors hover:border-white/10 hover:bg-white/[0.06] focus-visible:outline-none disabled:cursor-default disabled:opacity-40";

const quietButton =
  "inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none disabled:cursor-default disabled:opacity-40";

function errorText(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * Subtitles docked panel (C2 + C3 + C4, D5): its own `PlayerDockedPanel`
 * beside the stage, so the video stays visible while tracks, delay, files or
 * style are changed. The header switches to a Back row in sub-views.
 *
 * Views: the track list (select / Off, delay, add a file, find online),
 * the SubDL search view and the style view. Search state lives here so
 * closing the panel resets it.
 */
export default function SubtitleMenu({
  tracks,
  selectedSid,
  onSelect,
  onAddFile,
  onSearch,
  onDownload,
  videoPath,
  searchDisabledReason,
  delayMs,
  onDelayChange,
  onDelayReset,
  canSyncSubtitle,
  syncDisabledReason,
  hasEmbeddedReference,
  syncingSubtitle,
  syncProgress,
  canRevertSync,
  lastSyncSummary,
  onAutoSync,
  onCancelSync,
  onRevertSync,
  style,
  onStyleChange,
  onStyleReset,
  languageSetting,
  onClose,
}: SubtitleMenuProps) {
  const offSelected = selectedSid == null;

  const [view, setView] = useState<"tracks" | "search" | "style">("tracks");
  const [results, setResults] = useState<SubtitleOption[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [savedSubPaths, setSavedSubPaths] = useState<Record<string, string>>({});
  const [downloadedByUrl, setDownloadedByUrl] = useState<Record<string, string>>({});
  const [collapsedLangs, setCollapsedLangs] = useState<Record<string, boolean>>({});
  /** Bumped per search so a superseded response is ignored. */
  const searchGenRef = useRef(0);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (view !== "search" || !videoPath) return;
    let cancelled = false;
    api
      .listDownloadedSubtitleUrls(videoPath)
      .then((map) => {
        if (!cancelled) setDownloadedByUrl(map);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [view, videoPath]);

  // Esc in the search / style views goes back to the track list instead of
  // closing the panel (capture phase, so the player's window-level Esc handler
  // in the bubble phase does not also close it). Open pickers handle Esc in
  // their own capture listeners first and stop propagation.
  useEffect(() => {
    if (view === "tracks") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // An open colour/font picker handles Esc itself (it closes first).
      if (hasOpenPicker()) return;
      event.preventDefault();
      event.stopPropagation();
      setView("tracks");
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [view]);

  const runSearch = useCallback(
    async (forceRefresh: boolean) => {
      const gen = ++searchGenRef.current;
      setSearching(true);
      setSearchError(null);
      try {
        const list = await onSearch(forceRefresh);
        if (!aliveRef.current || searchGenRef.current !== gen) return;
        setResults(list);
      } catch (err) {
        if (!aliveRef.current || searchGenRef.current !== gen) return;
        setResults(null);
        setSearchError(errorText(err));
      } finally {
        if (aliveRef.current && searchGenRef.current === gen) setSearching(false);
      }
    },
    [onSearch],
  );

  const openSearch = useCallback(() => {
    setView("search");
    if (searchDisabledReason) return;
    if (results === null && !searching) void runSearch(false);
  }, [searchDisabledReason, results, searching, runSearch]);

  const handleDownload = useCallback(
    async (option: SubtitleOption) => {
      if (downloadingId !== null) return;
      setDownloadingId(option.id);
      setSearchError(null);
      try {
        const savedPath = await onDownload(option);
        if (aliveRef.current && savedPath) {
          setSavedSubPaths((prev) => ({ ...prev, [option.id]: savedPath }));
          setDownloadedByUrl((prev) => ({
            ...prev,
            [option.download_url]: savedPath,
          }));
        }
      } catch (err) {
        if (!aliveRef.current) return;
        setSearchError(errorText(err));
      } finally {
        if (aliveRef.current) setDownloadingId(null);
      }
    },
    [downloadingId, onDownload],
  );

  const languageGroups = useMemo(() => {
    if (!results || results.length === 0) return [];
    const configuredOrder = (languageSetting ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length > 0 && s !== "all");

    const byLang = new Map<string, { label: string; items: SubtitleOption[] }>();
    for (const sub of results) {
      const key = sub.language.trim().toLowerCase() || "unknown";
      const existing = byLang.get(key);
      if (existing) {
        existing.items.push(sub);
      } else {
        byLang.set(key, { label: sub.language || "Unknown", items: [sub] });
      }
    }

    const rankOf = (key: string) => {
      const idx = configuredOrder.findIndex(
        (cfg) => cfg === key || key.startsWith(cfg) || cfg.startsWith(key),
      );
      return idx >= 0 ? idx : Number.MAX_SAFE_INTEGER;
    };

    return Array.from(byLang.entries())
      .sort(([ka, va], [kb, vb]) => {
        const ra = rankOf(ka);
        const rb = rankOf(kb);
        if (ra !== rb) return ra - rb;
        return va.label.localeCompare(vb.label);
      })
      .map(([key, group]) => ({ key, ...group }));
  }, [results, languageSetting]);

  const toggleLangGroup = useCallback((key: string) => {
    setCollapsedLangs((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const renderSubtitleCard = (sub: SubtitleOption, isBestInGroup: boolean) => {
    const downloading = downloadingId === sub.id;
    const downloadedPath =
      savedSubPaths[sub.id] ?? downloadedByUrl[sub.download_url];
    const isDownloaded = Boolean(downloadedPath);
    return (
      <div
        key={sub.id}
        className={cn(
          "flex items-center gap-2.5 rounded-lg border px-2.5 py-2",
          isDownloaded
            ? "border-emerald-500/25 bg-emerald-500/[0.06]"
            : "border-white/5 bg-white/[0.03]",
        )}
      >
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 break-words text-[12px] font-medium leading-snug text-zinc-100">
            {sub.release_name}
          </p>
          {(isBestInGroup || sub.is_hi) && (
            <div className="mt-1 flex items-center gap-1.5">
              {isBestInGroup && (
                <span className="rounded border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-px text-[10px] font-medium text-emerald-300">
                  Best match
                </span>
              )}
              {sub.is_hi && (
                <span className="rounded border border-white/10 px-1.5 py-px text-[10px] font-medium text-zinc-400">
                  HI
                </span>
              )}
            </div>
          )}
        </div>

        {isDownloaded && downloadedPath ? (
          <Tooltip content="Downloaded — open in folder" side="left">
            <button
              type="button"
              onClick={() => void api.openInExplorer(downloadedPath)}
              aria-label={`Open ${sub.language} subtitle in location`}
              className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/15 text-emerald-300 transition-colors hover:border-emerald-400/50 hover:bg-emerald-500/25"
            >
              <FolderOpen className="h-3.5 w-3.5" strokeWidth={1.75} />
            </button>
          </Tooltip>
        ) : (
          <Tooltip content="Download and play" side="left">
            <button
              type="button"
              onClick={() => void handleDownload(sub)}
              disabled={downloadingId !== null}
              aria-label={`Download and play this ${sub.language} subtitle`}
              className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border border-white/10 bg-white/[0.04] text-zinc-200 transition-colors hover:border-white/20 hover:bg-white/[0.09] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {downloading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} />
              ) : (
                <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
              )}
            </button>
          </Tooltip>
        )}
      </div>
    );
  };

  const panelTitle =
    view === "search" ? "Find subtitles" : view === "style" ? "Subtitle style" : "Subtitles";
  const header =
    view === "tracks" ? (
      <h2 className="flex min-w-0 items-center gap-2 px-1.5 text-[13px] font-medium text-zinc-100">
        <Captions className="h-4 w-4 shrink-0 text-zinc-400" strokeWidth={1.75} />
        <span className="truncate">Subtitles</span>
      </h2>
    ) : (
      <div className="flex min-w-0 items-center gap-1">
        <Tooltip content="Back (Esc)" side="top">
          <button
            type="button"
            onClick={() => setView("tracks")}
            aria-label="Back to subtitle tracks"
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none"
          >
            <ArrowLeft className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </Tooltip>
        <h2 className="flex min-w-0 items-center gap-2 text-[13px] font-medium text-zinc-100">
          {view === "search" ? (
            <Search className="h-4 w-4 shrink-0 text-zinc-400" strokeWidth={1.75} />
          ) : (
            <Palette className="h-4 w-4 shrink-0 text-zinc-400" strokeWidth={1.75} />
          )}
          <span className="truncate">{panelTitle}</span>
        </h2>
      </div>
    );

  return (
    <PlayerDockedPanel
      onClose={onClose}
      closeLabel="Close subtitles panel"
      bodyRole="dialog"
      bodyLabel={panelTitle}
      header={header}
    >
      {view === "tracks" && (
          <>
            <div className="mb-3 grid grid-cols-2 gap-2">
              <button type="button" onClick={onAddFile} className={actionButton}>
                <FilePlus className="h-4 w-4 text-zinc-400" strokeWidth={1.75} />
                Add file…
              </button>
              <Tooltip
                content={searchDisabledReason ?? "Search SubDL for subtitles"}
                side="top"
                className="w-full"
              >
                <button
                  type="button"
                  onClick={openSearch}
                  disabled={!!searchDisabledReason}
                  className={cn(actionButton, "w-full")}
                >
                  <Search className="h-4 w-4 text-zinc-400" strokeWidth={1.75} />
                  Find subtitles
                </button>
              </Tooltip>
            </div>

            {tracks.length === 0 && (
              <p className="mb-3 rounded-lg border border-white/5 bg-white/[0.03] px-3 py-3 text-xs text-zinc-400">
                No subtitle tracks for this video.
              </p>
            )}

            <div
              role="listbox"
              aria-label="Subtitle tracks"
              aria-activedescendant={
                selectedSid != null ? `subtitle-track-${selectedSid}` : "subtitle-track-off"
              }
              className="flex flex-col gap-1"
            >
              {tracks.map((track) => {
                const selected = selectedSid === track.id;
                return (
                  <button
                    key={track.id}
                    id={`subtitle-track-${track.id}`}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => onSelect(track.id)}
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
                    {selected && (
                      <Check className="h-4 w-4 shrink-0 text-emerald-400" strokeWidth={2} />
                    )}
                  </button>
                );
              })}

              <button
                id="subtitle-track-off"
                type="button"
                role="option"
                aria-selected={offSelected}
                onClick={() => onSelect("no")}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-none",
                  offSelected
                    ? "border-emerald-500/40 bg-emerald-500/10"
                    : "border-white/5 bg-white/[0.03] hover:border-white/10 hover:bg-white/[0.06]",
                )}
              >
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      "block truncate text-[13px] font-medium",
                      offSelected ? "text-emerald-200" : "text-zinc-100",
                    )}
                  >
                    Off
                  </span>
                  <span className="mt-0.5 block truncate text-[11px] text-zinc-400">
                    Hide subtitles
                  </span>
                </span>
                {offSelected && (
                  <Check className="h-4 w-4 shrink-0 text-emerald-400" strokeWidth={2} />
                )}
              </button>
            </div>

            <div className="mt-4 rounded-lg border border-white/5 bg-white/[0.03] px-3 py-2.5">
              <div className="mb-2 flex items-center justify-between gap-3">
                <span className="text-[13px] font-medium text-zinc-100">Subtitle delay</span>
                <button
                  type="button"
                  onClick={onDelayReset}
                  disabled={delayMs === 0}
                  className={cn(quietButton, "h-7 px-2")}
                >
                  Reset
                </button>
              </div>
              <div className="flex items-center justify-between gap-1.5">
                <button
                  type="button"
                  onClick={() => onDelayChange(-1000)}
                  disabled={delayMs <= -DELAY_LIMIT_MS}
                  className={delayStepButton}
                >
                  −1 s
                </button>
                <button
                  type="button"
                  onClick={() => onDelayChange(-100)}
                  disabled={delayMs <= -DELAY_LIMIT_MS}
                  className={delayStepButton}
                >
                  −0.1 s
                </button>
                <span
                  aria-live="polite"
                  className="min-w-0 flex-1 text-center text-[13px] font-medium tabular-nums text-zinc-100"
                >
                  {formatDelay(delayMs)}
                </span>
                <button
                  type="button"
                  onClick={() => onDelayChange(100)}
                  disabled={delayMs >= DELAY_LIMIT_MS}
                  className={delayStepButton}
                >
                  +0.1 s
                </button>
                <button
                  type="button"
                  onClick={() => onDelayChange(1000)}
                  disabled={delayMs >= DELAY_LIMIT_MS}
                  className={delayStepButton}
                >
                  +1 s
                </button>
              </div>
              <p className="mt-2 text-[11px] text-zinc-500">
                Positive values show subtitles later. Saved for this video.
              </p>

              <div className="mt-2.5 border-t border-white/5 pt-2.5">
                {syncingSubtitle ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="flex items-center gap-1.5 text-zinc-200">
                        <Loader2 className="h-3 w-3 animate-spin text-emerald-400" strokeWidth={2} />
                        {syncProgress?.detail ?? "Syncing subtitles…"}
                      </span>
                      <span className="tabular-nums text-zinc-400">
                        {syncProgress ? `${syncProgress.percent}%` : ""}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full rounded-full bg-emerald-500 transition-all duration-200"
                        style={{ width: `${Math.max(4, syncProgress?.percent ?? 0)}%` }}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={onCancelSync}
                      className={cn(
                        actionButton,
                        "h-7 w-full border-amber-500/30 bg-amber-500/10 text-[11px] text-amber-200 hover:bg-amber-500/15",
                      )}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <Tooltip
                      content={syncDisabledReason ?? "Align subtitle timing to the audio track"}
                      side="top"
                      className="flex-1"
                    >
                      <button
                        type="button"
                        onClick={() => onAutoSync(false)}
                        disabled={!canSyncSubtitle}
                        className={cn(actionButton, "h-8 w-full")}
                      >
                        <Wand2 className="h-3.5 w-3.5 text-emerald-400" strokeWidth={1.75} />
                        Auto-sync to audio
                      </button>
                    </Tooltip>

                    {canRevertSync && (
                      <Tooltip content="Restore original subtitle timing" side="top">
                        <button
                          type="button"
                          onClick={onRevertSync}
                          aria-label="Revert subtitle sync"
                          className={cn(quietButton, "h-8 border border-white/5 bg-white/[0.03] px-2")}
                        >
                          <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
                        </button>
                      </Tooltip>
                    )}
                  </div>
                )}

                {!syncingSubtitle && canSyncSubtitle && hasEmbeddedReference && (
                  <button
                    type="button"
                    onClick={() => onAutoSync(true)}
                    className="mt-1.5 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-white/5 bg-white/[0.02] px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:border-white/10 hover:bg-white/[0.05] hover:text-white"
                  >
                    Instant sync to embedded track
                  </button>
                )}

                {lastSyncSummary && (
                  <p className="mt-1.5 text-[11px] text-emerald-400">{lastSyncSummary}</p>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setView("style")}
              className="mt-3 flex w-full cursor-pointer items-center gap-3 rounded-lg border border-white/5 bg-white/[0.03] px-3 py-2.5 text-left transition-colors hover:border-white/10 hover:bg-white/[0.06] focus-visible:outline-none"
            >
              <Palette className="h-4 w-4 shrink-0 text-zinc-400" strokeWidth={1.75} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-zinc-100">
                  Subtitle style
                </span>
                <span className="mt-0.5 block truncate text-[11px] text-zinc-400">
                  Font, weight, size, colours, outline, position
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500" strokeWidth={1.75} />
            </button>

            <p className="mt-auto pt-4 text-[11px] text-zinc-500">
              Press C to cycle subtitles · Esc to close
            </p>
          </>
        )}

        {view === "style" && (
          <>
            {style ? (
              <SubtitleStyleControls
                compact
                value={style}
                onChange={onStyleChange}
                onReset={onStyleReset}
                languageSetting={languageSetting}
              />
            ) : (
              <p className="flex items-center gap-2 px-1 py-3 text-xs text-zinc-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} />
                Loading subtitle style…
              </p>
            )}
            <p className="mt-auto pt-4 text-[11px] text-zinc-500">
              Changes apply live and are saved for every video.
            </p>
          </>
        )}

        {view === "search" && (
          <>
            <div className="mb-3 flex items-center justify-between gap-3">
              <p className="min-w-0 truncate text-xs text-zinc-400">
                {searchDisabledReason ?? "Results from SubDL for this video."}
              </p>
              {!searchDisabledReason && (
                <Tooltip content="Search SubDL again (ignore the cache)" side="top" className="shrink-0">
                  <button
                    type="button"
                    onClick={() => void runSearch(true)}
                    disabled={searching}
                    className={cn(quietButton, "shrink-0 border border-white/5 bg-white/[0.03]")}
                  >
                    <RefreshCw
                      className={cn("h-3.5 w-3.5", searching && "animate-spin")}
                      strokeWidth={1.75}
                    />
                    Refresh
                  </button>
                </Tooltip>
              )}
            </div>

            {searchDisabledReason ? (
              <p className="rounded-lg border border-white/5 bg-white/[0.03] px-3 py-3 text-xs text-zinc-400">
                {searchDisabledReason}
              </p>
            ) : searching && results === null ? (
              <p className="flex items-center gap-2 px-1 py-3 text-xs text-zinc-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} />
                Searching SubDL…
              </p>
            ) : searchError ? (
              <p className="break-words rounded-lg border border-red-500/25 bg-red-500/[0.07] px-3 py-3 text-xs text-red-200">
                {searchError}
              </p>
            ) : results !== null && results.length === 0 ? (
              <p className="rounded-lg border border-white/5 bg-white/[0.03] px-3 py-3 text-xs text-zinc-400">
                No subtitles found for this video.
              </p>
            ) : results !== null ? (
              <div className="flex flex-col gap-2">
                {languageGroups.map((group) => {
                  const isCollapsed = Boolean(collapsedLangs[group.key]);
                  return (
                    <div key={group.key} className="flex flex-col gap-1">
                      <button
                        type="button"
                        onClick={() => toggleLangGroup(group.key)}
                        className="flex w-full cursor-pointer items-center justify-between rounded-md px-1.5 py-1 text-left text-[11px] font-semibold uppercase tracking-wider text-zinc-400 transition-colors hover:bg-white/[0.04] hover:text-zinc-200"
                      >
                        <span className="flex items-center gap-1.5">
                          {isCollapsed ? (
                            <ChevronRight className="h-3.5 w-3.5 text-zinc-500" strokeWidth={1.75} />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5 text-zinc-500" strokeWidth={1.75} />
                          )}
                          <span>{group.label}</span>
                        </span>
                        <span className="tabular-nums text-[10px] font-medium text-zinc-500">
                          {group.items.length}
                        </span>
                      </button>
                      {!isCollapsed && (
                        <div className="flex flex-col gap-1">
                          {group.items.map((sub, idx) =>
                            renderSubtitleCard(sub, idx === 0),
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : null}

            <p className="mt-auto pt-4 text-[11px] text-zinc-500">
              Powered by SubDL · Languages are configured in Settings
            </p>
          </>
        )}
    </PlayerDockedPanel>
  );
}
