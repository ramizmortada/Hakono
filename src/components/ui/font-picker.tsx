import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { api } from "@/lib/api";
import { rankTextOptions } from "@/lib/fuzzy";
import { cn } from "@/lib/utils";
import { Popover } from "@/components/ui/popover";

/**
 * Shared searchable font picker (Default + installed system fonts), used by
 * the subtitle style controls and the book reader. The font list comes from
 * the Tauri `list_system_fonts` command and is cached for the session.
 */

let cachedFonts: string[] | null = null;
let fontsPromise: Promise<string[]> | null = null;

export function useSystemFonts() {
  const [fonts, setFonts] = useState<string[]>(cachedFonts ?? []);
  const [loading, setLoading] = useState(cachedFonts === null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (cachedFonts) {
      setFonts(cachedFonts);
      setLoading(false);
      return;
    }
    if (!fontsPromise) {
      fontsPromise = api
        .listSystemFonts()
        .then((list) => {
          cachedFonts = list;
          return list;
        })
        .catch((err) => {
          fontsPromise = null;
          throw err;
        });
    }
    let alive = true;
    fontsPromise
      .then((list) => {
        if (!alive) return;
        setFonts(list);
        setLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        setLoading(false);
        setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, []);
  return { fonts, loading, failed };
}

/** Quote a font family name safely for use in a CSS font-family value. */
export function cssFontFamily(name: string, fallback = "sans-serif"): string | undefined {
  const clean = name.replace(/["\\]/g, "").trim();
  if (!clean) return undefined;
  return `"${clean}", ${fallback}`;
}

export interface FontPickerProps {
  value: string;
  onChange: (font: string) => void;
  /** Accessible label for the trigger, popover and listbox. */
  ariaLabel?: string;
  /** Label shown when value is "" (the default font). */
  defaultLabel?: string;
  searchPlaceholder?: string;
  /** Fallback stack for previewing font names in the trigger/list. */
  fallback?: string;
  /** Theme for the portalled popover (portals escape the reader theme scope). */
  theme?: "dark" | "light";
  triggerClassName?: string;
  popoverClassName?: string;
}

export function FontPicker({
  value,
  onChange,
  ariaLabel = "Font",
  defaultLabel = "Default (sans-serif)",
  searchPlaceholder = "Search fonts…",
  fallback = "sans-serif",
  theme,
  triggerClassName,
  popoverClassName,
}: FontPickerProps) {
  const { fonts, loading: fontsLoading, failed: fontsFailed } = useSystemFonts();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const trimmedQuery = query.trim();
  const filtered = useMemo(() => {
    if (!trimmedQuery) return fonts;
    return rankTextOptions(fonts, trimmedQuery, (name) => name);
  }, [fonts, trimmedQuery]);
  const exactMatch = filtered.some((name) => name.toLowerCase() === trimmedQuery.toLowerCase());
  const canUseCustom = trimmedQuery.length > 0 && !exactMatch;

  const choose = (name: string) => {
    onChange(name);
    setOpen(false);
  };

  return (
    <div className="min-w-0">
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "inline-flex h-8 w-full cursor-pointer items-center gap-2 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 text-xs text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--accent))] focus-visible:outline-none",
          triggerClassName,
        )}
      >
        <span
          className="min-w-0 flex-1 truncate text-left"
          style={value ? { fontFamily: cssFontFamily(value, fallback) } : undefined}
        >
          {value || defaultLabel}
        </span>
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))] transition-transform",
            open && "rotate-180",
          )}
          strokeWidth={1.75}
        />
      </button>

      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
        width="anchor"
        ariaLabel={ariaLabel}
        theme={theme}
        className={cn("p-2", popoverClassName)}
      >
        <div className="space-y-1.5">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[hsl(var(--muted-foreground))]"
              strokeWidth={1.75}
            />
            <input
              type="text"
              value={query}
              autoFocus
              spellCheck={false}
              placeholder={searchPlaceholder}
              aria-label={`Search ${ariaLabel.toLowerCase()}`}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && canUseCustom) {
                  e.preventDefault();
                  choose(trimmedQuery);
                }
              }}
              className="h-8 w-full rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] pl-7 pr-2 text-xs text-[hsl(var(--foreground))] outline-none placeholder:text-[hsl(var(--muted-foreground))] focus:border-[hsl(var(--foreground)/0.2)]"
            />
          </div>

          <div
            role="listbox"
            aria-label="Fonts"
            className="max-h-52 overflow-y-auto overscroll-contain rounded-md border border-[hsl(var(--border))]"
          >
            {!trimmedQuery && (
              <button
                type="button"
                role="option"
                aria-selected={value === ""}
                onClick={() => choose("")}
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-[hsl(var(--foreground)/0.08)]",
                  value === ""
                    ? "bg-[hsl(var(--foreground)/0.08)] text-[hsl(var(--primary))]"
                    : "text-[hsl(var(--foreground))]",
                )}
              >
                <span className="truncate">{defaultLabel}</span>
                {value === "" && <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />}
              </button>
            )}

            {canUseCustom && (
              <button
                type="button"
                role="option"
                aria-selected={false}
                onClick={() => choose(trimmedQuery)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 border-b border-[hsl(var(--border))] px-2.5 py-1.5 text-left text-xs text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--foreground)/0.08)]"
              >
                <span className="truncate">
                  Use “<span className="font-medium">{trimmedQuery}</span>”
                </span>
              </button>
            )}

            {filtered.map((name) => {
              const selected = value.toLowerCase() === name.toLowerCase();
              return (
                <button
                  key={name}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => choose(name)}
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-[hsl(var(--foreground)/0.08)]",
                    selected
                      ? "bg-[hsl(var(--foreground)/0.08)] text-[hsl(var(--primary))]"
                      : "text-[hsl(var(--foreground))]",
                  )}
                >
                  <span className="truncate" style={{ fontFamily: cssFontFamily(name, fallback) }}>
                    {name}
                  </span>
                  {selected && <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />}
                </button>
              );
            })}

            {filtered.length === 0 && !canUseCustom && (
              <p className="px-2.5 py-2 text-[11px] text-[hsl(var(--muted-foreground))]">
                {fontsLoading
                  ? "Loading fonts…"
                  : fontsFailed
                    ? "Could not read installed fonts. Type a font name and press Enter."
                    : fonts.length === 0
                      ? "No installed fonts found. Type a font name and press Enter."
                      : "No matching fonts."}
              </p>
            )}
          </div>
          <p className="px-0.5 text-[10px] text-[hsl(var(--muted-foreground))]">
            {fontsLoading ? "Loading installed fonts…" : `${fonts.length} installed fonts`}
          </p>
        </div>
      </Popover>
    </div>
  );
}
