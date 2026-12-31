import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { Loader2, SlidersHorizontal } from "lucide-react";
import { api } from "@/lib/api";
import type { TtsStatus } from "@/types";
import { PdfiumDocument } from "@/lib/reader/pdfiumEngine";
import { hasUsableEmbeddedText } from "@/lib/reader/ocrEngine";
import {
  buildReaderBlocks,
  detectScannedPdf,
  isReadableEmbeddedText,
  type ReaderBlock,
} from "@/lib/reader/pageStructure";
import {
  buildHeadingOutline,
  normalizeOutline,
  type CustomBookmark,
  type OutlineEntry,
} from "@/lib/reader/bookChapters";
import {
  ReaderControlBar,
  ReaderHeader,
  type PdfViewMode,
  type ReaderColumnWidth,
  type ReaderLineHeight,
  type ReaderTheme,
} from "./ReaderToolbar";
import { PdfReader } from "./PdfReader";
import { PdfReflowReader } from "./PdfReflowReader";
import { ReaderSearchSidebar, type ReaderSearchHit } from "./ReaderSearchSidebar";
import { ReaderChaptersSidebar } from "./ReaderChaptersSidebar";
import { EpubReader } from "./EpubReader";
import { TxtReader } from "./TxtReader";
import { fileExtension, isAudiobookPath, splitBookFiles } from "@/lib/reader/audio/sources";
import type { PlaylistPart } from "@/lib/reader/audio/types";
import { useAudioBookSource } from "./audio/useAudioBookSource";
import { ReaderAudioDock } from "./audio/ReaderAudioDock";
import { AudioSourceSelect, type AudioSourceDocument } from "./audio/AudioSourceSelect";
import { AudioChapterMenu } from "./audio/AudioChapterMenu";
import { AudioChaptersSidebar } from "./audio/AudioChaptersSidebar";
import { AudioListenPane } from "./AudioListenPane";
import { useReaderMediaSession } from "./audio/useReaderMediaSession";
import {
  useTtsSource,
  SYSTEM_VOICE_ID,
  systemVoicesAvailable,
} from "./audio/useTtsSource";
import { useTtsDocument } from "./audio/useTtsDocument";
import { useTtsHighlight } from "./audio/useTtsHighlight";
import { sentenceIndexAtDomOffset } from "@/lib/reader/tts/document";
import { extractDomText } from "@/lib/reader/tts/domText";
import { VoiceDialog, type VoiceDialogHighlight } from "./tts/VoiceDialog";

export interface BookReaderTarget {
  mediaId: number;
  title: string;
  filePath: string;
}

interface BookReaderViewProps {
  target: BookReaderTarget;
  onClose: () => void;
  onProgressSaved?: () => void;
}

const PREFS_KEY = "watchflow_reader_prefs_v1";
interface ReaderPrefs {
  theme: ReaderTheme;
  fontSize: number;
  fontFamily: string;
  bold: boolean;
  lineHeight: ReaderLineHeight;
  columnWidth: ReaderColumnWidth;
  viewMode: PdfViewMode;
  /** null until the user collapses/expands the audio dock once. */
  audioDockCollapsed: boolean | null;
  audioVolume: number;
  audioMuted: boolean;
}

function loadPrefs(): ReaderPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ReaderPrefs>;
      return {
        // Legacy "sepia" prefs map to the light theme.
        theme:
          parsed.theme === "light" || (parsed.theme as string | undefined) === "sepia"
            ? "light"
            : "dark",
        fontSize:
          typeof parsed.fontSize === "number" && parsed.fontSize >= 12 && parsed.fontSize <= 32
            ? parsed.fontSize
            : 18,
        // Legacy sans/serif/mono presets and missing values use the default serif.
        fontFamily:
          typeof parsed.fontFamily === "string" &&
          parsed.fontFamily.trim() !== "" &&
          !["sans", "serif", "mono"].includes(parsed.fontFamily)
            ? parsed.fontFamily
            : "",
        // Accept the short-lived fontWeight pref ("bold") from earlier builds.
        bold:
          parsed.bold === true ||
          (parsed as { fontWeight?: string }).fontWeight === "bold",
        lineHeight:
          parsed.lineHeight === "compact" || parsed.lineHeight === "airy"
            ? parsed.lineHeight
            : "regular",
        columnWidth:
          parsed.columnWidth === "narrow" || parsed.columnWidth === "wide"
            ? parsed.columnWidth
            : "normal",
        viewMode: parsed.viewMode === "reader" ? "reader" : "pdf",
        audioDockCollapsed:
          typeof parsed.audioDockCollapsed === "boolean" ? parsed.audioDockCollapsed : null,
        audioVolume:
          typeof parsed.audioVolume === "number" && parsed.audioVolume >= 0 && parsed.audioVolume <= 1
            ? parsed.audioVolume
            : 1,
        audioMuted: parsed.audioMuted === true,
      };
    }
  } catch {
    // ignore storage errors
  }
  return {
    theme: "dark",
    fontSize: 18,
    fontFamily: "",
    bold: false,
    lineHeight: "regular",
    columnWidth: "normal",
    viewMode: "pdf",
    audioDockCollapsed: null,
    audioVolume: 1,
    audioMuted: false,
  };
}

const READABLE_DOC_EXTS = new Set(["pdf", "epub", "txt"]);

function detectFormat(path: string): "PDF" | "EPUB" | "TXT" {
  const lower = path.toLowerCase();
  if (lower.endsWith(".epub")) return "EPUB";
  if (lower.endsWith(".txt")) return "TXT";
  return "PDF";
}

function baseName(path: string): string {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || path;
}

export function BookReaderView({
  target,
  onClose,
  onProgressSaved,
}: BookReaderViewProps) {
  const targetIsAudio = isAudiobookPath(target.filePath);
  const appWindow = useRef(getCurrentWindow()).current;
  const initialPrefs = useRef(loadPrefs()).current;

  // Text document shown in the reader pane. null = Listen mode (audio only).
  const [activeDocumentPath, setActiveDocumentPath] = useState<string | null>(() =>
    targetIsAudio ? null : target.filePath,
  );
  const hasDocument = activeDocumentPath != null;
  const format = activeDocumentPath ? detectFormat(activeDocumentPath) : "PDF";

  const [audioParts, setAudioParts] = useState<PlaylistPart[]>([]);
  const [documentFiles, setDocumentFiles] = useState<AudioSourceDocument[]>([]);
  const [bookFilesLoaded, setBookFilesLoaded] = useState(false);
  // Collapsed by default when the window opened on a text file that has audio.
  const [dockCollapsed, setDockCollapsed] = useState<boolean>(
    initialPrefs.audioDockCollapsed ?? !targetIsAudio,
  );

  const engine = useAudioBookSource({
    mediaId: target.mediaId,
    parts: audioParts,
    preferredPartPath: targetIsAudio ? target.filePath : null,
    onProgressSaved,
  });
  const hasAudio = audioParts.length > 0;
  const listenMode = !hasDocument && hasAudio;
  // The dock is also shown for document-only books so Read aloud is reachable.
  const showDock = bookFilesLoaded && (hasAudio || hasDocument);

  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PdfiumDocument | null>(null);
  // Path the loaded bytes/pdfDoc belong to (guards TTS against stale content).
  const [docSourcePath, setDocSourcePath] = useState<string | null>(null);
  const [epubChapters, setEpubChapters] = useState<{
    path: string;
    chapters: string[];
  } | null>(null);
  const [pdfAspectRatio, setPdfAspectRatio] = useState(1.33);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState<number | null>(null);
  const [pdfOffset, setPdfOffset] = useState(0);
  const [zoom, setZoom] = useState(1.25);
  const [fontSize, setFontSize] = useState(initialPrefs.fontSize);
  const [fontFamily, setFontFamily] = useState<string>(initialPrefs.fontFamily);
  const [bold, setBold] = useState(initialPrefs.bold);
  const [lineHeight, setLineHeight] = useState<ReaderLineHeight>(initialPrefs.lineHeight);
  const [columnWidth, setColumnWidth] = useState<ReaderColumnWidth>(initialPrefs.columnWidth);
  const [theme, setTheme] = useState<ReaderTheme>(initialPrefs.theme);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const themeRafRef = useRef(0);
  // Swap themes in a single frame: briefly disable transitions so controls
  // with transition-colors don't lag behind the instant token change.
  const handleThemeChange = useCallback((next: ReaderTheme) => {
    rootRef.current?.classList.add("theme-switching");
    setTheme(next);
    if (themeRafRef.current) cancelAnimationFrame(themeRafRef.current);
    themeRafRef.current = requestAnimationFrame(() => {
      themeRafRef.current = requestAnimationFrame(() => {
        rootRef.current?.classList.remove("theme-switching");
        themeRafRef.current = 0;
      });
    });
  }, []);
  useEffect(() => {
    return () => {
      if (themeRafRef.current) cancelAnimationFrame(themeRafRef.current);
    };
  }, []);
  const [viewMode, setViewMode] = useState<PdfViewMode>(initialPrefs.viewMode);
  // Whether the PDF has selectable text. Reader mode is only offered for text
  // PDFs; scanned image books stay in page (PDF) view.
  const [pdfKind, setPdfKind] = useState<"text" | "scanned" | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<ReaderSearchHit[]>([]);
  const [searchSearching, setSearchSearching] = useState(false);
  const [searchProgress, setSearchProgress] = useState<{ page: number; total: number } | null>(null);
  const [searchLimitReached, setSearchLimitReached] = useState(false);
  const [searchActiveIndex, setSearchActiveIndex] = useState(-1);
  const [searchFocusSignal, setSearchFocusSignal] = useState(0);
  const searchIdRef = useRef(0);

  const [chaptersOpen, setChaptersOpen] = useState(false);
  const [chaptersDialogOpen, setChaptersDialogOpen] = useState(false);

  // Read-aloud (TTS) state: it is an alternative audio source inside the same
  // book window, sharing the dock controls with the audiobook engine.
  const [ttsActive, setTtsActive] = useState(false);
  const [ttsStatus, setTtsStatus] = useState<TtsStatus | null>(null);
  const [voiceDialogOpen, setVoiceDialogOpen] = useState(false);
  const [voiceDialogHighlight, setVoiceDialogHighlight] = useState<VoiceDialogHighlight | null>(
    null,
  );
  const [pendingReadAloudVoiceId, setPendingReadAloudVoiceId] = useState<string | null>(null);
  const readerPaneRef = useRef<HTMLDivElement | null>(null);
  const [outline, setOutline] = useState<OutlineEntry[]>([]);
  const [outlineLoading, setOutlineLoading] = useState(false);
  const [fallbackProgress, setFallbackProgress] = useState<{
    page: number;
    total: number;
  } | null>(null);
  const [bookmarks, setBookmarks] = useState<CustomBookmark[]>([]);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  // Fullscreen chrome is edge-triggered: the header reveals only at the top
  // edge and the footer only at the bottom edge, independent of each other.
  const [headerVisible, setHeaderVisible] = useState(true);
  const [footerVisible, setFooterVisible] = useState(true);

  // Restore saved audio volume/mute UI prefs once (not durable playback state).
  const audioPrefsRestoredRef = useRef(false);
  useEffect(() => {
    if (audioPrefsRestoredRef.current) return;
    audioPrefsRestoredRef.current = true;
    if (initialPrefs.audioVolume !== 1) engine.source.setVolume(initialPrefs.audioVolume);
    if (initialPrefs.audioMuted) engine.source.toggleMute();
  }, [engine.source, initialPrefs.audioMuted, initialPrefs.audioVolume]);

  // Load the book's attached files once: audio parts drive the dock/engine.
  useEffect(() => {
    let cancelled = false;
    setBookFilesLoaded(false);
    setAudioParts([]);
    setDocumentFiles([]);
    api
      .getMediaDetail(target.mediaId)
      .then((detail) => {
        if (cancelled) return;
        const { audioFiles, documentFiles: rawDocuments } = splitBookFiles(detail.files);
        setAudioParts(
          audioFiles.map((f) => ({
            filePath: f.file_path,
            fileName: f.file_name,
            durationSecs: f.duration_secs ?? null,
          })),
        );
        setDocumentFiles(
          rawDocuments
            .filter((f) => READABLE_DOC_EXTS.has(fileExtension(f.file_path)))
            .map((f) => ({ filePath: f.file_path, fileName: f.file_name })),
        );
        setBookFilesLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setAudioParts([]);
        setDocumentFiles([]);
        setBookFilesLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [target.mediaId]);

  const audioPartNames = useMemo(() => {
    const names: Record<number, string> = {};
    audioParts.forEach((part, index) => {
      names[index] = part.fileName;
    });
    return names;
  }, [audioParts]);
  const activeAudioPart =
    engine.activePartIndex >= 0 ? audioParts[engine.activePartIndex] : undefined;
  const activeAudioChapter =
    engine.activeChapterIndex >= 0 ? engine.chapters[engine.activeChapterIndex] : null;

  // Keep maximize/fullscreen state synced with native window state
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    const sync = () => {
      void appWindow.isMaximized().then(setIsMaximized).catch(() => {});
      void appWindow.isFullscreen().then(setIsFullscreen).catch(() => {});
    };
    sync();
    void appWindow
      .onResized(() => sync())
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => unlisten?.();
  }, [appWindow]);

  // In fullscreen both bars start hidden. Moving the cursor to the top edge
  // shows only the header, the bottom edge shows only the footer; moving or
  // clicking anywhere in the content keeps them hidden. Layout effect avoids
  // a one-frame flash of the chrome when entering fullscreen.
  useLayoutEffect(() => {
    if (!isFullscreen) {
      setHeaderVisible(true);
      setFooterVisible(true);
      return;
    }
    const EDGE_ZONE = 64;
    setHeaderVisible(false);
    setFooterVisible(false);
    const onMove = (e: MouseEvent) => {
      const y = e.clientY;
      setHeaderVisible(y <= EDGE_ZONE);
      setFooterVisible(y >= window.innerHeight - EDGE_ZONE);
    };
    window.addEventListener("mousemove", onMove, { passive: true });
    return () => window.removeEventListener("mousemove", onMove);
  }, [isFullscreen]);

  const toggleFullscreen = useCallback(async () => {
    try {
      const next = !(await appWindow.isFullscreen());
      await appWindow.setFullscreen(next);
      setIsFullscreen(next);
    } catch {
      // ignore if window lacks fullscreen support
    }
  }, [appWindow]);

  const toggleMaximize = useCallback(async () => {
    try {
      await appWindow.toggleMaximize();
      setIsMaximized(await appWindow.isMaximized());
    } catch {
      // ignore
    }
  }, [appWindow]);

  const latestRef = useRef({ page: 1, totalPages: null as number | null, pdfOffset: 0 });
  latestRef.current = { page, totalPages, pdfOffset };
  const saveTimerRef = useRef<number | null>(null);

  const flushSave = useCallback(async () => {
    if (!activeDocumentPath) return;
    const snap = latestRef.current;
    try {
      await api.saveReadingProgress({
        media_item_id: target.mediaId,
        file_path: activeDocumentPath,
        current_page: snap.page,
        total_pages: snap.totalPages,
        pdf_page_offset: snap.pdfOffset,
      });
      onProgressSaved?.();
    } catch {
      // silent during unload/debounce
    }
  }, [target.mediaId, activeDocumentPath, onProgressSaved]);

  useEffect(() => {
    let cancelled = false;
    let openedDoc: PdfiumDocument | null = null;
    if (!activeDocumentPath) {
      // Listen mode: no document is loaded until the user picks a text source.
      setLoading(false);
      setError(null);
      setPdfDoc(null);
      setBytes(null);
      setPdfKind(null);
      setDocSourcePath(null);
      setEpubChapters(null);
      setTotalPages(null);
      setOutline([]);
      return;
    }
    setLoading(true);
    setError(null);
    setPdfDoc(null);
    setBytes(null);
    setPdfKind(null);
    setDocSourcePath(null);
    setEpubChapters(null);
    setPdfOffset(0);
    setPage(1);

    (async () => {
      try {
        const [rawBytes, saved] = await Promise.all([
          api.readLocalBookBytes(activeDocumentPath),
          api.getReadingProgress(target.mediaId, activeDocumentPath).catch(() => null),
        ]);
        if (cancelled) return;
        const data = new Uint8Array(rawBytes);
        if (saved) {
          setPage(Math.max(1, saved.current_page));
          if (saved.total_pages) setTotalPages(saved.total_pages);
          setPdfOffset(saved.pdf_page_offset || 0);
        }
        if (format === "PDF") {
          const doc = await PdfiumDocument.open(data);
          if (cancelled) {
            await doc.close();
            return;
          }
          openedDoc = doc;
          const size = await doc.getPageSize(0);
          if (!cancelled && size.width > 0 && size.height > 0) {
            setPdfAspectRatio(size.height / size.width);
          }
          // Reader mode is only offered for PDFs with selectable text; scanned
          // image books stay in page (PDF) view.
          const scanned = await detectScannedPdf(doc.pageCount, (idx) =>
            doc.extractPageText(idx),
          );
          if (!cancelled) {
            setPdfKind(scanned ? "scanned" : "text");
            if (scanned) setViewMode("pdf");
            setPdfDoc(doc);
            setTotalPages(doc.pageCount);
          }
        } else {
          setBytes(data);
        }
        if (!cancelled) {
          setDocSourcePath(activeDocumentPath);
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (openedDoc) {
        void openedDoc.close();
      }
    };
  }, [target.mediaId, activeDocumentPath, format]);

  // ----- Read aloud (TTS) ---------------------------------------------------

  // Refresh installed runtime/voice status on mount. The voice dialog
  // refreshes it again whenever it opens.
  useEffect(() => {
    let cancelled = false;
    api
      .ttsGetStatus()
      .then((status) => {
        if (!cancelled) setTtsStatus(status);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const ttsVoices = useMemo(() => ttsStatus?.voices ?? [], [ttsStatus]);
  const installedReadAloudVoices = useMemo(
    () => ttsVoices.filter((v) => v.installed),
    [ttsVoices],
  );
  const ttsStatusRef = useRef<TtsStatus | null>(ttsStatus);
  ttsStatusRef.current = ttsStatus;

  const ttsDocState = useTtsDocument({
    loadedPath: docSourcePath,
    activePath: activeDocumentPath,
    format,
    bytes,
    pdfDoc,
    pdfKind,
    epubChapters: epubChapters?.path === activeDocumentPath ? epubChapters.chapters : null,
  });

  const tts = useTtsSource({
    mediaId: target.mediaId,
    filePath: activeDocumentPath,
    document: ttsDocState.document,
    voices: ttsVoices,
    prepareSection: ttsDocState.prepareSection,
    initialVolume: initialPrefs.audioVolume,
    initialMuted: initialPrefs.audioMuted,
  });

  // Refs keep reader-level callbacks stable while playback state ticks.
  const ttsActiveRef = useRef(ttsActive);
  ttsActiveRef.current = ttsActive;
  const ttsRef = useRef(tts);
  ttsRef.current = tts;
  const engineRef = useRef(engine);
  engineRef.current = engine;

  // Switch the dock from the audiobook source to read-aloud. Never auto-plays:
  // the TTS engine stays paused at its resume sentence until the user presses
  // play. The first entry carries the shared volume/mute over.
  const activateReadAloud = useCallback((voiceId: string) => {
    const e = engineRef.current;
    const t = ttsRef.current;
    e.source.pause();
    if (!ttsActiveRef.current) {
      t.source.setVolume(e.source.volume);
      if (e.source.muted !== t.source.muted) t.source.toggleMute();
    }
    if (voiceId === SYSTEM_VOICE_ID) t.selectSystem();
    else t.selectVoice(voiceId);
    ttsActiveRef.current = true;
    setTtsActive(true);
  }, []);

  // Booking the built-in system voice needs no download; a Piper voice opens
  // Manage voices at the missing piece (runtime first, then the voice).
  const requestReadAloud = useCallback(
    (voiceId: string) => {
      if (voiceId === SYSTEM_VOICE_ID) {
        activateReadAloud(voiceId);
        return;
      }
      const status = ttsStatusRef.current;
      const runtimeInstalled = status?.runtime.installed ?? false;
      const voiceInstalled =
        status?.voices.some((v) => v.id === voiceId && v.installed) ?? false;
      if (runtimeInstalled && voiceInstalled) {
        setPendingReadAloudVoiceId(null);
        activateReadAloud(voiceId);
        return;
      }
      setVoiceDialogHighlight(
        runtimeInstalled ? { kind: "voice", id: voiceId } : { kind: "runtime" },
      );
      setPendingReadAloudVoiceId(voiceId);
      setVoiceDialogOpen(true);
    },
    [activateReadAloud],
  );

  // Once the pending voice and the runtime are installed, start reading aloud
  // with it and close the dialog.
  useEffect(() => {
    if (!voiceDialogOpen || !pendingReadAloudVoiceId) return;
    const runtimeInstalled = ttsStatus?.runtime.installed ?? false;
    if (!runtimeInstalled) return;
    const voiceInstalled =
      ttsStatus?.voices.some((v) => v.id === pendingReadAloudVoiceId && v.installed) ?? false;
    if (!voiceInstalled) {
      setVoiceDialogHighlight((cur) =>
        cur?.kind === "voice" && cur.id === pendingReadAloudVoiceId
          ? cur
          : { kind: "voice", id: pendingReadAloudVoiceId },
      );
      return;
    }
    activateReadAloud(pendingReadAloudVoiceId);
    setPendingReadAloudVoiceId(null);
    setVoiceDialogHighlight(null);
    setVoiceDialogOpen(false);
  }, [voiceDialogOpen, pendingReadAloudVoiceId, ttsStatus, activateReadAloud]);

  const handleVoiceDialogOpenChange = useCallback((open: boolean) => {
    setVoiceDialogOpen(open);
    if (!open) {
      setPendingReadAloudVoiceId(null);
      setVoiceDialogHighlight(null);
    }
  }, []);

  const openVoiceDialog = useCallback(() => {
    // Opened explicitly from "Manage voices…": pre-highlight the runtime when
    // it is the missing first-run piece. The dialog refreshes status on open.
    const status = ttsStatusRef.current;
    setPendingReadAloudVoiceId(null);
    setVoiceDialogHighlight(
      status && !status.runtime.installed ? { kind: "runtime" } : null,
    );
    setVoiceDialogOpen(true);
  }, []);

  // "Use" in Manage voices: start reading aloud once the runtime is present,
  // otherwise keep the voice pending and point at the runtime download.
  const handleUseVoice = useCallback(
    (voiceId: string) => {
      const status = ttsStatusRef.current;
      if (status?.runtime.installed) {
        setPendingReadAloudVoiceId(null);
        setVoiceDialogHighlight(null);
        activateReadAloud(voiceId);
        setVoiceDialogOpen(false);
      } else {
        setPendingReadAloudVoiceId(voiceId);
        setVoiceDialogHighlight({ kind: "runtime" });
      }
    },
    [activateReadAloud],
  );

  // Leave read-aloud for the audiobook source: stop + save the anchor and
  // carry the shared volume/mute back to the audiobook engine.
  const leaveTts = useCallback((syncToAudiobook: boolean) => {
    const t = ttsRef.current;
    void t.stop();
    if (syncToAudiobook) {
      const e = engineRef.current;
      e.source.setVolume(t.source.volume);
      if (e.source.muted !== t.source.muted) e.source.toggleMute();
    }
    ttsActiveRef.current = false;
    setTtsActive(false);
  }, []);

  // The open document has no readable text for read-aloud (e.g. a scanned
  // PDF): surface the engine error inside Manage voices.
  const ttsDocumentNotice =
    ttsActive && tts.initialized && !tts.hasText
      ? (tts.source.error ?? "No readable text found in this document.")
      : null;

  const ttsHighlight = useTtsHighlight({
    enabled: ttsActive,
    format,
    pdfViewMode: viewMode,
    page,
    document: ttsDocState.document,
    activeSentence: tts.activeSentence,
    setPage,
    paneRef: readerPaneRef,
  });
  const pauseFollow = ttsHighlight.pauseFollow;

  // Click anywhere in the reader text to read from that sentence: seeks while
  // read-aloud is active (keeping play/pause) or switches the dock to
  // read-aloud paused at the sentence, and always re-enables follow.
  const handleReaderClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      const pane = readerPaneRef.current;
      if (!pane) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest("a,button,input,select,textarea,[role='button']")) return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) {
        return;
      }

      let sectionIndex = -1;
      let indexInSection = -1;
      if (format === "PDF") {
        if (viewMode !== "reader" || pdfKind !== "text") return;
        const span = target.closest<HTMLElement>("[data-tts-sentence]");
        const pageEl = target.closest<HTMLElement>("[data-reflow-page]");
        if (!span || !pageEl) return;
        const pageNum = Number(pageEl.dataset.reflowPage);
        const idx = Number(span.dataset.ttsSentence);
        if (!Number.isFinite(pageNum) || pageNum < 1) return;
        if (!Number.isFinite(idx) || idx < 0) return;
        sectionIndex = pageNum - 1;
        indexInSection = idx;
      } else {
        const selector =
          format === "TXT" ? '[data-reader-surface="txt"]' : '[data-reader-surface="epub"]';
        const surface = pane.querySelector<HTMLElement>(selector);
        if (!surface || !surface.contains(target)) return;
        const docAny = document as Document & {
          caretRangeFromPoint?: (x: number, y: number) => Range | null;
          caretPositionFromPoint?: (
            x: number,
            y: number,
          ) => { offsetNode: Node; offset: number } | null;
        };
        let range: Range | null = null;
        if (typeof docAny.caretRangeFromPoint === "function") {
          range = docAny.caretRangeFromPoint(e.clientX, e.clientY);
        } else if (typeof docAny.caretPositionFromPoint === "function") {
          const pos = docAny.caretPositionFromPoint(e.clientX, e.clientY);
          if (pos) {
            range = document.createRange();
            range.setStart(pos.offsetNode, pos.offset);
            range.collapse(true);
          }
        }
        if (!range) return;
        const map = extractDomText(surface);
        const seg = map.segments.find((s) => s.node === range.startContainer);
        if (!seg) return;
        const offset = seg.start + range.startOffset;
        const section = ttsDocState.document?.sections[page - 1];
        if (!section || section.sentences.length === 0) return;
        const idx = sentenceIndexAtDomOffset(section.sentences, map.text, offset);
        if (idx < 0) return;
        sectionIndex = page - 1;
        indexInSection = idx;
      }

      if (!ttsActiveRef.current) {
        const current = ttsRef.current.voiceId;
        const currentInstalled =
          current === SYSTEM_VOICE_ID ||
          installedReadAloudVoices.some((v) => v.id === current);
        if (current && currentInstalled) {
          activateReadAloud(current);
        } else if (systemVoicesAvailable()) {
          activateReadAloud(SYSTEM_VOICE_ID);
        } else {
          openVoiceDialog();
          return;
        }
      }
      ttsRef.current.readFrom(sectionIndex, indexInSection);
      ttsHighlight.resumeFollow();
    },
    [
      format,
      viewMode,
      pdfKind,
      page,
      ttsDocState.document,
      installedReadAloudVoices,
      activateReadAloud,
      openVoiceDialog,
      ttsHighlight.resumeFollow,
    ],
  );

  // Reading a PDF aloud: extract the next page ahead of time so page turns do
  // not wait for text extraction.
  const prepareTtsSection = ttsDocState.prepareSection;
  const activeTtsSection = tts.activeSentence?.sectionIndex ?? null;
  useEffect(() => {
    if (!ttsActive || format !== "PDF" || !prepareTtsSection || !pdfDoc) return;
    if (activeTtsSection == null) return;
    const next = activeTtsSection + 1;
    if (next >= pdfDoc.pageCount) return;
    void prepareTtsSection(next);
  }, [ttsActive, format, prepareTtsSection, activeTtsSection, pdfDoc]);

  // Shared dock volume/mute (whichever source is active) feeds the UI prefs.
  const activeVolume = ttsActive ? tts.source.volume : engine.source.volume;
  const activeMuted = ttsActive ? tts.source.muted : engine.source.muted;
  useEffect(() => {
    try {
      const prefs: ReaderPrefs = {
        theme,
        fontSize,
        fontFamily,
        bold,
        lineHeight,
        columnWidth,
        viewMode,
        audioDockCollapsed: dockCollapsed,
        audioVolume: activeVolume,
        audioMuted: activeMuted,
      };
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // ignore storage errors
    }
  }, [
    theme,
    fontSize,
    fontFamily,
    bold,
    lineHeight,
    columnWidth,
    viewMode,
    dockCollapsed,
    activeVolume,
    activeMuted,
  ]);

  // Debounced auto-save when page or offset changes
  useEffect(() => {
    if (!activeDocumentPath || loading || (format === "PDF" ? !pdfDoc : !bytes)) return;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      void flushSave();
    }, 800);
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, [activeDocumentPath, page, totalPages, pdfOffset, loading, format, pdfDoc, bytes, flushSave]);

  const flushSaveRef = useRef(flushSave);
  flushSaveRef.current = flushSave;

  // Keep the engine's flush/toggle callbacks in refs so reader-level effects
  // (keyboard, close handling) stay stable while playback position ticks.
  const audioFlushRef = useRef<() => Promise<void>>(async () => {});
  audioFlushRef.current = async () => {
    await Promise.all([engine.flushSave(), tts.flushAnchor()]);
  };
  const audioToggleRef = useRef<(() => void) | null>(null);
  audioToggleRef.current = ttsActive
    ? tts.source.error
      ? null
      : tts.source.toggle
    : hasAudio && bookFilesLoaded && !engine.source.error
      ? engine.source.toggle
      : null;

  // Source picker actions: text documents, Listen mode and audiobook parts.
  const selectDocument = useCallback(
    (path: string) => {
      if (path === activeDocumentPath) {
        // Re-selecting the same text source while reading aloud stops TTS.
        if (ttsActiveRef.current) leaveTts(true);
        return;
      }
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      void flushSave();
      if (ttsActiveRef.current) {
        // Keep read-aloud active: the TTS engine reloads for the new document
        // and stays paused at that document's own resume anchor.
        void ttsRef.current.stop();
      }
      setSearchOpen(false);
      setActiveDocumentPath(path);
    },
    [activeDocumentPath, flushSave, leaveTts],
  );

  const selectListenOnly = useCallback(() => {
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    void flushSave();
    setSearchOpen(false);
    if (ttsActiveRef.current) leaveTts(true);
    setActiveDocumentPath(null);
  }, [flushSave, leaveTts]);

  const selectAudioPart = useCallback(
    (index: number) => {
      if (ttsActiveRef.current) leaveTts(true);
      engineRef.current.selectPart(index);
    },
    [leaveTts],
  );

  const handleClose = useCallback(async () => {
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    await Promise.all([flushSave(), audioFlushRef.current()]);
    onClose();
  }, [flushSave, onClose]);

  // Active audio source: read-aloud (TTS) or the audiobook engine.
  const activeSource = ttsActive ? tts.source : engine.source;
  const activeTtsChapter =
    ttsActive && tts.source.chapters.length > 0
      ? (() => {
          const chapters = tts.source.chapters;
          for (let i = chapters.length - 1; i >= 0; i -= 1) {
            if (tts.source.position >= chapters[i].startSecs) return chapters[i];
          }
          return chapters[0];
        })()
      : null;

  // Media keys / OS media controls: best-effort MediaSession metadata + actions.
  useReaderMediaSession({
    enabled: ttsActive || (hasAudio && bookFilesLoaded),
    title: ttsActive ? `${target.title} · ${tts.source.label}` : target.title,
    album: ttsActive
      ? (activeTtsChapter?.title ?? null)
      : activeAudioPart || activeAudioChapter
        ? [activeAudioPart?.fileName, activeAudioChapter?.title].filter(Boolean).join(" - ")
        : null,
    playing: activeSource.playing,
    position: activeSource.position,
    duration: activeSource.duration,
    rate: activeSource.rate,
    onPlay: () => activeSource.play(),
    onPause: () => activeSource.pause(),
    onSeekTo: (seconds) => activeSource.seek(seconds),
    onSeekBy: (delta) => activeSource.seekBy(delta),
  });

  // Closing from the window chrome (Alt+F4, title bar): flush reading + audio
  // progress before letting the window go.
  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    let allowClose = false;
    appWindow
      .onCloseRequested((event) => {
        if (allowClose) return;
        event.preventDefault();
        void (async () => {
          try {
            if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
            await Promise.all([flushSaveRef.current(), audioFlushRef.current()]);
          } catch {
            // best-effort: never block closing on a failed save
          }
          if (disposed) return;
          allowClose = true;
          void appWindow.close();
        })();
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [appWindow]);

  // Reset search state whenever the panel closes
  useEffect(() => {
    if (searchOpen) return;
    searchIdRef.current++;
    setSearchQuery("");
    setSearchHits([]);
    setSearchSearching(false);
    setSearchProgress(null);
    setSearchLimitReached(false);
    setSearchActiveIndex(-1);
  }, [searchOpen]);

  // A new query starts without a selected match; if the hit list shrinks,
  // drop a selection that no longer exists.
  useEffect(() => {
    setSearchActiveIndex(-1);
  }, [searchQuery]);
  useEffect(() => {
    setSearchActiveIndex((i) => (i >= searchHits.length ? -1 : i));
  }, [searchHits]);

  // Single entry point shared by Ctrl/Cmd+F and the header button: opens the
  // search sidebar, or refocuses the query field if it is already open.
  const openSearch = useCallback(() => {
    if (searchOpen) setSearchFocusSignal((n) => n + 1);
    else setSearchOpen(true);
  }, [searchOpen]);

  // The header button toggles the sidebar; Ctrl/Cmd+F always opens/refocuses.
  const toggleSearch = useCallback(() => {
    if (searchOpen) setSearchOpen(false);
    else {
      setSearchOpen(true);
      setSearchFocusSignal((n) => n + 1);
    }
  }, [searchOpen]);

  const selectSearchHit = useCallback(
    (hit: ReaderSearchHit, index: number) => {
      pauseFollow();
      setSearchActiveIndex(index);
      setPage(hit.page);
    },
    [pauseFollow],
  );

  const stepSearchHit = (delta: number) => {
    const len = searchHits.length;
    if (len === 0) return;
    const next =
      searchActiveIndex < 0
        ? delta > 0
          ? 0
          : len - 1
        : (searchActiveIndex + delta + len) % len;
    pauseFollow();
    setSearchActiveIndex(next);
    setPage(searchHits[next].page);
  };

  // In-book search across selectable (embedded) text (debounced, cancellable)
  useEffect(() => {
    if (!searchOpen || format !== "PDF" || !pdfDoc) return;
    const q = searchQuery.trim();
    const requestId = ++searchIdRef.current;
    if (!q) {
      setSearchHits([]);
      setSearchSearching(false);
      setSearchProgress(null);
      setSearchLimitReached(false);
      return;
    }
    setSearchHits([]);
    setSearchLimitReached(false);
    setSearchSearching(true);
    const total = pdfDoc.pageCount;
    setSearchProgress({ page: 0, total });
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        const ql = q.toLowerCase();
        const hits: ReaderSearchHit[] = [];
        let hitId = 1;
        let limitReached = false;
        const CONTEXT_BEFORE = 44;
        const CONTEXT_AFTER = 56;
        const MAX_HITS = 120;
        try {
          for (let p = 1; p <= total; p++) {
            if (cancelled || searchIdRef.current !== requestId) return;
            setSearchProgress({ page: p, total });
            // Reader/search use the PDF's selectable (embedded) text only.
            let text = "";
            try {
              const embedded = await pdfDoc.extractPageText(p - 1);
              const normalized = embedded.replace(/\s+/g, " ").trim();
              if (normalized && hasUsableEmbeddedText(normalized)) {
                text = normalized;
              }
            } catch {
              // treat unreadable embedded text as absent
            }
            if (!text) continue;
            const lower = text.toLowerCase();
            let idx = lower.indexOf(ql);
            while (idx !== -1) {
              const start = Math.max(0, idx - CONTEXT_BEFORE);
              const end = Math.min(text.length, idx + q.length + CONTEXT_AFTER);
              const snippet = `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
              hits.push({ id: hitId++, page: p, snippet });
              idx = lower.indexOf(ql, idx + ql.length);
              if (hits.length >= MAX_HITS) {
                limitReached = true;
                break;
              }
            }
            if (limitReached) break;
          }
        } finally {
          if (!cancelled && searchIdRef.current === requestId) {
            setSearchHits(hits);
            setSearchSearching(false);
            setSearchProgress(null);
            setSearchLimitReached(limitReached);
          }
        }
      })();
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchOpen, searchQuery, pdfDoc, format]);

  // Load this book's saved bookmarks whenever the target changes.
  useEffect(() => {
    let cancelled = false;
    setBookmarks([]);
    if (!activeDocumentPath) return;
    api
      .listBookChapterBookmarks(target.mediaId, activeDocumentPath)
      .then((list) => {
        if (!cancelled) setBookmarks(list);
      })
      .catch(() => {
        if (!cancelled) setBookmarks([]);
      });
    return () => {
      cancelled = true;
    };
  }, [target.mediaId, activeDocumentPath]);

  // Extract the embedded PDF outline once per opened document.
  useEffect(() => {
    if (format !== "PDF" || !pdfDoc) {
      setOutline([]);
      setOutlineLoading(false);
      setFallbackProgress(null);
      return;
    }
    let cancelled = false;
    setOutline([]);
    setOutlineLoading(true);
    setFallbackProgress(null);
    void pdfDoc
      .extractOutline()
      .then((entries) => {
        if (cancelled) return;
        setOutline(normalizeOutline(entries, pdfDoc.pageCount));
      })
      .catch(() => {
        if (!cancelled) setOutline([]);
      })
      .finally(() => {
        if (!cancelled) setOutlineLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, format]);

  // Fallback for PDFs without embedded bookmarks: when the chapters sidebar
  // opens with no outline, scan pages in the background for detected headings.
  useEffect(() => {
    if (!chaptersOpen || format !== "PDF" || !pdfDoc) return;
    if (outlineLoading || outline.length > 0 || pdfKind === "scanned") {
      setFallbackProgress(null);
      return;
    }
    let cancelled = false;
    const total = pdfDoc.pageCount;
    setFallbackProgress({ page: 0, total });
    void (async () => {
      const pages: Array<{
        page: number;
        blocks: Array<Pick<ReaderBlock, "kind" | "text" | "level">>;
      }> = [];
      try {
        for (let p = 1; p <= total; p++) {
          if (cancelled) return;
          if (p === 1 || p % 10 === 0) setFallbackProgress({ page: p, total });
          try {
            const layout = await pdfDoc.extractPageLines(p - 1);
            const joined = layout.lines.map((l) => l.text).join("\n");
            if (!isReadableEmbeddedText(joined)) continue;
            const blocks = buildReaderBlocks(layout);
            if (blocks.some((b) => b.kind === "heading")) {
              pages.push({ page: p, blocks });
            }
          } catch {
            // Skip an unreadable page.
          }
          if (p % 10 === 0) {
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
        }
        if (cancelled) return;
        setOutline(buildHeadingOutline(pages));
      } finally {
        if (!cancelled) setFallbackProgress(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [chaptersOpen, format, pdfDoc, outlineLoading, outline.length, pdfKind]);

  const toggleChapters = useCallback(() => {
    setChaptersOpen((open) => !open);
  }, []);

  const addBookmark = useCallback(
    async (input: { page: number; title: string }) => {
      if (!activeDocumentPath) throw new Error("No document is open.");
      const created = await api.addBookChapterBookmark({
        media_item_id: target.mediaId,
        file_path: activeDocumentPath,
        page: input.page,
        title: input.title,
      });
      setBookmarks((prev) => {
        const next = prev.filter((b) => b.id !== created.id);
        next.push(created);
        next.sort((a, b) => a.page - b.page || a.id - b.id);
        return next;
      });
    },
    [target.mediaId, activeDocumentPath],
  );

  const renameBookmark = useCallback(async (id: number, title: string) => {
    const updated = await api.renameBookChapterBookmark(id, title);
    setBookmarks((prev) => prev.map((b) => (b.id === id ? updated : b)));
  }, []);

  const deleteBookmark = useCallback(async (id: number) => {
    await api.deleteBookChapterBookmark(id);
    setBookmarks((prev) => prev.filter((b) => b.id !== id));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName ?? "";
      const typing =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        !!el?.isContentEditable;
      const mod = e.ctrlKey || e.metaKey;
      const noMods = !mod && !e.altKey;

      // Modal dialogs handle their own keys (Escape closes the dialog without
      // leaking to the reader shortcuts below).
      if (chaptersDialogOpen || voiceDialogOpen) return;

      // Match physical keys (e.code) as well as characters so shortcuts keep
      // working on non-Latin keyboard layouts (e.g. Arabic layout maps the F
      // key to "ب" in e.key).
      const isFindKey = e.code === "KeyF" || e.key === "f" || e.key === "F";
      if (mod && !e.altKey && isFindKey) {
        if (format === "PDF" && pdfDoc) {
          e.preventDefault();
          openSearch();
        }
        return;
      }
      if (e.key === "F11") {
        e.preventDefault();
        void toggleFullscreen();
        return;
      }
      // Global audio toggle: works even while a control has focus.
      if (e.ctrlKey && e.altKey && (e.code === "Space" || e.key === " ")) {
        const toggleAudio = audioToggleRef.current;
        if (toggleAudio) {
          e.preventDefault();
          toggleAudio();
        }
        return;
      }
      if (typing) return;

      if (e.key === "Escape") {
        if (searchOpen) {
          e.preventDefault();
          setSearchOpen(false);
        } else if (chaptersOpen) {
          e.preventDefault();
          setChaptersOpen(false);
        } else if (isFullscreen) {
          void toggleFullscreen();
        } else {
          void handleClose();
        }
        return;
      }

      const isViewKey = e.code === "KeyV" || e.key === "v" || e.key === "V";
      if (noMods && isViewKey && format === "PDF" && pdfKind !== "scanned") {
        e.preventDefault();
        setViewMode((m) => (m === "pdf" ? "reader" : "pdf"));
        return;
      }

      if (format === "PDF" && pdfDoc) {
        if (e.key === "ArrowRight" || e.key === "PageDown") {
          e.preventDefault();
          pauseFollow();
          const max = totalPages ?? pdfDoc.pageCount;
          setPage((p) => Math.min(max, p + 1));
        } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
          e.preventDefault();
          pauseFollow();
          setPage((p) => Math.max(1, p - 1));
        } else if (
          noMods &&
          viewMode === "reader" &&
          (e.code === "KeyB" || e.key === "b" || e.key === "B")
        ) {
          e.preventDefault();
          setBold((b) => !b);
        }
      }

      if (hasDocument && (format !== "PDF" || viewMode === "reader") && noMods) {
        if (
          e.key === "+" ||
          e.key === "=" ||
          e.code === "Equal" ||
          e.code === "NumpadAdd"
        ) {
          e.preventDefault();
          setFontSize((f) => Math.min(30, f + 2));
        } else if (
          e.key === "-" ||
          e.key === "_" ||
          e.code === "Minus" ||
          e.code === "NumpadSubtract"
        ) {
          e.preventDefault();
          setFontSize((f) => Math.max(12, f - 2));
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    handleClose,
    isFullscreen,
    toggleFullscreen,
    hasDocument,
    format,
    pdfDoc,
    searchOpen,
    chaptersOpen,
    chaptersDialogOpen,
    voiceDialogOpen,
    viewMode,
    totalPages,
    openSearch,
    pdfKind,
    pauseFollow,
  ]);

  const isReflowText = format !== "PDF" || viewMode === "reader";

  return (
    <div
      ref={rootRef}
      data-reader-theme={theme}
      /* In fullscreen the control bar is a fixed bottom overlay; reserve its
         strip so the in-flow audio dock stays visible above it. */
      className={`fixed inset-0 z-50 flex flex-col bg-[hsl(var(--background))] text-[hsl(var(--foreground))]${
        isFullscreen && showDock ? " pb-[52px]" : ""
      }`}
    >
      <ReaderHeader
        title={target.title}
        format={hasDocument ? format : "AUDIO"}
        visible={!isFullscreen || headerVisible}
        overlay={isFullscreen}
        isFullscreen={isFullscreen}
        isMaximized={isMaximized}
        onOpenSearch={hasDocument && format === "PDF" && pdfDoc ? toggleSearch : undefined}
        searchActive={searchOpen}
        onOpenExternal={() =>
          void api.openBookExternally(activeDocumentPath ?? target.filePath)
        }
        onToggleFullscreen={() => void toggleFullscreen()}
        onMinimize={() => void appWindow.minimize().catch(() => {})}
        onToggleMaximize={() => void toggleMaximize()}
        onClose={() => void handleClose()}
      />

      <div className="flex min-h-0 flex-1">
        {chaptersOpen && listenMode && (
          <AudioChaptersSidebar
            chapters={engine.chapters}
            activeIndex={engine.activeChapterIndex}
            partNames={audioPartNames}
            partCount={audioParts.length}
            onSelect={(chapter) => engine.source.seek(chapter.startSecs)}
            onClose={() => setChaptersOpen(false)}
          />
        )}
        {chaptersOpen && hasDocument && format === "PDF" && pdfDoc && (
          <ReaderChaptersSidebar
            outline={outline}
            outlineLoading={outlineLoading}
            fallbackProgress={fallbackProgress}
            bookmarks={bookmarks}
            currentPage={page}
            totalPages={totalPages ?? pdfDoc.pageCount}
            theme={theme}
            onSelectPage={(p) => {
              pauseFollow();
              setPage(p);
            }}
            onAddBookmark={addBookmark}
            onRenameBookmark={renameBookmark}
            onDeleteBookmark={deleteBookmark}
            onDialogOpenChange={setChaptersDialogOpen}
            onClose={() => setChaptersOpen(false)}
          />
        )}
        <div
          ref={readerPaneRef}
          onClick={handleReaderClick}
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
      {!hasDocument ? (
        listenMode ? (
          <AudioListenPane
            bookTitle={target.title}
            partName={activeAudioPart?.fileName ?? null}
            chapterTitle={activeAudioChapter?.title ?? null}
            position={engine.source.position}
            duration={engine.source.duration}
            playing={engine.source.playing}
            loading={engine.source.loading || !bookFilesLoaded}
            finished={engine.finished}
            error={engine.source.error}
          />
        ) : !bookFilesLoaded || loading ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-sm text-[hsl(var(--muted-foreground))]">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading book…
          </div>
        ) : error ? (
          <div className="flex flex-1 items-center justify-center p-6 text-sm text-[hsl(var(--destructive))]">
            {error}
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-[hsl(var(--muted-foreground))]">
            This book has no playable audio files or readable documents attached.
          </div>
        )
      ) : loading ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-sm text-[hsl(var(--muted-foreground))]">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading book…
        </div>
      ) : error ? (
        <div className="flex flex-1 items-center justify-center p-6 text-sm text-[hsl(var(--destructive))]">
          {error}
        </div>
      ) : format === "PDF" && pdfDoc ? (
        viewMode === "reader" ? (
          <PdfReflowReader
            doc={pdfDoc}
            page={page}
            fontSize={fontSize}
            fontFamily={fontFamily}
            bold={bold}
            lineHeight={lineHeight}
            columnWidth={columnWidth}
            highlightQuery={searchOpen ? searchQuery : ""}
            theme={theme}
            onPageChange={setPage}
            onSwitchToPdf={(p) => {
              if (p != null) setPage(p);
              setViewMode("pdf");
            }}
          />
        ) : (
          <PdfReader
            doc={pdfDoc}
            page={page}
            zoom={zoom}
            aspectRatio={pdfAspectRatio}
            onPageChange={setPage}
          />
        )
      ) : bytes && format === "EPUB" ? (
        <EpubReader
          bytes={bytes}
          chapterIndex={page}
          fontSize={fontSize}
          theme={theme}
          onLoaded={setTotalPages}
          onChapterChange={(p) => {
            pauseFollow();
            setPage(p);
          }}
          onChaptersLoaded={(chapters) => {
            if (activeDocumentPath) setEpubChapters({ path: activeDocumentPath, chapters });
          }}
        />
      ) : bytes ? (
        <TxtReader
          bytes={bytes}
          page={page}
          fontSize={fontSize}
          theme={theme}
          onLoaded={setTotalPages}
        />
      ) : null}
        </div>
        {hasDocument && searchOpen && format === "PDF" && pdfDoc && (
          <ReaderSearchSidebar
            query={searchQuery}
            onQueryChange={setSearchQuery}
            hits={searchHits}
            activeIndex={searchActiveIndex}
            searching={searchSearching}
            progress={searchProgress}
            limitReached={searchLimitReached}
            focusSignal={searchFocusSignal}
            onSelect={selectSearchHit}
            onNext={() => stepSearchHit(1)}
            onPrev={() => stepSearchHit(-1)}
            onClose={() => setSearchOpen(false)}
          />
        )}
      </div>

      {showDock && (
        <ReaderAudioDock
          source={activeSource}
          collapsed={dockCollapsed}
          onCollapsedChange={setDockCollapsed}
          identity={
            audioParts.length > 1 || documentFiles.length > 0 || hasDocument ? (
              <AudioSourceSelect
                audioParts={audioParts}
                activePartIndex={engine.activePartIndex}
                onSelectPart={selectAudioPart}
                documentFiles={documentFiles}
                activeDocumentPath={activeDocumentPath}
                onSelectDocument={selectDocument}
                onListenOnly={selectListenOnly}
                readAloudVoices={hasDocument ? installedReadAloudVoices : undefined}
                readAloudActive={ttsActive}
                readAloudLabel={tts.source.label}
                activeReadAloudId={tts.voiceId}
                onSelectReadAloud={requestReadAloud}
                onSelectSystemVoice={() => activateReadAloud(SYSTEM_VOICE_ID)}
                onOpenVoiceDialog={openVoiceDialog}
              />
            ) : undefined
          }
          voiceControl={
            ttsActive ? (
              <button
                type="button"
                onClick={openVoiceDialog}
                aria-label="Voice settings"
                className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--foreground)/0.08)] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
              >
                <SlidersHorizontal className="h-4 w-4" strokeWidth={1.75} />
              </button>
            ) : undefined
          }
          followControl={
            ttsActive && !ttsHighlight.following ? (
              <button
                type="button"
                onClick={ttsHighlight.resumeFollow}
                className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--foreground)/0.06)] px-2.5 text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--foreground)/0.1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
              >
                Follow reading
              </button>
            ) : undefined
          }
          chapterControl={
            ttsActive ? (
              activeTtsChapter ? (
                <span className="truncate text-xs text-[hsl(var(--muted-foreground))]">
                  {activeTtsChapter.title}
                </span>
              ) : undefined
            ) : engine.chapters.length > 1 ? (
              <AudioChapterMenu
                chapters={engine.chapters}
                activeIndex={engine.activeChapterIndex}
                partNames={audioPartNames}
                partCount={audioParts.length}
                onSelect={(chapter) => engine.source.seek(chapter.startSecs)}
              />
            ) : activeAudioChapter ? (
              <span className="truncate text-xs text-[hsl(var(--muted-foreground))]">
                {activeAudioChapter.title}
              </span>
            ) : undefined
          }
          finished={ttsActive ? tts.finished : engine.finished}
          onRetry={
            ttsActive
              ? tts.initialized && !tts.hasText
                ? undefined
                : tts.retry
              : engine.retry
          }
        />
      )}

      <ReaderControlBar
        fileName={
          hasDocument
            ? baseName(activeDocumentPath as string)
            : (activeAudioPart?.fileName ?? baseName(target.filePath))
        }
        format={hasDocument ? format : "AUDIO"}
        listenMode={listenMode}
        visible={!isFullscreen || footerVisible}
        overlay={isFullscreen}
        onOpenChapters={
          listenMode && hasAudio
            ? toggleChapters
            : hasDocument && format === "PDF" && pdfDoc
              ? toggleChapters
              : undefined
        }
        chaptersActive={chaptersOpen}
        viewMode={format === "PDF" ? viewMode : undefined}
        onViewModeChange={
          format === "PDF"
            ? (mode) => {
                if (mode === "reader" && pdfKind === "scanned") return;
                setViewMode(mode);
              }
            : undefined
        }
        readerDisabled={format === "PDF" && pdfKind === "scanned"}
        currentPage={page}
        totalPages={totalPages}
        onPageChange={(p) => {
          pauseFollow();
          setPage(p);
        }}
        zoomLabel={isReflowText ? `${fontSize}px` : `${Math.round(zoom * 100)}%`}
        onZoomIn={() =>
          isReflowText
            ? setFontSize((f) => Math.min(30, f + 2))
            : setZoom((z) => Math.min(3, Math.round((z + 0.15) * 100) / 100))
        }
        onZoomOut={() =>
          isReflowText
            ? setFontSize((f) => Math.max(12, f - 2))
            : setZoom((z) => Math.max(0.6, Math.round((z - 0.15) * 100) / 100))
        }
        theme={theme}
        onThemeChange={handleThemeChange}
        fontFamily={format === "PDF" && viewMode === "reader" ? fontFamily : undefined}
        onFontFamilyChange={
          format === "PDF" && viewMode === "reader" ? setFontFamily : undefined
        }
        bold={format === "PDF" && viewMode === "reader" ? bold : undefined}
        onBoldChange={format === "PDF" && viewMode === "reader" ? setBold : undefined}
        lineHeight={format === "PDF" && viewMode === "reader" ? lineHeight : undefined}
        onLineHeightChange={
          format === "PDF" && viewMode === "reader" ? setLineHeight : undefined
        }
        columnWidth={format === "PDF" && viewMode === "reader" ? columnWidth : undefined}
        onColumnWidthChange={
          format === "PDF" && viewMode === "reader" ? setColumnWidth : undefined
        }
        pdfOffset={format === "PDF" && viewMode === "pdf" ? pdfOffset : undefined}
        onPdfOffsetChange={
          format === "PDF" && viewMode === "pdf" ? setPdfOffset : undefined
        }
        onOpenExternal={() =>
          void api.openBookExternally(activeDocumentPath ?? target.filePath)
        }
      />

      <VoiceDialog
        open={voiceDialogOpen}
        onOpenChange={handleVoiceDialogOpenChange}
        theme={theme}
        status={ttsStatus}
        onStatusChange={setTtsStatus}
        highlight={voiceDialogHighlight}
        activeVoiceId={tts.voiceId}
        readAloudActive={ttsActive}
        onUseVoice={handleUseVoice}
        documentNotice={ttsDocumentNotice}
      />
    </div>
  );
}
