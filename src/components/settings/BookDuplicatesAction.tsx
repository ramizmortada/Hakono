import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { BookOpen, Loader2 } from "lucide-react";
import { api } from "@/lib/api";
import { invalidateLibraryQueries } from "@/lib/letterboxdImportRunner";
import { Button } from "@/components/ui/button";

export function BookDuplicatesAction({
  onNotify,
}: {
  onNotify?: (msg: string) => void;
} = {}) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleMerge = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.mergeDuplicateBooks();
      await invalidateLibraryQueries(queryClient);
      onNotify?.(
        result.merged > 0
          ? `Merged ${result.merged} duplicate book${result.merged === 1 ? "" : "s"}`
          : "No duplicate books found"
      );
      setConfirming(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-[hsl(var(--foreground))]">
            Book Library Cleanup
          </h3>
          <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">
            Combine duplicate book rows already in your library.
          </p>
        </div>
        {!confirming && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setError(null);
              setConfirming(true);
            }}
            disabled={busy}
            className="gap-2"
          >
            <BookOpen className="h-3.5 w-3.5" />
            Merge Duplicate Books
          </Button>
        )}
      </div>

      {confirming && (
        <div className="space-y-3 rounded-lg border border-[hsl(var(--border))]/70 bg-[hsl(var(--background))]/50 px-3 py-3">
          <p className="text-xs leading-relaxed text-[hsl(var(--foreground))]">
            Merge duplicate book rows in your library? Books that share an Open
            Library ID, an ISBN, or the same title and author are combined into
            one entry. Files, reading progress, bookmarks, diary entries, and
            lists move to the kept book. Books with different Open Library IDs
            are never merged.
          </p>
          {error && <p className="text-xs text-red-300">{error}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="default"
              size="sm"
              onClick={() => void handleMerge()}
              disabled={busy}
              className="gap-2"
            >
              {busy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <BookOpen className="h-3.5 w-3.5" />
              )}
              {busy ? "Merging..." : "Confirm Merge"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setConfirming(false);
                setError(null);
              }}
              disabled={busy}
              className="text-[hsl(var(--muted-foreground))]"
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
