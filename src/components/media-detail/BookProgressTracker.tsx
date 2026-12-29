import { useEffect, useState } from "react";
import { BookOpen, Check, Layers } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import type { MediaItem } from "@/types";

interface BookProgressTrackerProps {
  item: MediaItem;
  onUpdated: (updated: MediaItem) => void;
  onOpenEditions?: () => void;
}

export function BookProgressTracker({
  item,
  onUpdated,
  onOpenEditions,
}: BookProgressTrackerProps) {
  const rawTotal = item.page_count && item.page_count > 0 ? item.page_count : null;
  const isPercentageMode = rawTotal === null;
  const totalPages = rawTotal ?? 100;

  const [pageInput, setPageInput] = useState<string>(
    String(item.current_page ?? 0),
  );
  const [offsetInput, setOffsetInput] = useState<string>(
    String(item.pdf_page_offset ?? 0),
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setPageInput(String(item.current_page ?? 0));
    setOffsetInput(String(item.pdf_page_offset ?? 0));
  }, [item.id, item.current_page, item.pdf_page_offset]);

  const currentPage = item.current_page ?? 0;
  const pct =
    totalPages > 0 ? Math.min(100, Math.round((currentPage / totalPages) * 100)) : 0;

  const saveProgress = async (nextPage: number, nextOffset?: number) => {
    const clamped = Math.max(0, Math.min(totalPages, Math.round(nextPage)));
    setSaving(true);
    try {
      const updated = await api.updateBookReadingProgress({
        media_id: item.id,
        current_page: clamped,
        page_count: rawTotal ?? 100,
        pdf_page_offset: nextOffset,
      });
      setPageInput(String(updated.current_page ?? clamped));
      onUpdated(updated);
    } finally {
      setSaving(false);
    }
  };

  const quickSteps = isPercentageMode ? [-10, 5, 10, 25] : [-10, 10, 25, 50];

  return (
    <div className="rounded-xl border border-white/[0.08] bg-[hsl(var(--card))]/70 p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BookOpen className="h-4 w-4 text-emerald-400" />
          <span className="text-sm font-semibold text-[hsl(var(--foreground))]">
            Reading Progress
          </span>
          {item.book_format && (
            <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[11px] text-[hsl(var(--muted-foreground))]">
              {item.book_format}
            </span>
          )}
        </div>
        {onOpenEditions && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onOpenEditions}
            className="h-7 gap-1.5 text-xs"
          >
            <Layers className="h-3.5 w-3.5" />
            Switch Edition
          </Button>
        )}
      </div>

      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between text-xs">
          <span className="font-mono text-[hsl(var(--foreground))] tabular-nums">
            {isPercentageMode
              ? `${pct}% complete`
              : `${currentPage} / ${totalPages} pages`}
          </span>
          <span className="font-mono text-emerald-400 tabular-nums">{pct}%</span>
        </div>
        <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
          <div
            className="h-full rounded-full bg-emerald-500 transition-all duration-300"
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1.5">
          <Input
            type="number"
            min={0}
            max={totalPages}
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                const parsed = parseInt(pageInput, 10);
                if (Number.isFinite(parsed)) void saveProgress(parsed);
              }
            }}
            className="h-8 w-20 font-mono text-xs"
          />
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={saving}
            onClick={() => {
              const parsed = parseInt(pageInput, 10);
              if (Number.isFinite(parsed)) void saveProgress(parsed);
            }}
            className="h-8 text-xs"
          >
            Update
          </Button>
        </div>

        <div className="flex items-center gap-1">
          {quickSteps.map((step) => (
            <Button
              key={step}
              type="button"
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={() => void saveProgress(currentPage + step)}
              className="h-8 px-2 font-mono text-xs"
            >
              {step > 0 ? `+${step}` : step}
              {isPercentageMode ? "%" : ""}
            </Button>
          ))}
        </div>

        <Button
          type="button"
          size="sm"
          disabled={saving || currentPage >= totalPages}
          onClick={() => void saveProgress(totalPages)}
          className="ml-auto h-8 gap-1.5 bg-emerald-600 text-xs text-white hover:bg-emerald-500"
        >
          <Check className="h-3.5 w-3.5" />
          Mark Read
        </Button>
      </div>

      <div className="flex items-center justify-between border-t border-white/[0.06] pt-2.5 text-xs text-[hsl(var(--muted-foreground))]">
        <span>PDF front-matter offset (pages):</span>
        <div className="flex items-center gap-1.5">
          <Input
            type="number"
            min={0}
            max={200}
            value={offsetInput}
            onChange={(e) => setOffsetInput(e.target.value)}
            className="h-7 w-16 font-mono text-xs"
          />
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={saving}
            onClick={() => {
              const off = Math.max(0, parseInt(offsetInput, 10) || 0);
              void saveProgress(currentPage, off);
            }}
            className="h-7 text-xs"
          >
            Save
          </Button>
        </div>
      </div>
    </div>
  );
}
