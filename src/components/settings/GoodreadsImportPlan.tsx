import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Search,
  Upload,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import {
  parseGoodreadsCSV,
  type ParsedGoodreadsBook,
  type ParsedGoodreadsFile,
} from "@/lib/goodreads";
import {
  GOODREADS_IMPORT_CONCURRENCY,
  bookItemToGoodreadsMatch,
  customMatchForBook,
  ensureListForShelf,
  matchGoodreadsBook,
  toSaveEntryInput,
  toTrackBookInput,
  type GoodreadsBookMatch,
} from "@/lib/goodreadsImport";
import { searchBooks, type BookItem } from "@/lib/books/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { BookDuplicateInfo } from "@/types";

type RowStatus = "pending" | "matching" | "matched" | "unmatched" | "custom";

interface GoodreadsRow {
  index: number;
  book: ParsedGoodreadsBook;
  status: RowStatus;
  match: GoodreadsBookMatch | null;
  /** Existing library row this book will update instead of adding. */
  existing?: BookDuplicateInfo | null;
  error?: string;
  committed?: boolean;
}

type Phase = "idle" | "ready" | "matching" | "matched" | "committing" | "done";

interface CommitSummary {
  /** New library rows created. */
  imported: number;
  /** Existing library rows updated in place. */
  updated: number;
  diaryEntries: number;
  listsUpdated: number;
  failed: number;
  errors: string[];
}

const TIER_LABEL: Record<number, string> = {
  0: "Custom",
  1: "ISBN match",
  2: "Title match",
  3: "Original title match",
  4: "Goodreads match",
};

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function statusLabel(book: ParsedGoodreadsBook): string {
  if (book.status === "completed") return "Read";
  if (book.status === "in_progress") return "Currently reading";
  if (book.status === "dropped") return "Did not finish";
  return "To read";
}

function parseErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function GoodreadsImportPlan({
  onNotify,
}: {
  onNotify?: (msg: string) => void;
} = {}) {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [fileName, setFileName] = useState("");
  const [parsed, setParsed] = useState<ParsedGoodreadsFile | null>(null);
  const [rows, setRows] = useState<GoodreadsRow[]>([]);
  const [phase, setPhase] = useState<Phase>("idle");
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{
    current: number;
    total: number;
    label: string;
  } | null>(null);
  const [paused, setPaused] = useState(false);
  const [result, setResult] = useState<CommitSummary | null>(null);

  const [createShelfLists, setCreateShelfLists] = useState(true);
  const [includeDiary, setIncludeDiary] = useState(true);

  const abortRef = useRef(false);
  const pausedRef = useRef(false);
  const runIdRef = useRef(0);

  // Manual search override dialog.
  const [overrideIndex, setOverrideIndex] = useState<number | null>(null);
  const [overrideQuery, setOverrideQuery] = useState("");
  const [overrideResults, setOverrideResults] = useState<BookItem[]>([]);
  const [overrideLoading, setOverrideLoading] = useState(false);
  const [overrideError, setOverrideError] = useState<string | null>(null);

  useEffect(
    () => () => {
      abortRef.current = true;
      pausedRef.current = false;
    },
    []
  );

  const matching = phase === "matching";
  const committing = phase === "committing";
  const busy = matching || committing;

  const patchRow = (index: number, patch: Partial<GoodreadsRow>) => {
    setRows((prev) =>
      prev.map((row) => (row.index === index ? { ...row, ...patch } : row))
    );
  };

  const lookupDuplicate = async (
    book: ParsedGoodreadsBook,
    match: GoodreadsBookMatch
  ): Promise<BookDuplicateInfo | null> => {
    try {
      return await api.findBookDuplicate(toTrackBookInput(book, match));
    } catch {
      return null;
    }
  };

  // Apply a duplicate-lookup result only while the row still holds the same
  // match, so an in-flight lookup can't overwrite a newer manual choice.
  const patchRowExisting = (
    index: number,
    match: GoodreadsBookMatch,
    existing: BookDuplicateInfo | null
  ) => {
    setRows((prev) =>
      prev.map((row) =>
        row.index === index && row.match === match ? { ...row, existing } : row
      )
    );
  };

  const stats = useMemo(() => {
    let matched = 0;
    let custom = 0;
    let unmatched = 0;
    let pending = 0;
    let matchingCount = 0;
    let committed = 0;
    let eligible = 0;
    let existingCount = 0;
    let updatedReady = 0;
    for (const row of rows) {
      if (row.status === "matched") matched++;
      else if (row.status === "custom") custom++;
      else if (row.status === "unmatched") unmatched++;
      else if (row.status === "matching") matchingCount++;
      else pending++;
      if (row.committed) committed++;
      if (row.existing && row.match && row.status !== "unmatched" && row.status !== "pending" && row.status !== "matching") {
        existingCount++;
      }
      if (
        row.match &&
        !row.committed &&
        row.status !== "unmatched" &&
        row.status !== "pending" &&
        row.status !== "matching"
      ) {
        eligible++;
        if (row.existing) updatedReady++;
      }
    }
    return {
      matched,
      custom,
      unmatched,
      pending,
      matchingCount,
      committed,
      eligible,
      existingCount,
      updatedReady,
    };
  }, [rows]);

  const resetAll = () => {
    abortRef.current = true;
    pausedRef.current = false;
    setPaused(false);
    setFileName("");
    setParsed(null);
    setRows([]);
    setPhase("idle");
    setError(null);
    setProgress(null);
    setResult(null);
    setOverrideIndex(null);
    setOverrideResults([]);
    setOverrideError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    event.target.value = "";
    setParsing(true);
    setError(null);
    setResult(null);
    try {
      const text = await file.text();
      const parsedFile = parseGoodreadsCSV(text);
      if (parsedFile.items.length === 0) {
        setError(
          "No books were found in this CSV. Choose the Goodreads export file (goodreads_library_export.csv)."
        );
        return;
      }
      abortRef.current = true;
      pausedRef.current = false;
      setPaused(false);
      setFileName(file.name);
      setParsed(parsedFile);
      setRows(
        parsedFile.items.map((book, index) => ({
          index,
          book,
          status: "pending",
          match: null,
        }))
      );
      setPhase("ready");
      setProgress(null);
    } catch (err) {
      setError(`Could not read the CSV: ${parseErrorMessage(err)}`);
    } finally {
      setParsing(false);
    }
  };

  const runMatching = async (indices: number[]) => {
    if (!parsed || indices.length === 0 || busy) return;
    const runId = ++runIdRef.current;
    abortRef.current = false;
    pausedRef.current = false;
    setPaused(false);
    setPhase("matching");
    setResult(null);
    setError(null);
    setProgress({ current: 0, total: indices.length, label: "Matching books" });
    const indexSet = new Set(indices);
    setRows((prev) =>
      prev.map((row) =>
        indexSet.has(row.index)
          ? { ...row, status: "pending", match: null, existing: null, error: undefined }
          : row
      )
    );

    const queue = [...indices];
    let completed = 0;
    const workerCount = Math.min(GOODREADS_IMPORT_CONCURRENCY, queue.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (true) {
        if (abortRef.current || runIdRef.current !== runId) break;
        while (pausedRef.current && !abortRef.current && runIdRef.current === runId) {
          await sleep(120);
        }
        if (abortRef.current || runIdRef.current !== runId) break;
        const index = queue.shift();
        if (index === undefined) break;
        const book = parsed.items[index];
        if (!book) continue;
        patchRow(index, { status: "matching" });
        try {
          const match = await matchGoodreadsBook(book);
          if (abortRef.current || runIdRef.current !== runId) break;
          if (match) {
            const existing = await lookupDuplicate(book, match);
            if (abortRef.current || runIdRef.current !== runId) break;
            patchRow(index, { status: "matched", match, existing, error: undefined });
          } else {
            patchRow(index, { status: "unmatched", match: null, existing: null });
          }
        } catch (err) {
          if (abortRef.current || runIdRef.current !== runId) break;
          patchRow(index, {
            status: "unmatched",
            match: null,
            error: parseErrorMessage(err),
          });
        } finally {
          if (runIdRef.current === runId && !abortRef.current) {
            completed++;
            setProgress({
              current: completed,
              total: indices.length,
              label: "Matching books",
            });
          }
        }
      }
    });
    await Promise.all(workers);

    if (runIdRef.current !== runId) return;
    const wasAborted = abortRef.current;
    abortRef.current = false;
    setRows((prev) =>
      prev.map((row) =>
        row.status === "matching" ? { ...row, status: "pending" } : row
      )
    );
    setPhase("matched");
    setProgress(null);
    if (wasAborted) {
      onNotify?.("Goodreads matching cancelled — progress saved");
    }
  };

  const handleMatch = () => {
    const targets = rows
      .filter((row) => row.status === "pending" || row.status === "unmatched")
      .map((row) => row.index);
    void runMatching(targets);
  };

  const handleTogglePause = () => {
    const next = !pausedRef.current;
    pausedRef.current = next;
    setPaused(next);
  };

  const handleCancelMatching = () => {
    abortRef.current = true;
    pausedRef.current = false;
    runIdRef.current++;
    setPaused(false);
    setRows((prev) =>
      prev.map((row) =>
        row.status === "matching" ? { ...row, status: "pending" } : row
      )
    );
    setPhase("matched");
    setProgress(null);
    onNotify?.("Goodreads matching cancelled — progress saved");
  };

  const handleUseCustom = async (index: number) => {
    const book = parsed?.items[index];
    if (!book) return;
    const match = customMatchForBook(book, index);
    patchRow(index, {
      status: "custom",
      match,
      existing: null,
      error: undefined,
      committed: false,
    });
    setOverrideIndex(null);
    if (phase === "done" || phase === "idle") setPhase("matched");
    const existing = await lookupDuplicate(book, match);
    patchRowExisting(index, match, existing);
  };

  const openOverride = (index: number) => {
    const book = parsed?.items[index];
    if (!book) return;
    const initial = [book.cleanTitle || book.title, book.author !== "Unknown Author" ? book.author : ""]
      .filter(Boolean)
      .join(" ");
    setOverrideIndex(index);
    setOverrideQuery(initial);
    setOverrideResults([]);
    setOverrideError(null);
    void runOverrideSearch(initial);
  };

  const runOverrideSearch = async (query: string) => {
    const q = query.trim();
    if (!q) return;
    setOverrideLoading(true);
    setOverrideError(null);
    try {
      const res = await searchBooks(q, 1, 8);
      setOverrideResults(res.items);
      if (res.items.length === 0) {
        setOverrideError("No Open Library results. Try a shorter title or the author's name.");
      }
    } catch (err) {
      setOverrideError(parseErrorMessage(err));
      setOverrideResults([]);
    } finally {
      setOverrideLoading(false);
    }
  };

  const handlePickOverride = async (index: number, bookItem: BookItem) => {
    const match = bookItemToGoodreadsMatch(bookItem, 2);
    patchRow(index, {
      status: "matched",
      match,
      existing: null,
      error: undefined,
      committed: false,
    });
    setOverrideIndex(null);
    if (phase === "done") setPhase("matched");
    const book = parsed?.items[index];
    if (book) {
      const existing = await lookupDuplicate(book, match);
      patchRowExisting(index, match, existing);
    }
  };

  const handleCommit = async () => {
    if (busy || stats.eligible === 0) return;
    const targets = rows.filter(
      (row) =>
        row.match &&
        !row.committed &&
        row.status !== "unmatched" &&
        row.status !== "pending" &&
        row.status !== "matching"
    );
    if (targets.length === 0) return;

    setPhase("committing");
    setError(null);
    setResult(null);
    setProgress({ current: 0, total: targets.length, label: "Importing books" });

    const summary: CommitSummary = {
      imported: 0,
      updated: 0,
      diaryEntries: 0,
      listsUpdated: 0,
      failed: 0,
      errors: [],
    };
    const mediaByIndex = new Map<number, number>();
    const queue = [...targets];
    let completed = 0;

    const workerCount = Math.min(GOODREADS_IMPORT_CONCURRENCY, queue.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (true) {
        const row = queue.shift();
        if (!row || !row.match) break;
        try {
          const mediaId = await api.trackBook(
            toTrackBookInput(row.book, row.match)
          );
          mediaByIndex.set(row.index, mediaId);
          patchRow(row.index, { committed: true });
          if (row.existing) summary.updated++;
          else summary.imported++;

          if (includeDiary) {
            const entry = toSaveEntryInput(mediaId, row.book);
            if (entry) {
              try {
                await api.saveEntry(entry);
                summary.diaryEntries++;
              } catch (err) {
                summary.errors.push(
                  `${row.book.title}: diary entry failed — ${parseErrorMessage(err)}`
                );
              }
            }
          }
        } catch (err) {
          summary.failed++;
          summary.errors.push(`${row.book.title}: ${parseErrorMessage(err)}`);
        } finally {
          completed++;
          setProgress({
            current: completed,
            total: targets.length,
            label: "Importing books",
          });
        }
      }
    });
    await Promise.all(workers);

    if (createShelfLists) {
      try {
        const existing = await api.listCustomLists();
        const listCache = existing.map((list) => ({
          id: list.id,
          name: list.name,
          list_type: list.list_type,
        }));
        const systemShelves = new Set([
          "read",
          "currently-reading",
          "to-read",
          "favorites",
          "next",
          "did-not-finish",
          "dnf",
        ]);
        const shelfMap = new Map<string, { name: string; ids: Set<number> }>();
        for (const row of targets) {
          const mediaId = mediaByIndex.get(row.index);
          if (mediaId == null) continue;
          for (const shelf of row.book.bookshelves) {
            const name = shelf.trim();
            if (!name) continue;
            const key = name.toLowerCase();
            if (systemShelves.has(key)) continue;
            let entry = shelfMap.get(key);
            if (!entry) {
              entry = { name, ids: new Set<number>() };
              shelfMap.set(key, entry);
            }
            entry.ids.add(mediaId);
          }
        }
        for (const entry of shelfMap.values()) {
          try {
            const listId = await ensureListForShelf(entry.name, listCache);
            await api.addItemsToList(
              listId,
              [...entry.ids].map((id) => ({ media_item_id: id }))
            );
            summary.listsUpdated++;
          } catch (err) {
            summary.errors.push(
              `List "${entry.name}": ${parseErrorMessage(err)}`
            );
          }
        }
      } catch (err) {
        summary.errors.push(
          `Could not create Goodreads shelf lists: ${parseErrorMessage(err)}`
        );
      }
    }

    const invalidations = [
      "media-list",
      "media-detail",
      "entries",
      "diary",
      "unified-diary",
      "all-entries",
      "media-entries",
      "library-stats",
      "diary-activity",
      "filter-options",
      "custom-lists",
      "custom-list-detail",
      "lists-for-media",
      "person",
      "local-people-search",
      "director-avatars",
    ];
    await Promise.all(
      invalidations.map((queryKey) =>
        queryClient.invalidateQueries({ queryKey: [queryKey] })
      )
    );

    setResult(summary);
    setPhase("done");
    setProgress(null);
    const totalImported = summary.imported + summary.updated;
    if (totalImported > 0) {
      onNotify?.(
        summary.updated > 0
          ? `Imported ${totalImported} book${totalImported === 1 ? "" : "s"} from Goodreads - ${summary.updated} already in library, updated`
          : `Imported ${summary.imported} book${summary.imported === 1 ? "" : "s"} from Goodreads`
      );
    }
  };

  const handleChangeFile = () => {
    if (busy) return;
    if (fileInputRef.current) {
      // Allow choosing the same file again after a previous selection/clear.
      fileInputRef.current.value = "";
      fileInputRef.current.click();
    }
  };

  const matchableCount = stats.pending + stats.unmatched;
  const matchButtonLabel =
    stats.pending === 0 && stats.unmatched > 0
      ? "Retry Unmatched"
      : stats.unmatched > 0
        ? "Match Remaining Books"
        : "Match Books";
  const overrideBook =
    overrideIndex != null ? parsed?.items[overrideIndex] ?? null : null;

  return (
    <div className="space-y-4">
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,text/csv"
        onChange={handleFileSelected}
        className="hidden"
      />

      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="secondary"
          size="sm"
          onClick={handleChangeFile}
          disabled={busy || parsing}
          className="gap-2"
        >
          {parsing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Upload className="h-3.5 w-3.5" />
          )}
          {fileName ? "Change File" : "Choose Goodreads CSV"}
        </Button>
        {fileName && (
          <span className="max-w-xs truncate font-mono text-xs text-[hsl(var(--foreground))]">
            {fileName}
          </span>
        )}
        {parsed && !busy && (
          <Button
            variant="ghost"
            size="sm"
            onClick={resetAll}
            className="gap-1.5 text-[hsl(var(--muted-foreground))]"
          >
            <X className="h-3.5 w-3.5" />
            Clear
          </Button>
        )}
      </div>

      {!parsed && !parsing && (
        <p className="text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
          Import your Goodreads library from{" "}
          <span className="font-mono text-[11px]">goodreads_library_export.csv</span>.
          Books are matched against Open Library and each book's Goodreads page
          (ISBN first, then title/author, then the original title, and finally the
          Goodreads edition itself for translated titles). Your CSV's edition title,
          page count, publisher and binding are preserved.
        </p>
      )}

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {parsed && (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-[hsl(var(--border))]/70 bg-[hsl(var(--background))]/50 px-3 py-2 text-xs text-[hsl(var(--muted-foreground))]">
            <span className="font-medium text-[hsl(var(--foreground))]">
              {parsed.totalRows} book{parsed.totalRows === 1 ? "" : "s"}
            </span>
            <span>{parsed.readCount} read</span>
            <span>{parsed.currentlyReadingCount} reading</span>
            <span>{parsed.toReadCount} to read</span>
            <span>{parsed.ratedCount} rated</span>
            {stats.existingCount > 0 && (
              <span className="ml-auto text-emerald-300">
                {stats.existingCount} already in library
              </span>
            )}
            {rows.length > 0 && (
              <span className={stats.existingCount > 0 ? undefined : "ml-auto"}>
                {stats.matched + stats.custom} ready · {stats.unmatched} unmatched ·{" "}
                {stats.pending + stats.matchingCount} pending
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-[hsl(var(--foreground))]">
            <label className="flex cursor-pointer select-none items-center gap-2">
              <input
                type="checkbox"
                checked={includeDiary}
                onChange={(e) => setIncludeDiary(e.target.checked)}
                disabled={busy}
                className="rounded border-[hsl(var(--border))] accent-[hsl(var(--primary))]"
              />
              Import diary entries (dates read and reviews)
            </label>
            <label className="flex cursor-pointer select-none items-center gap-2">
              <input
                type="checkbox"
                checked={createShelfLists}
                onChange={(e) => setCreateShelfLists(e.target.checked)}
                disabled={busy}
                className="rounded border-[hsl(var(--border))] accent-[hsl(var(--primary))]"
              />
              Create lists from Goodreads bookshelves
            </label>
          </div>

          {progress && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-[hsl(var(--muted-foreground))]">
                <span className="flex items-center gap-1.5">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  {progress.label}
                  {matching && paused ? " (paused)" : ""}
                </span>
                <span className="font-mono tabular-nums">
                  {progress.current} / {progress.total}
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-[hsl(var(--muted))]">
                <div
                  className="h-full rounded-full bg-[hsl(var(--primary))] transition-[width] duration-200"
                  style={{
                    width: `${
                      progress.total > 0
                        ? Math.round((progress.current / progress.total) * 100)
                        : 0
                    }%`,
                  }}
                />
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {matchableCount > 0 && !committing && (
              <Button
                variant="secondary"
                size="sm"
                onClick={handleMatch}
                disabled={busy}
                className="gap-2"
              >
                {matching ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : stats.unmatched > 0 && stats.pending === 0 ? (
                  <RotateCcw className="h-3.5 w-3.5" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                {matchButtonLabel}
              </Button>
            )}

            {matching && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleTogglePause}
                  className="gap-2"
                >
                  {paused ? (
                    <Play className="h-3.5 w-3.5" />
                  ) : (
                    <Pause className="h-3.5 w-3.5" />
                  )}
                  {paused ? "Resume" : "Pause"}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleCancelMatching}
                  className="gap-2 text-[hsl(var(--muted-foreground))]"
                >
                  <X className="h-3.5 w-3.5" />
                  Cancel
                </Button>
              </>
            )}

            {stats.eligible > 0 && !matching && (
              <Button
                variant="default"
                size="sm"
                onClick={() => void handleCommit()}
                disabled={busy}
                className="gap-2"
              >
                {committing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                {committing
                  ? "Importing..."
                  : stats.updatedReady > 0
                    ? `Import ${stats.eligible} book${stats.eligible === 1 ? "" : "s"} (${stats.updatedReady} update${stats.updatedReady === 1 ? "" : "s"})`
                    : `Import ${stats.eligible} book${stats.eligible === 1 ? "" : "s"}`}
              </Button>
            )}

            {!matching && stats.eligible === 0 && stats.matched + stats.custom > 0 && (
              <span className="flex items-center gap-1.5 text-xs text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5" />
                All matched books imported
              </span>
            )}
          </div>

          {result && (
            <div className="space-y-1.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 px-3 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[hsl(var(--foreground))]">
                <span className="flex items-center gap-1.5 font-medium text-emerald-300">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {result.imported} new book{result.imported === 1 ? "" : "s"}
                  {result.updated > 0
                    ? `, ${result.updated} existing book${result.updated === 1 ? "" : "s"} updated`
                    : ""}
                </span>
                {includeDiary && <span>{result.diaryEntries} diary entries</span>}
                {createShelfLists && <span>{result.listsUpdated} lists updated</span>}
                {result.failed > 0 && (
                  <span className="text-red-300">{result.failed} failed</span>
                )}
              </div>
              {result.errors.length > 0 && (
                <ul className="max-h-28 space-y-0.5 overflow-y-auto text-[11px] text-red-300">
                  {result.errors.slice(0, 20).map((message, i) => (
                    <li key={i}>{message}</li>
                  ))}
                  {result.errors.length > 20 && (
                    <li>...and {result.errors.length - 20} more</li>
                  )}
                </ul>
              )}
            </div>
          )}

          {rows.length > 0 && (
            <div className="max-h-[28rem] space-y-1.5 overflow-y-auto pr-1">
              {rows.map((row) => {
                const match = row.match;
                const tierLabel = match ? TIER_LABEL[match.tier] ?? "Matched" : "";
                return (
                  <div
                    key={row.index}
                    className="flex items-center gap-3 rounded-lg border border-[hsl(var(--border))]/70 bg-[hsl(var(--background))]/40 px-2.5 py-2"
                  >
                    <div className="flex h-14 w-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--muted))]">
                      {match?.coverUrl ? (
                        <img
                          src={match.coverUrl}
                          alt=""
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <BookOpen className="h-4 w-4 text-[hsl(var(--muted-foreground))]" />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <p className="truncate text-xs font-medium text-[hsl(var(--foreground))]">
                          {row.book.cleanTitle || row.book.title}
                        </p>
                        {row.committed && (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        )}
                      </div>
                      <p className="truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                        {row.book.author}
                        {row.book.yearPublished ? ` · ${row.book.yearPublished}` : ""}
                        {" · "}
                        {statusLabel(row.book)}
                        {row.book.myRating > 0 ? ` · ${row.book.myRating}★` : ""}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        {row.status === "matching" && (
                          <span className="flex items-center gap-1 text-[11px] text-[hsl(var(--muted-foreground))]">
                            <Loader2 className="h-3 w-3 animate-spin" />
                            Matching...
                          </span>
                        )}
                        {row.status === "pending" && (
                          <span className="text-[11px] text-[hsl(var(--muted-foreground))]">
                            Not matched yet
                          </span>
                        )}
                        {row.status === "unmatched" && (
                          <span
                            title={row.error ?? undefined}
                            className="flex items-center gap-1 text-[11px] text-amber-300"
                          >
                            <AlertCircle className="h-3 w-3" />
                            No match found
                          </span>
                        )}
                        {match && row.status !== "unmatched" && row.status !== "pending" && row.status !== "matching" && (
                          <>
                            <Badge variant="secondary" className="text-[10px]">
                              {tierLabel}
                            </Badge>
                            {row.existing && (
                              <Badge
                                variant="secondary"
                                className="text-[10px] text-emerald-300"
                              >
                                {row.committed
                                  ? "Updated in library"
                                  : "In library - will update"}
                              </Badge>
                            )}
                            {match.source !== "custom" && (
                              <span className="truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                                {match.title}
                                {match.authors.length > 0 ? ` — ${match.authors[0]}` : ""}
                                {match.year ? ` (${match.year})` : ""}
                              </span>
                            )}
                            {match.source === "custom" && (
                              <span className="text-[11px] text-[hsl(var(--muted-foreground))]">
                                Saved as a custom book
                              </span>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    {!busy && (
                      <div className="flex shrink-0 items-center gap-1">
                        {row.status !== "pending" && row.status !== "matching" && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => openOverride(row.index)}
                            className="h-7 gap-1.5 px-2 text-[11px]"
                          >
                            {row.status === "unmatched" ? (
                              <>
                                <Search className="h-3 w-3" />
                                Search
                              </>
                            ) : (
                              <>
                                <RotateCcw className="h-3 w-3" />
                                Change
                              </>
                            )}
                          </Button>
                        )}
                        {row.status === "unmatched" && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void handleUseCustom(row.index)}
                            className="h-7 px-2 text-[11px]"
                          >
                            Import as Custom Book
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {overrideBook && overrideIndex != null && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => setOverrideIndex(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3 border-b border-[hsl(var(--border))] px-5 py-3.5">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-[hsl(var(--foreground))]">
                  Find a match
                </h3>
                <p className="mt-0.5 truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                  {overrideBook.title} — {overrideBook.author}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOverrideIndex(null)}
                className="shrink-0 cursor-pointer text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 overflow-y-auto px-5 py-4">
              <form
                className="flex items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runOverrideSearch(overrideQuery);
                }}
              >
                <Input
                  value={overrideQuery}
                  onChange={(e) => setOverrideQuery(e.target.value)}
                  placeholder="Search Open Library by title or author"
                  className="h-8 text-xs"
                  autoFocus
                />
                <Button
                  type="submit"
                  variant="secondary"
                  size="sm"
                  disabled={overrideLoading || !overrideQuery.trim()}
                  className="gap-1.5"
                >
                  {overrideLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Search className="h-3.5 w-3.5" />
                  )}
                  Search
                </Button>
              </form>

              {overrideError && (
                <p className="text-xs text-amber-300">{overrideError}</p>
              )}

              <div className="space-y-1.5">
                {overrideResults.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center gap-3 rounded-lg border border-[hsl(var(--border))]/70 bg-[hsl(var(--background))]/40 px-2.5 py-2"
                  >
                    <div className="flex h-14 w-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--muted))]">
                      {item.coverImage ? (
                        <img
                          src={item.coverImage}
                          alt=""
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <BookOpen className="h-4 w-4 text-[hsl(var(--muted-foreground))]" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-[hsl(var(--foreground))]">
                        {item.title}
                      </p>
                      <p className="truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                        {item.authors.join(", ") || "Unknown author"}
                        {item.firstPublishYear ? ` · ${item.firstPublishYear}` : ""}
                        {item.pageCount ? ` · ${item.pageCount} pages` : ""}
                      </p>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        if (overrideIndex != null) {
                          void handlePickOverride(overrideIndex, item);
                        }
                      }}
                      className="h-7 shrink-0 px-2 text-[11px]"
                    >
                      Use Match
                    </Button>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[hsl(var(--border))] pt-3">
                <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                  Still not right? Import it as a custom book with no online match.
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (overrideIndex != null) void handleUseCustom(overrideIndex);
                  }}
                  className="h-7 shrink-0 px-2.5 text-[11px]"
                >
                  Import as Custom Book
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
