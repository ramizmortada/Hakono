import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Loader2 } from "lucide-react";
import { api } from "@/lib/api";
import { PdfiumDocument } from "@/lib/reader/pdfiumEngine";
import {
  hasUsableEmbeddedText,
  isOcrTextPlausibleForLang,
  OcrWorkerManager,
  type OcrLang,
} from "@/lib/reader/ocrEngine";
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
import { EpubReader } from "./EpubReader";
import { TxtReader } from "./TxtReader";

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
  ocrLang: OcrLang;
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
        ocrLang:
          parsed.ocrLang === "ara" || parsed.ocrLang === "eng+ara"
            ? parsed.ocrLang
            : "eng",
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
    ocrLang: "eng",
  };
}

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
  const format = detectFormat(target.filePath);
  const appWindow = useRef(getCurrentWindow()).current;
  const initialPrefs = useRef(loadPrefs()).current;

  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PdfiumDocument | null>(null);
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
  const [ocrLang, setOcrLang] = useState<OcrLang>(initialPrefs.ocrLang);
  const [ocrCache, setOcrCache] = useState<Map<number, string>>(() => new Map());
  const [ocrRunning, setOcrRunning] = useState(false);
  const [ocrActivePage, setOcrActivePage] = useState<number | null>(null);
  const [ocrErrors, setOcrErrors] = useState<Map<number, string>>(() => new Map());
  const ocrEmptyPagesRef = useRef<Set<number>>(new Set());
  const ocrAutoStartedRef = useRef(false);
  const ocrUserPausedRef = useRef(false);
  const ocrWorkerRef = useRef<OcrWorkerManager | null>(null);
  const ocrQueueRef = useRef<number[]>([]);
  const ocrRunningRef = useRef(false);
  const ocrLangRef = useRef<OcrLang>(ocrLang);
  const ocrCacheRef = useRef<Map<number, string>>(ocrCache);
  // Bumped whenever a run is cancelled (language switch, pause, clear, unmount)
  // so stale async results and errors from the old run are discarded.
  const ocrRunIdRef = useRef(0);
  const ocrLoopPromiseRef = useRef<Promise<void> | null>(null);
  const ocrPumpRequestedRef = useRef(false);
  const ocrCacheRequestRef = useRef(0);
  const pageRef = useRef(page);
  pageRef.current = page;
  ocrLangRef.current = ocrLang;
  ocrCacheRef.current = ocrCache;

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<ReaderSearchHit[]>([]);
  const [searchSearching, setSearchSearching] = useState(false);
  const [searchProgress, setSearchProgress] = useState<{ page: number; total: number } | null>(null);
  const [searchLimitReached, setSearchLimitReached] = useState(false);
  const [searchActiveIndex, setSearchActiveIndex] = useState(-1);
  const [searchFocusSignal, setSearchFocusSignal] = useState(0);
  const searchIdRef = useRef(0);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  // Fullscreen chrome is edge-triggered: the header reveals only at the top
  // edge and the footer only at the bottom edge, independent of each other.
  const [headerVisible, setHeaderVisible] = useState(true);
  const [footerVisible, setFooterVisible] = useState(true);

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
        ocrLang,
      };
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // ignore storage errors
    }
  }, [theme, fontSize, fontFamily, bold, lineHeight, columnWidth, viewMode, ocrLang]);

  // Load cached OCR pages for the current PDF and language
  useEffect(() => {
    if (format !== "PDF") return;
    let cancelled = false;
    const requestId = ++ocrCacheRequestRef.current;
    api
      .getOcrPages(target.filePath, ocrLang)
      .then((rows) => {
        if (cancelled || ocrCacheRequestRef.current !== requestId) return;
        const map = new Map<number, string>();
        const implausiblePages: number[] = [];
        for (const row of rows) {
          const text = (row.cleaned_text || row.raw_text || "").trim();
          if (!text) continue;
          if (!isOcrTextPlausibleForLang(text, ocrLang)) {
            // Saved under the wrong language: drop it and let OCR redo the page.
            implausiblePages.push(row.page_number);
            continue;
          }
          map.set(row.page_number, text);
        }
        ocrCacheRef.current = map;
        setOcrCache(map);
        if (implausiblePages.length > 0) {
          void api
            .deleteOcrPages(target.filePath, ocrLang, implausiblePages)
            .catch(() => {});
        }
      })
      .catch(() => {
        if (!cancelled && ocrCacheRequestRef.current === requestId) {
          ocrCacheRef.current = new Map();
          setOcrCache(new Map());
        }
      });
    return () => {
      cancelled = true;
    };
  }, [format, target.filePath, ocrLang]);

  // Clean up Tesseract worker on unmount
  useEffect(() => {
    return () => {
      ocrRunIdRef.current++;
      ocrRunningRef.current = false;
      ocrQueueRef.current = [];
      ocrPumpRequestedRef.current = false;
      void ocrWorkerRef.current?.dispose();
      ocrWorkerRef.current = null;
    };
  }, []);

  const updateOcrRunning = useCallback((running: boolean) => {
    ocrRunningRef.current = running;
    setOcrRunning(running);
  }, []);

  // Keep the ref and state cache in sync inside the async OCR loop so page
  // dedupe checks never read a stale Map.
  const setOcrCacheEntry = useCallback((pageNumber: number, text: string) => {
    const next = new Map(ocrCacheRef.current);
    next.set(pageNumber, text);
    ocrCacheRef.current = next;
    setOcrCache(next);
  }, []);

  const replaceOcrCache = useCallback((map: Map<number, string>) => {
    ocrCacheRef.current = map;
    setOcrCache(map);
  }, []);

  const pumpOcrQueue = useCallback(async () => {
    if (!pdfDoc) return;
    if (ocrLoopPromiseRef.current) {
      // A loop is already running: ask it to re-check the queue when it finishes
      // the current pass instead of silently dropping this request.
      ocrPumpRequestedRef.current = true;
      await ocrLoopPromiseRef.current.catch(() => {});
      return;
    }

    const loop = (async () => {
      try {
        do {
          ocrPumpRequestedRef.current = false;
          // Capture the run id and language once per pass. Every await is
          // followed by a run-id check so a cancelled run never saves text,
          // updates the cache, or reports errors under the wrong language.
          const runId = ocrRunIdRef.current;
          const lang = ocrLangRef.current;
          while (ocrQueueRef.current.length > 0) {
            if (ocrRunIdRef.current !== runId) break;
            const nextPage = ocrQueueRef.current.shift()!;
            if (ocrCacheRef.current.has(nextPage) || ocrEmptyPagesRef.current.has(nextPage)) {
              continue;
            }
            setOcrActivePage(nextPage);
            setOcrErrors((prev) => {
              if (!prev.has(nextPage)) return prev;
              const next = new Map(prev);
              next.delete(nextPage);
              return next;
            });
            try {
              const existing = (await pdfDoc.extractPageText(nextPage - 1)).trim();
              if (ocrRunIdRef.current !== runId) break;
              // Skip OCR only when embedded text is genuinely usable. Garbled
              // Arabic (presentation forms / reversed order) still gets OCR.
              if (hasUsableEmbeddedText(existing, lang)) {
                ocrEmptyPagesRef.current.add(nextPage);
                continue;
              }
              const { imageData } = await pdfDoc.renderPageToCanvas(nextPage - 1, 2.2, 1);
              if (ocrRunIdRef.current !== runId) break;
              if (!ocrWorkerRef.current) {
                ocrWorkerRef.current = new OcrWorkerManager();
              }
              const cleaned = await ocrWorkerRef.current.recognizeImageData(imageData, lang);
              if (ocrRunIdRef.current !== runId) break;
              if (cleaned) {
                await api.saveOcrPage({
                  file_path: target.filePath,
                  page_number: nextPage,
                  lang,
                  raw_text: cleaned,
                  cleaned_text: cleaned,
                });
                if (ocrRunIdRef.current !== runId) break;
                setOcrCacheEntry(nextPage, cleaned);
              } else {
                // Blank/image-only page with no recognizable text: mark done silently
                ocrEmptyPagesRef.current.add(nextPage);
                setOcrCacheEntry(nextPage, "");
              }
            } catch (err) {
              if (ocrRunIdRef.current !== runId) break;
              const msg = err instanceof Error ? err.message : String(err);
              console.error("OCR failed on page", nextPage, err);
              setOcrErrors((prev) => {
                const next = new Map(prev);
                next.set(nextPage, msg);
                return next;
              });
              if (msg.includes("Outdated Optimize Dep") || msg.includes("Failed to fetch")) {
                updateOcrRunning(false);
                ocrQueueRef.current = [];
                break;
              }
            }
            if (!ocrRunningRef.current && ocrQueueRef.current.length > 0) {
              // One-shot page requests finish; background book scan stops when paused
              break;
            }
          }
        } while (
          ocrPumpRequestedRef.current &&
          ocrQueueRef.current.length > 0 &&
          ocrRunningRef.current
        );
      } finally {
        setOcrActivePage(null);
      }
    })();

    ocrLoopPromiseRef.current = loop;
    try {
      await loop;
    } finally {
      if (ocrLoopPromiseRef.current === loop) {
        ocrLoopPromiseRef.current = null;
        if (ocrPumpRequestedRef.current) {
          ocrPumpRequestedRef.current = false;
          if (
            ocrQueueRef.current.length > 0 &&
            ocrRunningRef.current &&
            pdfDoc.pageCount > 0
          ) {
            void pumpOcrQueue();
          }
        }
        if (ocrQueueRef.current.length === 0 && ocrRunningRef.current) {
          updateOcrRunning(false);
        }
      }
    }
  }, [pdfDoc, target.filePath, setOcrCacheEntry, updateOcrRunning]);

  const requestOcrPage = useCallback(
    (pageNumber: number) => {
      if (!pdfDoc || pageNumber < 1 || pageNumber > pdfDoc.pageCount) return;
      if (ocrCacheRef.current.has(pageNumber)) return;
      const q = ocrQueueRef.current.filter((p) => p !== pageNumber);
      q.unshift(pageNumber);
      ocrQueueRef.current = q;
      void pumpOcrQueue();
    },
    [pdfDoc, pumpOcrQueue],
  );

  const startOcrBook = useCallback(() => {
    if (!pdfDoc) return;
    const prioritized: number[] = [];
    const total = pdfDoc.pageCount;
    const current = pageRef.current;
    for (let p = current; p <= Math.min(total, current + 2); p++) {
      if (!ocrCacheRef.current.has(p) && !ocrEmptyPagesRef.current.has(p)) {
        prioritized.push(p);
      }
    }
    for (let p = 1; p <= total; p++) {
      if (
        !ocrCacheRef.current.has(p) &&
        !ocrEmptyPagesRef.current.has(p) &&
        !prioritized.includes(p)
      ) {
        prioritized.push(p);
      }
    }
    if (prioritized.length === 0) return;
    ocrQueueRef.current = prioritized;
    ocrPumpRequestedRef.current = false;
    updateOcrRunning(true);
    void pumpOcrQueue();
  }, [pdfDoc, pumpOcrQueue, updateOcrRunning]);

  const toggleOcrBook = useCallback(() => {
    if (!pdfDoc) return;
    if (ocrRunningRef.current) {
      ocrUserPausedRef.current = true;
      // Invalidate the in-flight page so its result is discarded.
      ocrRunIdRef.current++;
      ocrQueueRef.current = [];
      ocrPumpRequestedRef.current = false;
      updateOcrRunning(false);
      return;
    }
    ocrUserPausedRef.current = false;
    startOcrBook();
  }, [pdfDoc, startOcrBook, updateOcrRunning]);

  const handleOcrLangChange = useCallback(
    (lang: OcrLang) => {
      if (lang === ocrLangRef.current) return;
      // Restart in the new language if OCR was running, or if the reader-mode
      // auto-OCR policy is active and the user has not explicitly paused it.
      const shouldRestart =
        ocrRunningRef.current ||
        (viewMode === "reader" && !ocrUserPausedRef.current && !!pdfDoc);

      // Cancel the current run; stale awaits bail at their next run-id check.
      ocrRunIdRef.current++;
      ocrQueueRef.current = [];
      ocrPumpRequestedRef.current = false;
      ocrEmptyPagesRef.current = new Set();
      ocrAutoStartedRef.current = false;
      updateOcrRunning(false);
      setOcrActivePage(null);
      setOcrErrors(new Map());

      // Switch language and clear the visible cache; the cache-load effect
      // repopulates it from the DB for the new language.
      ocrLangRef.current = lang;
      replaceOcrCache(new Map());
      setOcrLang(lang);

      // Drop the old-language worker immediately.
      const oldWorker = ocrWorkerRef.current;
      ocrWorkerRef.current = null;
      if (oldWorker) void oldWorker.dispose();

      if (!shouldRestart) return;
      ocrUserPausedRef.current = false;
      ocrAutoStartedRef.current = true;
      const startForLang = async () => {
        if (ocrLoopPromiseRef.current) {
          await ocrLoopPromiseRef.current.catch(() => {});
        }
        if (ocrLangRef.current !== lang) return;
        startOcrBook();
      };
      void startForLang();
    },
    [viewMode, pdfDoc, startOcrBook, replaceOcrCache, updateOcrRunning],
  );

  // Automatically start background OCR when entering Reader Mode (unless user paused).
  // Callbacks are stable, so this fires only when the mode/book changes, not when
  // the OCR language changes (handleOcrLangChange owns restarts).
  useEffect(() => {
    if (
      format !== "PDF" ||
      viewMode !== "reader" ||
      !pdfDoc ||
      ocrAutoStartedRef.current ||
      ocrUserPausedRef.current
    ) {
      return;
    }
    ocrAutoStartedRef.current = true;
    startOcrBook();
  }, [format, viewMode, pdfDoc, startOcrBook]);

  // While background OCR is running, keep current page + ahead pages at front of queue
  useEffect(() => {
    if (!ocrRunning || !pdfDoc) return;
    const total = pdfDoc.pageCount;
    const ahead: number[] = [];
    for (let p = page; p <= Math.min(total, page + 2); p++) {
      if (!ocrCacheRef.current.has(p)) ahead.push(p);
    }
    if (ahead.length > 0) {
      const rest = ocrQueueRef.current.filter((p) => !ahead.includes(p));
      ocrQueueRef.current = [...ahead, ...rest];
    }
  }, [page, ocrRunning, pdfDoc]);

  const handleClearOcrCache = useCallback(async () => {
    ocrRunIdRef.current++;
    ocrEmptyPagesRef.current = new Set();
    ocrQueueRef.current = [];
    ocrPumpRequestedRef.current = false;
    updateOcrRunning(false);
    setOcrErrors(new Map());
    await api.clearOcrCache(target.filePath, ocrLang).catch(() => {});
    replaceOcrCache(new Map());
  }, [target.filePath, ocrLang, replaceOcrCache, updateOcrRunning]);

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
    const snap = latestRef.current;
    try {
      await api.saveReadingProgress({
        media_item_id: target.mediaId,
        file_path: target.filePath,
        current_page: snap.page,
        total_pages: snap.totalPages,
        pdf_page_offset: snap.pdfOffset,
      });
      onProgressSaved?.();
    } catch {
      // silent during unload/debounce
    }
  }, [target.mediaId, target.filePath, onProgressSaved]);

  useEffect(() => {
    let cancelled = false;
    let openedDoc: PdfiumDocument | null = null;
    setLoading(true);
    setError(null);
    setPdfDoc(null);
    setBytes(null);

    (async () => {
      try {
        const [rawBytes, saved] = await Promise.all([
          api.readLocalBookBytes(target.filePath),
          api.getReadingProgress(target.mediaId, target.filePath).catch(() => null),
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
          if (!cancelled) {
            setPdfDoc(doc);
            setTotalPages(doc.pageCount);
          }
        } else {
          setBytes(data);
        }
        if (!cancelled) setLoading(false);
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
  }, [target.mediaId, target.filePath, format]);

  // Debounced auto-save when page or offset changes
  useEffect(() => {
    if (loading || (format === "PDF" ? !pdfDoc : !bytes)) return;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      void flushSave();
    }, 800);
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, [page, totalPages, pdfOffset, loading, format, pdfDoc, bytes, flushSave]);

  const handleClose = useCallback(async () => {
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    await flushSave();
    onClose();
  }, [flushSave, onClose]);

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

  const selectSearchHit = useCallback((hit: ReaderSearchHit, index: number) => {
    setSearchActiveIndex(index);
    setPage(hit.page);
  }, []);

  const stepSearchHit = (delta: number) => {
    const len = searchHits.length;
    if (len === 0) return;
    const next =
      searchActiveIndex < 0
        ? delta > 0
          ? 0
          : len - 1
        : (searchActiveIndex + delta + len) % len;
    setSearchActiveIndex(next);
    setPage(searchHits[next].page);
  };

  // In-book search across embedded + OCR text (debounced, cancellable)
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
            let text = "";
            try {
              const embedded = await pdfDoc.extractPageText(p - 1);
              const normalized = embedded.replace(/\s+/g, " ").trim();
              if (normalized && hasUsableEmbeddedText(normalized, ocrLangRef.current)) {
                text = normalized;
              }
            } catch {
              // treat unreadable embedded text as absent and fall back to OCR
            }
            if (!text) {
              const ocr = ocrCacheRef.current.get(p);
              if (ocr) text = ocr.replace(/\s+/g, " ").trim();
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
  }, [searchOpen, searchQuery, pdfDoc, format, ocrLang, ocrCache]);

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

      if (mod && !e.altKey && (e.key === "f" || e.key === "F")) {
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
      if (typing) return;

      if (e.key === "Escape") {
        if (searchOpen) {
          e.preventDefault();
          setSearchOpen(false);
        } else if (isFullscreen) {
          void toggleFullscreen();
        } else {
          void handleClose();
        }
        return;
      }

      if (noMods && (e.key === "v" || e.key === "V") && format === "PDF") {
        e.preventDefault();
        setViewMode((m) => (m === "pdf" ? "reader" : "pdf"));
        return;
      }

      if (format === "PDF" && pdfDoc) {
        if (e.key === "ArrowRight" || e.key === "PageDown") {
          e.preventDefault();
          const max = totalPages ?? pdfDoc.pageCount;
          setPage((p) => Math.min(max, p + 1));
        } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
          e.preventDefault();
          setPage((p) => Math.max(1, p - 1));
        } else if (noMods && viewMode === "reader" && (e.key === "b" || e.key === "B")) {
          e.preventDefault();
          setBold((b) => !b);
        }
      }

      if ((format !== "PDF" || viewMode === "reader") && noMods) {
        if (e.key === "+" || e.key === "=") {
          e.preventDefault();
          setFontSize((f) => Math.min(30, f + 2));
        } else if (e.key === "-" || e.key === "_") {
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
    format,
    pdfDoc,
    searchOpen,
    viewMode,
    totalPages,
    openSearch,
  ]);

  const isReflowText = format !== "PDF" || viewMode === "reader";

  return (
    <div
      ref={rootRef}
      data-reader-theme={theme}
      className="fixed inset-0 z-50 flex flex-col bg-[hsl(var(--background))] text-[hsl(var(--foreground))]"
    >
      <ReaderHeader
        title={target.title}
        format={format}
        visible={!isFullscreen || headerVisible}
        overlay={isFullscreen}
        isFullscreen={isFullscreen}
        isMaximized={isMaximized}
        onOpenSearch={format === "PDF" && pdfDoc ? toggleSearch : undefined}
        searchActive={searchOpen}
        onOpenExternal={() => void api.openBookExternally(target.filePath)}
        onToggleFullscreen={() => void toggleFullscreen()}
        onMinimize={() => void appWindow.minimize().catch(() => {})}
        onToggleMaximize={() => void toggleMaximize()}
        onClose={() => void handleClose()}
      />

      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {loading ? (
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
            ocrLang={ocrLang}
            ocrCache={ocrCache}
            ocrActivePage={ocrActivePage}
            ocrRunning={ocrRunning}
            ocrErrors={ocrErrors}
            onRequestOcrPage={requestOcrPage}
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
          onChapterChange={setPage}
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
        {searchOpen && format === "PDF" && pdfDoc && (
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

      <ReaderControlBar
        fileName={baseName(target.filePath)}
        format={format}
        visible={!isFullscreen || footerVisible}
        overlay={isFullscreen}
        viewMode={format === "PDF" ? viewMode : undefined}
        onViewModeChange={format === "PDF" ? setViewMode : undefined}
        currentPage={page}
        totalPages={totalPages}
        onPageChange={setPage}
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
        onOpenExternal={() => void api.openBookExternally(target.filePath)}
        ocrLang={format === "PDF" ? ocrLang : undefined}
        onOcrLangChange={format === "PDF" ? handleOcrLangChange : undefined}
        ocrCachedCount={format === "PDF" ? ocrCache.size : undefined}
        ocrRunning={format === "PDF" ? ocrRunning : undefined}
        onToggleOcrBook={format === "PDF" ? toggleOcrBook : undefined}
        onClearOcrCache={format === "PDF" ? () => void handleClearOcrCache() : undefined}
      />
    </div>
  );
}
