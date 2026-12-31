import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, assetUrl } from "@/lib/api";
import type { BookAudioProgress } from "@/types";
import { clampAudioRate } from "@/lib/reader/audio/format";
import {
  buildTimeline,
  buildTimelineChapters,
  locateGlobalTime,
  timelineIsComplete,
  timelineTotal,
  toGlobalTime,
} from "@/lib/reader/audio/playlist";
import {
  nextChapterStartSecs,
  previousChapterStartSecs,
} from "@/lib/reader/audio/chapters";
import { chaptersFromProbe } from "@/lib/reader/audio/sources";
import type {
  AudioChapterRange,
  PlaylistPart,
  PlaylistPartTiming,
  ReaderAudioSource,
  TimelineChapter,
} from "@/lib/reader/audio/types";

const SAVE_INTERVAL_MS = 5000;
const POSITION_REPORT_STEP = 0.2;

/** Resume a part at the saved position unless `startSecs` overrides it. */
interface LoadPartOptions {
  startSecs?: number | null;
  resume?: boolean;
  autoplay?: boolean;
}

export interface UseAudioBookSourceOptions {
  mediaId: number;
  /** Ordered audio parts of the book (natural sort already applied). */
  parts: PlaylistPart[];
  /** Part to open first (the window's audio file, when opened from one). */
  preferredPartPath?: string | null;
  /** Fallback rate when the book has no saved progress yet. */
  initialRate?: number;
  initialVolume?: number;
  initialMuted?: boolean;
  onProgressSaved?: () => void;
}

export interface AudioBookEngine {
  /** Transport contract consumed by the audio dock. */
  source: ReaderAudioSource;
  /** Parts placed on the continuous timeline (durations may still be loading). */
  timeline: PlaylistPartTiming[];
  timelineComplete: boolean;
  /** Chapters in the same time space as source.position/duration. */
  chapters: TimelineChapter[];
  activePartIndex: number;
  activeChapterIndex: number;
  finished: boolean;
  selectPart(index: number): void;
  retry(): void;
  flushSave(): Promise<void>;
}

function finiteDuration(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}

function friendlyError(err: unknown): string {
  if (typeof err === "string" && err.trim()) return err;
  if (err instanceof Error && err.message.trim()) return err.message;
  return "The audio file could not be prepared.";
}

function mediaErrorMessage(error: MediaError | null): string {
  switch (error?.code) {
    case 1: // MEDIA_ERR_ABORTED
      return "Playback was interrupted before the file loaded.";
    case 2: // MEDIA_ERR_NETWORK
      return "The audio file could not be read from disk.";
    case 3: // MEDIA_ERR_DECODE
      return "This audio file could not be decoded.";
    case 4: // MEDIA_ERR_SRC_NOT_SUPPORTED
      return "This audio file is missing or its format is not supported.";
    default:
      return "This audio file could not be played.";
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

export function useAudioBookSource({
  mediaId,
  parts,
  preferredPartPath = null,
  initialRate = 1,
  initialVolume = 1,
  initialMuted = false,
  onProgressSaved,
}: UseAudioBookSourceOptions): AudioBookEngine {
  const partsSignature = parts
    .map((p) => `${p.filePath}\u0000${p.fileName}\u0000${p.durationSecs ?? ""}`)
    .join("\u0001");

  // Stable parts list + one-shot initial values read by effects/async flows.
  const stableParts = useMemo<PlaylistPart[]>(
    () =>
      parts.map((p) => ({
        filePath: p.filePath,
        fileName: p.fileName,
        durationSecs: p.durationSecs ?? null,
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [partsSignature],
  );
  const preferredPartPathRef = useRef(preferredPartPath);
  preferredPartPathRef.current = preferredPartPath;
  const initialRateRef = useRef(initialRate);
  initialRateRef.current = initialRate;
  const onProgressSavedRef = useRef(onProgressSaved);
  onProgressSavedRef.current = onProgressSaved;

  const [activeIndex, setActiveIndex] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [localPosition, setLocalPosition] = useState(0);
  const [rate, setRateState] = useState(() => clampAudioRate(initialRate));
  const [volume, setVolumeState] = useState(() =>
    Number.isFinite(initialVolume) ? Math.min(1, Math.max(0, initialVolume)) : 1,
  );
  const [muted, setMutedState] = useState(initialMuted);
  const [finished, setFinishedState] = useState(false);
  const [durations, setDurations] = useState<Record<string, number>>({});
  const [chaptersByPath, setChaptersByPath] = useState<Record<string, AudioChapterRange[]>>({});

  // Refs mirror state so stable callbacks and audio events never read stale values.
  const elRef = useRef<HTMLAudioElement | null>(null);
  const mediaIdRef = useRef(mediaId);
  mediaIdRef.current = mediaId;
  const partsRef = useRef(stableParts);
  partsRef.current = stableParts;
  const activeIndexRef = useRef(-1);
  const activePathRef = useRef<string | null>(null);
  const loadedPathRef = useRef<string | null>(null);
  const wantPlayRef = useRef(false);
  const pendingSeekRef = useRef<number | null>(null);
  const loadTokenRef = useRef(0);
  const localPositionRef = useRef(0);
  const lastReportedRef = useRef(0);
  const rateRef = useRef(clampAudioRate(initialRate));
  const volumeRef = useRef(volume);
  const mutedRef = useRef(initialMuted);
  const playingRef = useRef(false);
  const finishedRef = useRef(false);
  const errorRef = useRef<string | null>(null);
  const durationsRef = useRef<Record<string, number>>({});
  const chaptersRef = useRef<TimelineChapter[]>([]);
  const timelineRef = useRef<PlaylistPartTiming[]>([]);
  const timelineCompleteRef = useRef(false);
  const lastSavedAtRef = useRef(0);
  const probedRef = useRef<Set<string>>(new Set());
  const suppressPauseSaveRef = useRef(false);

  const setPlayingBoth = useCallback((next: boolean) => {
    playingRef.current = next;
    setPlaying(next);
  }, []);
  const setFinishedBoth = useCallback((next: boolean) => {
    finishedRef.current = next;
    setFinishedState(next);
  }, []);
  const setErrorBoth = useCallback((next: string | null) => {
    errorRef.current = next;
    setError(next);
  }, []);
  const applyPosition = useCallback((secs: number) => {
    const p = Number.isFinite(secs) && secs > 0 ? secs : 0;
    localPositionRef.current = p;
    lastReportedRef.current = p;
    setLocalPosition(p);
  }, []);

  const recordDuration = useCallback((path: string, duration: number) => {
    const clean = finiteDuration(duration);
    if (clean == null) return;
    const rounded = Math.round(clean * 1000) / 1000;
    if (durationsRef.current[path] === rounded) return;
    durationsRef.current = { ...durationsRef.current, [path]: rounded };
    setDurations(durationsRef.current);
  }, []);

  // ----- timeline / chapters (derived) -------------------------------------

  const timeline = useMemo(
    () =>
      buildTimeline(
        stableParts.map((p) => ({
          ...p,
          durationSecs: durations[p.filePath] ?? p.durationSecs ?? null,
        })),
      ),
    [stableParts, durations],
  );
  const timelineComplete = timeline.length > 0 && timelineIsComplete(timeline);
  const totalDuration = timelineTotal(timeline);
  const activeTiming = activeIndex >= 0 ? timeline[activeIndex] : undefined;
  const activeLocalDuration: number | null = activeTiming
    ? durations[activeTiming.filePath] ?? activeTiming.durationSecs
    : null;

  const globalChapters = useMemo(
    () =>
      buildTimelineChapters(
        timeline,
        stableParts.map((p) => chaptersByPath[p.filePath] ?? null),
      ),
    [timeline, stableParts, chaptersByPath],
  );
  const localChapters = useMemo<TimelineChapter[]>(() => {
    if (!activeTiming) return [];
    const base = timeline[activeIndex];
    if (!base) return [];
    return buildTimelineChapters(
      [
        {
          ...base,
          startSecs: 0,
          endSecs: activeLocalDuration ?? 0,
          durationSecs: activeLocalDuration,
        },
      ],
      [chaptersByPath[activeTiming.filePath] ?? null],
    );
  }, [activeTiming, activeIndex, activeLocalDuration, timeline, chaptersByPath]);

  const viewChapters = timelineComplete ? globalChapters : localChapters;
  const viewPosition = timelineComplete
    ? toGlobalTime(timeline, activeIndex, localPosition)
    : localPosition;
  const viewDuration = timelineComplete ? totalDuration : activeLocalDuration;

  timelineRef.current = timeline;
  timelineCompleteRef.current = timelineComplete;
  chaptersRef.current = viewChapters;

  const activeChapterIndex = useMemo(() => {
    if (viewChapters.length === 0) return -1;
    let idx = -1;
    for (let i = 0; i < viewChapters.length; i++) {
      if (viewPosition >= viewChapters[i].startSecs) idx = i;
      else break;
    }
    return idx;
  }, [viewChapters, viewPosition]);

  // ----- progress saving ---------------------------------------------------

  const saveProgressFor = useCallback(
    async (path: string, position: number, duration: number | null, markFinished?: boolean) => {
      const dur = finiteDuration(duration);
      try {
        await api.saveBookAudioProgress({
          media_item_id: mediaIdRef.current,
          file_path: path,
          position_secs: Number.isFinite(position) ? Math.max(0, position) : 0,
          duration_secs: dur,
          playback_rate: rateRef.current,
          finished: markFinished ?? null,
        });
        onProgressSavedRef.current?.();
      } catch {
        // Progress saving must never interrupt playback.
      }
    },
    [],
  );

  const activeDurationOf = useCallback((path: string): number | null => {
    return finiteDuration(durationsRef.current[path]) ?? null;
  }, []);

  const saveActiveProgress = useCallback(
    async (opts?: { force?: boolean; finished?: boolean }) => {
      const path = activePathRef.current;
      const el = elRef.current;
      if (!path) return;
      const now = Date.now();
      if (!opts?.force && now - lastSavedAtRef.current < SAVE_INTERVAL_MS) return;
      lastSavedAtRef.current = now;
      const pos =
        el && loadedPathRef.current === path && el.readyState >= 1
          ? el.currentTime
          : localPositionRef.current;
      const duration = activeDurationOf(path) ?? finiteDuration(el?.duration);
      await saveProgressFor(path, pos, duration, opts?.finished);
    },
    [activeDurationOf, saveProgressFor],
  );

  const flushSave = useCallback(async () => {
    await saveActiveProgress({ force: true });
  }, [saveActiveProgress]);

  // ----- audio element + load/playback -------------------------------------

  const ensureAudio = useCallback((): HTMLAudioElement => {
    if (!elRef.current) {
      const el = new Audio();
      el.preload = "metadata";
      el.setAttribute("playsinline", "");
      elRef.current = el;
    }
    return elRef.current;
  }, []);

  const loadPart = useCallback(
    async (index: number, opts: LoadPartOptions = {}) => {
      const list = partsRef.current;
      const part = list[index];
      if (!part) return;
      const token = ++loadTokenRef.current;

      // Persist the part we are leaving before its refs are replaced.
      void saveActiveProgress({ force: true });
      if (opts.autoplay !== undefined) wantPlayRef.current = opts.autoplay;
      pendingSeekRef.current = null;
      suppressPauseSaveRef.current = true;
      loadedPathRef.current = null;
      activeIndexRef.current = index;
      activePathRef.current = part.filePath;
      setActiveIndex(index);
      setErrorBoth(null);
      setFinishedBoth(false);
      setPlayingBoth(false);
      setLoading(true);
      applyPosition(0);

      try {
        await api.prepareBookAudioFile(mediaIdRef.current, part.filePath);
      } catch (err) {
        if (token !== loadTokenRef.current) return;
        wantPlayRef.current = false;
        setLoading(false);
        setErrorBoth(friendlyError(err));
        return;
      }
      if (token !== loadTokenRef.current) return;

      let start = opts.startSecs ?? null;
      if (start == null && opts.resume) {
        try {
          const saved = await api.getBookAudioResumePosition(mediaIdRef.current, part.filePath);
          if (token !== loadTokenRef.current) return;
          if (Number.isFinite(saved) && saved > 0) start = saved;
        } catch {
          // Fall back to playing from the start.
        }
      }
      if (token !== loadTokenRef.current) return;

      const el = ensureAudio();
      pendingSeekRef.current = start;
      el.src = assetUrl(part.filePath);
      el.playbackRate = rateRef.current;
      el.volume = volumeRef.current;
      el.muted = mutedRef.current;
      loadedPathRef.current = part.filePath;
      el.load();
      suppressPauseSaveRef.current = true;
    },
    [applyPosition, ensureAudio, saveActiveProgress, setErrorBoth, setFinishedBoth, setPlayingBoth],
  );

  const play = useCallback(() => {
    const el = elRef.current;
    if (!el || !loadedPathRef.current) return;
    if (errorRef.current) {
      // Retry the current part when the user presses play on an error.
      const local = localPositionRef.current;
      void loadPart(activeIndexRef.current, {
        startSecs: local > 1 ? local : null,
        resume: true,
        autoplay: true,
      });
      return;
    }
    if (finishedRef.current) {
      // Finished files replay from the start.
      void loadPart(activeIndexRef.current, { startSecs: 0, autoplay: true });
      return;
    }
    wantPlayRef.current = true;
    void el.play().catch((err: unknown) => {
      if (isAbortError(err)) return;
      wantPlayRef.current = false;
    });
  }, [loadPart]);

  const pause = useCallback(() => {
    wantPlayRef.current = false;
    const el = elRef.current;
    if (el) el.pause();
  }, []);

  const toggle = useCallback(() => {
    const el = elRef.current;
    if (!el || !loadedPathRef.current) return;
    if (el.paused) play();
    else pause();
  }, [pause, play]);

  const getCurrentPosition = useCallback((): number => {
    const el = elRef.current;
    const idx = activeIndexRef.current;
    const local =
      el && loadedPathRef.current && el.readyState >= 1
        ? el.currentTime
        : localPositionRef.current;
    if (timelineCompleteRef.current) {
      return toGlobalTime(timelineRef.current, idx, local);
    }
    return local;
  }, []);

  const seekLocal = useCallback(
    (localSecs: number) => {
      const el = elRef.current;
      const target = Number.isFinite(localSecs) ? Math.max(0, localSecs) : 0;
      if (!el || !loadedPathRef.current) return;
      if (el.readyState < 1) {
        // Metadata has not arrived yet: apply the seek once it does.
        pendingSeekRef.current = target;
        applyPosition(target);
        return;
      }
      const dur = finiteDuration(el.duration);
      const bounded = dur != null ? Math.min(target, dur) : target;
      try {
        el.currentTime = bounded;
      } catch {
        pendingSeekRef.current = bounded;
      }
      if (finishedRef.current) setFinishedBoth(false);
      applyPosition(bounded);
    },
    [applyPosition, setFinishedBoth],
  );

  const seek = useCallback(
    (seconds: number) => {
      const el = elRef.current;
      const idx = activeIndexRef.current;
      const tl = timelineRef.current;
      if (!el || !loadedPathRef.current || idx < 0 || tl.length === 0) return;
      const target = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
      if (timelineCompleteRef.current) {
        const loc = locateGlobalTime(tl, target);
        if (loc.index < 0) return;
        if (loc.index === idx) {
          seekLocal(loc.localSecs);
        } else {
          void loadPart(loc.index, {
            startSecs: loc.localSecs,
            autoplay: wantPlayRef.current,
          });
        }
        return;
      }
      // Incomplete timeline: positions are local to the active part.
      seekLocal(target);
    },
    [loadPart, seekLocal],
  );

  const seekBy = useCallback(
    (deltaSeconds: number) => {
      if (!Number.isFinite(deltaSeconds)) return;
      seek(getCurrentPosition() + deltaSeconds);
    },
    [getCurrentPosition, seek],
  );

  const skipChapter = useCallback(
    (direction: -1 | 1) => {
      const chapters = chaptersRef.current;
      if (chapters.length === 0) return;
      const pos = getCurrentPosition();
      if (direction > 0) {
        const next = nextChapterStartSecs(chapters, pos);
        if (next != null) {
          seek(next);
          return;
        }
        // Last chapter: jump to the very end of the current part.
        const el = elRef.current;
        const dur = finiteDuration(el?.duration);
        if (dur != null) seekLocal(dur);
        return;
      }
      seek(previousChapterStartSecs(chapters, pos));
    },
    [getCurrentPosition, seek, seekLocal],
  );

  const setRate = useCallback(
    (next: number) => {
      const clamped = clampAudioRate(next);
      rateRef.current = clamped;
      setRateState(clamped);
      const el = elRef.current;
      if (el) el.playbackRate = clamped;
      void saveActiveProgress({ force: true });
    },
    [saveActiveProgress],
  );

  const setVolume = useCallback((next: number) => {
    const clamped = Number.isFinite(next) ? Math.min(1, Math.max(0, next)) : 1;
    volumeRef.current = clamped;
    setVolumeState(clamped);
    const el = elRef.current;
    if (el) el.volume = clamped;
  }, []);

  const toggleMute = useCallback(() => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMutedState(next);
    const el = elRef.current;
    if (el) el.muted = next;
  }, []);

  const selectPart = useCallback(
    (index: number) => {
      const list = partsRef.current;
      if (index < 0 || index >= list.length) return;
      if (
        index === activeIndexRef.current &&
        loadedPathRef.current === list[index].filePath &&
        !errorRef.current
      ) {
        return;
      }
      const autoplay = wantPlayRef.current;
      void loadPart(index, { resume: true, autoplay });
    },
    [loadPart],
  );

  const retry = useCallback(() => {
    // Preserve the play intent: a part that failed mid-playback resumes playing.
    void loadPart(activeIndexRef.current, { resume: true });
  }, [loadPart]);

  // Attach media events once per audio element.
  useEffect(() => {
    const el = ensureAudio();
    let disposed = false;

    const onLoadedMetadata = () => {
      if (disposed) return;
      const path = activePathRef.current;
      if (!path || loadedPathRef.current !== path) return;
      const dur = finiteDuration(el.duration);
      if (dur != null) recordDuration(path, dur);
      el.playbackRate = rateRef.current;
      suppressPauseSaveRef.current = false;
      const pending = pendingSeekRef.current;
      pendingSeekRef.current = null;
      if (pending != null && pending > 0) {
        const target = dur != null ? Math.min(pending, dur) : pending;
        try {
          el.currentTime = target;
        } catch {
          // Ignore: the seek bar shows metadata once the element is ready.
        }
        applyPosition(target);
      }
      setLoading(false);
      if (wantPlayRef.current) {
        void el.play().catch((err: unknown) => {
          if (isAbortError(err)) return;
          wantPlayRef.current = false;
        });
      }
    };

    const onDurationChange = () => {
      const path = activePathRef.current;
      if (!path) return;
      const dur = finiteDuration(el.duration);
      if (dur != null) recordDuration(path, dur);
    };

    const onTimeUpdate = () => {
      if (loadedPathRef.current !== activePathRef.current) return;
      applyPosition(el.currentTime);
      void saveActiveProgress();
    };

    const onPlay = () => {
      if (loadedPathRef.current !== activePathRef.current) return;
      wantPlayRef.current = true;
      setPlayingBoth(true);
      setLoading(false);
      if (finishedRef.current) setFinishedBoth(false);
    };

    const onPause = () => {
      if (loadedPathRef.current !== activePathRef.current) return;
      setPlayingBoth(false);
      // A pause fired while swapping sources must not overwrite the new
      // part's saved position with 0.
      if (suppressPauseSaveRef.current) return;
      void saveActiveProgress({ force: true });
    };

    const onPlaying = () => {
      setLoading(false);
    };
    const onCanPlay = () => {
      setLoading(false);
    };
    const onWaiting = () => {
      if (playingRef.current) setLoading(true);
    };
    const onSeeked = () => {
      if (loadedPathRef.current !== activePathRef.current) return;
      applyPosition(el.currentTime);
      void saveActiveProgress({ force: true });
    };

    const onEnded = () => {
      const path = activePathRef.current;
      if (!path || loadedPathRef.current !== path) return;
      const list = partsRef.current;
      const idx = activeIndexRef.current;
      const dur = finiteDuration(el.duration) ?? activeDurationOf(path);
      setPlayingBoth(false);
      if (idx >= 0 && idx < list.length - 1) {
        // Intermediate part finished: save it and roll into the next part.
        void saveProgressFor(path, dur ?? localPositionRef.current, dur, true);
        void loadPart(idx + 1, { startSecs: 0, autoplay: true });
      } else {
        wantPlayRef.current = false;
        if (dur != null) applyPosition(dur);
        setFinishedBoth(true);
        void saveProgressFor(path, dur ?? localPositionRef.current, dur, true);
      }
    };

    const onError = () => {
      if (!loadedPathRef.current) return;
      if (loadedPathRef.current !== activePathRef.current) return;
      suppressPauseSaveRef.current = false;
      setPlayingBoth(false);
      setLoading(false);
      setErrorBoth(mediaErrorMessage(el.error));
    };

    el.addEventListener("loadedmetadata", onLoadedMetadata);
    el.addEventListener("durationchange", onDurationChange);
    el.addEventListener("timeupdate", onTimeUpdate);
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("playing", onPlaying);
    el.addEventListener("canplay", onCanPlay);
    el.addEventListener("waiting", onWaiting);
    el.addEventListener("seeked", onSeeked);
    el.addEventListener("ended", onEnded);
    el.addEventListener("error", onError);
    return () => {
      disposed = true;
      el.removeEventListener("loadedmetadata", onLoadedMetadata);
      el.removeEventListener("durationchange", onDurationChange);
      el.removeEventListener("timeupdate", onTimeUpdate);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("playing", onPlaying);
      el.removeEventListener("canplay", onCanPlay);
      el.removeEventListener("waiting", onWaiting);
      el.removeEventListener("seeked", onSeeked);
      el.removeEventListener("ended", onEnded);
      el.removeEventListener("error", onError);
      // On unmount, stop playback; progress was flushed by the close handler.
      wantPlayRef.current = false;
      el.pause();
    };
  }, [
    activeDurationOf,
    applyPosition,
    ensureAudio,
    loadPart,
    recordDuration,
    saveActiveProgress,
    saveProgressFor,
    setErrorBoth,
    setFinishedBoth,
    setPlayingBoth,
  ]);

  // Smooth seek bar: poll with rAF only while playing, reporting ~5 Hz.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const el = elRef.current;
      if (el && loadedPathRef.current === activePathRef.current) {
        const now = el.currentTime;
        if (Math.abs(now - lastReportedRef.current) >= POSITION_REPORT_STEP) {
          lastReportedRef.current = now;
          localPositionRef.current = now;
          setLocalPosition(now);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  // Initialize when the book (or its part list) changes: stop audio, pick the
  // starting part (preferred part, last used part, or first part), load rate
  // and resume position.
  useEffect(() => {
    loadTokenRef.current += 1;
    const el = elRef.current;
    if (el) {
      el.pause();
      el.removeAttribute("src");
      try {
        el.load();
      } catch {
        // ignore
      }
    }
    loadedPathRef.current = null;
    activePathRef.current = null;
    activeIndexRef.current = -1;
    wantPlayRef.current = false;
    pendingSeekRef.current = null;
    durationsRef.current = {};
    probedRef.current = new Set();
    setDurations({});
    setChaptersByPath({});
    setActiveIndex(-1);
    setLoading(false);
    setErrorBoth(null);
    setFinishedBoth(false);
    setPlayingBoth(false);
    applyPosition(0);
    lastSavedAtRef.current = 0;

    const fallbackRate = clampAudioRate(initialRateRef.current);
    rateRef.current = fallbackRate;
    setRateState(fallbackRate);

    const list = partsRef.current;
    if (!mediaId || list.length === 0) return;

    let cancelled = false;
    setLoading(true);
    void (async () => {
      let rows: BookAudioProgress[] = [];
      try {
        rows = await api.listBookAudioProgress(mediaId);
      } catch {
        rows = [];
      }
      if (cancelled) return;

      const known = new Set(list.map((p) => p.filePath));
      // list_book_audio_progress is ordered newest first.
      const latest = rows.find((row) => known.has(row.file_path));
      if (latest) {
        const savedRate = clampAudioRate(latest.playback_rate);
        rateRef.current = savedRate;
        setRateState(savedRate);
      }
      const preferred = preferredPartPathRef.current;
      const startPath =
        preferred && known.has(preferred)
          ? preferred
          : latest?.file_path ?? list[0].filePath;
      const idx = list.findIndex((p) => p.filePath === startPath);
      await loadPart(idx >= 0 ? idx : 0, { resume: true, autoplay: false });
    })();

    return () => {
      cancelled = true;
    };
  }, [mediaId, stableParts, applyPosition, loadPart, setErrorBoth, setFinishedBoth, setPlayingBoth]);

  // Probe every part in the background for duration + embedded chapters.
  // Results are cached in SQLite by the backend, so repeats are cheap.
  useEffect(() => {
    if (!mediaId || stableParts.length === 0) return;
    let cancelled = false;
    const queue = stableParts.map((p) => p.filePath).filter((path) => !probedRef.current.has(path));
    if (queue.length === 0) return;
    void (async () => {
      for (const path of queue) {
        if (cancelled || probedRef.current.has(path)) continue;
        probedRef.current.add(path);
        try {
          const meta = await api.probeBookAudioFile(path);
          if (cancelled) return;
          if (
            meta.duration_ms != null &&
            Number.isFinite(meta.duration_ms) &&
            meta.duration_ms > 0
          ) {
            recordDuration(path, meta.duration_ms / 1000);
          }
          const chapters = chaptersFromProbe(meta.chapters);
          if (chapters.length > 0) {
            setChaptersByPath((prev) => ({ ...prev, [path]: chapters }));
          }
        } catch {
          // Probe is best-effort: the audio element still reports duration and
          // the timeline falls back to part-only chapters.
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mediaId, stableParts, recordDuration]);

  const activePart = activeIndex >= 0 ? stableParts[activeIndex] : undefined;
  const source = useMemo<ReaderAudioSource>(
    () => ({
      kind: "audiobook",
      id: activePart?.filePath ?? "",
      label: activePart ? `Audiobook - ${activePart.fileName}` : "Audiobook",
      duration: viewDuration,
      position: viewPosition,
      playing,
      rate,
      volume,
      muted,
      loading,
      error,
      chapters: viewChapters,
      play,
      pause,
      toggle,
      seek,
      seekBy,
      skipChapter,
      setRate,
      setVolume,
      toggleMute,
    }),
    [
      activePart,
      viewDuration,
      viewPosition,
      playing,
      rate,
      volume,
      muted,
      loading,
      error,
      viewChapters,
      play,
      pause,
      toggle,
      seek,
      seekBy,
      skipChapter,
      setRate,
      setVolume,
      toggleMute,
    ],
  );

  return {
    source,
    timeline,
    timelineComplete,
    chapters: viewChapters,
    activePartIndex: activeIndex,
    activeChapterIndex,
    finished,
    selectPart,
    retry,
    flushSave,
  };
}
