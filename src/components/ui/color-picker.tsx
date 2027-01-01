import { useEffect, useRef, useState } from "react";
import { HexColorInput, HexColorPicker } from "react-colorful";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { Popover } from "@/components/ui/popover";
import {
  TAILWIND_OKLCH_PALETTE,
  findTailwindSwatchByHex,
  formatOklch,
  oklchToHex,
} from "@/lib/oklch";

/**
 * Colour picker (no native colour input): trigger swatch + hex, and a
 * popover overlapping the content below with the react-colorful canvas and a
 * hex input row — same layout as the bento ColorPickerControl.
 */

/** Parses `#rgb` / `#rrggbb` (with or without `#`) into RGB 0–255. */
export function parseHexColor(hex: string): [number, number, number] | null {
  const raw = hex.trim().replace(/^#/, "");
  let full = raw;
  if (raw.length === 3 && /^[0-9a-f]+$/i.test(raw)) {
    full = raw
      .split("")
      .map((c) => c + c)
      .join("");
  }
  if (full.length !== 6 || !/^[0-9a-f]+$/i.test(full)) return null;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function toHex(r: number, g: number, b: number): string {
  const part = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, "0");
  return `#${part(r)}${part(g)}${part(b)}`;
}

/** Normalises to lowercase `#rrggbb`, or returns the fallback. */
function safeHex(hex: string, fallback = "#ffffff"): string {
  const parsed = parseHexColor(hex);
  if (!parsed) return fallback;
  return toHex(parsed[0], parsed[1], parsed[2]);
}

interface ColorPickerProps {
  value: string;
  onChange: (hex: string) => void;
  /** Accessible name, e.g. "Subtitle text colour". */
  label: string;
  className?: string;
  /** Display & input format (`"hex"` default, or `"oklch"`). */
  format?: "hex" | "oklch";
  /** Show a Tailwind v4 OKLCH default palette tab inside the popover. */
  showTailwindPalette?: boolean;
}

export function ColorPicker({
  value,
  onChange,
  label,
  className,
  format = "hex",
  showTailwindPalette = false,
}: ColorPickerProps) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"picker" | "tailwind">("picker");
  const [hoveredTailwind, setHoveredTailwind] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const activeRowRef = useRef<HTMLDivElement | null>(null);
  const current = safeHex(value);
  const oklchText = formatOklch(current);
  const activeTailwind = showTailwindPalette ? findTailwindSwatchByHex(current) : null;
  const activeFamily = activeTailwind ? activeTailwind.name.split("-")[0] : null;
  const [oklchDraft, setOklchDraft] = useState(oklchText);

  useEffect(() => {
    setOklchDraft(formatOklch(current));
  }, [current]);

  useEffect(() => {
    if (open && mode === "tailwind" && activeRowRef.current) {
      activeRowRef.current.scrollIntoView({ block: "nearest" });
    }
  }, [open, mode]);

  return (
    <div className={cn("min-w-0", className)}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-8 w-full cursor-pointer items-center gap-2 rounded-md border border-white/10 bg-white/[0.04] px-2 text-xs text-zinc-200 transition-colors hover:border-white/20 hover:bg-white/[0.07] focus-visible:outline-none"
      >
        <span
          className="h-5 w-5 shrink-0 rounded-full border border-white/25 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.25)]"
          style={{ backgroundColor: current }}
        />
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-left font-mono text-[11px] tabular-nums text-zinc-300",
            format === "hex" && "uppercase",
          )}
        >
          {format === "oklch" ? oklchText : current}
        </span>
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform",
            open && "rotate-180",
          )}
          strokeWidth={1.75}
        />
      </button>

      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
        width={showTailwindPalette ? 312 : 288}
        ariaLabel={label}
        /* 16px outer radius − 12px padding = 4px inner radius, and the 12px
           padding leaves room for the 20px pointers at the canvas edges. */
        className="space-y-2.5 rounded-2xl p-3"
      >
        {showTailwindPalette && (
          <div className="grid grid-cols-2 gap-1 rounded-lg border border-white/10 bg-white/[0.03] p-0.5 text-[11px] font-medium">
            <button
              type="button"
              onClick={() => setMode("picker")}
              className={cn(
                "rounded-md py-1 transition-colors cursor-pointer",
                mode === "picker"
                  ? "bg-white/10 text-zinc-100"
                  : "text-zinc-400 hover:text-zinc-200",
              )}
            >
              Picker
            </button>
            <button
              type="button"
              onClick={() => setMode("tailwind")}
              className={cn(
                "rounded-md py-1 transition-colors cursor-pointer",
                mode === "tailwind"
                  ? "bg-white/10 text-zinc-100"
                  : "text-zinc-400 hover:text-zinc-200",
              )}
            >
              Tailwind
            </button>
          </div>
        )}

        {mode === "picker" || !showTailwindPalette ? (
          <div className="w-full">
            <HexColorPicker
              className="wf-colorful"
              color={current}
              onChange={(hex) => onChange(safeHex(hex, current))}
            />
          </div>
        ) : (
          <div className="space-y-2">
            <div className="max-h-52 space-y-1 overflow-y-auto px-0.5 py-1">
              {TAILWIND_OKLCH_PALETTE.map((row) => {
                const isRowActive = row.family === activeFamily;
                return (
                  <div
                    key={row.family}
                    ref={isRowActive ? activeRowRef : undefined}
                    className="flex items-center gap-1.5"
                  >
                    <span
                      className={cn(
                        "w-12 shrink-0 truncate font-mono text-[10px]",
                        isRowActive ? "font-semibold text-zinc-100" : "text-zinc-400",
                      )}
                    >
                      {row.family}
                    </span>
                    <div className="grid flex-1 grid-cols-11 gap-0.5">
                      {row.swatches.map((sw) => {
                        const selected = sw.hex.toLowerCase() === current.toLowerCase();
                        return (
                          <button
                            key={sw.name}
                            type="button"
                            title={`${sw.name} · ${sw.oklch}`}
                            onMouseEnter={() => setHoveredTailwind(`${sw.name} · ${sw.oklch}`)}
                            onMouseLeave={() => setHoveredTailwind(null)}
                            onClick={() => onChange(sw.hex)}
                            className={cn(
                              "relative h-4 w-full rounded-[3px] border transition-transform hover:scale-110 cursor-pointer",
                              selected
                                ? "z-10 scale-110 border-white ring-2 ring-white ring-offset-1 ring-offset-zinc-900"
                                : "border-white/10",
                            )}
                            style={{ backgroundColor: sw.oklch }}
                            aria-label={sw.name}
                            aria-pressed={selected}
                          />
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="truncate font-mono text-[10px] text-zinc-300">
              {hoveredTailwind ??
                (activeTailwind
                  ? `Selected: ${activeTailwind.name} · ${activeTailwind.oklch}`
                  : `Custom · ${oklchText}`)}
            </div>
          </div>
        )}

        {/* Row radius = popover radius − padding = 4px; the swatch sits
            inside 6px of row padding, so it gets no radius of its own (2px). */}
        <div className="flex items-center gap-2 rounded border border-white/10 bg-white/[0.04] p-1.5">
          <span
            className="h-6 w-6 shrink-0 rounded-sm border border-white/15"
            style={{ backgroundColor: current }}
          />
          {format === "oklch" ? (
            <input
              type="text"
              value={oklchDraft}
              onChange={(e) => {
                const raw = e.target.value;
                setOklchDraft(raw);
                const parsed = oklchToHex(raw);
                if (parsed) onChange(parsed);
              }}
              onBlur={() => setOklchDraft(formatOklch(current))}
              placeholder="oklch(70% 0.17 162)"
              aria-label={`${label} oklch value`}
              className="h-6 min-w-0 flex-1 border-0 bg-transparent font-mono text-[11px] font-medium text-zinc-100 outline-none placeholder:text-zinc-500"
            />
          ) : (
            <HexColorInput
              color={current}
              onChange={(hex) => onChange(safeHex(hex, current))}
              prefixed
              alpha={false}
              placeholder="#ffffff"
              aria-label={`${label} hex value`}
              className="h-6 min-w-0 flex-1 border-0 bg-transparent font-mono text-xs font-semibold uppercase text-zinc-100 outline-none placeholder:text-zinc-500"
            />
          )}
        </div>
      </Popover>
    </div>
  );
}
