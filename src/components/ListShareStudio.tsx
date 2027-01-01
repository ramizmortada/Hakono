import { useEffect, useMemo, useRef, useState } from "react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FolderDown,
  LayoutGrid,
  ListOrdered,
  Loader2,
  Minus,
  RectangleVertical,
  RotateCcw,
  Smartphone,
  Square,
} from "lucide-react";
import { api } from "@/lib/api";
import { APP_NAME } from "@/lib/branding";
import { cn } from "@/lib/utils";
import {
  DEFAULT_SHARE_LIST_OPTIONS,
  SHARE_CARD_SIZES,
  SHARE_FORMATS,
  SHARE_SOLID_SWATCHES,
  drawListShareCard,
  getListGridDimensions,
  getTierSlideCapacity,
  groupListByTier,
  paginateListItems,
  paginateTierGroups,
  safeShareFilename,
  type ShareAlign,
  type ShareBgBlur,
  type ShareFormat,
  type ShareListData,
  type ShareListDensity,
  type ShareListItem,
  type ShareListLayout,
  type ShareListStudioOptions,
  type SharePosition,
} from "@/lib/shareImage";
import { Button } from "@/components/ui/button";
import { ColorPicker } from "@/components/ui/color-picker";

const SHARE_LIST_PREFS_KEY = "watchflow_share_list_prefs";

function loadListSharePrefs(): ShareListStudioOptions {
  try {
    const raw = localStorage.getItem(SHARE_LIST_PREFS_KEY);
    if (!raw) return DEFAULT_SHARE_LIST_OPTIONS;
    const p = JSON.parse(raw) as Partial<ShareListStudioOptions>;
    return {
      format:
        p.format === "story" || p.format === "portrait" || p.format === "square"
          ? p.format
          : DEFAULT_SHARE_LIST_OPTIONS.format,
      position:
        p.position === "top" || p.position === "middle" || p.position === "bottom"
          ? p.position
          : DEFAULT_SHARE_LIST_OPTIONS.position,
      align:
        p.align === "left" || p.align === "center" || p.align === "right"
          ? p.align
          : DEFAULT_SHARE_LIST_OPTIONS.align,
      layout:
        p.layout === "grid" || p.layout === "tier"
          ? p.layout
          : DEFAULT_SHARE_LIST_OPTIONS.layout,
      density:
        p.density === "large" || p.density === "balanced" || p.density === "compact"
          ? p.density
          : DEFAULT_SHARE_LIST_OPTIONS.density,
      singlePage: typeof p.singlePage === "boolean" ? p.singlePage : false,
      bgSource:
        p.bgSource === "solid" || p.bgSource === "poster"
          ? p.bgSource
          : DEFAULT_SHARE_LIST_OPTIONS.bgSource,
      bgColor:
        typeof p.bgColor === "string" && /^#[0-9a-f]{6}$/i.test(p.bgColor)
          ? p.bgColor
          : DEFAULT_SHARE_LIST_OPTIONS.bgColor,
      bgBlur:
        p.bgBlur === "sharp" || p.bgBlur === "soft" || p.bgBlur === "deep"
          ? p.bgBlur
          : DEFAULT_SHARE_LIST_OPTIONS.bgBlur,
      showHeader: typeof p.showHeader === "boolean" ? p.showHeader : true,
      showDescription:
        typeof p.showDescription === "boolean" ? p.showDescription : true,
      showRanks: typeof p.showRanks === "boolean" ? p.showRanks : false,
      showTiers: typeof p.showTiers === "boolean" ? p.showTiers : true,
      showTitles: typeof p.showTitles === "boolean" ? p.showTitles : false,
      includeUnrated:
        typeof p.includeUnrated === "boolean" ? p.includeUnrated : false,
      showBranding:
        typeof p.showBranding === "boolean" ? p.showBranding : true,
    };
  } catch {
    return DEFAULT_SHARE_LIST_OPTIONS;
  }
}

function loadHtmlImage(src: string, crossOrigin?: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (crossOrigin) img.crossOrigin = crossOrigin;
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to load image"));
    img.src = src;
  });
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Could not render the image."));
      }, "image/png");
    } catch (err) {
      reject(err);
    }
  });
}

async function loadPosterForItem(
  item: ShareListItem,
): Promise<HTMLImageElement | null> {
  if (item.posterLocalPath) {
    try {
      const dataUrl = await api.readImageDataUrl(item.posterLocalPath);
      return await loadHtmlImage(dataUrl);
    } catch {
      return null;
    }
  }
  return null;
}

export function ListShareStudio({ list }: { list: ShareListData }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const postersRef = useRef<Map<number, HTMLImageElement>>(new Map());

  const [options, setOptions] = useState<ShareListStudioOptions>(loadListSharePrefs);
  const [pageIndex, setPageIndex] = useState(0);
  const [imageVersion, setImageVersion] = useState(0);
  const [busy, setBusy] = useState<"download" | "download-all" | "copy" | null>(
    null,
  );
  const [saved, setSaved] = useState(false);
  const [savedAllCount, setSavedAllCount] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(SHARE_LIST_PREFS_KEY, JSON.stringify(options));
    } catch {
      // ignore
    }
  }, [options]);

  // Clear poster cache when switching lists.
  useEffect(() => {
    postersRef.current = new Map();
    setPageIndex(0);
    setImageVersion((v) => v + 1);
  }, [list.listId]);

  const gridDims = useMemo(
    () => getListGridDimensions(options.format, options.density),
    [options.format, options.density],
  );

  const slideModel = useMemo(() => {
    if (options.layout === "grid") {
      const { pages, overflowCount } = paginateListItems(
        list.items,
        gridDims.perSlide,
        options.singlePage,
      );
      return {
        kind: "grid" as const,
        pages,
        overflowCount,
        totalPages: pages.length,
      };
    }
    const groups = groupListByTier(list.items, options.includeUnrated);
    const cap = getTierSlideCapacity(options.format, options.density);
    const slides = paginateTierGroups(groups, cap.cols, cap.maxRows);
    return {
      kind: "tier" as const,
      slides,
      totalPages: slides.length,
    };
  }, [
    list.items,
    options.layout,
    options.singlePage,
    options.includeUnrated,
    options.format,
    options.density,
    gridDims.perSlide,
  ]);

  const safePageIndex = Math.min(pageIndex, Math.max(0, slideModel.totalPages - 1));

  useEffect(() => {
    if (pageIndex !== safePageIndex) {
      setPageIndex(safePageIndex);
    }
  }, [pageIndex, safePageIndex]);

  const visibleItems = useMemo(() => {
    const items: ShareListItem[] = [];
    if (slideModel.kind === "grid") {
      items.push(...(slideModel.pages[safePageIndex] ?? []));
    } else {
      for (const g of slideModel.slides[safePageIndex] ?? []) {
        items.push(...g.items);
      }
    }
    if (list.items[0] && !items.some((i) => i.mediaItemId === list.items[0].mediaItemId)) {
      items.push(list.items[0]);
    }
    return items;
  }, [slideModel, safePageIndex, list.items]);

  // Load posters needed for the active slide.
  useEffect(() => {
    let cancelled = false;
    const missing = visibleItems.filter(
      (it) => !postersRef.current.has(it.mediaItemId),
    );
    if (missing.length === 0) return;

    (async () => {
      const BATCH = 6;
      for (let i = 0; i < missing.length; i += BATCH) {
        if (cancelled) return;
        const chunk = missing.slice(i, i + BATCH);
        await Promise.all(
          chunk.map(async (item) => {
            const img = await loadPosterForItem(item);
            if (img && !cancelled) {
              postersRef.current.set(item.mediaItemId, img);
            }
          }),
        );
        if (!cancelled) setImageVersion((v) => v + 1);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [visibleItems]);

  function renderSlideToCanvas(
    canvas: HTMLCanvasElement,
    slideIdx: number,
  ) {
    const size = SHARE_CARD_SIZES[options.format];
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const firstId = list.items[0]?.mediaItemId;
    const bgPoster = firstId !== undefined ? postersRef.current.get(firstId) ?? null : null;

    if (slideModel.kind === "grid") {
      drawListShareCard(ctx, list, {
        options,
        pageIndex: slideIdx,
        totalPages: slideModel.totalPages,
        gridItems: slideModel.pages[slideIdx] ?? [],
        overflowCount:
          slideIdx === slideModel.totalPages - 1 ? slideModel.overflowCount : 0,
        posters: postersRef.current,
        bgPoster,
      });
    } else {
      drawListShareCard(ctx, list, {
        options,
        pageIndex: slideIdx,
        totalPages: slideModel.totalPages,
        tierGroups: slideModel.slides[slideIdx] ?? [],
        posters: postersRef.current,
        bgPoster,
      });
    }
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    renderSlideToCanvas(canvas, safePageIndex);
  });

  const baseName = useMemo(
    () => safeShareFilename(list.title || "list").replace(/\.png$/i, ""),
    [list.title],
  );
  const currentFileName =
    slideModel.totalPages > 1
      ? `${baseName}-${safePageIndex + 1}.png`
      : `${baseName}.png`;

  async function handleDownload() {
    if (busy) return;
    setBusy("download");
    setError(null);
    try {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const blob = await canvasToPngBlob(canvas);
      try {
        const picked = await saveDialog({
          title: "Save Share Image",
          defaultPath: currentFileName,
          filters: [{ name: "PNG Image", extensions: ["png"] }],
        });
        if (!picked) return;
        const buffer = await blob.arrayBuffer();
        await api.saveBinaryFile(picked, Array.from(new Uint8Array(buffer)));
        setSaved(true);
        window.setTimeout(() => setSaved(false), 2000);
      } catch {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = currentFileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function handleDownloadAll() {
    if (busy || slideModel.totalPages <= 1) return;
    setBusy("download-all");
    setError(null);
    try {
      const folder = await openDialog({
        directory: true,
        multiple: false,
        title: "Choose folder to save all slides",
      });
      if (!folder || typeof folder !== "string") return;

      // Ensure all posters across all slides are loaded.
      const missing = list.items.filter(
        (it) => !postersRef.current.has(it.mediaItemId),
      );
      const BATCH = 6;
      for (let i = 0; i < missing.length; i += BATCH) {
        await Promise.all(
          missing.slice(i, i + BATCH).map(async (item) => {
            const img = await loadPosterForItem(item);
            if (img) postersRef.current.set(item.mediaItemId, img);
          }),
        );
      }

      const offscreen = document.createElement("canvas");
      const sep = folder.includes("\\") ? "\\" : "/";
      for (let i = 0; i < slideModel.totalPages; i++) {
        renderSlideToCanvas(offscreen, i);
        const blob = await canvasToPngBlob(offscreen);
        const buffer = await blob.arrayBuffer();
        const outPath = `${folder.replace(/[\\/]+$/, "")}${sep}${baseName}-${i + 1}.png`;
        await api.saveBinaryFile(outPath, Array.from(new Uint8Array(buffer)));
      }
      setSavedAllCount(slideModel.totalPages);
      window.setTimeout(() => setSavedAllCount(null), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function handleCopy() {
    if (busy) return;
    setBusy("copy");
    setError(null);
    try {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const blob = await canvasToPngBlob(canvas);
      if (
        typeof navigator === "undefined" ||
        !navigator.clipboard ||
        typeof navigator.clipboard.write !== "function" ||
        typeof ClipboardItem === "undefined"
      ) {
        setError("Copying images isn't supported here. Use Download PNG instead.");
        return;
      }
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": blob }),
      ]);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Could not copy the image to the clipboard. Use Download PNG instead.");
    } finally {
      setBusy(null);
    }
  }

  const size = SHARE_CARD_SIZES[options.format];
  const hasMultipleSlides = slideModel.totalPages > 1;
  const gridExceedsOnePage =
    options.layout === "grid" && list.items.length > gridDims.perSlide;

  return (
    <div className="flex h-full min-h-0 flex-col lg:flex-row overflow-hidden">
      {/* Center Preview Stage */}
      <main className="relative flex flex-1 min-h-0 flex-col items-center justify-center bg-[hsl(var(--background))] p-6 lg:p-10">
        <div
          className="flex items-center justify-center overflow-hidden rounded-xl border border-white/10 shadow-[0_24px_64px_rgba(0,0,0,0.6)]"
          style={{
            aspectRatio: `${size.width} / ${size.height}`,
            maxHeight: "calc(100% - 3rem)",
            maxWidth: "100%",
          }}
        >
          <canvas
            ref={canvasRef}
            data-image-version={imageVersion}
            className="block h-full w-full"
          />
        </div>

        {hasMultipleSlides && (
          <div className="mt-4 flex items-center gap-2 rounded-full border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 py-1 text-xs">
            <button
              type="button"
              disabled={safePageIndex === 0}
              onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
              className="flex h-6 w-6 items-center justify-center rounded-full text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] disabled:opacity-35 cursor-pointer"
              aria-label="Previous slide"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <span className="px-1.5 font-mono text-[11px] tabular-nums text-[hsl(var(--foreground))]">
              Slide {safePageIndex + 1} / {slideModel.totalPages}
            </span>
            <button
              type="button"
              disabled={safePageIndex >= slideModel.totalPages - 1}
              onClick={() =>
                setPageIndex((p) => Math.min(slideModel.totalPages - 1, p + 1))
              }
              className="flex h-6 w-6 items-center justify-center rounded-full text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] disabled:opacity-35 cursor-pointer"
              aria-label="Next slide"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {error && (
          <p className="mt-3 text-xs text-red-400" role="alert">
            {error}
          </p>
        )}
      </main>

      {/* Right Controls Sidebar */}
      <aside className="flex w-full shrink-0 flex-col border-t border-[hsl(var(--border))] bg-[hsl(var(--card))]/50 lg:w-80 lg:border-t-0 lg:border-l">
        <div className="flex items-center justify-between border-b border-[hsl(var(--border))] px-5 py-3.5">
          <span className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
            {size.width} × {size.height} px
          </span>
          <button
            type="button"
            onClick={() => setOptions(DEFAULT_SHARE_LIST_OPTIONS)}
            className="inline-flex items-center gap-1 text-xs text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
          >
            <RotateCcw className="h-3 w-3" strokeWidth={1.5} />
            Reset
          </button>
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto p-5 [scrollbar-gutter:stable]">
          {/* Format */}
          <section className="space-y-2.5">
            <h3 className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
              Format
            </h3>
            <div className="grid grid-cols-3 gap-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-1">
              {SHARE_FORMATS.map(({ id, label }) => {
                const active = options.format === id;
                const Icon =
                  id === "story"
                    ? Smartphone
                    : id === "portrait"
                      ? RectangleVertical
                      : Square;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      setOptions((p) => ({ ...p, format: id as ShareFormat }))
                    }
                    className={cn(
                      "flex h-9 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer",
                      active
                        ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                        : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" strokeWidth={1.5} />
                    {label}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Position */}
          <section className="space-y-2.5">
            <h3 className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
              Position
            </h3>
            <div className="grid grid-cols-3 gap-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-1">
              {(
                [
                  { id: "top", label: "Top", Icon: ArrowUp },
                  { id: "middle", label: "Middle", Icon: Minus },
                  { id: "bottom", label: "Bottom", Icon: ArrowDown },
                ] as const
              ).map(({ id, label, Icon }) => {
                const active = options.position === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      setOptions((p) => ({
                        ...p,
                        position: id as SharePosition,
                      }))
                    }
                    className={cn(
                      "flex h-8 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors cursor-pointer",
                      active
                        ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                        : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                    {label}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Alignment */}
          <section className="space-y-2.5">
            <h3 className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
              Alignment
            </h3>
            <div className="grid grid-cols-3 gap-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-1">
              {(
                [
                  { id: "left", label: "Left", Icon: AlignLeft },
                  { id: "center", label: "Center", Icon: AlignCenter },
                  { id: "right", label: "Right", Icon: AlignRight },
                ] as const
              ).map(({ id, label, Icon }) => {
                const active = options.align === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      setOptions((p) => ({
                        ...p,
                        align: id as ShareAlign,
                      }))
                    }
                    className={cn(
                      "flex h-8 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors cursor-pointer",
                      active
                        ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                        : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                    {label}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Layout */}
          <section className="space-y-2.5">
            <h3 className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
              Layout
            </h3>
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-1">
              {(
                [
                  { id: "grid", label: "Poster Grid", Icon: LayoutGrid },
                  { id: "tier", label: "Tier List", Icon: ListOrdered },
                ] as const
              ).map(({ id, label, Icon }) => {
                const active = options.layout === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setPageIndex(0);
                      setOptions((p) => ({
                        ...p,
                        layout: id as ShareListLayout,
                      }));
                    }}
                    className={cn(
                      "flex h-9 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer",
                      active
                        ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                        : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" strokeWidth={1.5} />
                    {label}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Density */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
                Density
              </h3>
              {options.layout === "grid" && (
                <span className="font-mono text-[11px] text-[hsl(var(--muted-foreground))]">
                  {gridDims.cols}×{gridDims.rows} ({gridDims.perSlide}/slide)
                </span>
              )}
            </div>
            <div className="grid grid-cols-3 gap-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-1">
              {(
                [
                  { id: "large", label: "Large" },
                  { id: "balanced", label: "Balanced" },
                  { id: "compact", label: "Compact" },
                ] as const
              ).map(({ id, label }) => {
                const active = options.density === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      setOptions((p) => ({
                        ...p,
                        density: id as ShareListDensity,
                      }))
                    }
                    className={cn(
                      "flex h-8 items-center justify-center rounded-md text-xs font-medium transition-colors cursor-pointer",
                      active
                        ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                        : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Background */}
          <section className="space-y-2.5">
            <h3 className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
              Background
            </h3>
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-1">
              {(
                [
                  { id: "solid", label: "Solid" },
                  { id: "poster", label: "First Poster" },
                ] as const
              ).map(({ id, label }) => {
                const active = options.bgSource === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      setOptions((p) => ({ ...p, bgSource: id }))
                    }
                    className={cn(
                      "flex h-8 items-center justify-center rounded-md text-xs font-medium transition-colors cursor-pointer",
                      active
                        ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                        : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {options.bgSource === "solid" ? (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {SHARE_SOLID_SWATCHES.map(({ hex, label }) => {
                  const active =
                    options.bgColor.toLowerCase() === hex.toLowerCase();
                  return (
                    <button
                      key={hex}
                      type="button"
                      title={label}
                      aria-label={label}
                      onClick={() =>
                        setOptions((p) => ({ ...p, bgColor: hex }))
                      }
                      className={cn(
                        "h-7 w-7 rounded-full border transition-transform cursor-pointer",
                        active
                          ? "scale-110 border-[hsl(var(--primary))] ring-2 ring-[hsl(var(--primary))]/40"
                          : "border-white/15 hover:scale-105",
                      )}
                      style={{ backgroundColor: hex }}
                    />
                  );
                })}
                <ColorPicker
                  label="Custom background color"
                  value={options.bgColor}
                  onChange={(bgColor) =>
                    setOptions((p) => ({ ...p, bgColor }))
                  }
                />
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-1">
                {(
                  [
                    { id: "sharp", label: "Sharp" },
                    { id: "soft", label: "Soft" },
                    { id: "deep", label: "Deep" },
                  ] as const
                ).map(({ id, label }) => {
                  const active = options.bgBlur === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        setOptions((p) => ({
                          ...p,
                          bgBlur: id as ShareBgBlur,
                        }))
                      }
                      className={cn(
                        "flex h-8 items-center justify-center rounded-md text-xs font-medium transition-colors cursor-pointer",
                        active
                          ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                          : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                      )}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Elements */}
          <section className="space-y-2.5">
            <h3 className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
              Elements
            </h3>
            <div className="divide-y divide-[hsl(var(--border))] rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/40">
              {(
                [
                  { key: "showHeader", label: "List Header" },
                  { key: "showDescription", label: "Description" },
                  ...(options.layout === "grid"
                    ? [
                        { key: "showRanks", label: "Rank Numbers" },
                        { key: "showTiers", label: "Tier Badges" },
                        { key: "showTitles", label: "Poster Titles" },
                      ]
                    : [{ key: "includeUnrated", label: "Include Unrated" }]),
                  ...(gridExceedsOnePage
                    ? [{ key: "singlePage", label: "Single Image Only (+N more)" }]
                    : []),
                  { key: "showBranding", label: `App Name (${APP_NAME})` },
                ] as { key: keyof ShareListStudioOptions; label: string }[]
              ).map(({ key, label }) => {
                const checked = Boolean(options[key]);
                return (
                  <button
                    key={key}
                    type="button"
                    role="switch"
                    aria-checked={checked}
                    onClick={() =>
                      setOptions((p) => ({ ...p, [key]: !p[key] }))
                    }
                    className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs text-[hsl(var(--foreground))] hover:bg-[hsl(var(--accent))]/40 cursor-pointer"
                  >
                    <span>{label}</span>
                    <span
                      className={cn(
                        "flex h-4 w-7 items-center rounded-full p-0.5 transition-colors",
                        checked ? "bg-[hsl(var(--primary))]" : "bg-white/15",
                      )}
                    >
                      <span
                        className={cn(
                          "h-3 w-3 rounded-full bg-white transition-transform",
                          checked ? "translate-x-3" : "translate-x-0",
                        )}
                      />
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        {/* Export Actions */}
        <div className="space-y-2 border-t border-[hsl(var(--border))] p-4">
          <div className="grid grid-cols-2 gap-2.5">
            <Button
              type="button"
              disabled={busy !== null}
              onClick={handleDownload}
            >
              {busy === "download" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : saved ? (
                <Check className="h-3.5 w-3.5" strokeWidth={1.5} />
              ) : (
                <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
              )}
              {saved ? "Saved" : "Download PNG"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy !== null}
              onClick={handleCopy}
            >
              {busy === "copy" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" strokeWidth={1.5} />
              ) : (
                <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />
              )}
              {copied ? "Copied" : "Copy Image"}
            </Button>
          </div>
          {hasMultipleSlides && (
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={busy !== null}
              onClick={handleDownloadAll}
            >
              {busy === "download-all" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : savedAllCount !== null ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" strokeWidth={1.5} />
              ) : (
                <FolderDown className="h-3.5 w-3.5" strokeWidth={1.5} />
              )}
              {savedAllCount !== null
                ? `Saved ${savedAllCount} PNGs`
                : `Save All (${slideModel.totalPages} PNGs)`}
            </Button>
          )}
        </div>
      </aside>
    </div>
  );
}
