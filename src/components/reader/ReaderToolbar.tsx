import { useEffect, useRef, useState } from "react";
import {
  BookOpenText,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  FileText,
  Maximize,
  Minimize2,
  Minus,
  Moon,
  Pause,
  Play,
  Plus,
  ScanText,
  SlidersHorizontal,
  Square,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { OCR_LANG_LABELS, type OcrLang } from "@/lib/reader/ocrEngine";
import type { ReaderFontFamily, ReaderFontWeight } from "./PdfReflowReader";

export type ReaderTheme = "dark" | "sepia" | "light";
export type PdfViewMode = "pdf" | "reader";

const headerIconButton =
  "inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none";

interface ReaderHeaderProps {
  title: string;
  format: "PDF" | "EPUB" | "TXT";
  visible: boolean;
  overlay: boolean;
  isFullscreen: boolean;
  isMaximized: boolean;
  onOpenExternal: () => void;
  onToggleFullscreen: () => void;
  onMinimize: () => void;
  onToggleMaximize: () => void;
  onClose: () => void;
}

/** Player-style frameless title bar: icon, roomy title, and window controls only. */
export function ReaderHeader({
  title,
  format,
  visible,
  overlay,
  isFullscreen,
  isMaximized,
  onOpenExternal,
  onToggleFullscreen,
  onMinimize,
  onToggleMaximize,
  onClose,
}: ReaderHeaderProps) {
  return (
    <header
      data-tauri-drag-region
      className={`flex h-12 shrink-0 items-center justify-between gap-3 border-b border-white/5 bg-[#0b0b0c] pl-4 pr-1.5 text-zinc-100 transition-all duration-200 ${
        overlay ? "fixed inset-x-0 top-0 z-30" : "relative z-10"
      } ${
        visible
          ? "translate-y-0 opacity-100"
          : "pointer-events-none -translate-y-full opacity-0"
      }`}
    >
      <div data-tauri-drag-region className="flex min-w-0 flex-1 items-center gap-2.5">
        <img
          src="/icon.svg"
          alt=""
          draggable={false}
          data-tauri-drag-region
          className="h-6 w-6 shrink-0"
        />
        <span
          data-tauri-drag-region
          title={title}
          className="min-w-0 truncate text-[13px] font-medium tracking-tight text-zinc-200"
        >
          {title}
        </span>
        <span
          data-tauri-drag-region
          className="shrink-0 rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400"
        >
          {format}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={onOpenExternal}
          title="Open in default reader"
          aria-label="Open in default reader"
          className={headerIconButton}
        >
          <ExternalLink className="h-4 w-4" strokeWidth={1.75} />
        </button>
        <button
          type="button"
          onClick={onToggleFullscreen}
          title={isFullscreen ? "Exit fullscreen (F11)" : "Fullscreen (F11)"}
          aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          className={headerIconButton}
        >
          {isFullscreen ? (
            <Minimize2 className="h-4 w-4" strokeWidth={1.75} />
          ) : (
            <Maximize className="h-4 w-4" strokeWidth={1.75} />
          )}
        </button>
        <div className="mx-1 h-5 w-px bg-white/10" />
        <button
          type="button"
          onClick={onMinimize}
          aria-label="Minimize"
          className={headerIconButton}
        >
          <Minus className="h-4 w-4" strokeWidth={1.75} />
        </button>
        <button
          type="button"
          onClick={onToggleMaximize}
          aria-label={isMaximized ? "Restore" : "Maximize"}
          className={headerIconButton}
        >
          {isMaximized ? (
            <Copy className="h-3.5 w-3.5 -scale-x-100" strokeWidth={1.75} />
          ) : (
            <Square className="h-3.5 w-3.5" strokeWidth={1.75} />
          )}
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close reader"
          className="inline-flex h-8 w-9 shrink-0 cursor-pointer items-center justify-center rounded text-zinc-400 transition-colors hover:bg-red-500/90 hover:text-white focus-visible:outline-none"
        >
          <X className="h-4 w-4" strokeWidth={1.75} />
        </button>
      </div>
    </header>
  );
}

interface ReaderControlBarProps {
  fileName: string;
  format: "PDF" | "EPUB" | "TXT";
  visible: boolean;
  overlay: boolean;
  viewMode?: PdfViewMode;
  onViewModeChange?: (mode: PdfViewMode) => void;
  currentPage: number;
  totalPages: number | null;
  onPageChange: (page: number) => void;
  zoomLabel: string;
  onZoomIn: () => void;
  onZoomOut: () => void;
  theme?: ReaderTheme;
  onThemeChange?: (theme: ReaderTheme) => void;
  fontFamily?: ReaderFontFamily;
  onFontFamilyChange?: (font: ReaderFontFamily) => void;
  fontWeight?: ReaderFontWeight;
  onFontWeightChange?: (weight: ReaderFontWeight) => void;
  pdfOffset?: number;
  onPdfOffsetChange?: (offset: number) => void;
  saving?: boolean;
  onOpenExternal: () => void;
  ocrLang?: OcrLang;
  onOcrLangChange?: (lang: OcrLang) => void;
  ocrCachedCount?: number;
  ocrRunning?: boolean;
  onToggleOcrBook?: () => void;
  onClearOcrCache?: () => void;
}

/** Spacious player-style bottom bar with progress track, navigation, mode/view controls & options popover. */
export function ReaderControlBar({
  fileName,
  format,
  visible,
  overlay,
  viewMode,
  onViewModeChange,
  currentPage,
  totalPages,
  onPageChange,
  zoomLabel,
  onZoomIn,
  onZoomOut,
  theme,
  onThemeChange,
  fontFamily,
  onFontFamilyChange,
  fontWeight,
  onFontWeightChange,
  pdfOffset,
  onPdfOffsetChange,
  saving,
  onOpenExternal,
  ocrLang,
  onOcrLangChange,
  ocrCachedCount,
  ocrRunning,
  onToggleOcrBook,
  onClearOcrCache,
}: ReaderControlBarProps) {
  const [optionsOpen, setOptionsOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!optionsOpen) return;
    const onDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setOptionsOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [optionsOpen]);

  const progressPct =
    totalPages && totalPages > 0
      ? Math.min(100, Math.max(0, Math.round((currentPage / totalPages) * 100)))
      : 0;

  return (
    <footer
      className={`shrink-0 border-t border-white/5 bg-[#0b0b0c] text-zinc-200 transition-all duration-200 ${
        overlay ? "fixed inset-x-0 bottom-0 z-30" : "relative z-10"
      } ${
        visible
          ? "translate-y-0 opacity-100"
          : "pointer-events-none translate-y-full opacity-0"
      }`}
    >
      {/* Slim reading progress bar along the top edge (mirrors player seek bar) */}
      <div className="h-[2px] w-full bg-white/5">
        <div
          className="h-full bg-[hsl(var(--primary))] transition-all duration-300"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {/* Three-column grid: the center group is always centered, and the
          mode-specific controls keep their space in both modes (invisible
          placeholders) so switching PDF <-> Reader never shifts any button. */}
      <div className="grid h-12 grid-cols-[1fr_auto_1fr] items-center gap-4 px-4">
        {/* Left: Page navigation & percentage */}
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => onPageChange(Math.max(1, currentPage - 1))}
              aria-label="Previous page"
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-zinc-300 hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <Input
              type="number"
              min={1}
              max={totalPages ?? undefined}
              value={currentPage}
              onChange={(e) => {
                const n = parseInt(e.target.value, 10);
                if (Number.isFinite(n) && n >= 1) {
                  onPageChange(totalPages ? Math.min(totalPages, n) : n);
                }
              }}
              className="h-7 w-14 border-white/10 bg-white/[0.04] text-center font-mono text-xs text-zinc-100 tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:m-0 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            />
            {totalPages != null && totalPages > 0 && (
              <span className="font-mono text-xs text-zinc-400 tabular-nums">
                / {totalPages}
              </span>
            )}
            <button
              type="button"
              disabled={totalPages != null && currentPage >= totalPages}
              onClick={() =>
                onPageChange(
                  totalPages ? Math.min(totalPages, currentPage + 1) : currentPage + 1,
                )
              }
              aria-label="Next page"
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-zinc-300 hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          {totalPages != null && totalPages > 0 && (
            <span className="hidden font-mono text-[11px] text-zinc-500 tabular-nums sm:inline">
              {progressPct}%
            </span>
          )}
          {saving && (
            <span className="hidden text-[11px] text-zinc-500 md:inline">
              Saving…
            </span>
          )}
        </div>

        {/* Center: View mode toggle + zoom / typography */}
        <div className="flex shrink-0 items-center justify-self-center gap-2.5">
          {format === "PDF" && viewMode && onViewModeChange && (
            <div className="flex items-center gap-0.5 rounded-lg border border-white/10 bg-white/[0.03] p-0.5">
              <button
                type="button"
                onClick={() => onViewModeChange("pdf")}
                className={`flex h-6 cursor-pointer items-center gap-1.5 rounded px-2.5 text-[11px] font-medium transition-colors ${
                  viewMode === "pdf"
                    ? "bg-white/12 text-white"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <FileText className="h-3 w-3" />
                PDF
              </button>
              <button
                type="button"
                onClick={() => onViewModeChange("reader")}
                className={`flex h-6 cursor-pointer items-center gap-1.5 rounded px-2.5 text-[11px] font-medium transition-colors ${
                  viewMode === "reader"
                    ? "bg-white/12 text-white"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <BookOpenText className="h-3 w-3" />
                Reader
              </button>
            </div>
          )}

          <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.03] p-0.5">
            <button
              type="button"
              onClick={onZoomOut}
              aria-label="Zoom out"
              className="cursor-pointer rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-white"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="min-w-11 text-center font-mono text-[11px] text-zinc-200 tabular-nums">
              {zoomLabel}
            </span>
            <button
              type="button"
              onClick={onZoomIn}
              aria-label="Zoom in"
              className="cursor-pointer rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-white"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Typography controls stay mounted in both modes; when inactive the
              group is invisible but still occupies the same width. */}
          <div
            aria-hidden={!fontFamily}
            className={`hidden items-center gap-0.5 rounded-lg border border-white/10 bg-white/[0.03] p-0.5 sm:flex ${
              fontFamily && onFontFamilyChange ? "" : "pointer-events-none invisible"
            }`}
          >
            {(
              [
                { id: "sans", label: "Sans", cls: "font-sans" },
                { id: "serif", label: "Serif", cls: "font-serif" },
                { id: "mono", label: "Mono", cls: "font-mono" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onFontFamilyChange?.(opt.id)}
                title={opt.label}
                className={`flex h-6 cursor-pointer items-center justify-center rounded px-2 text-[11px] ${opt.cls} ${
                  fontFamily === opt.id
                    ? "bg-white/12 font-medium text-white"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div
            aria-hidden={!fontWeight}
            className={`hidden items-center gap-0.5 rounded-lg border border-white/10 bg-white/[0.03] p-0.5 sm:flex ${
              fontWeight && onFontWeightChange ? "" : "pointer-events-none invisible"
            }`}
          >
            {(
              [
                { id: "regular", label: "Regular weight", cls: "font-normal" },
                { id: "medium", label: "Medium weight", cls: "font-medium" },
                { id: "bold", label: "Bold weight", cls: "font-bold" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onFontWeightChange?.(opt.id)}
                title={opt.label}
                aria-label={opt.label}
                aria-pressed={fontWeight === opt.id}
                className={`flex h-6 cursor-pointer items-center justify-center rounded px-2 text-[11px] ${opt.cls} ${
                  fontWeight === opt.id
                    ? "bg-white/12 text-white"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                Aa
              </button>
            ))}
          </div>

          <div
            aria-hidden={!theme}
            className={`flex items-center gap-0.5 rounded-lg border border-white/10 bg-white/[0.03] p-0.5 ${
              theme && onThemeChange ? "" : "pointer-events-none invisible"
            }`}
          >
            {(
              [
                { id: "dark", label: "Dark", Icon: Moon },
                { id: "sepia", label: "Sepia", Icon: null },
                { id: "light", label: "Light", Icon: Sun },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onThemeChange?.(opt.id)}
                title={opt.label}
                className={`flex h-6 cursor-pointer items-center justify-center rounded px-2 text-[11px] font-medium ${
                  theme === opt.id
                    ? "bg-white/12 text-white"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {opt.Icon ? <opt.Icon className="h-3 w-3" /> : "S"}
              </button>
            ))}
          </div>
        </div>

        {/* Right: Options popover (secondary details: filename, offset, external open) */}
        <div ref={popoverRef} className="relative flex shrink-0 items-center justify-end justify-self-end">
          <button
            type="button"
            onClick={() => setOptionsOpen((open) => !open)}
            title="Reader options"
            aria-label="Reader options"
            className={`inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md transition-colors ${
              optionsOpen
                ? "bg-white/12 text-white"
                : "text-zinc-400 hover:bg-white/10 hover:text-white"
            }`}
          >
            <SlidersHorizontal className="h-4 w-4" strokeWidth={1.75} />
          </button>

          {optionsOpen && (
            <div className="absolute bottom-11 right-0 z-40 w-72 space-y-3 rounded-xl border border-white/10 bg-[#141416] p-3.5 shadow-[0_18px_48px_rgba(0,0,0,0.65)]">
              <div className="space-y-1">
                <p className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                  File
                </p>
                <p className="break-all text-xs text-zinc-200">{fileName}</p>
              </div>

              {onPdfOffsetChange && pdfOffset !== undefined && (
                <div className="flex items-center justify-between gap-3 border-t border-white/10 pt-3">
                  <div>
                    <p className="text-xs font-medium text-zinc-200">Page offset</p>
                    <p className="text-[11px] text-zinc-500">
                      Align PDF page with printed page
                    </p>
                  </div>
                  <Input
                    type="number"
                    value={pdfOffset}
                    onChange={(e) => {
                      const n = parseInt(e.target.value, 10);
                      onPdfOffsetChange(Number.isFinite(n) ? n : 0);
                    }}
                    className="h-7 w-16 border-white/10 bg-white/[0.04] text-center font-mono text-xs text-zinc-100 tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:m-0 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  />
                </div>
              )}

              {format === "PDF" && ocrLang && onOcrLangChange && onToggleOcrBook && (
                <div className="space-y-2.5 border-t border-white/10 pt-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <ScanText className="h-3.5 w-3.5 text-zinc-400" />
                      <span className="text-xs font-medium text-zinc-200">
                        OCR for scanned pages
                      </span>
                    </div>
                    {totalPages != null && totalPages > 0 && (
                      <span className="font-mono text-[10px] text-zinc-500 tabular-nums">
                        {ocrCachedCount ?? 0} / {totalPages}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.03] p-0.5">
                    {(["eng", "ara", "eng+ara"] as OcrLang[]).map((lang) => (
                      <button
                        key={lang}
                        type="button"
                        onClick={() => onOcrLangChange(lang)}
                        className={`flex-1 cursor-pointer rounded px-2 py-1 text-[10px] font-medium ${
                          ocrLang === lang
                            ? "bg-white/12 text-white"
                            : "text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        {OCR_LANG_LABELS[lang]}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={onToggleOcrBook}
                      className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-2.5 py-1.5 text-[11px] font-medium text-zinc-100 hover:bg-white/10"
                    >
                      {ocrRunning ? (
                        <>
                          <Pause className="h-3 w-3" />
                          Pause OCR
                        </>
                      ) : (
                        <>
                          <Play className="h-3 w-3" />
                          OCR whole book
                        </>
                      )}
                    </button>
                    {onClearOcrCache && (ocrCachedCount ?? 0) > 0 && (
                      <button
                        type="button"
                        onClick={onClearOcrCache}
                        title="Clear cached OCR text"
                        aria-label="Clear cached OCR text"
                        className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-white/10 text-zinc-400 hover:bg-red-500/10 hover:text-red-400"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={() => {
                  setOptionsOpen(false);
                  onOpenExternal();
                }}
                className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/10 hover:text-white"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open in default reader
              </button>
            </div>
          )}
        </div>
      </div>
    </footer>
  );
}
