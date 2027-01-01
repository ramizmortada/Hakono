import tailwindColors from "tailwindcss/colors";
import { parseHexColor } from "@/components/ui/color-picker";

export interface OklchColor {
  /** Lightness in percent (0–100). */
  l: number;
  /** Chroma (typically 0–0.4). */
  c: number;
  /** Hue in degrees (0–360). */
  h: number;
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  return clamped <= 0.0031308
    ? 12.92 * clamped
    : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

function toHexByte(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, "0");
}

/** Converts `#rrggbb` to OKLCH (L in 0–100%, C, H in 0–360). */
export function hexToOklch(hex: string): OklchColor {
  const rgb = parseHexColor(hex) ?? [255, 255, 255];
  const r = srgbToLinear(rgb[0] / 255);
  const g = srgbToLinear(rgb[1] / 255);
  const b = srgbToLinear(rgb[2] / 255);

  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const bk = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;

  const C = Math.hypot(a, bk);
  let H = (Math.atan2(bk, a) * 180) / Math.PI;
  if (H < 0) H += 360;
  if (C < 1e-5) H = 0;

  return {
    l: Math.round(L * 1000) / 10,
    c: Math.round(C * 1000) / 1000,
    h: Math.round(H * 10) / 10,
  };
}

/** Formats `#rrggbb` as a CSS `oklch(...)` string. */
export function formatOklch(hex: string): string {
  const { l, c, h } = hexToOklch(hex);
  return `oklch(${l}% ${c} ${h})`;
}

/** Parses `oklch(L% C H)` or `oklch(L C H)` into `#rrggbb`, or `null` if invalid. */
export function oklchToHex(input: string): string | null {
  const match = input
    .trim()
    .match(/^oklch\(\s*([0-9.]+)(%?)\s+([0-9.]+)\s+([0-9.]+)(?:deg)?(?:\s*\/\s*[0-9.%]+)?\s*\)$/i);
  if (!match) return null;

  const rawL = parseFloat(match[1]);
  const L = match[2] === "%" ? rawL / 100 : rawL > 1 ? rawL / 100 : rawL;
  const C = parseFloat(match[3]);
  const H = (parseFloat(match[4]) * Math.PI) / 180;
  if (!Number.isFinite(L) || !Number.isFinite(C) || !Number.isFinite(H)) {
    return null;
  }

  const a = C * Math.cos(H);
  const b = C * Math.sin(H);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const r = linearToSrgb(+4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
  const g = linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
  const bl = linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);

  return `#${toHexByte(r * 255)}${toHexByte(g * 255)}${toHexByte(bl * 255)}`;
}

export const TAILWIND_SHADES = [
  "50",
  "100",
  "200",
  "300",
  "400",
  "500",
  "600",
  "700",
  "800",
  "900",
  "950",
] as const;

const TAILWIND_FAMILIES = [
  "slate",
  "gray",
  "zinc",
  "neutral",
  "stone",
  "red",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "emerald",
  "teal",
  "cyan",
  "sky",
  "blue",
  "indigo",
  "violet",
  "purple",
  "fuchsia",
  "pink",
  "rose",
] as const;

export interface TailwindSwatch {
  name: string;
  oklch: string;
  hex: string;
}

export interface TailwindFamilyRow {
  family: string;
  swatches: TailwindSwatch[];
}

const rawColors = tailwindColors as unknown as Record<string, Record<string, string>>;

export const TAILWIND_OKLCH_PALETTE: TailwindFamilyRow[] = TAILWIND_FAMILIES.map(
  (family) => {
    const scale = rawColors[family] ?? {};
    return {
      family,
      swatches: TAILWIND_SHADES.map((shade) => {
        const oklch = scale[shade] ?? "oklch(50% 0 0)";
        return {
          name: `${family}-${shade}`,
          oklch,
          hex: oklchToHex(oklch) ?? "#808080",
        };
      }),
    };
  },
);

const TAILWIND_BY_NAME = new Map<string, TailwindSwatch>(
  TAILWIND_OKLCH_PALETTE.flatMap((row) => row.swatches.map((sw) => [sw.name, sw] as const)),
);

const TAILWIND_BY_HEX = new Map<string, TailwindSwatch>(
  TAILWIND_OKLCH_PALETTE.flatMap((row) =>
    row.swatches.map((sw) => [sw.hex.toLowerCase(), sw] as const),
  ),
);

/** Returns the hex for a Tailwind v4 color token (e.g. `"amber-400"`). */
export function tailwindHex(name: string, fallback = "#808080"): string {
  return TAILWIND_BY_NAME.get(name)?.hex ?? fallback;
}

/** Finds a matching Tailwind v4 swatch for a `#rrggbb` hex, if any. */
export function findTailwindSwatchByHex(hex: string): TailwindSwatch | null {
  return TAILWIND_BY_HEX.get(hex.trim().toLowerCase()) ?? null;
}

/** Converts `#rrggbb` to an `H S% L%` triplet string for `:root` CSS variables. */
export function hexToHslTriplet(hex: string): string {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }
  return `${Math.round(h * 360)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
}
