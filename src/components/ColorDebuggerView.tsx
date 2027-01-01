import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  AppWindow,
  BellRing,
  BookOpen,
  Bookmark,
  Check,
  CheckCheck,
  CircleDashed,
  Clock,
  Copy,
  Download,
  Film,
  Gamepad2,
  HardDrive,
  Info,
  Palette,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Tv,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ColorPicker } from "@/components/ui/color-picker";
import { Input } from "@/components/ui/input";
import {
  DEFAULT_MEDIA_TYPE_COLORS,
  DEFAULT_STATUS_COLORS,
  DEFAULT_STORAGE_COLORS,
  DEFAULT_TIER_COLORS,
  DEFAULT_TOAST_COLORS,
  THEME_TOKENS,
  applySemanticVarsToRoot,
  applyThemeTokensToRoot,
  clearColorDebuggerState,
  createDefaultColorDebuggerState,
  loadColorDebuggerState,
  saveColorDebuggerState,
  type ColorDebuggerState,
} from "@/lib/colorDebuggerState";
import { findTailwindSwatchByHex, formatOklch, hexToHslTriplet } from "@/lib/oklch";
import { cn } from "@/lib/utils";

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function SwatchRow({
  label,
  sublabel,
  value,
  defaultValue,
  onChange,
}: {
  label: string;
  sublabel?: string;
  value: string;
  defaultValue: string;
  onChange: (next: string) => void;
}) {
  const modified = value.toLowerCase() !== defaultValue.toLowerCase();
  const tw = findTailwindSwatchByHex(value);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 px-3 py-2.5">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-[hsl(var(--foreground))]">
          <span>{label}</span>
          {tw && (
            <span className="rounded border border-white/10 bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] font-normal text-zinc-300">
              {tw.name}
            </span>
          )}
          {modified && (
            <span className="h-1.5 w-1.5 rounded-full bg-[hsl(var(--primary))]" title="Modified" />
          )}
        </div>
        {sublabel && (
          <div className="truncate text-[11px] text-[hsl(var(--muted-foreground))]">
            {sublabel}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <ColorPicker
          value={value}
          onChange={onChange}
          label={label}
          format="oklch"
          showTailwindPalette
          className="w-48"
        />
        <button
          type="button"
          disabled={!modified}
          onClick={() => onChange(defaultValue)}
          title={modified ? "Reset to default" : "At default"}
          aria-label={`Reset ${label}`}
          className={cn(
            "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border transition-colors",
            modified
              ? "cursor-pointer border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--foreground))] hover:bg-[hsl(var(--accent))]"
              : "cursor-default border-transparent bg-transparent text-[hsl(var(--muted-foreground))]/25",
          )}
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

interface ColorChangeItem {
  category: string;
  key: string;
  label: string;
  fromHex: string;
  toHex: string;
}

export function ColorDebuggerView() {
  const [state, setState] = useState<ColorDebuggerState>(() => loadColorDebuggerState());
  const [sliderVal, setSliderVal] = useState(65);
  const [copiedKey, setCopiedKey] = useState<"changes" | "css" | "palette" | null>(null);

  const { tokens, mediaColors, statusColors, tierColors, storageColors, toastColors } = state;

  useEffect(() => {
    applyThemeTokensToRoot(tokens);
    applySemanticVarsToRoot(state);
    saveColorDebuggerState(state);
  }, [state, tokens]);

  const changes = useMemo<ColorChangeItem[]>(() => {
    const out: ColorChangeItem[] = [];
    for (const spec of THEME_TOKENS) {
      const cur = tokens[spec.id] ?? spec.defaultHex;
      if (cur.toLowerCase() !== spec.defaultHex.toLowerCase()) {
        out.push({
          category: "Theme Token",
          key: spec.varName,
          label: spec.label,
          fromHex: spec.defaultHex,
          toHex: cur,
        });
      }
    }
    const checkGroup = (
      category: string,
      currentGroup: Record<string, string>,
      defaultGroup: Record<string, string>,
    ) => {
      for (const [k, defHex] of Object.entries(defaultGroup)) {
        const cur = currentGroup[k] ?? defHex;
        if (cur.toLowerCase() !== defHex.toLowerCase()) {
          out.push({ category, key: k, label: k, fromHex: defHex, toHex: cur });
        }
      }
    };
    checkGroup("Media Type", mediaColors, DEFAULT_MEDIA_TYPE_COLORS);
    checkGroup("Watch Status", statusColors, DEFAULT_STATUS_COLORS);
    checkGroup("Rating Tier", tierColors, DEFAULT_TIER_COLORS);
    checkGroup("Storage Badge", storageColors, DEFAULT_STORAGE_COLORS);
    checkGroup("Toast", toastColors, DEFAULT_TOAST_COLORS);
    return out;
  }, [tokens, mediaColors, statusColors, tierColors, storageColors, toastColors]);

  const changesSummary = useMemo(() => {
    if (changes.length === 0) return "";
    return changes
      .map((c) => {
        const tw = findTailwindSwatchByHex(c.toHex);
        const twPart = tw ? ` (Tailwind: ${tw.name})` : "";
        return `- [${c.category}] ${c.key} (${c.label}): ${formatOklch(c.fromHex)} -> ${formatOklch(c.toHex)} [${c.toHex}]${twPart}`;
      })
      .join("\n");
  }, [changes]);

  const cssExport = useMemo(() => {
    const lines = THEME_TOKENS.flatMap((spec) => {
      const hex = tokens[spec.id] ?? spec.defaultHex;
      const hsl = hexToHslTriplet(hex);
      return [
        `  ${spec.varName}: ${hsl}; /* ${formatOklch(hex)} */`,
        ...(spec.alsoSet ?? []).map((extra) => `  ${extra}: ${hsl};`),
      ];
    });
    return `:root {\n${lines.join("\n")}\n}`;
  }, [tokens]);

  const oklchPaletteJson = useMemo(() => {
    const mapGroup = (group: Record<string, string>) =>
      Object.fromEntries(
        Object.entries(group).map(([k, hex]) => {
          const tw = findTailwindSwatchByHex(hex);
          return [k, tw ? `${tw.oklch} (${tw.name})` : formatOklch(hex)];
        }),
      );
    return JSON.stringify(
      {
        theme: mapGroup(tokens),
        mediaColors: mapGroup(mediaColors),
        statusColors: mapGroup(statusColors),
        tierColors: mapGroup(tierColors),
        storageColors: mapGroup(storageColors),
        toastColors: mapGroup(toastColors),
      },
      null,
      2,
    );
  }, [tokens, mediaColors, statusColors, tierColors, storageColors, toastColors]);

  const resetAll = () => {
    clearColorDebuggerState();
    const fresh = createDefaultColorDebuggerState();
    applyThemeTokensToRoot(fresh.tokens);
    applySemanticVarsToRoot(fresh);
    setState(fresh);
  };

  const copyText = async (key: "changes" | "css" | "palette", text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 pb-12">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Palette className="h-5 w-5 text-[hsl(var(--primary))]" />
            <h1 className="text-lg font-semibold tracking-tight">Color Debugger</h1>
            <span className="rounded border border-[hsl(var(--primary))]/40 bg-[hsl(var(--primary))]/15 px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase text-[hsl(var(--primary))]">
              Dev Only
            </span>
          </div>
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            Live-edit theme tokens and semantic palettes in OKLCH or Tailwind v4 swatches. Changes are saved automatically.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={changes.length === 0}
            onClick={() => void copyText("changes", changesSummary)}
          >
            {copiedKey === "changes" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedKey === "changes"
              ? "Copied Changes"
              : `Copy Changes (${changes.length})`}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void copyText("css", cssExport)}
          >
            {copiedKey === "css" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedKey === "css" ? "Copied CSS" : "Copy :root CSS"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void copyText("palette", oklchPaletteJson)}
          >
            {copiedKey === "palette" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedKey === "palette" ? "Copied JSON" : "Copy OKLCH JSON"}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={changes.length === 0}
            onClick={resetAll}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset All
          </Button>
        </div>
      </div>

      {/* 1. Core Theme Tokens + UI Playground */}
      <div className="grid gap-6 xl:grid-cols-2">
        <section className="space-y-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5">
          <div>
            <h2 className="text-sm font-semibold">1. Core Theme Tokens (:root)</h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Changes apply live to the entire app window and persist across reloads.
            </p>
          </div>
          <div className="space-y-2">
            {THEME_TOKENS.map((spec) => (
              <SwatchRow
                key={spec.id}
                label={spec.label}
                sublabel={`${spec.varName} — ${spec.usage}`}
                value={tokens[spec.id] ?? spec.defaultHex}
                defaultValue={spec.defaultHex}
                onChange={(next) =>
                  setState((prev) => ({
                    ...prev,
                    tokens: { ...prev.tokens, [spec.id]: next },
                  }))
                }
              />
            ))}
          </div>
        </section>

        <section className="space-y-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5">
          <div>
            <h2 className="text-sm font-semibold">Live UI Component Playground</h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Driven directly by the `:root` CSS variables on the left.
            </p>
          </div>

          {/* Buttons */}
          <div className="space-y-2">
            <div className="text-[11px] font-medium uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
              Buttons
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm">Primary Action</Button>
              <Button size="sm" variant="secondary">Secondary</Button>
              <Button size="sm" variant="outline">Outline</Button>
              <Button size="sm" variant="ghost">Ghost</Button>
              <Button size="sm" variant="destructive">Destructive</Button>
            </div>
          </div>

          {/* Input + Slider */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                Input
              </div>
              <Input placeholder="Search titles, directors..." />
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                <span>Slider (.wf-slider)</span>
                <span className="font-mono">{sliderVal}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={sliderVal}
                onChange={(e) => setSliderVal(Number(e.target.value))}
                style={{ ["--wf-fill" as string]: `${sliderVal}%` }}
                className="wf-slider"
              />
            </div>
          </div>

          {/* TTS Highlight Preview */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
              Reader TTS Highlights
            </div>
            <p className="rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3 text-xs leading-relaxed">
              The quick{" "}
              <span
                className="rounded px-1 py-0.5"
                style={{ backgroundColor: "oklch(43.2% 0.095 166.913 / 0.45)" }}
              >
                sentence highlight wraps the active{" "}
                <span
                  className="rounded px-1 py-0.5 font-medium"
                  style={{ backgroundColor: "oklch(50.8% 0.118 165.612 / 0.72)" }}
                >
                  word
                </span>{" "}
                in a darker emerald
              </span>
              .
            </p>
          </div>

          {/* Combined Mock Media Card */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
              Combined Card Preview
            </div>
            <div className="flex items-center gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3">
              <div className="relative h-28 w-20 shrink-0 overflow-hidden rounded-lg border border-[hsl(var(--border))] bg-gradient-to-br from-zinc-800 to-zinc-950">
                <span className="absolute left-1.5 top-1.5 inline-flex h-5 w-5 items-center justify-center rounded bg-black/80">
                  <Film className="h-3 w-3" style={{ color: mediaColors.movie }} />
                </span>
                <span
                  className="absolute right-1.5 top-1.5 inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium"
                  style={{
                    color: tierColors.favorite,
                    backgroundColor: hexToRgba(tierColors.favorite, 0.15),
                    borderColor: hexToRgba(tierColors.favorite, 0.35),
                  }}
                >
                  ★
                </span>
                <span
                  className="absolute bottom-1.5 left-1.5 inline-flex items-center gap-1 rounded border bg-zinc-900/90 px-1.5 py-0.5 text-[10px]"
                  style={{
                    color: storageColors.onDisk,
                    borderColor: hexToRgba(storageColors.onDisk, 0.35),
                  }}
                >
                  <HardDrive className="h-2.5 w-2.5" />
                  On disk
                </span>
              </div>
              <div className="min-w-0 space-y-2">
                <div className="text-sm font-semibold">Sample Title (2025)</div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium"
                    style={{
                      color: statusColors.completed,
                      backgroundColor: hexToRgba(statusColors.completed, 0.15),
                      borderColor: hexToRgba(statusColors.completed, 0.4),
                    }}
                  >
                    <CheckCheck className="h-3 w-3" />
                    Completed
                  </span>
                  <span
                    className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium"
                    style={{
                      color: tierColors.favorite,
                      backgroundColor: hexToRgba(tierColors.favorite, 0.15),
                      borderColor: hexToRgba(tierColors.favorite, 0.35),
                    }}
                  >
                    ★ Favorite
                  </span>
                </div>
                <div className="text-[11px] text-[hsl(var(--muted-foreground))]">
                  Shows how media type, tier, status, and storage colors interact together.
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* 2. Media Types + 3. Watch Status */}
      <div className="grid gap-6 xl:grid-cols-2">
        <section className="space-y-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5">
          <div>
            <h2 className="text-sm font-semibold">2. Media Type Colors</h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Used on poster corner badges and Stats breakdowns.
            </p>
          </div>
          <div className="space-y-2">
            {(
              [
                { key: "movie", label: "Movie" },
                { key: "tv", label: "TV Show" },
                { key: "book", label: "Book" },
                { key: "game", label: "Game" },
                { key: "program", label: "Program" },
              ] as const
            ).map(({ key, label }) => (
              <SwatchRow
                key={key}
                label={label}
                value={mediaColors[key]}
                defaultValue={DEFAULT_MEDIA_TYPE_COLORS[key]}
                onChange={(next) =>
                  setState((prev) => ({
                    ...prev,
                    mediaColors: { ...prev.mediaColors, [key]: next },
                  }))
                }
              />
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3">
            {(
              [
                { key: "movie", label: "Movie", Icon: Film },
                { key: "tv", label: "TV Show", Icon: Tv },
                { key: "book", label: "Book", Icon: BookOpen },
                { key: "game", label: "Game", Icon: Gamepad2 },
                { key: "program", label: "Program", Icon: AppWindow },
              ] as const
            ).map(({ key, label, Icon }) => (
              <div key={key} className="flex items-center gap-2">
                <span className="inline-flex h-6 w-6 items-center justify-center rounded bg-black/80">
                  <Icon className="h-3.5 w-3.5" style={{ color: mediaColors[key] }} strokeWidth={1.75} />
                </span>
                <span className="text-xs font-medium" style={{ color: mediaColors[key] }}>
                  {label}
                </span>
              </div>
            ))}
          </div>
        </section>

        <section className="space-y-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5">
          <div>
            <h2 className="text-sm font-semibold">3. Watch / Track Status Colors</h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Used in Sidebar counts, status badges, and filter dropdowns.
            </p>
          </div>
          <div className="space-y-2">
            {(
              [
                { key: "in_progress", label: "Active" },
                { key: "completed", label: "Completed" },
                { key: "revisit", label: "To Revisit" },
                { key: "on_hold", label: "On Hold" },
                { key: "dropped", label: "Dropped" },
                { key: "planned", label: "Planned" },
                { key: "untracked", label: "Untracked" },
              ] as const
            ).map(({ key, label }) => (
              <SwatchRow
                key={key}
                label={label}
                value={statusColors[key]}
                defaultValue={DEFAULT_STATUS_COLORS[key]}
                onChange={(next) =>
                  setState((prev) => ({
                    ...prev,
                    statusColors: { ...prev.statusColors, [key]: next },
                  }))
                }
              />
            ))}
          </div>
          <div className="flex flex-wrap gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3">
            {(
              [
                { key: "in_progress", label: "Active", Icon: Play },
                { key: "completed", label: "Completed", Icon: CheckCheck },
                { key: "revisit", label: "To Revisit", Icon: RotateCcw },
                { key: "on_hold", label: "On Hold", Icon: Pause },
                { key: "dropped", label: "Dropped", Icon: XCircle },
                { key: "planned", label: "Planned", Icon: Bookmark },
                { key: "untracked", label: "Untracked", Icon: CircleDashed },
              ] as const
            ).map(({ key, label, Icon }) => {
              const color = statusColors[key];
              return (
                <span
                  key={key}
                  className="inline-flex items-center gap-1.5 rounded border px-2 py-1 text-xs font-medium"
                  style={{
                    color,
                    backgroundColor: hexToRgba(color, 0.15),
                    borderColor: hexToRgba(color, 0.4),
                  }}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </span>
              );
            })}
          </div>
        </section>
      </div>

      {/* 4. Rating Tiers + 5. Storage & Toasts */}
      <div className="grid gap-6 xl:grid-cols-2">
        <section className="space-y-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5">
          <div>
            <h2 className="text-sm font-semibold">4. Rating Tier Colors</h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Used on Tier badges, filters, and Share Studio cards.
            </p>
          </div>
          <div className="space-y-2">
            {(
              [
                { key: "favorite", label: "★ Favorite" },
                { key: "loved", label: "♥ Loved" },
                { key: "liked", label: "▲ Liked" },
                { key: "mixed", label: "● Mixed" },
                { key: "disliked", label: "▼ Disliked" },
              ] as const
            ).map(({ key, label }) => (
              <SwatchRow
                key={key}
                label={label}
                value={tierColors[key]}
                defaultValue={DEFAULT_TIER_COLORS[key]}
                onChange={(next) =>
                  setState((prev) => ({
                    ...prev,
                    tierColors: { ...prev.tierColors, [key]: next },
                  }))
                }
              />
            ))}
          </div>
          <div className="flex flex-wrap gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3">
            {(
              [
                { key: "favorite", glyph: "★", label: "Favorite" },
                { key: "loved", glyph: "♥", label: "Loved" },
                { key: "liked", glyph: "▲", label: "Liked" },
                { key: "mixed", glyph: "●", label: "Mixed" },
                { key: "disliked", glyph: "▼", label: "Disliked" },
              ] as const
            ).map(({ key, glyph, label }) => {
              const color = tierColors[key];
              return (
                <span
                  key={key}
                  className="inline-flex items-center gap-1 rounded border px-2 py-1 text-xs font-medium"
                  style={{
                    color,
                    backgroundColor: hexToRgba(color, 0.15),
                    borderColor: hexToRgba(color, 0.35),
                  }}
                >
                  <span>{glyph}</span>
                  <span>{label}</span>
                </span>
              );
            })}
          </div>
        </section>

        <section className="space-y-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5">
          <div>
            <h2 className="text-sm font-semibold">5. Storage Badges & Toasts</h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Used on download pills, disk badges, and Toast notifications.
            </p>
          </div>
          <div className="space-y-2">
            {(
              [
                { key: "onDisk", label: "On Disk (incl. Completed)" },
                { key: "downloading", label: "Downloading" },
                { key: "available", label: "Available" },
                { key: "upcoming", label: "Upcoming" },
              ] as const
            ).map(({ key, label }) => (
              <SwatchRow
                key={key}
                label={label}
                value={storageColors[key]}
                defaultValue={DEFAULT_STORAGE_COLORS[key]}
                onChange={(next) =>
                  setState((prev) => ({
                    ...prev,
                    storageColors: { ...prev.storageColors, [key]: next },
                  }))
                }
              />
            ))}
          </div>
          <div className="flex flex-wrap gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3">
            <span
              className="inline-flex items-center gap-1 rounded border bg-zinc-900/90 px-2 py-0.5 text-xs"
              style={{
                color: storageColors.onDisk,
                borderColor: hexToRgba(storageColors.onDisk, 0.35),
              }}
            >
              <HardDrive className="h-3 w-3" /> On disk
            </span>
            <span
              className="inline-flex items-center gap-1 rounded border bg-zinc-900/90 px-2 py-0.5 font-mono text-xs"
              style={{
                color: storageColors.downloading,
                borderColor: hexToRgba(storageColors.downloading, 0.4),
              }}
            >
              <Download className="h-3 w-3" /> 64%
            </span>
            <span
              className="inline-flex items-center gap-1 rounded border bg-zinc-900/90 px-2 py-0.5 text-xs"
              style={{
                color: storageColors.available,
                borderColor: hexToRgba(storageColors.available, 0.35),
              }}
            >
              <BellRing className="h-3 w-3" /> Available
            </span>
            <span
              className="inline-flex items-center gap-1 rounded border bg-zinc-900/90 px-2 py-0.5 text-xs"
              style={{
                color: storageColors.upcoming,
                borderColor: hexToRgba(storageColors.upcoming, 0.35),
              }}
            >
              <Clock className="h-3 w-3" /> Upcoming
            </span>
          </div>

          {/* Toasts */}
          <div className="space-y-2">
            {(
              [
                { key: "success", label: "Toast Success" },
                { key: "info", label: "Toast Info" },
                { key: "error", label: "Toast Error" },
              ] as const
            ).map(({ key, label }) => (
              <SwatchRow
                key={key}
                label={label}
                value={toastColors[key]}
                defaultValue={DEFAULT_TOAST_COLORS[key]}
                onChange={(next) =>
                  setState((prev) => ({
                    ...prev,
                    toastColors: { ...prev.toastColors, [key]: next },
                  }))
                }
              />
            ))}
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            {(
              [
                { key: "success", text: "Saved changes", Icon: Sparkles },
                { key: "info", text: "Scanning folder…", Icon: Info },
                { key: "error", text: "Connection failed", Icon: AlertCircle },
              ] as const
            ).map(({ key, text, Icon }) => {
              const color = toastColors[key];
              return (
                <div
                  key={key}
                  className="flex items-center gap-2 rounded-lg border bg-[hsl(var(--card))] px-3 py-2 text-xs font-medium"
                  style={{
                    color,
                    borderColor: hexToRgba(color, 0.4),
                  }}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{text}</span>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
