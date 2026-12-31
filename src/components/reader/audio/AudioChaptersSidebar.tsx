import { useEffect, useRef } from "react";
import { ListMusic, X } from "lucide-react";
import { formatAudioTime } from "@/lib/reader/audio/format";
import type { TimelineChapter } from "@/lib/reader/audio/types";
import { cn } from "@/lib/utils";

export interface AudioChaptersSidebarProps {
  /** Chapters in the engine's current time space, ordered by start. */
  chapters: TimelineChapter[];
  activeIndex: number;
  /** Part names by timeline part index (for grouping multipart books). */
  partNames: Record<number, string>;
  /** Number of audio parts; with one part no group headers are shown. */
  partCount: number;
  onSelect: (chapter: TimelineChapter) => void;
  onClose: () => void;
}

const iconButton =
  "inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--foreground)/0.08)] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]";

/**
 * Left chapters sidebar used in Listen mode (no text document open). Lists
 * audio chapters grouped by part; document mode keeps the PDF/bookmark sidebar.
 */
export function AudioChaptersSidebar({
  chapters,
  activeIndex,
  partNames,
  partCount,
  onSelect,
  onClose,
}: AudioChaptersSidebarProps) {
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (activeIndex < 0) return;
    const el = listRef.current?.querySelector<HTMLElement>('[data-chapter-active="true"]');
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const groups: Array<{ partIndex: number; start: number; end: number }> = [];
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
    <aside
      aria-label="Chapters"
      className="flex w-72 shrink-0 flex-col border-r border-[hsl(var(--border))] bg-[hsl(var(--background))] text-[hsl(var(--foreground))]"
    >
      <div className="flex items-center gap-2 border-b border-[hsl(var(--border))] px-3 py-2.5">
        <ListMusic
          className="h-4 w-4 shrink-0 text-[hsl(var(--muted-foreground))]"
          strokeWidth={1.75}
        />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">Chapters</span>
        <button type="button" onClick={onClose} aria-label="Close chapters" className={iconButton}>
          <X className="h-4 w-4" strokeWidth={1.75} />
        </button>
      </div>

      <div className="flex items-center justify-between gap-2 border-b border-[hsl(var(--border))] px-3 py-1.5">
        <span className="truncate font-mono text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
          {chapters.length === 0
            ? "No chapters yet"
            : `${chapters.length} chapter${chapters.length === 1 ? "" : "s"}`}
        </span>
      </div>

      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto py-1.5">
        {chapters.length === 0 ? (
          <p className="px-3 py-4 text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
            This audiobook has no chapter markers.
          </p>
        ) : (
          <div className="flex flex-col">
            {groups.map((group) => (
              <div key={`${group.partIndex}-${group.start}`} className="flex flex-col">
                {showGroups && (
                  <p className="truncate px-3 pb-1 pt-2.5 text-[11px] font-medium text-[hsl(var(--muted-foreground))]">
                    {partNames[group.partIndex] ?? `Part ${group.partIndex + 1}`}
                  </p>
                )}
                {chapters.slice(group.start, group.end).map((chapter, offset) => {
                  const index = group.start + offset;
                  const active = index === activeIndex;
                  return (
                    <button
                      key={`${chapter.partIndex}-${chapter.startSecs}-${index}`}
                      type="button"
                      onClick={() => onSelect(chapter)}
                      aria-current={active ? "location" : undefined}
                      data-chapter-active={active ? "true" : undefined}
                      className={cn(
                        "flex w-full min-w-0 cursor-pointer items-center gap-2 py-1.5 pl-3 pr-2 text-left text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[hsl(var(--ring))]",
                        active
                          ? "bg-[hsl(var(--foreground)/0.08)] text-[hsl(var(--foreground))]"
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
    </aside>
  );
}
