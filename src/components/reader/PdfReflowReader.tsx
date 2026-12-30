import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { FileText, Loader2 } from "lucide-react";
import type { PdfiumDocument } from "@/lib/reader/pdfiumEngine";
import type {
  ReaderColumnWidth,
  ReaderLineHeight,
  ReaderTheme,
} from "./ReaderToolbar";
import {
  buildReaderBlocks,
  isReadableEmbeddedText,
  textToParagraphBlocks,
  type PdfPageTextLayout,
  type ReaderBlock,
} from "@/lib/reader/pageStructure";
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

function splitSentences(paragraph: string): string[] {
  // Split only after sentence punctuation (plus any closing quote/bracket)
  // and whitespace, so no text is dropped when a sentence ends with `.”` or
  // when a period sits inside a word such as a web address.
  return paragraph
    .split(/(?<=[.!?؟]["'”’)\]]*)\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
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

/** Sentence spans keep the hover affordance and search highlighting. */
function renderSentences(
  text: string,
  pageNumber: number,
  highlightQuery: string,
): ReactNode[] {
  return splitSentences(text).map((sentence, sIdx) => (
    <span
      key={sIdx}
      data-sentence-page={pageNumber}
      className="cursor-pointer rounded px-0.5 transition-colors hover:bg-current/10"
    >
      {highlightText(sentence, highlightQuery)}{" "}
    </span>
  ));
}

function ReflowPageBlock({
  doc,
  pageNumber,
  initialPage,
  scrollRoot,
  lineHeight,
  columnWidth,
  highlightQuery,
  onSwitchToPdf,
}: {
  doc: PdfiumDocument;
  pageNumber: number;
  initialPage: number;
  scrollRoot: HTMLDivElement | null;
  lineHeight: ReaderLineHeight;
  columnWidth: ReaderColumnWidth;
  highlightQuery: string;
  onSwitchToPdf: (pageNumber: number) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(
    Math.abs(pageNumber - initialPage) <= 3 || pageNumber <= 3,
  );
  // Tag cached blocks with the classifier functions that produced them. In dev
  // hot reload the module re-evaluates and those references change, so stale
  // page blocks are automatically re-extracted instead of staying cached.
  const [pageText, setPageText] = useState<{
    blocks: ReaderBlock[];
    usable: boolean;
    builder: typeof buildReaderBlocks;
    fallbackBuilder: typeof textToParagraphBlocks;
  } | null>(null);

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
    if (!visible) return;
    if (
      pageText !== null &&
      pageText.builder === buildReaderBlocks &&
      pageText.fallbackBuilder === textToParagraphBlocks
    ) {
      return;
    }
    let cancelled = false;
    doc
      .extractPageLines(pageNumber - 1)
      .then((layout: PdfPageTextLayout) => {
        if (cancelled) return;
        const joined = layout.lines.map((l) => l.text).join("\n");
        const readable = isReadableEmbeddedText(joined);
        const blocks = readable ? buildReaderBlocks(layout) : [];
        if (readable && blocks.length > 0) {
          setPageText({
            blocks,
            usable: true,
            builder: buildReaderBlocks,
            fallbackBuilder: textToParagraphBlocks,
          });
          return null;
        }
        // Fallback: plain embedded text when geometry extraction is empty.
        return doc.extractPageText(pageNumber - 1).then((raw) => {
          if (cancelled) return;
          if (isReadableEmbeddedText(raw)) {
            const fallbackBlocks = textToParagraphBlocks(raw);
            setPageText({
              blocks: fallbackBlocks,
              usable: fallbackBlocks.length > 0,
              builder: buildReaderBlocks,
              fallbackBuilder: textToParagraphBlocks,
            });
          } else {
            setPageText({
              blocks: [],
              usable: false,
              builder: buildReaderBlocks,
              fallbackBuilder: textToParagraphBlocks,
            });
          }
        });
      })
      .catch(() => {
        if (!cancelled) {
          setPageText({
            blocks: [],
            usable: false,
            builder: buildReaderBlocks,
            fallbackBuilder: textToParagraphBlocks,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [visible, doc, pageNumber, pageText, buildReaderBlocks, textToParagraphBlocks]);

  const blocks = pageText?.blocks ?? [];
  const usable = pageText?.usable ?? false;

  const nodes: ReactNode[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.kind === "heading") {
      nodes.push(
        <h2
          key={`h-${i}`}
          dir="auto"
          className={`mb-0 text-start font-semibold tracking-[-0.01em] text-[hsl(var(--foreground)/0.86)] first:mt-0 ${
            block.level === 1
              ? "mt-[1.5em] text-[1.5em] leading-[1.25]"
              : "mt-[1.15em] text-[1.18em] leading-[1.35]"
          }`}
        >
          {renderSentences(block.text, pageNumber, highlightQuery)}
        </h2>,
      );
      continue;
    }
    if (block.kind === "quote") {
      nodes.push(
        <blockquote
          key={`q-${i}`}
          dir="auto"
          className="mb-0 mt-[0.95em] border-s-2 border-[hsl(var(--primary)/0.28)] ps-[1em] text-start italic text-[hsl(var(--foreground)/0.7)] first:mt-0"
        >
          {renderSentences(block.text, pageNumber, highlightQuery)}
          {block.attribution ? (
            <p
              dir="auto"
              className="m-0 mt-[0.5em] text-[0.86em] not-italic leading-[1.6] text-[hsl(var(--foreground)/0.58)]"
            >
              {renderSentences(block.attribution, pageNumber, highlightQuery)}
            </p>
          ) : null}
        </blockquote>,
      );
      continue;
    }
    if (block.kind === "list-item") {
      const items: ReaderBlock[] = [];
      let j = i;
      while (j < blocks.length && blocks[j].kind === "list-item") {
        items.push(blocks[j]);
        j++;
      }
      i = j - 1;
      nodes.push(
        <ul
          key={`ul-${i}`}
          className="mb-0 mt-[0.75em] list-none space-y-[0.4em] p-0 text-[hsl(var(--foreground)/0.74)] first:mt-0"
        >
          {items.map((item, k) => (
            <li key={k} dir="auto" className="flex items-baseline gap-[0.6em] text-start">
              <span
                className="min-w-[1.1em] shrink-0 select-none text-end text-[0.9em] leading-[inherit] text-[hsl(var(--foreground)/0.55)]"
                aria-hidden="true"
              >
                {item.marker}
              </span>
              <p className="m-0 min-w-0 flex-1">
                {renderSentences(item.text, pageNumber, highlightQuery)}
              </p>
            </li>
          ))}
        </ul>,
      );
      continue;
    }
    if (block.kind === "footnote") {
      const notes: ReaderBlock[] = [];
      let j = i;
      while (j < blocks.length && blocks[j].kind === "footnote") {
        notes.push(blocks[j]);
        j++;
      }
      i = j - 1;
      nodes.push(
        <div
          key={`fn-${i}`}
          className="mb-0 mt-[1.6em] space-y-[0.35em] border-t border-[hsl(var(--border))] pt-[0.8em] text-[0.82em] leading-[1.65] text-[hsl(var(--foreground)/0.55)]"
        >
          {notes.map((note, k) => (
            <p key={k} dir="auto" className="m-0 text-start">
              {renderSentences(note.text, pageNumber, highlightQuery)}
            </p>
          ))}
        </div>,
      );
      continue;
    }
    nodes.push(
      <p
        key={`p-${i}`}
        dir="auto"
        className={`m-0 mt-[0.85em] text-start text-[hsl(var(--foreground)/0.74)] first:mt-0${
          block.continuation ? " ps-[1.7em]" : ""
        }`}
      >
        {renderSentences(block.text, pageNumber, highlightQuery)}
      </p>,
    );
  }

  return (
    <section
      ref={ref}
      data-reflow-page={pageNumber}
      className={`group mx-auto flex min-h-[70vh] w-full ${COLUMN_WIDTH_CLASSES[columnWidth]} flex-col border-b border-[hsl(var(--border))] pb-16 pt-4`}
    >
      <div className="mb-8 flex items-center justify-between gap-2 text-[11px] font-medium text-[hsl(var(--muted-foreground))]">
        <span className="tracking-[0.04em] tabular-nums opacity-80">Page {pageNumber}</span>
        <button
          type="button"
          onClick={() => onSwitchToPdf(pageNumber)}
          aria-label={`View page ${pageNumber} in PDF`}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] opacity-0 transition-opacity duration-150 hover:bg-current/10 focus-visible:opacity-100 group-hover:opacity-80"
        >
          <FileText className="h-3 w-3" />
          View in PDF
        </button>
      </div>

      {pageText === null ? (
        <div className="flex flex-1 items-center justify-center gap-2 py-8 text-xs opacity-60">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Extracting text…
        </div>
      ) : !usable || blocks.length === 0 ? (
        <div className="flex flex-col items-start gap-2.5 rounded-lg border border-dashed border-current/20 p-4 text-xs opacity-80">
          <div className="flex items-center gap-2">
            <FileText className="h-3.5 w-3.5" />
            <span>No selectable text on this page (scanned image).</span>
          </div>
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
      ) : (
        <div
          className="flex flex-col"
          style={{ lineHeight: LINE_HEIGHT_VALUES[lineHeight] }}
        >
          {nodes}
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

  const handleScroll = () => {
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
  };

  return (
    <div
      ref={setContainerRef}
      onScroll={handleScroll}
      style={{ fontSize: `${fontSize}px`, fontFamily: readerFontFamily(fontFamily) }}
      className={`flex-1 space-y-4 overflow-auto px-6 py-12 sm:px-12 ${THEME_CLASSES[theme]} ${bold ? "font-bold" : "font-normal"}`}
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
            onSwitchToPdf={onSwitchToPdf}
          />
        );
      })}
    </div>
  );
}
