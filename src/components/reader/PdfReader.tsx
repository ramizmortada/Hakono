import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { PdfiumDocument } from "@/lib/reader/pdfiumEngine";

interface PdfReaderProps {
  doc: PdfiumDocument;
  page: number;
  zoom: number;
  aspectRatio: number;
  onPageChange: (page: number) => void;
}

interface PageCanvasProps {
  doc: PdfiumDocument;
  pageNumber: number;
  initialPage: number;
  zoom: number;
  aspectRatio: number;
  scrollRoot: HTMLDivElement | null;
}

function PdfPageCanvas({
  doc,
  pageNumber,
  initialPage,
  zoom,
  aspectRatio,
  scrollRoot,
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
      .renderPageToCanvas(pageNumber - 1, zoom, dpr)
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
  }, [visible, doc, pageNumber, zoom]);

  const baseWidth = Math.round(612 * zoom);
  const estHeight = Math.round(baseWidth * aspectRatio);

  return (
    <div
      ref={containerRef}
      data-pdf-page={pageNumber}
      className="mx-auto flex shrink-0 flex-col items-center"
      style={{
        width: `${renderedSize?.w ?? baseWidth}px`,
        height: `${renderedSize?.h ?? estHeight}px`,
      }}
    >
      <canvas
        ref={canvasRef}
        className="block rounded-md bg-white shadow-[0_12px_36px_rgba(0,0,0,0.45)]"
      />
      {pageError && (
        <p className="mt-2 max-w-md rounded bg-red-500/10 px-2.5 py-1 text-center text-[11px] text-red-400">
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
  const lastReportedPageRef = useRef(page);
  const totalPages = doc.pageCount;

  const setContainerRef = useCallback((node: HTMLDivElement | null) => {
    scrollRef.current = node;
    setScrollEl(node);
  }, []);

  // Restore saved page position on initial load, or jump when toolbar page changes
  useEffect(() => {
    if (totalPages === 0 || !scrollRef.current) return;
    if (initialJumpDoneRef.current && userScrollingRef.current) {
      userScrollingRef.current = false;
      return;
    }
    const targetEl = scrollRef.current.querySelector<HTMLElement>(
      `[data-pdf-page="${Math.max(1, Math.min(totalPages, page))}"]`,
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

  // Update active page number as the user scrolls continuously through pages
  const handleScroll = useCallback(() => {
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

  useEffect(() => {
    if (totalPages === 0) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.tagName === "INPUT" || target?.tagName === "TEXTAREA") return;
      if (e.key === "ArrowRight") {
        if (page < totalPages) onPageChange(page + 1);
      } else if (e.key === "ArrowLeft") {
        if (page > 1) onPageChange(page - 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [page, totalPages, onPageChange]);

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
      className="flex-1 space-y-4 overflow-auto bg-zinc-950/70 p-6"
    >
      {Array.from({ length: totalPages }, (_, idx) => (
        <PdfPageCanvas
          key={idx + 1}
          doc={doc}
          pageNumber={idx + 1}
          initialPage={initialPageRef.current}
          zoom={zoom}
          aspectRatio={aspectRatio}
          scrollRoot={scrollEl}
        />
      ))}
    </div>
  );
}
