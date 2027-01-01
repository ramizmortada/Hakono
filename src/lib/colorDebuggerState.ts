import { formatOklch, hexToHslTriplet, tailwindHex } from "@/lib/oklch";

export const COLOR_DEBUGGER_STORAGE_KEY = "watchflow_color_debugger_v2";

export interface TokenSpec {
  id: string;
  label: string;
  varName: string;
  alsoSet?: string[];
  defaultHex: string;
  usage: string;
}

export const THEME_TOKENS: TokenSpec[] = [
  {
    id: "primary",
    label: "Primary / Ring",
    varName: "--primary",
    alsoSet: ["--ring"],
    defaultHex: tailwindHex("emerald-400"),
    usage: "Primary buttons, focus rings, active sliders",
  },
  {
    id: "background",
    label: "Background",
    varName: "--background",
    defaultHex: "#141415",
    usage: "Main app canvas",
  },
  {
    id: "sidebar",
    label: "Sidebar / Titlebar",
    varName: "--sidebar",
    defaultHex: "#0f0f10",
    usage: "Sidebar and top titlebar chrome",
  },
  {
    id: "card",
    label: "Card / Popover",
    varName: "--card",
    alsoSet: ["--popover"],
    defaultHex: "#19191b",
    usage: "Cards, dialogs, dropdown menus",
  },
  {
    id: "secondary",
    label: "Secondary / Accent",
    varName: "--secondary",
    alsoSet: ["--accent"],
    defaultHex: "#232325",
    usage: "Secondary buttons, hover fills, pills",
  },
  {
    id: "foreground",
    label: "Foreground",
    varName: "--foreground",
    alsoSet: ["--card-foreground", "--secondary-foreground", "--accent-foreground"],
    defaultHex: "#ededed",
    usage: "Primary text and headings",
  },
  {
    id: "mutedForeground",
    label: "Muted Foreground",
    varName: "--muted-foreground",
    defaultHex: "#85858b",
    usage: "Secondary labels, metadata, captions",
  },
  {
    id: "destructive",
    label: "Destructive",
    varName: "--destructive",
    defaultHex: tailwindHex("red-600"),
    usage: "Delete actions, error states",
  },
];

export const DEFAULT_MEDIA_TYPE_COLORS = {
  movie: tailwindHex("red-400"),
  tv: tailwindHex("sky-400"),
  book: tailwindHex("amber-400"),
  game: tailwindHex("pink-400"),
  program: tailwindHex("zinc-300"),
};

export const DEFAULT_STATUS_COLORS = {
  in_progress: tailwindHex("sky-400"),
  completed: tailwindHex("emerald-300"),
  revisit: tailwindHex("teal-400"),
  on_hold: tailwindHex("violet-400"),
  dropped: tailwindHex("red-400"),
  planned: tailwindHex("amber-400"),
  untracked: "#85858b",
};

export const DEFAULT_TIER_COLORS = {
  favorite: tailwindHex("amber-400"),
  loved: tailwindHex("rose-400"),
  liked: tailwindHex("sky-400"),
  mixed: tailwindHex("slate-400"),
  disliked: tailwindHex("orange-500"),
};

export const DEFAULT_STORAGE_COLORS = {
  onDisk: tailwindHex("emerald-400"),
  downloading: tailwindHex("sky-400"),
  available: tailwindHex("teal-400"),
  upcoming: tailwindHex("amber-400"),
};

export const DEFAULT_TOAST_COLORS = {
  success: tailwindHex("emerald-300"),
  info: tailwindHex("sky-300"),
  error: tailwindHex("red-400"),
};

export interface ColorDebuggerState {
  tokens: Record<string, string>;
  mediaColors: typeof DEFAULT_MEDIA_TYPE_COLORS;
  statusColors: typeof DEFAULT_STATUS_COLORS;
  tierColors: typeof DEFAULT_TIER_COLORS;
  storageColors: typeof DEFAULT_STORAGE_COLORS;
  toastColors: typeof DEFAULT_TOAST_COLORS;
}

export function createDefaultColorDebuggerState(): ColorDebuggerState {
  return {
    tokens: Object.fromEntries(THEME_TOKENS.map((t) => [t.id, t.defaultHex])),
    mediaColors: { ...DEFAULT_MEDIA_TYPE_COLORS },
    statusColors: { ...DEFAULT_STATUS_COLORS },
    tierColors: { ...DEFAULT_TIER_COLORS },
    storageColors: { ...DEFAULT_STORAGE_COLORS },
    toastColors: { ...DEFAULT_TOAST_COLORS },
  };
}

export function loadColorDebuggerState(): ColorDebuggerState {
  const defaults = createDefaultColorDebuggerState();
  try {
    const raw = localStorage.getItem(COLOR_DEBUGGER_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<ColorDebuggerState>;
    return {
      tokens: { ...defaults.tokens, ...(parsed.tokens ?? {}) },
      mediaColors: { ...defaults.mediaColors, ...(parsed.mediaColors ?? {}) },
      statusColors: { ...defaults.statusColors, ...(parsed.statusColors ?? {}) },
      tierColors: { ...defaults.tierColors, ...(parsed.tierColors ?? {}) },
      storageColors: { ...defaults.storageColors, ...(parsed.storageColors ?? {}) },
      toastColors: { ...defaults.toastColors, ...(parsed.toastColors ?? {}) },
    };
  } catch {
    return defaults;
  }
}

export function saveColorDebuggerState(state: ColorDebuggerState): void {
  try {
    localStorage.setItem(COLOR_DEBUGGER_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage errors
  }
}

export function clearColorDebuggerState(): void {
  try {
    localStorage.removeItem(COLOR_DEBUGGER_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function applyThemeTokensToRoot(tokens: Record<string, string>): void {
  const root = document.documentElement;
  for (const spec of THEME_TOKENS) {
    const hex = tokens[spec.id] ?? spec.defaultHex;
    if (hex.toLowerCase() === spec.defaultHex.toLowerCase()) {
      root.style.removeProperty(spec.varName);
      for (const extra of spec.alsoSet ?? []) {
        root.style.removeProperty(extra);
      }
    } else {
      const hsl = hexToHslTriplet(hex);
      root.style.setProperty(spec.varName, hsl);
      for (const extra of spec.alsoSet ?? []) {
        root.style.setProperty(extra, hsl);
      }
    }
  }
}

export function applySemanticVarsToRoot(state: ColorDebuggerState): void {
  const root = document.documentElement;
  const setGroup = (
    mapping: Record<string, string>,
    current: Record<string, string>,
    defaults: Record<string, string>,
  ) => {
    for (const [key, cssVar] of Object.entries(mapping)) {
      const hex = current[key] ?? defaults[key];
      if (!hex || hex.toLowerCase() === defaults[key]?.toLowerCase()) {
        root.style.removeProperty(cssVar);
      } else {
        root.style.setProperty(cssVar, formatOklch(hex));
      }
    }
  };

  setGroup(
    {
      movie: "--color-media-movie",
      tv: "--color-media-tv",
      book: "--color-media-book",
      game: "--color-media-game",
      program: "--color-media-program",
    },
    state.mediaColors,
    DEFAULT_MEDIA_TYPE_COLORS,
  );
  setGroup(
    {
      in_progress: "--color-status-in-progress",
      completed: "--color-status-completed",
      revisit: "--color-status-revisit",
      on_hold: "--color-status-on-hold",
      dropped: "--color-status-dropped",
      planned: "--color-status-planned",
      untracked: "--color-status-untracked",
    },
    state.statusColors,
    DEFAULT_STATUS_COLORS,
  );
  setGroup(
    {
      favorite: "--color-tier-favorite",
      loved: "--color-tier-loved",
      liked: "--color-tier-liked",
      mixed: "--color-tier-mixed",
      disliked: "--color-tier-disliked",
    },
    state.tierColors,
    DEFAULT_TIER_COLORS,
  );
  setGroup(
    {
      onDisk: "--color-storage-on-disk",
      downloading: "--color-storage-downloading",
      available: "--color-storage-available",
      upcoming: "--color-storage-upcoming",
    },
    state.storageColors,
    DEFAULT_STORAGE_COLORS,
  );
  setGroup(
    {
      success: "--color-toast-success",
      info: "--color-toast-info",
      error: "--color-toast-error",
    },
    state.toastColors,
    DEFAULT_TOAST_COLORS,
  );
}

export function applySavedThemeTokens(): void {
  if (!import.meta.env.DEV) return;
  const state = loadColorDebuggerState();
  applyThemeTokensToRoot(state.tokens);
  applySemanticVarsToRoot(state);
}
