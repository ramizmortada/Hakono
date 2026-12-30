import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { PdfiumDocument, PdfiumPageSize } from "@/lib/reader/pdfiumEngine";

interface PdfReaderProps {
  doc: PdfiumDocument;
  page: number;
  zoom: number;
  aspectRatio: number;
  onPageChange: (page: number) => void;
}

/**
 * Fetch all page sizes, preferring the batched priority probe. Falls back to
 * the older per-page getPageSize() so documents opened before getPageSizes
 * existed (kept alive across a dev hot reload) still lay out correctly.
 */
async function loadPageSizes(doc: PdfiumDocument): Promise<PdfiumPageSize[]> {
  const batched = (
    doc as PdfiumDocument & {
      getPageSizes?: (priority?: boolean) => Promise<PdfiumPageSize[]>;
    }
  ).getPageSizes;
  if (typeof batched === "function") {
    return batched.call(doc, true);
  }
  const sizes: PdfiumPageSize[] = [];
  for (let i = 0; i < doc.pageCount; i++) {
    try {
      sizes.push(await doc.getPageSize(i));
    } catch {
      sizes.push({ width: 612, height: 792 });
    }
  }
  return sizes;
}

interface PageCanvasProps {
  doc: PdfiumDocument;
  pageNumber: number;
  initialPage: number;
  zoom: number;
  aspectRatio: number;
  scrollRoot: HTMLDivElement | null;
  size: PdfiumPageSize | null;
  priority: boolean;
}

function PdfPageCanvas({
  doc,
  pageNumber,
  initialPage,
  zoom,
  aspectRatio,
  scrollRoot,
  size,
  priority,
}: PageCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [visible, setVisible] = useState(
    Math.abs(pageNumber - initialPage) <= 3 || pageNumber <= 3,
  );
  const [renderedSize, setRenderedSize] = useState<{ w: number; h: number } | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !scrollRoot) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
        }
      },
      { root: scrollRoot, rootMargin: "1000px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollRoot]);

  useEffect(() => {
    if (!visible) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    setPageError(null);
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));

    doc
      .renderPageToCanvas(pageNumber - 1, zoom, dpr, priority)
      .then(({ imageData, cssWidth, cssHeight }) => {
        if (cancelled) return;
        const target = canvasRef.current;
        if (!target) return;
        target.width = imageData.width;
        target.height = imageData.height;
        target.style.width = `${cssWidth}px`;
        target.style.height = `${cssHeight}px`;
        const ctx = target.getContext("2d");
        if (ctx) {
          ctx.putImageData(imageData, 0, 0);
        }
        setRenderedSize({ w: cssWidth, h: cssHeight });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setPageError(err instanceof Error ? err.message : String(err));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [visible, doc, pageNumber, zoom, priority]);

  // Container size comes from the real PDF page size so placeholders and
  // rendered canvases match exactly (no layout shift while pages load).
  const fallbackWidth = Math.round(612 * zoom);
  const styleWidth = size
    ? Math.max(1, Math.round(size.width * zoom))
    : (renderedSize?.w ?? fallbackWidth);
  const styleHeight = size
    ? Math.max(1, Math.round(size.height * zoom))
    : (renderedSize?.h ?? Math.round(fallbackWidth * aspectRatio));

  return (
    <div
      ref={containerRef}
      data-pdf-page={pageNumber}
      className="mx-auto flex shrink-0 flex-col items-center"
      style={{
        width: `${styleWidth}px`,
        height: `${styleHeight}px`,
      }}
    >
      <canvas
        ref={canvasRef}
        className="block rounded-md bg-white shadow-[0_12px_36px_rgba(0,0,0,0.45)]"
      />
      {pageError && (
        <p className="mt-2 max-w-md rounded bg-[hsl(var(--destructive)/0.1)] px-2.5 py-1 text-center text-[11px] text-[hsl(var(--destructive))]">
          Page {pageNumber}: {pageError}
        </p>
      )}
    </div>
  );
}

export function PdfReader({
  doc,
  page,
  zoom,
  aspectRatio,
  onPageChange,
}: PdfReaderProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const initialPageRef = useRef(page);
  const initialJumpDoneRef = useRef(false);
  const userScrollingRef = useRef(false);
  const jumpingRef = useRef(false);
  const jumpRafRef = useRef(0);
  const lastReportedPageRef = useRef(page);
  const totalPages = doc.pageCount;

  // Real page sizes for accurate placeholder layout; the jump waits for them.
  const [pageSizes, setPageSizes] = useState<PdfiumPageSize[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    loadPageSizes(doc)
      .then((sizes) => {
        if (!cancelled) setPageSizes(sizes);
      })
      .catch(() => {
        if (!cancelled) setPageSizes([]);
      });
    return () => {
      cancelled = true;
    };
  }, [doc]);

  const setContainerRef = useCallback((node: HTMLDivElement | null) => {
    scrollRef.current = node;
    setScrollEl(node);
  }, []);

  // Position the scroll container so the requested page's top edge sits at the
  // top of the viewport. Runs after layout (before paint) and waits for real
  // page sizes so mixed-size PDFs land on the exact page. Always instant.
  useLayoutEffect(() => {
    if (totalPages === 0 || !scrollRef.current || !pageSizes) return;
    const root = scrollRef.current;
    if (initialJumpDoneRef.current && userScrollingRef.current) {
      userScrollingRef.current = false;
      return;
    }
    const targetPage = Math.max(1, Math.min(totalPages, page));
    const targetEl = root.querySelector<HTMLElement>(
      `[data-pdf-page="${targetPage}"]`,
    );
    if (!targetEl) return;
    const rootRect = root.getBoundingClientRect();
    const elRect = targetEl.getBoundingClientRect();
    const topPadding = parseFloat(getComputedStyle(root).paddingTop) || 0;
    const nextTop = root.scrollTop + (elRect.top - rootRect.top) - topPadding;
    jumpingRef.current = true;
    root.scrollTop = Math.max(0, nextTop);
    lastReportedPageRef.current = targetPage;
    initialJumpDoneRef.current = true;
    if (jumpRafRef.current) cancelAnimationFrame(jumpRafRef.current);
    jumpRafRef.current = requestAnimationFrame(() => {
      jumpRafRef.current = requestAnimationFrame(() => {
        jumpingRef.current = false;
      });
    });
  }, [doc, totalPages, page, pageSizes]);

  useEffect(() => {
    return () => {
      if (jumpRafRef.current) cancelAnimationFrame(jumpRafRef.current);
    };
  }, []);

  // Update active page number as the user scrolls continuously through pages
  const handleScroll = useCallback(() => {
    // Ignore scroll events fired by programmatic page jumps.
    if (jumpingRef.current) return;
    const root = scrollRef.current;
    if (!root || totalPages === 0) return;
    const rootRect = root.getBoundingClientRect();
    const probeY = rootRect.top + rootRect.height * 0.35;
    const els = root.querySelectorAll<HTMLElement>("[data-pdf-page]");
    let bestPage = lastReportedPageRef.current;
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.top <= probeY && r.bottom >= probeY) {
        bestPage = Number(el.dataset.pdfPage || bestPage);
        break;
      }
      if (r.top > probeY) break;
      bestPage = Number(el.dataset.pdfPage || bestPage);
    }
    if (bestPage !== lastReportedPageRef.current && bestPage >= 1 && bestPage <= totalPages) {
      lastReportedPageRef.current = bestPage;
      userScrollingRef.current = true;
      onPageChange(bestPage);
    }
  }, [totalPages, onPageChange]);

  if (totalPages === 0) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 text-sm text-[hsl(var(--muted-foreground))]">
        <Loader2 className="h-4 w-4 animate-spin" />
        Opening PDF…
      </div>
    );
  }

  return (
    <div
      ref={setContainerRef}
      onScroll={handleScroll}
      className="flex-1 space-y-4 overflow-auto bg-[hsl(var(--muted))] p-6"
    >
      {Array.from({ length: totalPages }, (_, idx) => {
        const pageNumber = idx + 1;
        return (
          <PdfPageCanvas
            key={pageNumber}
            doc={doc}
            pageNumber={pageNumber}
            initialPage={initialPageRef.current}
            zoom={zoom}
            aspectRatio={aspectRatio}
            scrollRoot={scrollEl}
            size={pageSizes?.[idx] ?? null}
            priority={pageNumber === initialPageRef.current}
          />
        );
      })}
    </div>
  );
}
