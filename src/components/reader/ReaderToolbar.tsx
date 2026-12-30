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
  Search,
  SlidersHorizontal,
  Square,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { OCR_LANG_LABELS, type OcrLang } from "@/lib/reader/ocrEngine";
import { FontPicker } from "@/components/ui/font-picker";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";

export type ReaderTheme = "dark" | "light";
export type PdfViewMode = "pdf" | "reader";
export type ReaderLineHeight = "compact" | "regular" | "airy";
export type ReaderColumnWidth = "narrow" | "normal" | "wide";

const headerIconButton =
  "inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--foreground)/0.08)] hover:text-[hsl(var(--foreground))] focus-visible:outline-none";

interface ReaderHeaderProps {
  title: string;
  format: "PDF" | "EPUB" | "TXT";
  visible: boolean;
  overlay: boolean;
  isFullscreen: boolean;
  isMaximized: boolean;
  onOpenSearch?: () => void;
  searchActive?: boolean;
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
  onOpenSearch,
  searchActive = false,
  onOpenExternal,
  onToggleFullscreen,
  onMinimize,
  onToggleMaximize,
  onClose,
}: ReaderHeaderProps) {
  return (
    <header
      data-tauri-drag-region
      className={`flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))] pl-4 pr-1.5 text-[hsl(var(--foreground))] transition-[transform,opacity] duration-200 ${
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
          className="min-w-0 truncate text-[13px] font-medium tracking-tight text-[hsl(var(--foreground))]"
        >
          {title}
        </span>
        <span
          data-tauri-drag-region
          className="shrink-0 rounded border border-[hsl(var(--border))] bg-[hsl(var(--foreground)/0.06)] px-1.5 py-0.5 font-mono text-[10px] text-[hsl(var(--muted-foreground))]"
        >
          {format}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {onOpenSearch && (
          <button
            type="button"
            onClick={onOpenSearch}
            aria-label={searchActive ? "Close search" : "Search in book"}
            aria-pressed={searchActive}
            className={`inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors focus-visible:outline-none ${
              searchActive
                ? "bg-[hsl(var(--foreground)/0.12)] text-[hsl(var(--foreground))]"
                : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--foreground)/0.08)] hover:text-[hsl(var(--foreground))]"
            }`}
          >
            <Search className="h-4 w-4" strokeWidth={1.75} />
          </button>
        )}
        <button
          type="button"
          onClick={onOpenExternal}
          aria-label="Open in default reader"
          className={headerIconButton}
        >
          <ExternalLink className="h-4 w-4" strokeWidth={1.75} />
        </button>
        <button
          type="button"
          onClick={onToggleFullscreen}
          aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          className={headerIconButton}
        >
          {isFullscreen ? (
            <Minimize2 className="h-4 w-4" strokeWidth={1.75} />
          ) : (
            <Maximize className="h-4 w-4" strokeWidth={1.75} />
          )}
        </button>
        <div className="mx-1 h-5 w-px bg-[hsl(var(--foreground)/0.1)]" />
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
          className="inline-flex h-8 w-9 shrink-0 cursor-pointer items-center justify-center rounded text-[hsl(var(--muted-foreground))] transition-colors hover:bg-red-500/90 hover:text-white focus-visible:outline-none"
        >
          <X className="h-4 w-4" strokeWidth={1.75} />
        </button>
      </div>
    </header>
  );
}

/**
 * Page-number field that buffers typed input and only commits on Enter or
 * blur, reverting on Escape. Avoids clamping mid-typing (e.g. typing "12"
 * no longer snaps to "1" then jumps to the last page).
 */
function PageNumberInput({
  currentPage,
  totalPages,
  onPageChange,
}: {
  currentPage: number;
  totalPages: number | null;
  onPageChange: (page: number) => void;
}) {
  const [draft, setDraft] = useState(String(currentPage));
  const editingRef = useRef(false);

  useEffect(() => {
    if (!editingRef.current) setDraft(String(currentPage));
  }, [currentPage]);

  const commit = () => {
    const parsed = parseInt(draft, 10);
    if (!Number.isFinite(parsed) || parsed < 1) {
      setDraft(String(currentPage));
      return;
    }
    const max = totalPages && totalPages > 0 ? totalPages : parsed;
    const next = Math.min(max, parsed);
    setDraft(String(next));
    if (next !== currentPage) onPageChange(next);
  };

  return (
    <Input
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      aria-label="Page number"
      value={draft}
      onFocus={(e) => {
        editingRef.current = true;
        e.currentTarget.select();
      }}
      onChange={(e) => {
        const digits = e.target.value.replace(/[^0-9]/g, "");
        setDraft(digits);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setDraft(String(currentPage));
          editingRef.current = false;
          e.currentTarget.blur();
        }
      }}
      onBlur={() => {
        editingRef.current = false;
        commit();
      }}
      className="h-7 w-14 border-[hsl(var(--border))] bg-[hsl(var(--foreground)/0.06)] text-center font-mono text-xs text-[hsl(var(--foreground))] tabular-nums"
    />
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
  fontFamily?: string;
  onFontFamilyChange?: (font: string) => void;
  bold?: boolean;
  onBoldChange?: (bold: boolean) => void;
  lineHeight?: ReaderLineHeight;
  onLineHeightChange?: (lineHeight: ReaderLineHeight) => void;
  columnWidth?: ReaderColumnWidth;
  onColumnWidthChange?: (columnWidth: ReaderColumnWidth) => void;
  pdfOffset?: number;
  onPdfOffsetChange?: (offset: number) => void;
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
  bold,
  onBoldChange,
  lineHeight,
  onLineHeightChange,
  columnWidth,
  onColumnWidthChange,
  pdfOffset,
  onPdfOffsetChange,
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
      className={`shrink-0 border-t border-[hsl(var(--border))] bg-[hsl(var(--background))] text-[hsl(var(--foreground))] transition-[transform,opacity] duration-200 ${
        overlay ? "fixed inset-x-0 bottom-0 z-30" : "relative z-10"
      } ${
        visible
          ? "translate-y-0 opacity-100"
          : "pointer-events-none translate-y-full opacity-0"
      }`}
    >
      {/* Slim reading progress bar along the top edge (mirrors player seek bar) */}
      <div className="h-[2px] w-full bg-[hsl(var(--foreground)/0.06)]">
        <div
          className="h-full bg-[hsl(var(--primary))] transition-[width] duration-300"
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
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[hsl(var(--foreground))] hover:bg-[hsl(var(--foreground)/0.08)] hover:text-[hsl(var(--foreground))] disabled:cursor-not-allowed disabled:opacity-35"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <PageNumberInput
              currentPage={currentPage}
              totalPages={totalPages}
              onPageChange={onPageChange}
            />
            {totalPages != null && totalPages > 0 && (
              <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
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
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[hsl(var(--foreground))] hover:bg-[hsl(var(--foreground)/0.08)] hover:text-[hsl(var(--foreground))] disabled:cursor-not-allowed disabled:opacity-35"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          {totalPages != null && totalPages > 0 && (
            <span className="hidden font-mono text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums sm:inline">
              {progressPct}%
            </span>
          )}
        </div>

        {/* Center: View mode toggle + zoom / typography */}
        <div className="flex shrink-0 items-center justify-self-center gap-2.5">
          {format === "PDF" && viewMode && onViewModeChange && (
            <SegmentedTabs
              size="sm"
              ariaLabel="View mode"
              value={viewMode}
              onChange={onViewModeChange}
              items={[
                { id: "pdf", label: "PDF", Icon: FileText },
                { id: "reader", label: "Reader", Icon: BookOpenText },
              ]}
            />
          )}

          <div className="flex items-center gap-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--foreground)/0.04)] p-0.5">
            <button
              type="button"
              onClick={onZoomOut}
              aria-label="Zoom out"
              className="cursor-pointer rounded p-1 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--foreground)/0.08)] hover:text-[hsl(var(--foreground))]"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="min-w-11 text-center font-mono text-[11px] text-[hsl(var(--foreground))] tabular-nums">
              {zoomLabel}
            </span>
            <button
              type="button"
              onClick={onZoomIn}
              aria-label="Zoom in"
              className="cursor-pointer rounded p-1 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--foreground)/0.08)] hover:text-[hsl(var(--foreground))]"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Typography controls stay mounted in both modes; when inactive the
              group is invisible but still occupies the same width. */}
          <div
            aria-hidden={!onFontFamilyChange}
            className={`hidden sm:block ${
              onFontFamilyChange ? "" : "pointer-events-none invisible"
            }`}
          >
            <FontPicker
              value={fontFamily ?? ""}
              onChange={(font) => onFontFamilyChange?.(font)}
              ariaLabel="Reader font"
              defaultLabel="Default (serif)"
              fallback='"Noto Naskh Arabic", Georgia, serif'
              theme={theme}
              triggerClassName="h-7 w-32 rounded-lg border-[hsl(var(--border))] bg-[hsl(var(--foreground)/0.04)] px-2 text-[11px] hover:bg-[hsl(var(--foreground)/0.08)]"
            />
          </div>

          <div
            aria-hidden={!onBoldChange}
            className={`hidden items-center gap-0.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--foreground)/0.04)] p-0.5 sm:flex ${
              onBoldChange ? "" : "pointer-events-none invisible"
            }`}
          >
            <button
              type="button"
              onClick={() => onBoldChange?.(!bold)}
              aria-label="Bold"
              aria-pressed={!!bold}
              className={`flex h-6 w-8 cursor-pointer items-center justify-center rounded font-bold ${
                bold ? "bg-[hsl(var(--foreground)/0.12)] text-[hsl(var(--foreground))]" : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
              }`}
            >
              B
            </button>
          </div>

          <div
            aria-hidden={!onThemeChange}
            className={onThemeChange ? "" : "pointer-events-none invisible"}
          >
            <SegmentedTabs
              size="sm"
              iconOnly
              tooltips={false}
              ariaLabel="Reader theme"
              value={theme ?? "dark"}
              onChange={(next) => onThemeChange?.(next)}
              items={[
                { id: "dark", label: "Dark", title: "Dark theme", Icon: Moon },
                { id: "light", label: "Light", title: "Light theme", Icon: Sun },
              ]}
            />
          </div>
        </div>

        {/* Right: Options popover (secondary details: filename, offset, external open) */}
        <div ref={popoverRef} className="relative flex shrink-0 items-center justify-end justify-self-end">
          <button
            type="button"
            onClick={() => setOptionsOpen((open) => !open)}
            aria-label="Reader options"
            className={`inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md transition-colors ${
              optionsOpen
                ? "bg-[hsl(var(--foreground)/0.12)] text-[hsl(var(--foreground))]"
                : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--foreground)/0.08)] hover:text-[hsl(var(--foreground))]"
            }`}
          >
            <SlidersHorizontal className="h-4 w-4" strokeWidth={1.75} />
          </button>

          {optionsOpen && (
            <div className="absolute bottom-11 right-0 z-40 w-72 space-y-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-3.5 shadow-[0_18px_48px_rgba(0,0,0,0.65)]">
              <div className="space-y-1">
                <p className="text-[10px] font-medium uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                  File
                </p>
                <p className="break-all text-xs text-[hsl(var(--foreground))]">{fileName}</p>
              </div>

              {lineHeight && onLineHeightChange && columnWidth && onColumnWidthChange && (
                <div className="space-y-2.5 border-t border-[hsl(var(--border))] pt-3">
                  <div className="space-y-1.5">
                    <span className="text-[11px] text-[hsl(var(--muted-foreground))]">
                      Line height
                    </span>
                    <SegmentedTabs
                      size="sm"
                      fullWidth
                      tooltips={false}
                      ariaLabel="Line height"
                      value={lineHeight}
                      onChange={onLineHeightChange}
                      items={[
                        { id: "compact", label: "Compact" },
                        { id: "regular", label: "Regular" },
                        { id: "airy", label: "Airy" },
                      ]}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <span className="text-[11px] text-[hsl(var(--muted-foreground))]">
                      Column width
                    </span>
                    <SegmentedTabs
                      size="sm"
                      fullWidth
                      tooltips={false}
                      ariaLabel="Column width"
                      value={columnWidth}
                      onChange={onColumnWidthChange}
                      items={[
                        { id: "narrow", label: "Narrow" },
                        { id: "normal", label: "Normal" },
                        { id: "wide", label: "Wide" },
                      ]}
                    />
                  </div>
                </div>
              )}

              {onPdfOffsetChange && pdfOffset !== undefined && (
                <div className="flex items-center justify-between gap-3 border-t border-[hsl(var(--border))] pt-3">
                  <div>
                    <p className="text-xs font-medium text-[hsl(var(--foreground))]">Page offset</p>
                    <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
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
                    className="h-7 w-16 border-[hsl(var(--border))] bg-[hsl(var(--foreground)/0.06)] text-center font-mono text-xs text-[hsl(var(--foreground))] tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:m-0 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  />
                </div>
              )}

              {format === "PDF" && ocrLang && onOcrLangChange && onToggleOcrBook && (
                <div className="space-y-2.5 border-t border-[hsl(var(--border))] pt-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <ScanText className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
                      <span className="text-xs font-medium text-[hsl(var(--foreground))]">
                        OCR for scanned pages
                      </span>
                    </div>
                    {totalPages != null && totalPages > 0 && (
                      <span className="font-mono text-[10px] text-[hsl(var(--muted-foreground))] tabular-nums">
                        {ocrCachedCount ?? 0} / {totalPages}
                      </span>
                    )}
                  </div>

                  <SegmentedTabs
                    size="sm"
                    fullWidth
                    ariaLabel="OCR language"
                    value={ocrLang}
                    onChange={onOcrLangChange}
                    items={(["eng", "ara", "eng+ara"] as OcrLang[]).map((lang) => ({
                      id: lang,
                      label: OCR_LANG_LABELS[lang],
                    }))}
                  />

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={onToggleOcrBook}
                      className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--foreground)/0.06)] px-2.5 py-1.5 text-[11px] font-medium text-[hsl(var(--foreground))] hover:bg-[hsl(var(--foreground)/0.1)]"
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
                        aria-label="Clear cached OCR text"
                        className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] hover:bg-red-500/10 hover:text-red-400"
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
                className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--foreground)/0.06)] px-3 py-1.5 text-xs font-medium text-[hsl(var(--foreground))] hover:bg-[hsl(var(--foreground)/0.08)] hover:text-[hsl(var(--foreground))]"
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
