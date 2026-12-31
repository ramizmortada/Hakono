import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, assetUrl } from "@/lib/api";
import type { TtsAudio, TtsVoiceStatus } from "@/types";
import { clampAudioRate } from "@/lib/reader/audio/format";
import {
  nextChapterStartSecs,
  previousChapterStartSecs,
} from "@/lib/reader/audio/chapters";
import type { ReaderAudioSource } from "@/lib/reader/audio/types";
import type { TtsDocument, TtsSentence } from "@/lib/reader/tts/document";
import { splitWords } from "@/lib/reader/tts/sentences";
import {
  anchorForSentence,
  buildTtsTimeline,
  resolveResumeSentenceIndex,
  seekTargetSentence,
  type TtsAnchor,
  type TtsTimeline,
} from "@/lib/reader/tts/timeline";

/** Sentinel voice id for the WebView2 speechSynthesis fallback. */
export const SYSTEM_VOICE_ID = "system";
const DEFAULT_VOICE_ID = "en_US-lessac-medium";
const PREFETCH_AHEAD = 2;
const NO_TEXT_ERROR = "No readable text found in this document.";
const NO_VOICE_ERROR = "No voice is installed. Open Manage voices to download one.";

export type TtsEngineKind = "piper" | "system";

/** Stable per-sentence identity that survives PDF page extraction order. */
export interface TtsSentencePos {
  sectionIndex: number;
  indexInSection: number;
}

export interface ActiveTtsSentence extends TtsSentencePos {
  globalIndex: number;
  wordIndex: number;
}

export interface UseTtsSourceOptions {
  mediaId: number;
  /** Document path, or null in Listen mode. */
  filePath: string | null;
  /** TTS document for the open document (may grow while PDF pages extract). */
  document: TtsDocument | null;
  /** Installed Piper voices. */
  voices: TtsVoiceStatus[];
  /**
   * Ensure a lazy section (PDF page) has its sentences extracted. Resolves
   * with the refreshed document, or null when unavailable.
   */
  prepareSection?: (sectionIndex: number) => Promise<TtsDocument | null>;
  initialRate?: number;
  initialVolume?: number;
  initialMuted?: boolean;
  onAnchorSaved?: () => void;
}

export interface TtsEngine {
  /** Transport contract consumed by the audio dock. */
  source: ReaderAudioSource;
  /** Active engine; "system" uses speechSynthesis. */
  mode: TtsEngineKind;
  /** Effective Piper voice id (or SYSTEM_VOICE_ID for the system engine). */
  voiceId: string | null;
  /** Selected Piper voice status, when the Piper engine is in use. */
  voice: TtsVoiceStatus | null;
  activeSentence: ActiveTtsSentence | null;
  /** True once the document + resume anchor have been resolved. */
  initialized: boolean;
  /** False when the document has no readable text (or is still loading). */
  hasText: boolean;
  finished: boolean;
  selectVoice(voiceId: string | null): void;
  selectSystem(): void;
  /** Stop playback and cancel pending synthesis (source switch / close). */
  stop(): Promise<void>;
  /** Persist the current anchor immediately. */
  flushAnchor(): Promise<void>;
  retry(): void;
  /**
   * Move the active sentence to a specific position (click-to-read). Keeps the
   * current play/pause state. Lazy sections (PDF pages) are extracted on
   * demand; when initialization is still running the position is applied once
   * it resolves and takes precedence over the saved anchor.
   */
  readFrom(sectionIndex: number, indexInSection: number): void;
}

interface SynthTask {
  voice: string;
  sentence: TtsSentence;
  key: string;
  priority: number; // 0 = current sentence, 1 = prefetch
  generation: number;
  resolve: (audio: TtsAudio | null) => void;
}

function posKey(sec: number, idx: number): string {
  return sec + ":" + idx;
}
function sentencePosKey(s: TtsSentence): string {
  return posKey(s.sectionIndex, s.indexInSection);
}

function speechSynthesisAvailable(): boolean {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof window.SpeechSynthesisUtterance !== "undefined"
  );
}

/** True once the WebView reports at least one installed system speech voice. */
export function systemVoicesAvailable(): boolean {
  if (!speechSynthesisAvailable()) return false;
  try {
    return window.speechSynthesis.getVoices().length > 0;
  } catch {
    return false;
  }
}

function pickSystemVoice(lang: string): SpeechSynthesisVoice | null {
  if (!speechSynthesisAvailable()) return null;
  let voices: SpeechSynthesisVoice[] = [];
  try {
    voices = window.speechSynthesis.getVoices();
  } catch {
    return null;
  }
  if (voices.length === 0) return null;
  const base = (lang || "en").toLowerCase().split(/[-_]/)[0] || "en";
  const matches = voices.filter((v) => v.lang.toLowerCase().startsWith(base));
  const pool = matches.length > 0 ? matches : voices;
  return pool.find((v) => v.default) ?? pool[0] ?? null;
}

function findSentence(doc: TtsDocument | null, pos: TtsSentencePos | null): TtsSentence | null {
  if (!doc || !pos) return null;
  return doc.sections[pos.sectionIndex]?.sentences[pos.indexInSection] ?? null;
}

/** Next sentence after `cur` present in the document (skips empty sections). */
function nextSentenceInDoc(doc: TtsDocument, cur: TtsSentence): TtsSentence | null {
  const same = doc.sections[cur.sectionIndex]?.sentences[cur.indexInSection + 1];
  if (same) return same;
  for (let s = cur.sectionIndex + 1; s < doc.sections.length; s += 1) {
    const first = doc.sections[s]?.sentences[0];
    if (first) return first;
  }
  return null;
}

function firstSentenceInDoc(doc: TtsDocument): TtsSentence | null {
  for (const section of doc.sections) {
    if (section.sentences.length > 0) return section.sentences[0];
  }
  return null;
}

function friendlyError(err: unknown): string {
  if (typeof err === "string" && err.trim()) return err;
  if (err instanceof Error && err.message.trim()) return err.message;
  return "Speech synthesis failed. Try again or pick another voice.";
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

export function useTtsSource({
  mediaId,
  filePath,
  document: documentProp,
  voices,
  prepareSection,
  initialRate = 1,
  initialVolume = 1,
  initialMuted = false,
  onAnchorSaved,
}: UseTtsSourceOptions): TtsEngine {
  const voicesRef = useRef(voices);
  voicesRef.current = voices;
  const prepareSectionRef = useRef(prepareSection);
  prepareSectionRef.current = prepareSection;
  const onAnchorSavedRef = useRef(onAnchorSaved);
  onAnchorSavedRef.current = onAnchorSaved;
  const mediaIdRef = useRef(mediaId);
  mediaIdRef.current = mediaId;
  const filePathRef = useRef(filePath);
  filePathRef.current = filePath;

  const [doc, setDoc] = useState<TtsDocument | null>(documentProp);
  const docRef = useRef<TtsDocument | null>(documentProp);
  docRef.current = documentProp ?? docRef.current;

  // Mode + voice selection.
  const [systemMode, setSystemMode] = useState(false);
  const systemModeRef = useRef(false);
  const [preferredVoiceId, setPreferredVoiceId] = useState<string | null>(null);
  const preferredVoiceIdRef = useRef<string | null>(null);
  const [savedVoiceId, setSavedVoiceId] = useState<string | null>(null);
  const savedVoiceIdRef = useRef<string | null>(null);

  // Transport state.
  const [activePos, setActivePos] = useState<TtsSentencePos | null>(null);
  const activePosRef = useRef<TtsSentencePos | null>(null);
  const [wordIndex, setWordIndex] = useState(-1);
  const wordIndexRef = useRef(-1);
  const [playing, setPlaying] = useState(false);
  const playingRef = useRef(false);
  const [loading, setLoading] = useState(false);
  const loadingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const errorRef = useRef<string | null>(null);
  const [initialized, setInitialized] = useState(false);
  const initializedRef = useRef(false);
  const [finished, setFinished] = useState(false);
  const finishedRef = useRef(false);
  const [localTime, setLocalTime] = useState(0);
  const localTimeRef = useRef(0);
  const [knownDurations, setKnownDurations] = useState<Record<string, number>>({});
  const knownDurationsRef = useRef<Record<string, number>>({});
  const [rate, setRateState] = useState(() => clampAudioRate(initialRate));
  const rateRef = useRef(clampAudioRate(initialRate));
  const [volume, setVolumeState] = useState(() =>
    Number.isFinite(initialVolume) ? Math.min(1, Math.max(0, initialVolume)) : 1,
  );
  const volumeRef = useRef(volume);
  const [muted, setMutedState] = useState(initialMuted);
  const mutedRef = useRef(initialMuted);

  // Playback internals.
  const wantPlayRef = useRef(false);
  const elRef = useRef<HTMLAudioElement | null>(null);
  const loadedKeyRef = useRef<string | null>(null);
  const generationRef = useRef(0);
  const queueRef = useRef<SynthTask[]>([]);
  const pumpingRef = useRef(false);
  const audioCacheRef = useRef<Map<string, TtsAudio>>(new Map());
  const lastSynthErrorRef = useRef<string | null>(null);
  const anchorKeyRef = useRef<string>("");
  const pendingReadPosRef = useRef<TtsSentencePos | null>(null);
  const readFromRunRef = useRef(0);
  const pendingStartRef = useRef(0);
  const advancingRef = useRef(false);
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);

  const setPlayingBoth = useCallback((next: boolean) => {
    playingRef.current = next;
    setPlaying(next);
  }, []);
  const setLoadingBoth = useCallback((next: boolean) => {
    loadingRef.current = next;
    setLoading(next);
  }, []);
  const setErrorBoth = useCallback((next: string | null) => {
    errorRef.current = next;
    setError(next);
  }, []);
  const setFinishedBoth = useCallback((next: boolean) => {
    finishedRef.current = next;
    setFinished(next);
  }, []);
  const setWordIndexBoth = useCallback((next: number) => {
    if (wordIndexRef.current === next) return;
    wordIndexRef.current = next;
    setWordIndex(next);
  }, []);
  const setLocalTimeBoth = useCallback((next: number) => {
    const clean = Number.isFinite(next) && next > 0 ? next : 0;
    localTimeRef.current = clean;
    setLocalTime(clean);
  }, []);
  const setActivePosBoth = useCallback((next: TtsSentencePos | null) => {
    activePosRef.current = next;
    setActivePos(next);
  }, []);

  // ----- effective voice ----------------------------------------------------

  const installedIds = useMemo(
    () => new Set(voices.filter((v) => v.installed).map((v) => v.id)),
    [voices],
  );
  const installedIdsRef = useRef(installedIds);
  installedIdsRef.current = installedIds;

  const defaultVoiceId = useMemo(() => {
    if (installedIds.has(DEFAULT_VOICE_ID)) return DEFAULT_VOICE_ID;
    return voices.find((v) => v.installed)?.id ?? null;
  }, [installedIds, voices]);
  const defaultVoiceIdRef = useRef(defaultVoiceId);
  defaultVoiceIdRef.current = defaultVoiceId;

  const resolveVoiceId = useCallback((explicit: string | null): string | null => {
    const ids = installedIdsRef.current;
    if (explicit && ids.has(explicit)) return explicit;
    const saved = savedVoiceIdRef.current;
    if (saved && ids.has(saved)) return saved;
    return defaultVoiceIdRef.current;
  }, []);

  // Explicit choice wins; otherwise saved anchor voice; otherwise default.
  const effectiveVoiceId = systemMode
    ? null
    : preferredVoiceId && installedIds.has(preferredVoiceId)
      ? preferredVoiceId
      : savedVoiceId && installedIds.has(savedVoiceId)
        ? savedVoiceId
        : defaultVoiceId;
  const effectiveVoiceIdRef = useRef<string | null>(effectiveVoiceId);
  effectiveVoiceIdRef.current = effectiveVoiceId;
  const effectiveVoice = useMemo(
    () => voices.find((v) => v.id === effectiveVoiceId) ?? null,
    [voices, effectiveVoiceId],
  );

  // ----- timeline -----------------------------------------------------------

  const timeline = useMemo<TtsTimeline>(() => {
    if (!doc) return { timings: [], chapters: [], duration: 0 };
    const known = new Map<number, number>();
    for (const sentence of doc.sentences) {
      const ms = knownDurations[sentencePosKey(sentence)];
      if (ms != null && Number.isFinite(ms) && ms > 0) known.set(sentence.globalIndex, ms);
    }
    return buildTtsTimeline(doc, known);
  }, [doc, knownDurations]);
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;

  const activeSentence = findSentence(doc, activePos);
  const activeSentenceRef = useRef<TtsSentence | null>(activeSentence);
  activeSentenceRef.current = activeSentence;

  const recordDuration = useCallback((sentence: TtsSentence, durationMs: number) => {
    if (!Number.isFinite(durationMs) || durationMs <= 0) return;
    const key = sentencePosKey(sentence);
    if (knownDurationsRef.current[key] === durationMs) return;
    const next = { ...knownDurationsRef.current, [key]: durationMs };
    knownDurationsRef.current = next;
    setKnownDurations(next);
  }, []);

  // ----- anchor saving ------------------------------------------------------

  const saveAnchorFor = useCallback(async (sentence: TtsSentence | null) => {
    const path = filePathRef.current;
    if (!path || !sentence) return;
    const anchor = anchorForSentence(sentence);
    const voice = systemModeRef.current ? SYSTEM_VOICE_ID : effectiveVoiceIdRef.current;
    const key =
      path + "\u0000" + anchor.page + "\u0000" + anchor.sentenceIndex + "\u0000" + anchor.sentenceTextHash + "\u0000" + (voice ?? "");
    if (anchorKeyRef.current === key) return;
    anchorKeyRef.current = key;
    try {
      await api.saveBookTtsProgress({
        media_item_id: mediaIdRef.current,
        file_path: path,
        page: anchor.page,
        sentence_index: anchor.sentenceIndex,
        sentence_text_hash: anchor.sentenceTextHash,
        voice_id: voice,
        engine: systemModeRef.current ? "system" : "piper",
      });
      onAnchorSavedRef.current?.();
    } catch {
      // Anchor saving must never interrupt playback.
      anchorKeyRef.current = "";
    }
  }, []);

  const flushAnchor = useCallback(async () => {
    const sentence = activeSentenceRef.current;
    if (!sentence) return;
    anchorKeyRef.current = "";
    await saveAnchorFor(sentence);
  }, [saveAnchorFor]);

  // ----- audio element ------------------------------------------------------

  const ensureAudio = useCallback((): HTMLAudioElement => {
    if (!elRef.current) {
      const el = new Audio();
      el.preload = "auto";
      el.setAttribute("playsinline", "");
      elRef.current = el;
    }
    return elRef.current;
  }, []);

  const stopAudioElement = useCallback(() => {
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
    loadedKeyRef.current = null;
  }, []);

  const cancelSystemSpeech = useCallback(() => {
    if (!speechSynthesisAvailable()) return;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }, []);

  // ----- synthesis queue ----------------------------------------------------

  const pumpQueue = useCallback(() => {
    if (pumpingRef.current) return;
    pumpingRef.current = true;
    void (async () => {
      try {
        while (queueRef.current.length > 0) {
          // Current-sentence requests (priority 0) jump ahead of prefetch.
          let pick = queueRef.current.findIndex((t) => t.priority === 0);
          if (pick < 0) pick = 0;
          const task = queueRef.current.splice(pick, 1)[0];
          if (!task) continue;
          const cacheKey = task.voice + ":" + task.key;
          const existing = audioCacheRef.current.get(cacheKey);
          if (existing) {
            task.resolve(existing);
            continue;
          }
          if (task.priority > 0 && task.generation !== generationRef.current) {
            task.resolve(null);
            continue;
          }
          try {
            const audio = await api.ttsSynthesize(task.sentence.text, "en", task.voice);
            audioCacheRef.current.set(cacheKey, audio);
            recordDuration(task.sentence, audio.durationMs);
            task.resolve(audio);
          } catch (err) {
            task.resolve(null);
            if (task.priority === 0) {
              lastSynthErrorRef.current = friendlyError(err);
            }
          }
        }
      } finally {
        pumpingRef.current = false;
      }
    })();
  }, [recordDuration]);

  const requestAudio = useCallback(
    (sentence: TtsSentence, voiceId: string): Promise<TtsAudio | null> => {
      const key = sentencePosKey(sentence);
      const cached = audioCacheRef.current.get(voiceId + ":" + key);
      if (cached) return Promise.resolve(cached);
      return new Promise<TtsAudio | null>((resolve) => {
        queueRef.current.push({
          voice: voiceId,
          sentence,
          key,
          priority: 0,
          generation: generationRef.current,
          resolve,
        });
        pumpQueue();
      });
    },
    [pumpQueue],
  );

  const prefetchAfter = useCallback(
    (sentence: TtsSentence, voiceId: string) => {
      const d = docRef.current;
      if (!d) return;
      let cursor: TtsSentence | null = sentence;
      const generation = generationRef.current;
      for (let i = 0; i < PREFETCH_AHEAD; i += 1) {
        cursor = cursor ? nextSentenceInDoc(d, cursor) : null;
        if (!cursor) break;
        const key = sentencePosKey(cursor);
        if (audioCacheRef.current.has(voiceId + ":" + key)) continue;
        queueRef.current.push({
          voice: voiceId,
          sentence: cursor,
          key,
          priority: 1,
          generation,
          resolve: () => {},
        });
      }
      pumpQueue();
    },
    [pumpQueue],
  );

  const cancelPrefetch = useCallback(() => {
    queueRef.current = queueRef.current.filter((task) => {
      if (task.priority === 0) return true;
      task.resolve(null);
      return false;
    });
  }, []);

  // ----- Piper sentence playback -------------------------------------------

  const startPiperSentence = useCallback(
    async (sentence: TtsSentence) => {
      const token = ++pendingStartRef.current;
      const voiceId = effectiveVoiceIdRef.current;
      if (!voiceId) {
        wantPlayRef.current = false;
        setLoadingBoth(false);
        setPlayingBoth(false);
        setErrorBoth(NO_VOICE_ERROR);
        return;
      }
      const el = ensureAudio();
      el.pause();
      loadedKeyRef.current = null;
      setErrorBoth(null);
      setFinishedBoth(false);
      setWordIndexBoth(-1);
      setLocalTimeBoth(0);
      setActivePosBoth({
        sectionIndex: sentence.sectionIndex,
        indexInSection: sentence.indexInSection,
      });
      void saveAnchorFor(sentence);
      if (wantPlayRef.current) setLoadingBoth(true);

      const audio = await requestAudio(sentence, voiceId);
      if (token !== pendingStartRef.current) return;
      if (!audio) {
        wantPlayRef.current = false;
        setLoadingBoth(false);
        setPlayingBoth(false);
        setErrorBoth(
          lastSynthErrorRef.current ?? "Speech synthesis failed. Try again or pick another voice.",
        );
        return;
      }
      recordDuration(sentence, audio.durationMs);

      const key = sentencePosKey(sentence);
      el.src = assetUrl(audio.filePath);
      el.playbackRate = rateRef.current;
      el.volume = volumeRef.current;
      el.muted = mutedRef.current;
      loadedKeyRef.current = key;
      el.load();
      prefetchAfter(sentence, voiceId);
      if (!wantPlayRef.current) {
        setLoadingBoth(false);
        return;
      }
      try {
        await el.play();
      } catch (err) {
        if (token !== pendingStartRef.current) return;
        if (isAbortError(err)) return;
        wantPlayRef.current = false;
        setLoadingBoth(false);
        setPlayingBoth(false);
      }
    },
    [
      ensureAudio,
      prefetchAfter,
      recordDuration,
      requestAudio,
      saveAnchorFor,
      setActivePosBoth,
      setErrorBoth,
      setFinishedBoth,
      setLoadingBoth,
      setLocalTimeBoth,
      setPlayingBoth,
      setWordIndexBoth,
    ],
  );

  // ----- system speech engine ----------------------------------------------

  const startSystemSentence = useCallback(
    (sentence: TtsSentence) => {
      if (!speechSynthesisAvailable()) {
        setErrorBoth("System voices are not available on this device.");
        setPlayingBoth(false);
        return;
      }
      const token = ++pendingStartRef.current;
      cancelSystemSpeech();
      setErrorBoth(null);
      setFinishedBoth(false);
      setWordIndexBoth(-1);
      setLocalTimeBoth(0);
      setActivePosBoth({
        sectionIndex: sentence.sectionIndex,
        indexInSection: sentence.indexInSection,
      });
      void saveAnchorFor(sentence);
      if (!wantPlayRef.current) return;
      setLoadingBoth(true);
      const utterance = new SpeechSynthesisUtterance(sentence.text);
      const sv = pickSystemVoice("en");
      utterance.lang = sv?.lang ?? "en-US";
      if (sv) utterance.voice = sv;
      utterance.rate = rateRef.current;
      utterance.volume = mutedRef.current ? 0 : volumeRef.current;
      const words = splitWords(sentence.text);
      utterance.onstart = () => {
        if (token !== pendingStartRef.current) return;
        setLoadingBoth(false);
        setPlayingBoth(true);
      };
      utterance.onboundary = (event) => {
        if (token !== pendingStartRef.current) return;
        if (event.name && event.name !== "word") return;
        const charIndex = event.charIndex ?? -1;
        if (charIndex < 0) return;
        let idx = -1;
        for (let i = 0; i < words.length; i += 1) {
          if (words[i].start <= charIndex) idx = i;
          else break;
        }
        if (idx >= 0) setWordIndexBoth(idx);
      };
      utterance.onend = () => {
        if (token !== pendingStartRef.current) return;
        setWordIndexBoth(-1);
        setLocalTimeBoth(0);
        if (wantPlayRef.current) void advanceToNextRef.current?.();
        else setPlayingBoth(false);
      };
      utterance.onerror = (event) => {
        if (token !== pendingStartRef.current) return;
        const err = (event as SpeechSynthesisErrorEvent).error;
        if (err === "interrupted" || err === "canceled") return;
        wantPlayRef.current = false;
        setLoadingBoth(false);
        setPlayingBoth(false);
        setErrorBoth(
          err === "not-allowed"
            ? "The system blocked speech playback. Press play again."
            : "The system voice could not read this sentence.",
        );
      };
      utteranceRef.current = utterance;
      setPlayingBoth(true);
      try {
        window.speechSynthesis.speak(utterance);
      } catch {
        setLoadingBoth(false);
        setPlayingBoth(false);
        setErrorBoth("The system voice could not read this sentence.");
        return;
      }
      // speechSynthesis has no reliable start event in every WebView.
      window.setTimeout(() => {
        if (token !== pendingStartRef.current) return;
        if (loadingRef.current && playingRef.current) setLoadingBoth(false);
      }, 500);
    },
    [
      cancelSystemSpeech,
      saveAnchorFor,
      setActivePosBoth,
      setErrorBoth,
      setFinishedBoth,
      setLoadingBoth,
      setLocalTimeBoth,
      setPlayingBoth,
      setWordIndexBoth,
    ],
  );

  const nextSentenceAfter = useCallback(
    async (docIn: TtsDocument, cur: TtsSentence): Promise<TtsSentence | null> => {
      let d = docIn;
      const found = nextSentenceInDoc(d, cur);
      if (found) return found;
      const prep = prepareSectionRef.current;
      if (!prep) return null;
      for (let sec = cur.sectionIndex + 1; sec < d.sections.length; sec += 1) {
        if (!wantPlayRef.current) return null;
        const updated = await prep(sec);
        if (updated) {
          d = updated;
          docRef.current = updated;
          setDoc(updated);
        }
        const first = d.sections[sec]?.sentences[0];
        if (first) return first;
      }
      return null;
    },
    [],
  );

  const advanceToNext = useCallback(async () => {
    if (advancingRef.current) return;
    advancingRef.current = true;
    try {
      const current = activeSentenceRef.current;
      const d = docRef.current;
      if (!current || !d) return;
      const next = await nextSentenceAfter(d, current);
      if (!next) {
        wantPlayRef.current = false;
        setPlayingBoth(false);
        setFinishedBoth(true);
        setLoadingBoth(false);
        setLocalTimeBoth(0);
        setWordIndexBoth(-1);
        return;
      }
      const nextPos = { sectionIndex: next.sectionIndex, indexInSection: next.indexInSection };
      if (systemModeRef.current) {
        if (wantPlayRef.current) startSystemSentenceRef.current?.(next);
        else setActivePosBoth(nextPos);
        return;
      }
      if (wantPlayRef.current) {
        void startPiperSentence(next);
      } else {
        setActivePosBoth(nextPos);
        setWordIndexBoth(-1);
        setLocalTimeBoth(0);
      }
    } finally {
      advancingRef.current = false;
    }
  }, [
    nextSentenceAfter,
    setActivePosBoth,
    setFinishedBoth,
    setLoadingBoth,
    setLocalTimeBoth,
    setPlayingBoth,
    setWordIndexBoth,
    startPiperSentence,
  ]);

  // Cross-reference refs so callbacks can call each other without dep cycles.
  const advanceToNextRef = useRef(advanceToNext);
  advanceToNextRef.current = advanceToNext;
  const startSystemSentenceRef = useRef(startSystemSentence);
  startSystemSentenceRef.current = startSystemSentence;

  // ----- transport controls ------------------------------------------------

  const haltForReset = useCallback(() => {
    wantPlayRef.current = false;
    pendingStartRef.current += 1;
    generationRef.current += 1;
    cancelPrefetch();
    for (const task of queueRef.current) task.resolve(null);
    queueRef.current = [];
    cancelSystemSpeech();
    stopAudioElement();
    setPlayingBoth(false);
    setLoadingBoth(false);
    setLocalTimeBoth(0);
    setWordIndexBoth(-1);
  }, [
    cancelPrefetch,
    cancelSystemSpeech,
    setLoadingBoth,
    setLocalTimeBoth,
    setPlayingBoth,
    setWordIndexBoth,
    stopAudioElement,
  ]);

  const play = useCallback(() => {
    if (!initializedRef.current) return;
    const sentence = activeSentenceRef.current;
    if (!sentence) return;
    const d = docRef.current;
    setErrorBoth(null);
    wantPlayRef.current = true;
    if (finishedRef.current && d) {
      const first = firstSentenceInDoc(d);
      if (first) {
        setFinishedBoth(false);
        if (systemModeRef.current) startSystemSentence(first);
        else void startPiperSentence(first);
        return;
      }
    }
    if (systemModeRef.current) {
      startSystemSentence(sentence);
      return;
    }
    const el = elRef.current;
    const key = sentencePosKey(sentence);
    if (el && loadedKeyRef.current === key) {
      void el.play().catch((err: unknown) => {
        if (isAbortError(err)) return;
        wantPlayRef.current = false;
        setPlayingBoth(false);
      });
      return;
    }
    void startPiperSentence(sentence);
  }, [
    setErrorBoth,
    setFinishedBoth,
    setPlayingBoth,
    startPiperSentence,
    startSystemSentence,
  ]);

  const pause = useCallback(() => {
    wantPlayRef.current = false;
    pendingStartRef.current += 1;
    generationRef.current += 1;
    cancelPrefetch();
    const el = elRef.current;
    if (el) el.pause();
    if (systemModeRef.current) cancelSystemSpeech();
    setPlayingBoth(false);
    setLoadingBoth(false);
    setWordIndexBoth(-1);
    if (systemModeRef.current) setLocalTimeBoth(0);
    const sentence = activeSentenceRef.current;
    if (sentence) void saveAnchorFor(sentence);
  }, [
    cancelPrefetch,
    cancelSystemSpeech,
    saveAnchorFor,
    setLoadingBoth,
    setLocalTimeBoth,
    setPlayingBoth,
    setWordIndexBoth,
  ]);

  const toggle = useCallback(() => {
    if (playingRef.current || loadingRef.current) pause();
    else play();
  }, [pause, play]);

  const currentPositionSecs = useCallback((): number => {
    const tl = timelineRef.current;
    const sentence = activeSentenceRef.current;
    if (!sentence) return 0;
    const timing = tl.timings[sentence.globalIndex];
    const start =
      timing && timing.sentence.globalIndex === sentence.globalIndex ? timing.startSecs : 0;
    if (systemModeRef.current) return start;
    return start + localTimeRef.current;
  }, []);

  const seekToSentence = useCallback(
    (sentence: TtsSentence) => {
      const wasPlaying = wantPlayRef.current;
      pendingStartRef.current += 1;
      generationRef.current += 1;
      cancelPrefetch();
      cancelSystemSpeech();
      const el = elRef.current;
      if (el) el.pause();
      loadedKeyRef.current = null;
      setErrorBoth(null);
      setFinishedBoth(false);
      setWordIndexBoth(-1);
      setLocalTimeBoth(0);
      setActivePosBoth({
        sectionIndex: sentence.sectionIndex,
        indexInSection: sentence.indexInSection,
      });
      void saveAnchorFor(sentence);
      if (systemModeRef.current) {
        if (wasPlaying) startSystemSentence(sentence);
        else setPlayingBoth(false);
        return;
      }
      if (wasPlaying) {
        void startPiperSentence(sentence);
      } else {
        setPlayingBoth(false);
        setLoadingBoth(false);
      }
    },
    [
      cancelPrefetch,
      cancelSystemSpeech,
      saveAnchorFor,
      setActivePosBoth,
      setErrorBoth,
      setFinishedBoth,
      setLoadingBoth,
      setLocalTimeBoth,
      setPlayingBoth,
      setWordIndexBoth,
      startPiperSentence,
      startSystemSentence,
    ],
  );

  /** Sentence at a position, extracting a lazy section (PDF page) if needed. */
  const resolveSentenceAtPos = useCallback(
    async (pos: TtsSentencePos): Promise<TtsSentence | null> => {
      let d = docRef.current;
      if (!d) return null;
      const sec = d.sections[pos.sectionIndex];
      if (!sec) return null;
      const prep = prepareSectionRef.current;
      if (prep && sec.sentences.length === 0) {
        const updated = await prep(pos.sectionIndex);
        if (!updated) return null;
        d = updated;
        docRef.current = updated;
        setDoc(updated);
      }
      const sentences = d.sections[pos.sectionIndex]?.sentences;
      if (!sentences || sentences.length === 0) return null;
      const idx = Math.max(0, Math.min(sentences.length - 1, pos.indexInSection));
      return sentences[idx] ?? null;
    },
    [setDoc],
  );

  const readFrom = useCallback(
    (sectionIndex: number, indexInSection: number) => {
      if (!Number.isFinite(sectionIndex) || !Number.isFinite(indexInSection)) return;
      if (!initializedRef.current) {
        // Initialization is still resolving the resume anchor; runInitialization
        // prefers this position, and the initialized effect applies it if the
        // initialization had already started before this call.
        pendingReadPosRef.current = { sectionIndex, indexInSection };
        return;
      }
      readFromRunRef.current += 1;
      const run = readFromRunRef.current;
      void (async () => {
        const sentence = await resolveSentenceAtPos({ sectionIndex, indexInSection });
        if (run !== readFromRunRef.current) return;
        if (!sentence) return;
        seekToSentence(sentence);
      })();
    },
    [resolveSentenceAtPos, seekToSentence],
  );
  const readFromRef = useRef(readFrom);
  readFromRef.current = readFrom;

  const seek = useCallback(
    (seconds: number) => {
      const tl = timelineRef.current;
      if (tl.timings.length === 0) return;
      const target = Number.isFinite(seconds)
        ? Math.max(0, Math.min(tl.duration, seconds))
        : 0;
      const targetInfo = seekTargetSentence(tl, target);
      if (!targetInfo) return;
      const sentence = docRef.current?.sentences[targetInfo.globalIndex];
      if (!sentence) return;
      const cur = activeSentenceRef.current;
      if (cur && cur.globalIndex === sentence.globalIndex && !systemModeRef.current) {
        const el = elRef.current;
        const key = sentencePosKey(sentence);
        if (el && loadedKeyRef.current === key) {
          const within = Math.max(0, target - targetInfo.startSecs);
          try {
            el.currentTime = within;
          } catch {
            // ignore
          }
          setLocalTimeBoth(within);
          setFinishedBoth(false);
          if (wantPlayRef.current) void el.play().catch(() => {});
          return;
        }
      }
      seekToSentence(sentence);
    },
    [seekToSentence, setFinishedBoth, setLocalTimeBoth],
  );

  const seekBy = useCallback(
    (deltaSeconds: number) => {
      if (!Number.isFinite(deltaSeconds)) return;
      seek(currentPositionSecs() + deltaSeconds);
    },
    [currentPositionSecs, seek],
  );

  const skipChapter = useCallback(
    (direction: -1 | 1) => {
      const chapters = timelineRef.current.chapters;
      if (chapters.length === 0) return;
      const pos = currentPositionSecs();
      if (direction > 0) {
        const next = nextChapterStartSecs(chapters, pos);
        if (next != null) seek(next);
        return;
      }
      seek(previousChapterStartSecs(chapters, pos));
    },
    [currentPositionSecs, seek],
  );

  const setRate = useCallback((next: number) => {
    const clamped = clampAudioRate(next);
    rateRef.current = clamped;
    setRateState(clamped);
    const el = elRef.current;
    if (el) el.playbackRate = clamped;
  }, []);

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

  // ----- voice switching ----------------------------------------------------

  const selectVoice = useCallback(
    (voiceId: string | null) => {
      const resolved = resolveVoiceId(voiceId);
      const wasSystem = systemModeRef.current;
      const sameVoice = !wasSystem && resolved === effectiveVoiceIdRef.current;
      const explicit = voiceId && installedIdsRef.current.has(voiceId) ? voiceId : null;
      preferredVoiceIdRef.current = explicit;
      setPreferredVoiceId(explicit);
      systemModeRef.current = false;
      setSystemMode(false);
      if (wasSystem) cancelSystemSpeech();
      if (sameVoice) return;

      const cur = activeSentenceRef.current;
      const wantPlay = wantPlayRef.current || wasSystem;
      pendingStartRef.current += 1;
      generationRef.current += 1;
      cancelPrefetch();
      stopAudioElement();
      setPlayingBoth(false);
      setLoadingBoth(false);
      setWordIndexBoth(-1);
      setLocalTimeBoth(0);
      effectiveVoiceIdRef.current = resolved;
      if (!cur || !wantPlay || !resolved) return;
      void startPiperSentence(cur);
    },
    [
      cancelPrefetch,
      cancelSystemSpeech,
      resolveVoiceId,
      setLoadingBoth,
      setLocalTimeBoth,
      setPlayingBoth,
      setWordIndexBoth,
      startPiperSentence,
      stopAudioElement,
    ],
  );

  const selectSystem = useCallback(() => {
    if (!speechSynthesisAvailable()) return;
    const wasSystem = systemModeRef.current;
    if (wasSystem) return;
    const cur = activeSentenceRef.current;
    const wantPlay = wantPlayRef.current;
    pendingStartRef.current += 1;
    generationRef.current += 1;
    cancelPrefetch();
    stopAudioElement();
    systemModeRef.current = true;
    setSystemMode(true);
    setErrorBoth(null);
    setPlayingBoth(false);
    setLoadingBoth(false);
    setWordIndexBoth(-1);
    setLocalTimeBoth(0);
    if (!cur) return;
    if (wantPlay) startSystemSentence(cur);
  }, [
    cancelPrefetch,
    setErrorBoth,
    setLoadingBoth,
    setLocalTimeBoth,
    setPlayingBoth,
    setWordIndexBoth,
    startSystemSentence,
    stopAudioElement,
  ]);

  const retry = useCallback(() => {
    setErrorBoth(null);
    play();
  }, [play, setErrorBoth]);

  const stop = useCallback(async () => {
    haltForReset();
    const sentence = activeSentenceRef.current;
    if (sentence) {
      anchorKeyRef.current = "";
      await saveAnchorFor(sentence);
    }
  }, [haltForReset, saveAnchorFor]);

  // ----- document / anchor initialization -----------------------------------

  const anchorRowRef = useRef<{ loaded: boolean; anchor: TtsAnchor | null }>({
    loaded: false,
    anchor: null,
  });
  const initInFlightRef = useRef(false);
  const initRunIdRef = useRef(0);

  const runInitialization = useCallback(
    async (initialDoc: TtsDocument, anchor: TtsAnchor | null) => {
      if (initInFlightRef.current) return;
      initInFlightRef.current = true;
      const runId = ++initRunIdRef.current;
      const stale = () => runId !== initRunIdRef.current;
      try {
        let d = initialDoc;
        const prep = prepareSectionRef.current;
        let sentence: TtsSentence | null = null;
        const pendingPos = pendingReadPosRef.current;
        pendingReadPosRef.current = null;

        if (pendingPos) {
          const clicked = await resolveSentenceAtPos(pendingPos);
          if (stale()) return;
          if (clicked) {
            d = docRef.current ?? d;
            sentence = clicked;
          }
        }

        if (!sentence && anchor && d.sections.length > 0) {
          const secIdx = Math.max(
            0,
            Math.min(d.sections.length - 1, Math.floor(anchor.page) - 1),
          );
          const current = d.sections[secIdx];
          if (prep && (!current || current.sentences.length === 0)) {
            const updated = await prep(secIdx);
            if (stale()) return;
            if (updated) {
              d = updated;
              docRef.current = updated;
              setDoc(updated);
            }
          }
          const gi = resolveResumeSentenceIndex(d, anchor);
          if (gi >= 0) sentence = d.sentences[gi] ?? null;
        }

        if (!sentence) {
          sentence = firstSentenceInDoc(d);
          if (!sentence && prep) {
            for (let sec = 0; sec < d.sections.length; sec += 1) {
              const updated = await prep(sec);
              if (stale()) return;
              if (updated) {
                d = updated;
                docRef.current = updated;
                setDoc(updated);
              }
              const first = d.sections[sec]?.sentences[0];
              if (first) {
                sentence = first;
                break;
              }
            }
          }
        }

        if (stale()) return;
        if (!sentence) {
          setActivePosBoth(null);
          setErrorBoth(NO_TEXT_ERROR);
          setInitialized(true);
          initializedRef.current = true;
          return;
        }
        setErrorBoth(null);
        setActivePosBoth({
          sectionIndex: sentence.sectionIndex,
          indexInSection: sentence.indexInSection,
        });
        setInitialized(true);
        initializedRef.current = true;
      } finally {
        if (initRunIdRef.current === runId) initInFlightRef.current = false;
      }
    },
    [resolveSentenceAtPos, setActivePosBoth, setErrorBoth],
  );

  // Reset everything when the document path changes and load the anchor row.
  useEffect(() => {
    initRunIdRef.current += 1;
    initInFlightRef.current = false;
    pendingReadPosRef.current = null;
    readFromRunRef.current += 1;
    haltForReset();
    anchorKeyRef.current = "";
    anchorRowRef.current = { loaded: false, anchor: null };
    audioCacheRef.current = new Map();
    knownDurationsRef.current = {};
    setKnownDurations({});
    setActivePosBoth(null);
    setInitialized(false);
    initializedRef.current = false;
    setFinishedBoth(false);
    setErrorBoth(null);
    setSavedVoiceId(null);
    savedVoiceIdRef.current = null;
    const resetSystem = systemModeRef.current;
    systemModeRef.current = false;
    setSystemMode(false);
    if (resetSystem) cancelSystemSpeech();

    if (!filePath) return;
    let cancelled = false;
    void (async () => {
      let anchor: TtsAnchor | null = null;
      let rowVoice: string | null = null;
      let rowEngine = "piper";
      try {
        const row = await api.getBookTtsProgress(mediaId, filePath);
        if (cancelled) return;
        if (row) {
          anchor = {
            page: row.page,
            sentenceIndex: row.sentenceIndex,
            sentenceTextHash: row.sentenceTextHash,
          };
          rowVoice = row.voiceId;
          rowEngine = row.engine;
        }
      } catch {
        // No saved anchor: start from the first sentence.
      }
      if (cancelled) return;
      anchorRowRef.current = { loaded: true, anchor };
      if (rowVoice) {
        savedVoiceIdRef.current = rowVoice;
        setSavedVoiceId(rowVoice);
      }
      if (rowEngine === "system" && speechSynthesisAvailable()) {
        systemModeRef.current = true;
        setSystemMode(true);
      }
      const d = docRef.current;
      if (d) void runInitialization(d, anchor);
    })();
    return () => {
      cancelled = true;
    };
  }, [
    mediaId,
    filePath,
    cancelSystemSpeech,
    haltForReset,
    runInitialization,
    setActivePosBoth,
    setErrorBoth,
    setFinishedBoth,
  ]);

  // Keep the internal document in sync with the parent and initialize once
  // both the anchor row and the document are available.
  useEffect(() => {
    docRef.current = documentProp;
    setDoc(documentProp);
  }, [documentProp]);

  useEffect(() => {
    if (!filePath || !doc) return;
    if (initializedRef.current || initInFlightRef.current) return;
    if (!anchorRowRef.current.loaded) return;
    void runInitialization(doc, anchorRowRef.current.anchor);
  }, [doc, filePath, runInitialization]);

  // A click-to-read position requested while initialization was in flight is
  // applied as soon as initialization finishes.
  useEffect(() => {
    if (!initialized) return;
    const pos = pendingReadPosRef.current;
    if (!pos) return;
    pendingReadPosRef.current = null;
    readFromRef.current(pos.sectionIndex, pos.indexInSection);
  }, [initialized]);

  // Fall back to the default installed voice if the preferred one is removed.
  useEffect(() => {
    if (preferredVoiceId && !installedIds.has(preferredVoiceId)) {
      preferredVoiceIdRef.current = null;
      setPreferredVoiceId(null);
    }
    if (savedVoiceId && !installedIds.has(savedVoiceId)) {
      savedVoiceIdRef.current = null;
      setSavedVoiceId(null);
    }
  }, [installedIds, preferredVoiceId, savedVoiceId]);

  // ----- Piper audio element events ----------------------------------------

  useEffect(() => {
    const el = ensureAudio();
    let disposed = false;

    const onTimeUpdate = () => {
      if (disposed || systemModeRef.current) return;
      const sentence = activeSentenceRef.current;
      if (!sentence) return;
      if (loadedKeyRef.current !== sentencePosKey(sentence)) return;
      const t = el.currentTime;
      if (!Number.isFinite(t)) return;
      const rounded = Math.round(t * 100) / 100;
      if (Math.abs(rounded - localTimeRef.current) >= 0.08) setLocalTimeBoth(rounded);
      const audio = audioCacheRef.current.get(
        (effectiveVoiceIdRef.current ?? "") + ":" + sentencePosKey(sentence),
      );
      if (audio && audio.wordTimings.length > 0) {
        const ms = t * 1000;
        let idx = -1;
        for (let i = 0; i < audio.wordTimings.length; i += 1) {
          const wt = audio.wordTimings[i];
          if (ms >= wt.startMs && ms < wt.endMs) {
            idx = i;
            break;
          }
        }
        const last = audio.wordTimings[audio.wordTimings.length - 1];
        if (idx < 0 && last && ms >= last.endMs) idx = audio.wordTimings.length - 1;
        const wordCount = splitWords(sentence.text).length;
        if (idx >= 0 && idx < wordCount) setWordIndexBoth(idx);
        else if (idx >= 0) setWordIndexBoth(-1);
      }
    };
    const onPlay = () => {
      if (disposed || systemModeRef.current) return;
      setPlayingBoth(true);
      setLoadingBoth(false);
      setFinishedBoth(false);
    };
    const onPause = () => {
      if (disposed || systemModeRef.current) return;
      if (wantPlayRef.current) return;
      setPlayingBoth(false);
    };
    const onPlaying = () => setLoadingBoth(false);
    const onCanPlay = () => {
      if (wantPlayRef.current) setLoadingBoth(false);
    };
    const onWaiting = () => {
      if (playingRef.current && wantPlayRef.current) setLoadingBoth(true);
    };
    const onEnded = () => {
      if (disposed || systemModeRef.current) return;
      const sentence = activeSentenceRef.current;
      if (!sentence) return;
      setLocalTimeBoth(0);
      setWordIndexBoth(-1);
      void advanceToNext();
    };
    const onError = () => {
      if (disposed || systemModeRef.current) return;
      const sentence = activeSentenceRef.current;
      if (!sentence || loadedKeyRef.current !== sentencePosKey(sentence)) return;
      wantPlayRef.current = false;
      setPlayingBoth(false);
      setLoadingBoth(false);
      setErrorBoth("The synthesized audio could not be played. Try again.");
    };

    el.addEventListener("timeupdate", onTimeUpdate);
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("playing", onPlaying);
    el.addEventListener("canplay", onCanPlay);
    el.addEventListener("waiting", onWaiting);
    el.addEventListener("ended", onEnded);
    el.addEventListener("error", onError);
    return () => {
      disposed = true;
      el.removeEventListener("timeupdate", onTimeUpdate);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("playing", onPlaying);
      el.removeEventListener("canplay", onCanPlay);
      el.removeEventListener("waiting", onWaiting);
      el.removeEventListener("ended", onEnded);
      el.removeEventListener("error", onError);
    };
  }, [
    advanceToNext,
    ensureAudio,
    setErrorBoth,
    setFinishedBoth,
    setLoadingBoth,
    setLocalTimeBoth,
    setPlayingBoth,
    setWordIndexBoth,
  ]);

  // Cleanup on unmount: stop audio and system speech, drop queued work.
  useEffect(() => {
    return () => {
      initRunIdRef.current += 1;
      wantPlayRef.current = false;
      pendingStartRef.current += 1;
      generationRef.current += 1;
      for (const task of queueRef.current) task.resolve(null);
      queueRef.current = [];
      const el = elRef.current;
      if (el) {
        el.pause();
        el.removeAttribute("src");
      }
      if (speechSynthesisAvailable()) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  // Smooth position updates while playing (Piper audio).
  useEffect(() => {
    if (!playing || systemMode) return;
    let raf = 0;
    const tick = () => {
      const el = elRef.current;
      const sentence = activeSentenceRef.current;
      if (el && sentence && loadedKeyRef.current === sentencePosKey(sentence)) {
        const t = el.currentTime;
        if (Number.isFinite(t) && Math.abs(t - localTimeRef.current) >= 0.15) {
          setLocalTimeBoth(t);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, systemMode, setLocalTimeBoth]);

  // ----- derived source ----------------------------------------------------

  const duration = timeline.timings.length > 0 ? timeline.duration : null;
  const activeStartSecs = useMemo(() => {
    if (!activeSentence) return 0;
    const timing = timeline.timings[activeSentence.globalIndex];
    return timing && timing.sentence.globalIndex === activeSentence.globalIndex
      ? timing.startSecs
      : 0;
  }, [activeSentence, timeline]);
  const position = !activeSentence
    ? 0
    : finished && duration != null
      ? duration
      : systemMode
        ? activeStartSecs
        : Math.min(duration ?? Number.POSITIVE_INFINITY, activeStartSecs + localTime);

  const label = systemMode
    ? "Read aloud - System voice"
    : effectiveVoice
      ? "Read aloud - " + effectiveVoice.name
      : "Read aloud";

  const source = useMemo<ReaderAudioSource>(
    () => ({
      kind: "tts",
      id: systemMode ? SYSTEM_VOICE_ID : (effectiveVoiceId ?? ""),
      label,
      duration,
      position,
      playing,
      rate,
      volume,
      muted,
      loading,
      error,
      chapters: timeline.chapters,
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
      systemMode,
      effectiveVoiceId,
      label,
      duration,
      position,
      playing,
      rate,
      volume,
      muted,
      loading,
      error,
      timeline.chapters,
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

  const activeSentenceOut = useMemo<ActiveTtsSentence | null>(() => {
    if (!activeSentence) return null;
    return {
      sectionIndex: activeSentence.sectionIndex,
      indexInSection: activeSentence.indexInSection,
      globalIndex: activeSentence.globalIndex,
      wordIndex,
    };
  }, [activeSentence, wordIndex]);

  const hasText = !!activeSentence || (doc?.sentences.length ?? 0) > 0;

  return {
    source,
    mode: systemMode ? "system" : "piper",
    voiceId: systemMode ? SYSTEM_VOICE_ID : effectiveVoiceId,
    voice: systemMode ? null : effectiveVoice,
    activeSentence: activeSentenceOut,
    initialized,
    hasText,
    finished,
    selectVoice,
    selectSystem,
    stop,
    flushAnchor,
    retry,
    readFrom,
  };
}
