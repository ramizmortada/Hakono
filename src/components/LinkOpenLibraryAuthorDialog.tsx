import { useEffect, useState } from "react";
import { BookOpen, Check, Loader2, Search, Unlink } from "lucide-react";
import { api } from "@/lib/api";
import { searchAuthors } from "@/lib/books/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

interface AuthorSearchResult {
  id: string;
  name: string;
  topWork?: string;
  workCount?: number;
}

interface LinkOpenLibraryAuthorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  personId: number;
  initialQuery: string;
  currentAuthorId?: string | null;
  onLinked: (authorId: string) => void | Promise<void>;
  onUnlink?: () => void | Promise<void>;
}

export function LinkOpenLibraryAuthorDialog({
  open,
  onOpenChange,
  personId,
  initialQuery,
  currentAuthorId,
  onLinked,
  onUnlink,
}: LinkOpenLibraryAuthorDialogProps) {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<AuthorSearchResult[]>([]);
  const [searched, setSearched] = useState(false);
  const [loading, setLoading] = useState(false);
  const [linkingId, setLinkingId] = useState<string | null>(null);
  const [unlinking, setUnlinking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function runSearch(raw: string, isCancelled: () => boolean = () => false) {
    const q = raw.trim();
    if (!q) return;
    setLoading(true);
    setError(null);
    try {
      const items = await searchAuthors(q, 20);
      if (isCancelled()) return;
      setResults(items);
      setSearched(true);
    } catch (err) {
      if (isCancelled()) return;
      setError(String(err));
      setSearched(true);
    } finally {
      if (!isCancelled()) setLoading(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    setQuery(initialQuery);
    setResults([]);
    setSearched(false);
    setError(null);
    setLinkingId(null);
    setLoading(false);
    let cancelled = false;
    void runSearch(initialQuery, () => cancelled);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialQuery]);

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    await runSearch(query);
  }

  async function handleSelect(author: AuthorSearchResult) {
    setLinkingId(author.id);
    setError(null);
    try {
      await api.linkPersonOpenLibrary(personId, author.id);
      await onLinked(author.id);
      onOpenChange(false);
    } catch (err) {
      setError(String(err));
    } finally {
      setLinkingId(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onClose={() => onOpenChange(false)} className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Link to Open Library author</DialogTitle>
          <DialogDescription>
            Pick the Open Library author record for this person. Your local
            books, diary entries, and lists stay untouched.
          </DialogDescription>
        </DialogHeader>

        {currentAuthorId && (
          <div className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
            <span className="flex items-center gap-2">
              <Check className="h-3.5 w-3.5 shrink-0" />
              <span>
                Currently linked to{" "}
                <span className="font-mono">{currentAuthorId}</span>
              </span>
            </span>
            {onUnlink && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs text-emerald-200 hover:text-white"
                disabled={unlinking || linkingId !== null}
                onClick={async () => {
                  setUnlinking(true);
                  setError(null);
                  try {
                    await onUnlink();
                    onOpenChange(false);
                  } catch (err) {
                    setError(String(err));
                  } finally {
                    setUnlinking(false);
                  }
                }}
              >
                {unlinking ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Unlink className="h-3 w-3" />
                )}
                Unlink
              </Button>
            )}
          </div>
        )}

        <form onSubmit={handleSearch} className="flex flex-wrap gap-2">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search Open Library authors (e.g. Osho, Emil Cioran)..."
            className="flex-1 min-w-44"
          />
          <Button type="submit" variant="secondary" disabled={loading}>
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Search className="h-4 w-4" />
            )}
            Search
          </Button>
        </form>

        {error && (
          <p className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
            {error}
          </p>
        )}

        <div className="mt-4 max-h-80 space-y-2 overflow-y-auto pr-1">
          {!loading && searched && results.length === 0 && !error && (
            <p className="rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-4 text-center text-xs text-[hsl(var(--muted-foreground))]">
              No Open Library authors found for this search.
            </p>
          )}
          {results.map((author) => {
            const isCurrent = Boolean(
              currentAuthorId && author.id === currentAuthorId,
            );
            return (
              <div
                key={author.id}
                className={`flex items-center justify-between gap-3 rounded-lg border p-2.5 ${
                  isCurrent
                    ? "border-emerald-500/50 bg-emerald-500/10"
                    : "border-[hsl(var(--border))] bg-[hsl(var(--background))]"
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-emerald-500/20 bg-emerald-500/10 text-emerald-400">
                    <BookOpen className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium">
                        {author.name}
                      </span>
                      <span className="font-mono text-[11px] font-normal text-[hsl(var(--muted-foreground))]">
                        {author.id}
                      </span>
                      {isCurrent && (
                        <Badge variant="secondary" className="text-[10px]">
                          Current
                        </Badge>
                      )}
                    </div>
                    <p className="truncate text-xs text-[hsl(var(--muted-foreground))]">
                      {author.workCount ?? 0} work{(author.workCount ?? 0) === 1 ? "" : "s"}
                      {author.topWork ? ` · Top: ${author.topWork}` : ""}
                    </p>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={linkingId !== null || isCurrent}
                  onClick={() => handleSelect(author)}
                >
                  {linkingId === author.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : isCurrent ? (
                    "Linked"
                  ) : (
                    "Link"
                  )}
                </Button>
              </div>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
