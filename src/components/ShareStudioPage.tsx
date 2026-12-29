import { useEffect, useMemo, useRef, useState } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Download,
  Image as ImageIcon,
  Loader2,
  Minus,
  RectangleVertical,
  RotateCcw,
  Smartphone,
  Square,
} from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  DEFAULT_SHARE_STUDIO_OPTIONS,
  SHARE_CARD_SIZES,
  SHARE_FORMATS,
  SHARE_SOLID_SWATCHES,
  drawShareCard,
  isShareListData,
  safeShareFilename,
  type ShareAlign,
  type ShareBgBlur,
  type ShareBgSource,
  type ShareCardData,
  type ShareFormat,
  type SharePosition,
  type ShareStudioOptions,
  type ShareTarget,
} from "@/lib/shareImage";
import { ListShareStudio } from "@/components/ListShareStudio";
import type { TmdbPosterOption } from "@/types";
import { Button } from "@/components/ui/button";
import { ColorPicker } from "@/components/ui/color-picker";
import { Tooltip } from "@/components/ui/tooltip";

const SHARE_STUDIO_PREFS_KEY = "watchflow_share_studio_prefs";

function loadShareStudioPrefs(): ShareStudioOptions {
  try {
    const raw = localStorage.getItem(SHARE_STUDIO_PREFS_KEY);
    if (!raw) return DEFAULT_SHARE_STUDIO_OPTIONS;
    const p = JSON.parse(raw) as Partial<ShareStudioOptions>;
    return {
      format:
        p.format === "story" || p.format === "portrait" || p.format === "square"
          ? p.format
          : DEFAULT_SHARE_STUDIO_OPTIONS.format,
      position:
        p.position === "top" || p.position === "middle" || p.position === "bottom"
          ? p.position
          : DEFAULT_SHARE_STUDIO_OPTIONS.position,
      align:
        p.align === "left" || p.align === "center" || p.align === "right"
          ? p.align
          : DEFAULT_SHARE_STUDIO_OPTIONS.align,
      bgSource:
        p.bgSource === "solid" || p.bgSource === "poster" || p.bgSource === "backdrop"
          ? p.bgSource
          : DEFAULT_SHARE_STUDIO_OPTIONS.bgSource,
      bgColor:
        typeof p.bgColor === "string" && /^#[0-9a-f]{6}$/i.test(p.bgColor)
          ? p.bgColor
          : DEFAULT_SHARE_STUDIO_OPTIONS.bgColor,
      bgBlur:
        p.bgBlur === "sharp" || p.bgBlur === "soft" || p.bgBlur === "deep"
          ? p.bgBlur
          : DEFAULT_SHARE_STUDIO_OPTIONS.bgBlur,
      showPoster: typeof p.showPoster === "boolean" ? p.showPoster : true,
      showTitle: typeof p.showTitle === "boolean" ? p.showTitle : true,
      showYear: typeof p.showYear === "boolean" ? p.showYear : true,
      showTier: typeof p.showTier === "boolean" ? p.showTier : true,
      showDate: typeof p.showDate === "boolean" ? p.showDate : true,
      showReview: typeof p.showReview === "boolean" ? p.showReview : true,
    };
  } catch {
    return DEFAULT_SHARE_STUDIO_OPTIONS;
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

interface ShareStudioPageProps {
  target: ShareTarget;
}

export function ShareStudioPage({ target }: ShareStudioPageProps) {
  if (isShareListData(target)) {
    return <ListShareStudio list={target} />;
  }
  return <EntryShareStudio card={target} />;
}

function EntryShareStudio({ card }: { card: ShareCardData }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const posterRef = useRef<HTMLImageElement | null>(null);
  const backdropRef = useRef<HTMLImageElement | null>(null);

  const [options, setOptions] = useState<ShareStudioOptions>(loadShareStudioPrefs);
  const [artworkTab, setArtworkTab] = useState<"posters" | "backdrops">("posters");
  const [resolvedBackdropPath, setResolvedBackdropPath] = useState<string | null>(
    card.backdropLocalPath ?? null,
  );
  const [customPosterUrl, setCustomPosterUrl] = useState<string | null>(null);
  const [customBackdropUrl, setCustomBackdropUrl] = useState<string | null>(null);
  const [tmdbPosters, setTmdbPosters] = useState<TmdbPosterOption[]>([]);
  const [tmdbBackdrops, setTmdbBackdrops] = useState<TmdbPosterOption[]>([]);
  const [loadingArtwork, setLoadingArtwork] = useState(false);
  const [imageVersion, setImageVersion] = useState(0);
  const [busy, setBusy] = useState<"download" | "copy" | null>(null);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fileName = useMemo(
    () => safeShareFilename(card.title || "entry"),
    [card.title],
  );

  useEffect(() => {
    try {
      localStorage.setItem(SHARE_STUDIO_PREFS_KEY, JSON.stringify(options));
    } catch {
      // ignore storage errors
    }
  }, [options]);

  // Reset custom artwork overrides when opening a different entry.
  useEffect(() => {
    setCustomPosterUrl(null);
    setCustomBackdropUrl(null);
    setTmdbPosters([]);
    setTmdbBackdrops([]);
    setResolvedBackdropPath(card.backdropLocalPath ?? null);
  }, [card]);

  // Fetch TMDB posters & backdrops + fallback local backdrop path.
  useEffect(() => {
    let cancelled = false;
    if (!card.mediaItemId) return;
    setLoadingArtwork(true);
    (async () => {
      try {
        const detail = await api.getMediaDetail(card.mediaItemId!);
        if (cancelled) return;
        if (!card.backdropLocalPath) {
          setResolvedBackdropPath(detail.item.backdrop_local_path ?? null);
        }
        if (detail.item.tmdb_id && detail.item.tmdb_id > 0) {
          const [posters, backdrops] = await Promise.all([
            api.getTmdbPosters(detail.item.tmdb_id, detail.item.media_type).catch(() => []),
            api.getTmdbBackdrops(detail.item.tmdb_id, detail.item.media_type).catch(() => []),
          ]);
          if (!cancelled) {
            setTmdbPosters(posters);
            setTmdbBackdrops(backdrops);
          }
        }
      } catch {
        // ignore lookup failures
      } finally {
        if (!cancelled) setLoadingArtwork(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [card.mediaItemId, card.backdropLocalPath]);

  const hasAnyBackdrop = Boolean(
    customBackdropUrl || resolvedBackdropPath || tmdbBackdrops.length > 0,
  );

  // Load poster & backdrop via backend data URLs (or CORS-enabled TMDB URL) so canvas never taints.
  useEffect(() => {
    let cancelled = false;
    posterRef.current = null;
    backdropRef.current = null;

    (async () => {
      const loadLocal = async (path: string | null | undefined) => {
        if (!path) return null;
        try {
          const dataUrl = await api.readImageDataUrl(path);
          return await loadHtmlImage(dataUrl);
        } catch {
          return null;
        }
      };

      const loadImageWithFallback = async (
        remoteUrl: string | null,
        localPath: string | null | undefined,
      ) => {
        if (remoteUrl) {
          try {
            return await loadHtmlImage(remoteUrl, "anonymous");
          } catch {
            // fallback to local
          }
        }
        return loadLocal(localPath);
      };

      const [posterImg, backdropImg] = await Promise.all([
        loadImageWithFallback(customPosterUrl, card.posterLocalPath),
        loadImageWithFallback(customBackdropUrl, resolvedBackdropPath),
      ]);
      if (!cancelled) {
        posterRef.current = posterImg;
        backdropRef.current = backdropImg;
        setImageVersion((v) => v + 1);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [card.posterLocalPath, customPosterUrl, resolvedBackdropPath, customBackdropUrl]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const size = SHARE_CARD_SIZES[options.format];
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    drawShareCard(ctx, card, {
      options,
      poster: posterRef.current,
      backdrop: backdropRef.current,
    });
  }, [card, options, imageVersion]);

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
          defaultPath: fileName,
          filters: [{ name: "PNG Image", extensions: ["png"] }],
        });
        if (!picked) return;
        const buffer = await blob.arrayBuffer();
        await api.saveBinaryFile(picked, Array.from(new Uint8Array(buffer)));
        setSaved(true);
        window.setTimeout(() => setSaved(false), 2000);
      } catch {
        // Browser preview fallback when Tauri dialog is unavailable.
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = fileName;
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

  return (
    <div className="flex h-full min-h-0 flex-col lg:flex-row overflow-hidden">
      {/* Left Artwork Sidebar: TMDB Posters & Backdrops */}
      <aside className="flex w-full shrink-0 flex-col border-b border-[hsl(var(--border))] bg-[hsl(var(--card))]/50 lg:w-72 lg:border-b-0 lg:border-r">
        <div className="border-b border-[hsl(var(--border))] p-4">
          <div className="grid grid-cols-2 gap-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-1">
            {(
              [
                { id: "posters", label: "Posters", count: tmdbPosters.length },
                { id: "backdrops", label: "Backdrops", count: tmdbBackdrops.length },
              ] as const
            ).map(({ id, label, count }) => {
              const active = artworkTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setArtworkTab(id)}
                  className={cn(
                    "flex h-8 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors cursor-pointer",
                    active
                      ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                      : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                  )}
                >
                  <span>{label}</span>
                  {count > 0 && (
                    <span className="font-mono text-[10px] opacity-65 tabular-nums">
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 [scrollbar-gutter:stable]">
          {loadingArtwork ? (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-[hsl(var(--muted-foreground))]">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Loading TMDB artwork...</span>
            </div>
          ) : artworkTab === "posters" ? (
            tmdbPosters.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-12 text-center text-xs text-[hsl(var(--muted-foreground))]">
                <ImageIcon className="h-6 w-6 opacity-40" strokeWidth={1.5} />
                <span>No TMDB posters available</span>
              </div>
            ) : (
              <div className="space-y-3">
                {customPosterUrl && (
                  <button
                    type="button"
                    onClick={() => setCustomPosterUrl(null)}
                    className="inline-flex items-center gap-1.5 text-xs text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                  >
                    <RotateCcw className="h-3 w-3" strokeWidth={1.5} />
                    Reset to default poster
                  </button>
                )}
                <div className="grid grid-cols-2 gap-2.5">
                  {tmdbPosters.map((p) => {
                    const fullUrl = `https://image.tmdb.org/t/p/w780${p.file_path}`;
                    const active = customPosterUrl === fullUrl;
                    return (
                      <button
                        key={p.file_path}
                        type="button"
                        onClick={() => setCustomPosterUrl(fullUrl)}
                        className={cn(
                          "aspect-[2/3] w-full overflow-hidden rounded-lg border transition-all cursor-pointer",
                          active
                            ? "border-[hsl(var(--primary))] ring-2 ring-[hsl(var(--primary))]/40"
                            : "border-[hsl(var(--border))] opacity-85 hover:opacity-100 hover:border-white/25",
                        )}
                      >
                        <img
                          src={p.preview_url}
                          alt=""
                          className="h-full w-full object-cover"
                          loading="lazy"
                        />
                      </button>
                    );
                  })}
                </div>
              </div>
            )
          ) : tmdbBackdrops.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-center text-xs text-[hsl(var(--muted-foreground))]">
              <ImageIcon className="h-6 w-6 opacity-40" strokeWidth={1.5} />
              <span>No TMDB backdrops available</span>
            </div>
          ) : (
            <div className="space-y-3">
              {customBackdropUrl && (
                <button
                  type="button"
                  onClick={() => setCustomBackdropUrl(null)}
                  className="inline-flex items-center gap-1.5 text-xs text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" strokeWidth={1.5} />
                  Reset to default backdrop
                </button>
              )}
              <div className="grid grid-cols-1 gap-2.5">
                {tmdbBackdrops.map((b) => {
                  const fullUrl = `https://image.tmdb.org/t/p/w1280${b.file_path}`;
                  const active = customBackdropUrl === fullUrl;
                  return (
                    <button
                      key={b.file_path}
                      type="button"
                      onClick={() => {
                        setCustomBackdropUrl(fullUrl);
                        setOptions((p) => ({ ...p, bgSource: "backdrop" }));
                      }}
                      className={cn(
                        "aspect-video w-full overflow-hidden rounded-lg border transition-all cursor-pointer",
                        active
                          ? "border-[hsl(var(--primary))] ring-2 ring-[hsl(var(--primary))]/40"
                          : "border-[hsl(var(--border))] opacity-85 hover:opacity-100 hover:border-white/25",
                      )}
                    >
                      <img
                        src={b.preview_url}
                        alt=""
                        className="h-full w-full object-cover"
                        loading="lazy"
                      />
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* Center Preview Stage */}
      <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center bg-[#0c0c0e] p-8">
        <div className="flex min-h-0 flex-1 w-full items-center justify-center">
          <canvas
            ref={canvasRef}
            aria-label={`Share card preview for ${card.title}`}
            className="block max-h-[calc(100vh-176px)] w-auto max-w-full rounded-xl border border-white/10 shadow-2xl"
          />
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
          <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
            {size.width} × {size.height}
          </span>
          {error && <span className="text-xs text-rose-400">{error}</span>}
        </div>
      </div>

      {/* Right Customize Sidebar */}
      <aside className="flex w-full shrink-0 flex-col border-t border-[hsl(var(--border))] bg-[hsl(var(--card))]/50 lg:w-88 lg:border-l lg:border-t-0">
        <div className="flex-1 overflow-y-auto p-6 space-y-6 [scrollbar-gutter:stable]">
          {/* Format */}
          <section className="space-y-2.5">
            <h3 className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
              Format
            </h3>
            <div className="grid grid-cols-3 gap-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-1">
              {SHARE_FORMATS.map((f) => {
                const active = options.format === f.id;
                const Icon =
                  f.id === "story"
                    ? Smartphone
                    : f.id === "portrait"
                      ? RectangleVertical
                      : Square;
                return (
                  <Tooltip key={f.id} content={f.hint} side="top">
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        setOptions((p) => ({ ...p, format: f.id as ShareFormat }))
                      }
                      className={cn(
                        "flex h-8 w-full items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors cursor-pointer",
                        active
                          ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                          : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                      )}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                      {f.label}
                    </button>
                  </Tooltip>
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

          {/* Background */}
          <section className="space-y-3">
            <h3 className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
              Background
            </h3>
            <div className="grid grid-cols-3 gap-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-1">
              {(
                [
                  { id: "solid", label: "Solid" },
                  { id: "poster", label: "Poster" },
                  { id: "backdrop", label: "Backdrop" },
                ] as const
              ).map(({ id, label }) => {
                const active = options.bgSource === id;
                const disabled = id === "backdrop" && !hasAnyBackdrop;
                return (
                  <button
                    key={id}
                    type="button"
                    disabled={disabled}
                    aria-pressed={active}
                    onClick={() =>
                      setOptions((p) => ({
                        ...p,
                        bgSource: id as ShareBgSource,
                      }))
                    }
                    className={cn(
                      "flex h-8 items-center justify-center rounded-md px-2 text-xs font-medium transition-colors",
                      disabled
                        ? "opacity-40 cursor-not-allowed"
                        : active
                          ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))] cursor-pointer"
                          : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer",
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {options.bgSource === "solid" ? (
              <div className="space-y-2 pt-1">
                <span className="text-[11px] text-[hsl(var(--muted-foreground))]">
                  Color
                </span>
                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-1.5">
                    {SHARE_SOLID_SWATCHES.map((swatch) => {
                      const active =
                        options.bgColor.toLowerCase() === swatch.hex.toLowerCase();
                      return (
                        <Tooltip key={swatch.hex} content={swatch.label} side="top">
                          <button
                            type="button"
                            aria-label={swatch.label}
                            aria-pressed={active}
                            onClick={() =>
                              setOptions((p) => ({ ...p, bgColor: swatch.hex }))
                            }
                            className={cn(
                              "h-7 w-7 shrink-0 rounded-full border transition-all cursor-pointer",
                              active
                                ? "border-white ring-2 ring-[hsl(var(--primary))]/60"
                                : "border-white/20 hover:border-white/45",
                            )}
                            style={{ backgroundColor: swatch.hex }}
                          />
                        </Tooltip>
                      );
                    })}
                  </div>
                  <ColorPicker
                    value={options.bgColor}
                    onChange={(hex) => setOptions((p) => ({ ...p, bgColor: hex }))}
                    label="Background color"
                    className="flex-1 min-w-0"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-1.5 pt-1">
                <span className="text-[11px] text-[hsl(var(--muted-foreground))]">
                  Blur
                </span>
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
                  { key: "showPoster", label: "Poster" },
                  { key: "showTitle", label: "Title" },
                  { key: "showYear", label: "Year" },
                  { key: "showTier", label: "Tier Rating" },
                  { key: "showDate", label: "Date & Rewatch" },
                  { key: "showReview", label: "Review / Note" },
                ] as const
              ).map(({ key, label }) => {
                const checked = options[key];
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
        <div className="grid grid-cols-2 gap-2.5 border-t border-[hsl(var(--border))] p-4">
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
      </aside>
    </div>
  );
}
