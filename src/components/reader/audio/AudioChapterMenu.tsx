import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ListMusic } from "lucide-react";
import { formatAudioTime } from "@/lib/reader/audio/format";
import type { TimelineChapter } from "@/lib/reader/audio/types";
import { cn } from "@/lib/utils";
import { useDismiss } from "./useDismiss";

export interface AudioChapterMenuProps {
  /** Chapters in the same time space as source.seek() (global when complete). */
  chapters: TimelineChapter[];
  activeIndex: number;
  /** Part names by timeline part index; group headers show when partCount > 1. */
  partNames: Record<number, string>;
  partCount: number;
  onSelect: (chapter: TimelineChapter) => void;
}

interface ChapterGroup {
  partIndex: number;
  start: number;
  end: number;
}

/**
 * Dock-row chapter jump list. Chapters come from the shared ReaderAudioSource
 * contract, so the same menu works for TTS chapters in Phase 2.
 */
export function AudioChapterMenu({
  chapters,
  activeIndex,
  partNames,
  partCount,
  onSelect,
}: AudioChapterMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const dismiss = useCallback(() => setOpen(false), []);
  useDismiss(open, rootRef, dismiss);

  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>('[data-chapter-active="true"]');
    el?.scrollIntoView({ block: "nearest" });
  }, [open]);

  if (chapters.length === 0) return null;

  const active =
    activeIndex >= 0 && activeIndex < chapters.length ? chapters[activeIndex] : null;
  const groups: ChapterGroup[] = [];
  chapters.forEach((chapter, index) => {
    const last = groups[groups.length - 1];
    if (last && last.partIndex === chapter.partIndex) {
      last.end = index + 1;
    } else {
      groups.push({ partIndex: chapter.partIndex, start: index, end: index + 1 });
    }
  });
  const showGroups = partCount > 1;

  return (
    <div ref={rootRef} className="relative min-w-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={active ? `Chapter: ${active.title}` : "Chapters"}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="inline-flex h-7 max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-xs text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--foreground)/0.08)] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
      >
        <ListMusic className="hidden h-3.5 w-3.5 shrink-0 sm:block" strokeWidth={1.75} />
        <span className="min-w-0 truncate">{active?.title ?? "Chapters"}</span>
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 shrink-0 transition-transform",
            open && "rotate-180",
          )}
          strokeWidth={1.75}
        />
      </button>

      {open && (
        <div
          ref={listRef}
          role="listbox"
          aria-label="Chapters"
          className="absolute bottom-9 right-0 z-40 flex max-h-80 w-80 max-w-[85vw] flex-col overflow-y-auto rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-1 shadow-lg"
        >
          {groups.map((group) => (
            <div
              key={`${group.partIndex}-${group.start}`}
              role="group"
              aria-label={partNames[group.partIndex] ?? `Part ${group.partIndex + 1}`}
              className="flex flex-col"
            >
              {showGroups && (
                <p className="truncate px-2.5 pb-0.5 pt-2 text-[11px] font-medium text-[hsl(var(--muted-foreground))]">
                  {partNames[group.partIndex] ?? `Part ${group.partIndex + 1}`}
                </p>
              )}
              {chapters.slice(group.start, group.end).map((chapter, offset) => {
                const index = group.start + offset;
                const isActive = index === activeIndex;
                return (
                  <button
                    key={`${chapter.partIndex}-${chapter.startSecs}-${index}`}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    data-chapter-active={isActive ? "true" : undefined}
                    onClick={() => {
                      setOpen(false);
                      onSelect(chapter);
                    }}
                    className={cn(
                      "flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]",
                      isActive
                        ? "bg-[hsl(var(--foreground)/0.1)] text-[hsl(var(--foreground))]"
                        : "text-[hsl(var(--foreground)/0.72)] hover:bg-[hsl(var(--foreground)/0.06)] hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{chapter.title}</span>
                    <span className="shrink-0 font-mono text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
                      {formatAudioTime(chapter.startSecs)}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
