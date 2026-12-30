import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { FileText, Loader2, ScanText } from "lucide-react";
import type { PdfiumDocument } from "@/lib/reader/pdfiumEngine";
import type {
  ReaderColumnWidth,
  ReaderLineHeight,
  ReaderTheme,
} from "./ReaderToolbar";
import {
  hasUsableEmbeddedText,
  normalizeEmbeddedText,
  type OcrLang,
} from "@/lib/reader/ocrEngine";
import { Button } from "@/components/ui/button";
import { cssFontFamily } from "@/components/ui/font-picker";

interface PdfReflowReaderProps {
  doc: PdfiumDocument;
  page: number;
  fontSize: number;
  fontFamily: string;
  bold: boolean;
  lineHeight: ReaderLineHeight;
  columnWidth: ReaderColumnWidth;
  highlightQuery?: string;
  theme: ReaderTheme;
  ocrLang: OcrLang;
  ocrCache: Map<number, string>;
  ocrActivePage: number | null;
  ocrRunning: boolean;
  ocrErrors: Map<number, string>;
  onRequestOcrPage: (pageNumber: number) => void;
  onPageChange: (page: number) => void;
  onSwitchToPdf: (pageNumber?: number) => void;
}

const THEME_CLASSES: Record<ReaderTheme, string> = {
  dark: "bg-[hsl(var(--background))] text-[hsl(var(--foreground))]",
  light: "bg-[hsl(var(--card))] text-[hsl(var(--foreground))]",
};

const LINE_HEIGHT_VALUES: Record<ReaderLineHeight, number> = {
  compact: 1.5,
  regular: 1.85,
  airy: 2.2,
};

const COLUMN_WIDTH_CLASSES: Record<ReaderColumnWidth, string> = {
  narrow: "max-w-[56ch]",
  normal: "max-w-[72ch]",
  wide: "max-w-[92ch]",
};

const READER_FONT_FALLBACK = '"Noto Naskh Arabic", "Traditional Arabic", Georgia, "Times New Roman", serif';

/** CSS font-family for the chosen system font, or the default serif stack. */
function readerFontFamily(font: string): string {
  return cssFontFamily(font, READER_FONT_FALLBACK) ?? READER_FONT_FALLBACK;
}



/**
 * Turn raw PDFium extracted text (CRLF line breaks) into clean paragraphs,
 * joining soft line wraps and de-hyphenating broken words like ReadFlow does.
 */
function textToParagraphs(raw: string): string[] {
  // NFKC maps Arabic presentation forms to base letters so disconnected
  // embedded glyphs render as proper joined words.
  const normalized = normalizeEmbeddedText(raw).replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!normalized) return [];
  const blocks = normalized.split(/\n{2,}/);
  const paragraphs: string[] = [];
  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;
    let joined = "";
    for (const line of lines) {
      if (!joined) {
        joined = line;
      } else if (joined.endsWith("-") && !joined.endsWith(" -")) {
        joined = joined.slice(0, -1) + line;
      } else {
        joined += " " + line;
      }
    }
    if (joined.trim()) paragraphs.push(joined.trim());
  }
  return paragraphs;
}

function splitSentences(paragraph: string): string[] {
  const matches = paragraph.match(/[^.!?؟]+[.!?؟]+(?:\s+|$)|[^.!?؟]+$/g);
  return matches ? matches.map((s) => s.trim()).filter(Boolean) : [paragraph];
}

/** Wrap case-insensitive search matches in <mark> for in-book highlighting. */
function highlightText(text: string, query: string): ReactNode {
  const q = query.trim();
  if (!q) return text;
  const lower = text.toLowerCase();
  const ql = q.toLowerCase();
  if (!lower.includes(ql)) return text;
  const out: ReactNode[] = [];
  let from = 0;
  let key = 0;
  let idx = lower.indexOf(ql);
  while (idx !== -1) {
    if (idx > from) out.push(text.slice(from, idx));
    out.push(
      <mark
        key={key++}
        className="rounded-sm bg-[hsl(var(--primary)/0.28)] px-0 text-[hsl(var(--foreground))]"
      >
        {text.slice(idx, idx + ql.length)}
      </mark>,
    );
    from = idx + ql.length;
    idx = lower.indexOf(ql, from);
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}

function ReflowPageBlock({
  doc,
  pageNumber,
  initialPage,
  scrollRoot,
  lineHeight,
  columnWidth,
  highlightQuery,
  ocrLang,
  ocrText,
  isOcrActive,
  ocrRunning,
  ocrError,
  onRequestOcrPage,
  onSwitchToPdf,
}: {
  doc: PdfiumDocument;
  pageNumber: number;
  initialPage: number;
  scrollRoot: HTMLDivElement | null;
  lineHeight: ReaderLineHeight;
  columnWidth: ReaderColumnWidth;
  highlightQuery: string;
  ocrLang: OcrLang;
  ocrText: string | undefined;
  isOcrActive: boolean;
  ocrRunning: boolean;
  ocrError: string | null;
  onRequestOcrPage: (pageNumber: number) => void;
  onSwitchToPdf: (pageNumber: number) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(
    Math.abs(pageNumber - initialPage) <= 3 || pageNumber <= 3,
  );
  const [embeddedParas, setEmbeddedParas] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || !scrollRoot) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setVisible(true);
      },
      { root: scrollRoot, rootMargin: "1200px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollRoot]);

  useEffect(() => {
    if (!visible || embeddedParas !== null) return;
    let cancelled = false;
    setLoading(true);
    doc
      .extractPageText(pageNumber - 1)
      .then((raw) => {
        if (!cancelled) {
          setEmbeddedParas(textToParagraphs(raw));
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setEmbeddedParas([]);
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [visible, doc, pageNumber, embeddedParas]);

  const ocrProcessed = ocrText !== undefined;
  const ocrParas = ocrText ? textToParagraphs(ocrText) : [];
  const hasEmbedded = embeddedParas !== null && embeddedParas.length > 0;
  // Garbled embedded Arabic (presentation forms / reversed order) must not
  // shadow OCR text: only treat embedded text as authoritative when usable.
  const embeddedUsable =
    hasEmbedded && hasUsableEmbeddedText(embeddedParas.join("\n"), ocrLang);
  const paragraphs = embeddedUsable ? embeddedParas : ocrParas;
  const usedOcr = !embeddedUsable && ocrParas.length > 0;

  return (
    <section
      ref={ref}
      data-reflow-page={pageNumber}
      className={`mx-auto flex min-h-[75vh] w-full ${COLUMN_WIDTH_CLASSES[columnWidth]} flex-col border-b border-[hsl(var(--border))] pb-10 pt-2 text-[hsl(var(--muted-foreground))]`}
    >
      <div className="mb-4 flex items-center justify-between gap-2 text-[11px] font-medium opacity-75">
        <div className="flex items-center gap-2">
          <span>Page {pageNumber}</span>
          {usedOcr && (
            <span className="rounded border border-current/20 px-1.5 py-0.5 text-[10px]">
              OCR
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => onSwitchToPdf(pageNumber)}
          aria-label={`View page ${pageNumber} in PDF`}
          className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10px] hover:bg-current/10"
        >
          <FileText className="h-3 w-3" />
          View in PDF
        </button>
      </div>

      {loading || (embeddedParas === null && !ocrProcessed) ? (
        <div className="flex flex-1 items-center justify-center gap-2 py-8 text-xs opacity-60">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Extracting text…
        </div>
      ) : paragraphs.length === 0 && ocrProcessed ? (
        <div className="flex flex-1 items-center justify-center text-xs opacity-40">
          Blank or image-only page
        </div>
      ) : paragraphs.length === 0 ? (
        <div className="flex flex-col items-start gap-2.5 rounded-lg border border-dashed border-current/20 p-4 text-xs opacity-80">
          <div className="flex items-center gap-2">
            {isOcrActive ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ScanText className="h-3.5 w-3.5" />
            )}
            <span>
              {isOcrActive
                ? "Running OCR on this page…"
                : ocrRunning
                  ? "Queued for background OCR…"
                  : "No embedded text on this page (scanned image)."}
            </span>
          </div>
          {ocrError && (
            <p className="rounded bg-[hsl(var(--destructive)/0.1)] px-2.5 py-1.5 text-[11px] text-[hsl(var(--destructive))]">
              OCR error: {ocrError}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {!isOcrActive && (
              <Button
                type="button"
                variant="default"
                size="sm"
                className="h-7 gap-1.5 text-[11px]"
                onClick={() => onRequestOcrPage(pageNumber)}
              >
                <ScanText className="h-3 w-3" />
                OCR this page
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-[11px]"
              onClick={() => onSwitchToPdf(pageNumber)}
            >
              View original PDF page
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4" style={{ lineHeight: LINE_HEIGHT_VALUES[lineHeight] }}>
          {paragraphs.map((para, pIdx) => (
            <p key={pIdx} dir="auto" className="m-0 text-start">
              {splitSentences(para).map((sentence, sIdx) => (
                <span
                  key={sIdx}
                  data-sentence-page={pageNumber}
                  className="cursor-pointer rounded px-0.5 transition-colors hover:bg-current/10"
                >
                  {highlightText(sentence, highlightQuery)}{" "}
                </span>
              ))}
            </p>
          ))}
        </div>
      )}
    </section>
  );
}

export function PdfReflowReader({
  doc,
  page,
  fontSize,
  fontFamily,
  bold,
  lineHeight,
  columnWidth,
  highlightQuery = "",
  theme,
  ocrLang,
  ocrCache,
  ocrActivePage,
  ocrRunning,
  ocrErrors,
  onRequestOcrPage,
  onPageChange,
  onSwitchToPdf,
}: PdfReflowReaderProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const initialPageRef = useRef(page);
  const initialJumpDoneRef = useRef(false);
  const userScrollingRef = useRef(false);
  const lastReportedPageRef = useRef(page);
  const totalPages = doc.pageCount;

  const setContainerRef = useCallback((node: HTMLDivElement | null) => {
    scrollRef.current = node;
    setScrollEl(node);
  }, []);

  useEffect(() => {
    if (totalPages === 0 || !scrollRef.current) return;
    if (initialJumpDoneRef.current && userScrollingRef.current) {
      userScrollingRef.current = false;
      return;
    }
    const targetEl = scrollRef.current.querySelector<HTMLElement>(
      `[data-reflow-page="${Math.max(1, Math.min(totalPages, page))}"]`,
    );
    if (targetEl) {
      targetEl.scrollIntoView({
        behavior: initialJumpDoneRef.current ? "smooth" : "auto",
        block: "start",
      });
      lastReportedPageRef.current = page;
      initialJumpDoneRef.current = true;
    }
  }, [doc, totalPages, page]);

  const handleScroll = useCallback(() => {
    const root = scrollRef.current;
    if (!root || totalPages === 0) return;
    const rootRect = root.getBoundingClientRect();
    const probeY = rootRect.top + rootRect.height * 0.25;
    const els = root.querySelectorAll<HTMLElement>("[data-reflow-page]");
    let bestPage = lastReportedPageRef.current;
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.top <= probeY && r.bottom >= probeY) {
        bestPage = Number(el.dataset.reflowPage || bestPage);
        break;
      }
      if (r.top > probeY) break;
      bestPage = Number(el.dataset.reflowPage || bestPage);
    }
    if (bestPage !== lastReportedPageRef.current && bestPage >= 1 && bestPage <= totalPages) {
      lastReportedPageRef.current = bestPage;
      userScrollingRef.current = true;
      onPageChange(bestPage);
    }
  }, [totalPages, onPageChange]);

  return (
    <div
      ref={setContainerRef}
      onScroll={handleScroll}
      style={{ fontSize: `${fontSize}px`, fontFamily: readerFontFamily(fontFamily) }}
      className={`flex-1 space-y-8 overflow-auto px-8 py-10 ${THEME_CLASSES[theme]} ${bold ? "font-bold" : "font-normal"}`}
    >
      {Array.from({ length: totalPages }, (_, idx) => {
        const pageNum = idx + 1;
        return (
          <ReflowPageBlock
            key={pageNum}
            doc={doc}
            pageNumber={pageNum}
            initialPage={initialPageRef.current}
            scrollRoot={scrollEl}
            lineHeight={lineHeight}
            columnWidth={columnWidth}
            highlightQuery={highlightQuery}
            ocrLang={ocrLang}
            ocrText={ocrCache.get(pageNum)}
            isOcrActive={ocrActivePage === pageNum}
            ocrRunning={ocrRunning}
            ocrError={ocrErrors.get(pageNum) ?? null}
            onRequestOcrPage={onRequestOcrPage}
            onSwitchToPdf={onSwitchToPdf}
          />
        );
      })}
    </div>
  );
}
