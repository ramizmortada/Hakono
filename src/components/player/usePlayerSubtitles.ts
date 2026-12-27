import { useCallback, useEffect, useMemo, useState } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";

import { api } from "@/lib/api";
import type { SubtitleOption, SubtitleSyncProgress } from "@/types";
import { playerApi, playerCommands, type PlayerSnapshot } from "@/lib/player/api";
import type { ToastContent } from "@/components/ui/toast";
import {
  SUBTITLE_EXTENSIONS,
  dirName,
  errorText,
  fileName,
  isHttpUrl,
  isSubtitleFile,
  normalizePath,
} from "./playerWindowHelpers";

type Setter<T> = Dispatch<SetStateAction<T>>;
type DragSources = { webview: boolean; catcher: boolean };

export interface PlayerSubtitlesParams {
  snap: PlayerSnapshot | null;
  setSnap: Setter<PlayerSnapshot | null>;
  snapRef: RefObject<PlayerSnapshot | null>;
  currentPath: string | null;
  setDragSources: Setter<DragSources>;
  showNotice: (text: string) => void;
  showToast: (input: ToastContent) => void;
  onDelayReset: () => void;
  wake: () => void;
}

export interface PlayerSubtitlesResult {
  handlePickSubtitleFile: () => Promise<void>;
  handleSearchSubtitles: (forceRefresh: boolean) => Promise<SubtitleOption[]>;
  handleDownloadSubtitle: (option: SubtitleOption) => Promise<string>;
  subtitleSearchFile: string | null;
  searchDisabledReason: string | null;
  canSyncSubtitle: boolean;
  syncDisabledReason: string | null;
  hasEmbeddedReference: boolean;
  syncingSubtitle: boolean;
  syncProgress: SubtitleSyncProgress | null;
  canRevertSync: boolean;
  lastSyncSummary: string | null;
  handleAutoSyncSubtitle: (preferEmbedded?: boolean) => Promise<void>;
  handleCancelSyncSubtitle: () => void;
  handleRevertSyncSubtitle: () => Promise<void>;
}

/**
 * Subtitle add / find (C3) and file-drop handling for `PlayerWindow`:
 * SubDL search and download targets, adding subtitle files to mpv, and the
 * drop listeners (`player://files-dropped`, `player://files-drag`, webview
 * drag-drop). Hooks run unconditionally in the same order as the original
 * inline block; state stays owned by `PlayerWindow`.
 */
export function usePlayerSubtitles(
  params: PlayerSubtitlesParams,
): PlayerSubtitlesResult {
  const {
    snap,
    setSnap,
    snapRef,
    currentPath,
    setDragSources,
    showNotice,
    showToast,
    onDelayReset,
    wake,
  } = params;

  // ----- Subtitles: add / find (C3) -----------------------------------------
  /** Local video file used for SubDL search + download (streams carry the torrent's / direct download's file in playback.filePath). */
  const playableSearchPath = useMemo(() => {
    const playbackFile = snap?.playback?.filePath ?? null;
    if (playbackFile) return playbackFile;
    const local = snap?.path ?? currentPath;
    if (local && !isHttpUrl(local)) return local;
    return null;
  }, [snap?.playback?.filePath, snap?.path, currentPath]);
  /** Search/download target: streams without a local file send "" and rely on TMDB context. */
  const subtitleSearchFile = useMemo(
    () => (playableSearchPath ? playableSearchPath.replace(/\.part$/i, "") : ""),
    [playableSearchPath],
  );
  const subtitlePlayback = snap?.playback ?? null;
  const subtitleSearchEnabled =
    !!playableSearchPath ||
    subtitlePlayback?.mediaItemId != null ||
    subtitlePlayback?.tmdbId != null;
  const searchDisabledReason = subtitleSearchEnabled
    ? null
    : "Subtitle search is not available for this stream.";

  /**
   * `sub-add`s a subtitle file into the running mpv (`select` switches to it
   * now). A file that is already loaded as an external track is not added
   * again — it is simply selected (when `select`) and reported as success.
   */
  const addSubtitleFile = useCallback(async (filePath: string, select: boolean): Promise<boolean> => {
    const current = snapRef.current;
    if (!current || !current.loaded || current.error) return false;
    const wanted = normalizePath(filePath);
    const existing = current.trackList.find(
      (track) =>
        track.type === "sub" &&
        track.external === true &&
        typeof track["external-filename"] === "string" &&
        normalizePath(track["external-filename"]) === wanted,
    );
    try {
      if (existing) {
        if (select) {
          setSnap((prev) => (prev ? { ...prev, sid: existing.id } : prev));
          await playerApi.command(playerCommands.selectSubtitle(existing.id));
        }
        return true;
      }
      await playerApi.command(
        playerCommands.addSubtitle(filePath, select ? "select" : "auto", fileName(filePath)),
      );
      return true;
    } catch {
      return false;
    }
  }, []);

  const handlePickSubtitleFile = useCallback(async () => {
    const local = playableSearchPath;
    try {
      const selected = await openDialog({
        multiple: false,
        directory: false,
        title: "Add subtitle file",
        defaultPath: local ? dirName(local) : undefined,
        filters: [{ name: "Subtitles", extensions: SUBTITLE_EXTENSIONS }],
      });
      if (typeof selected !== "string") return;
      const added = await addSubtitleFile(selected, true);
      showNotice(added ? `Subtitles: ${fileName(selected)}` : "Could not add the subtitle file");
    } catch (err) {
      showToast(errorText(err));
    }
  }, [addSubtitleFile, playableSearchPath, showNotice, showToast]);

  const handleSearchSubtitles = useCallback(
    async (forceRefresh: boolean): Promise<SubtitleOption[]> => {
      const playback = snapRef.current?.playback ?? null;
      if (!subtitleSearchFile && playback?.mediaItemId == null && playback?.tmdbId == null) {
        throw new Error("Subtitle search is not available for this stream.");
      }
      return api.searchSubtitles({
        mediaId: playback?.mediaItemId ?? null,
        tmdbId: playback?.tmdbId ?? null,
        mediaType: playback?.mediaType ?? null,
        filePath: subtitleSearchFile,
        season: playback?.season || null,
        episode: playback?.episode || null,
        forceRefresh,
      });
    },
    [subtitleSearchFile],
  );

  const handleDownloadSubtitle = useCallback(
    async (option: SubtitleOption): Promise<string> => {
      const playback = snapRef.current?.playback ?? null;
      if (!subtitleSearchFile && playback?.mediaItemId == null && playback?.tmdbId == null) {
        throw new Error("Subtitle search is not available for this stream.");
      }
      const saved = await api.downloadSubtitle({
        mediaId: playback?.mediaItemId ?? null,
        filePath: subtitleSearchFile,
        downloadUrl: option.download_url,
        language: option.language,
        season: playback?.season || null,
        episode: playback?.episode || null,
        title: snapRef.current?.title ?? null,
      });
      const added = await addSubtitleFile(saved, true);
      showNotice(added ? `Subtitles: ${fileName(saved)}` : "Could not add the subtitle file");
      void emit("player://library-changed").catch(() => {});
      return saved;
    },
    [addSubtitleFile, subtitleSearchFile, showNotice],
  );

  // ----- File drops (C3) ------------------------------------------------------
  const setDragSource = useCallback(
    (source: "webview" | "catcher", active: boolean) => {
      setDragSources((prev) => (prev[source] === active ? prev : { ...prev, [source]: active }));
      if (active) wake();
    },
    [wake],
  );

  /** Handles files dropped anywhere on the player: subtitle files are added (first selected). */
  const handleDroppedPaths = useCallback(
    (paths: string[]) => {
      setDragSources({ webview: false, catcher: false });
      const subs = paths.filter(isSubtitleFile);
      if (subs.length === 0) {
        showNotice("Drop a subtitle file (.srt, .ass, .vtt)");
        return;
      }
      const current = snapRef.current;
      if (!current || !current.loaded || current.error) {
        showNotice("Open a video before adding subtitles");
        return;
      }
      // A file dropped twice in one gesture is one file.
      const seen = new Set<string>();
      const unique = subs.filter((path) => {
        const key = normalizePath(path);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      void (async () => {
        let added = 0;
        for (let i = 0; i < unique.length; i++) {
          if (await addSubtitleFile(unique[i], i === 0)) added += 1;
        }
        if (added > 0) showNotice(`Subtitles: ${fileName(unique[0])}`);
        else showNotice("Could not add the subtitle file");
      })();
    },
    [addSubtitleFile, showNotice],
  );

  // The video area is the native host, whose drop target reports through
  // player://files-dropped / player://files-drag; the header, footer and
  // panels are the webview itself (onDragDropEvent). Both forward here.
  useEffect(() => {
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];
    const track = (promise: Promise<UnlistenFn>) => {
      promise
        .then((fn) => {
          if (disposed) fn();
          else unlisteners.push(fn);
        })
        .catch(() => {});
    };
    track(
      listen<string[]>("player://files-dropped", (event) => {
        setDragSource("catcher", false);
        handleDroppedPaths(Array.isArray(event.payload) ? event.payload : []);
      }),
    );
    track(
      listen<{ active: boolean }>("player://files-drag", (event) => {
        setDragSource("catcher", !!event.payload?.active);
      }),
    );
    track(
      getCurrentWebview().onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setDragSource("webview", true);
        } else if (payload.type === "leave") {
          setDragSource("webview", false);
        } else if (payload.type === "drop") {
          setDragSource("webview", false);
          handleDroppedPaths(payload.paths ?? []);
        }
      }),
    );
    return () => {
      disposed = true;
      for (const fn of unlisteners) fn();
    };
  }, [handleDroppedPaths, setDragSource]);
  const [syncingSubtitle, setSyncingSubtitle] = useState(false);
  const [syncProgress, setSyncProgress] = useState<SubtitleSyncProgress | null>(null);
  const [canRevertSync, setCanRevertSync] = useState(false);
  const [lastSyncSummary, setLastSyncSummary] = useState<string | null>(null);

  const activeExternalSub = useMemo(() => {
    if (!snap || snap.sid == null) return null;
    const track = snap.trackList.find(
      (t) =>
        t.type === "sub" &&
        t.id === snap.sid &&
        t.external === true &&
        typeof t["external-filename"] === "string",
    );
    return track ?? null;
  }, [snap]);

  const activeExternalPath = activeExternalSub?.["external-filename"] ?? null;
  const isSyncableFormat = useMemo(() => {
    if (!activeExternalPath) return false;
    return /\.(srt|vtt)$/i.test(activeExternalPath);
  }, [activeExternalPath]);

  const syncVideoPath = useMemo(() => {
    const playbackFile = snap?.playback?.filePath ?? null;
    if (playbackFile) return playbackFile;
    return snap?.path ?? currentPath ?? null;
  }, [snap?.playback?.filePath, snap?.path, currentPath]);

  const embeddedTextSubIndex = useMemo(() => {
    if (!snap) return null;
    const embeddedSubs = snap.trackList.filter(
      (t) => t.type === "sub" && !t.external,
    );
    const TEXT_CODECS = new Set([
      "subrip",
      "srt",
      "ass",
      "ssa",
      "webvtt",
      "mov_text",
      "text",
    ]);
    const idx = embeddedSubs.findIndex((t) =>
      t.codec ? TEXT_CODECS.has(t.codec.toLowerCase()) : false,
    );
    return idx >= 0 ? idx : null;
  }, [snap]);

  const selectedAudioStreamIndex = useMemo(() => {
    if (!snap || snap.aid == null) return null;
    const audioTracks = snap.trackList.filter((t) => t.type === "audio");
    const idx = audioTracks.findIndex((t) => t.id === snap.aid);
    return idx >= 0 ? idx : null;
  }, [snap]);

  const canSyncSubtitle = !!syncVideoPath && !!activeExternalPath && isSyncableFormat;
  const syncDisabledReason = useMemo(() => {
    if (!activeExternalPath) return "Select an external .srt or .vtt subtitle track to auto-sync.";
    if (!isSyncableFormat) return "Auto-sync supports .srt and .vtt subtitle files.";
    if (!syncVideoPath) return "No video source available for syncing.";
    return null;
  }, [activeExternalPath, isSyncableFormat, syncVideoPath]);

  useEffect(() => {
    setLastSyncSummary(null);
    if (!activeExternalPath || !isSyncableFormat) {
      setCanRevertSync(false);
      return;
    }
    let cancelled = false;
    void api
      .hasSubtitleSyncBackup(activeExternalPath)
      .then((has) => {
        if (!cancelled) setCanRevertSync(has);
      })
      .catch(() => {
        if (!cancelled) setCanRevertSync(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeExternalPath, isSyncableFormat]);

  const reloadExternalTrack = useCallback(
    async (trackId: number, path: string, title?: string | null) => {
      try {
        await playerApi.command(playerCommands.removeSubtitle(trackId));
      } catch {
        // Ignore if track was already removed; sub-add below will load & select it.
      }
      await playerApi.command(
        playerCommands.addSubtitle(path, "select", title ?? fileName(path)),
      );
    },
    [],
  );

  const handleAutoSyncSubtitle = useCallback(
    async (preferEmbedded = false) => {
      if (!syncVideoPath || !activeExternalPath || !activeExternalSub || syncingSubtitle) {
        return;
      }
      setSyncingSubtitle(true);
      setSyncProgress({ stage: "starting", percent: 0, detail: "Preparing…" });
      let unlisten: UnlistenFn | null = null;
      try {
        unlisten = await listen<SubtitleSyncProgress>("subtitle-sync-progress", (event) => {
          if (event.payload) setSyncProgress(event.payload);
        });
        const res = await api.syncSubtitle({
          videoPath: syncVideoPath,
          subtitlePath: activeExternalPath,
          audioStreamIndex: selectedAudioStreamIndex,
          referenceSubStreamIndex:
            preferEmbedded && embeddedTextSubIndex != null
              ? embeddedTextSubIndex
              : null,
          durationMs:
            snap?.durationMs != null ? Math.round(snap.durationMs) : null,
        });
        onDelayReset();
        await reloadExternalTrack(
          activeExternalSub.id,
          activeExternalPath,
          activeExternalSub.title,
        );
        setCanRevertSync(res.canRevert);
        const shiftSec = res.averageShiftMs / 1000;
        const shiftLabel =
          Math.abs(shiftSec) < 0.05
            ? "0.0 s"
            : `${shiftSec > 0 ? "+" : "−"}${Math.abs(shiftSec).toFixed(1)} s`;
        const summary =
          res.splitCount > 0
            ? `Synced (${shiftLabel}, ${res.splitCount} cut${res.splitCount === 1 ? "" : "s"})`
            : `Synced (${shiftLabel})`;
        setLastSyncSummary(summary);
        showNotice(`Subtitles synced (${shiftLabel})`);
      } catch (err) {
        const msg = errorText(err);
        if (!msg.toLowerCase().includes("cancelled")) {
          showToast(`Subtitle sync failed: ${msg}`);
        } else {
          showNotice("Subtitle sync cancelled");
        }
      } finally {
        if (unlisten) unlisten();
        setSyncingSubtitle(false);
        setSyncProgress(null);
      }
    },
    [
      syncVideoPath,
      activeExternalPath,
      activeExternalSub,
      syncingSubtitle,
      selectedAudioStreamIndex,
      embeddedTextSubIndex,
      snap?.durationMs,
      onDelayReset,
      reloadExternalTrack,
      showNotice,
      showToast,
    ],
  );

  const handleCancelSyncSubtitle = useCallback(() => {
    void api.cancelSubtitleSync();
  }, []);

  const handleRevertSyncSubtitle = useCallback(async () => {
    if (!activeExternalPath || !activeExternalSub || syncingSubtitle) return;
    try {
      await api.revertSubtitleSync(activeExternalPath);
      onDelayReset();
      await reloadExternalTrack(
        activeExternalSub.id,
        activeExternalPath,
        activeExternalSub.title,
      );
      setCanRevertSync(false);
      setLastSyncSummary(null);
      showNotice("Reverted subtitle timing");
    } catch (err) {
      showToast(`Could not revert subtitle: ${errorText(err)}`);
    }
  }, [
    activeExternalPath,
    activeExternalSub,
    syncingSubtitle,
    onDelayReset,
    reloadExternalTrack,
    showNotice,
    showToast,
  ]);

  return {
    handlePickSubtitleFile,
    handleSearchSubtitles,
    handleDownloadSubtitle,
    subtitleSearchFile,
    searchDisabledReason,
    canSyncSubtitle,
    syncDisabledReason,
    hasEmbeddedReference: embeddedTextSubIndex != null,
    syncingSubtitle,
    syncProgress,
    canRevertSync,
    lastSyncSummary,
    handleAutoSyncSubtitle,
    handleCancelSyncSubtitle,
    handleRevertSyncSubtitle,
  };
}
