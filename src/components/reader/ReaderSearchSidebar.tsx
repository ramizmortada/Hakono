import { useEffect, useRef, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Loader2, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";

export interface ReaderSearchHit {
  id: number;
  page: number;
  snippet: string;
}

interface ReaderSearchSidebarProps {
  query: string;
  onQueryChange: (query: string) => void;
  hits: ReaderSearchHit[];
  activeIndex: number;
  searching: boolean;
  progress: { page: number; total: number } | null;
  limitReached: boolean;
  focusSignal: number;
  onSelect: (hit: ReaderSearchHit, index: number) => void;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
}

function highlightSnippet(snippet: string, query: string): ReactNode {
  const q = query.trim();
  if (!q) return snippet;
  const lower = snippet.toLowerCase();
  const ql = q.toLowerCase();
  const out: ReactNode[] = [];
  let from = 0;
  let key = 0;
  let idx = lower.indexOf(ql);
  while (idx !== -1) {
    if (idx > from) out.push(snippet.slice(from, idx));
    out.push(
      <mark
        key={key++}
        className="rounded-sm bg-[hsl(var(--primary)/0.28)] px-0 text-[hsl(var(--foreground))]"
      >
        {snippet.slice(idx, idx + ql.length)}
      </mark>,
    );
    from = idx + ql.length;
    idx = lower.indexOf(ql, from);
  }
  if (out.length === 0) return snippet;
  if (from < snippet.length) out.push(snippet.slice(from));
  return out;
}

const iconButton =
  "inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--foreground)/0.08)] hover:text-[hsl(var(--foreground))] disabled:cursor-not-allowed disabled:opacity-35";

/** Right-docked in-book search sidebar over embedded + OCR text. The left side is reserved for chapters. */
export function ReaderSearchSidebar({
  query,
  onQueryChange,
  hits,
  activeIndex,
  searching,
  progress,
  limitReached,
  focusSignal,
  onSelect,
  onNext,
  onPrev,
  onClose,
}: ReaderSearchSidebarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [focusSignal]);

  useEffect(() => {
    if (activeIndex < 0) return;
    const el = listRef.current?.querySelector<HTMLElement>(
      `[data-search-hit="${activeIndex}"]`,
    );
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const hasQuery = query.trim().length > 0;

  return (
    <aside
      aria-label="Search in book"
      className="flex w-72 shrink-0 flex-col border-l border-[hsl(var(--border))] bg-[hsl(var(--background))] text-[hsl(var(--foreground))]"
    >
      <div className="flex items-center gap-2 border-b border-[hsl(var(--border))] px-3 py-2.5">
        <Search className="h-4 w-4 shrink-0 text-[hsl(var(--muted-foreground))]" strokeWidth={1.75} />
        <Input
          ref={inputRef}
          type="text"
          value={query}
          spellCheck={false}
          placeholder="Search in book…"
          aria-label="Search in book"
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (e.shiftKey) onPrev();
              else onNext();
            }
          }}
          className="h-7 flex-1 border-0 bg-transparent px-0 text-sm focus-visible:bg-transparent"
        />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close search"
          className={iconButton}
        >
          <X className="h-4 w-4" strokeWidth={1.75} />
        </button>
      </div>

      <div className="flex items-center justify-between gap-2 border-b border-[hsl(var(--border))] px-2 py-1.5">
        <span className="flex min-w-0 items-center gap-1.5 truncate pl-1 font-mono text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
          {searching ? (
            <>
              <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
              <span className="truncate">
                {progress
                  ? `Searching ${progress.page}/${progress.total}…`
                  : "Searching…"}
              </span>
            </>
          ) : hasQuery ? (
            hits.length === 0
              ? "0 matches"
              : activeIndex >= 0
                ? `${activeIndex + 1} of ${hits.length}`
                : `${hits.length} match${hits.length === 1 ? "" : "es"}`
          ) : (
            "Find in book"
          )}
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={onPrev}
            disabled={hits.length === 0}
            aria-label="Previous match"
            className={iconButton}
          >
            <ChevronUp className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={onNext}
            disabled={hits.length === 0}
            aria-label="Next match"
            className={iconButton}
          >
            <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      <div
        ref={listRef}
        className="min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain p-1.5"
      >
        {hasQuery && hits.length > 0 ? (
          <>
            {hits.map((hit, index) => {
              const active = index === activeIndex;
              return (
                <button
                  key={hit.id}
                  type="button"
                  data-search-hit={index}
                  aria-current={active ? "true" : undefined}
                  onClick={() => onSelect(hit, index)}
                  className={`flex w-full cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                    active
                      ? "bg-[hsl(var(--primary)/0.14)]"
                      : "hover:bg-[hsl(var(--foreground)/0.06)]"
                  }`}
                >
                  <span
                    className={`mt-0.5 shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${
                      active
                        ? "border-[hsl(var(--primary)/0.45)] text-[hsl(var(--foreground))]"
                        : "border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))]"
                    }`}
                  >
                    p.{hit.page}
                  </span>
                  <span className="min-w-0 flex-1 text-xs leading-relaxed text-[hsl(var(--foreground))]">
                    {highlightSnippet(hit.snippet, query)}
                  </span>
                </button>
              );
            })}
            {limitReached && (
              <p className="px-2 py-1.5 text-[11px] text-[hsl(var(--muted-foreground))]">
                Showing the first {hits.length} matches. Refine your search to narrow it down.
              </p>
            )}
          </>
        ) : hasQuery && !searching ? (
          <p className="px-2 py-3 text-xs text-[hsl(var(--muted-foreground))]">
            No matches found in embedded or OCR text.
          </p>
        ) : !hasQuery ? (
          <p className="px-2 py-3 text-[11px] leading-relaxed text-[hsl(var(--muted-foreground))]">
            Searches embedded and OCR text. Use Enter / Shift+Enter or the arrows to move between matches.
          </p>
        ) : null}
      </div>
    </aside>
  );
}
