import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpDown, BookOpen, Feather } from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import { findAuthorByName, findAuthorFromWorks, searchAuthors } from "@/lib/books/client";
import { ClearFiltersButton } from "@/components/ui/clear-filters-button";
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { Select } from "@/components/ui/select";
import { PaginationBar } from "@/components/ui/pagination-bar";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";
import type { MediaItem } from "@/types";

interface AuthorsViewProps {
  items: MediaItem[];
  searchQuery?: string;
  page?: number;
  onPageChange?: (page: number) => void;
  onOpenAuthor: (author: string, authorId?: string) => void;
}

type AuthorSort =
  | "count_desc"
  | "read_desc"
  | "pct_desc"
  | "pct_asc"
  | "latest_desc"
  | "name_asc"
  | "name_desc";

type AuthorProgressFilter = "all" | "unread" | "partial" | "complete";

interface AuthorSummary {
  name: string;
  items: MediaItem[];
  totalCount: number;
  readCount: number;
  readPct: number;
  latestYear: number | null;
}

const SORT_ICONS = {
  count_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
  read_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
  pct_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
  pct_asc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
  latest_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
  name_asc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
  name_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
};

export function AuthorsView({
  items,
  searchQuery = "",
  page: controlledPage,
  onPageChange,
  onOpenAuthor,
}: AuthorsViewProps) {
  const [sortBy, setSortBy] = useState<AuthorSort>("count_desc");
  const [selectedGenres, setSelectedGenres] = useState<string[]>([]);
  const [selectedYear, setSelectedYear] = useState<string>("all");
  const [progressFilter, setProgressFilter] = useState<AuthorProgressFilter>("all");
  const [localPage, setLocalPage] = useState(1);
  const page = controlledPage ?? localPage;
  const setPage = (nextPage: number) => {
    if (onPageChange) onPageChange(nextPage);
    else setLocalPage(nextPage);
  };

  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState({ cols: 4, rows: 6 });
  const pageSize = layout.cols * layout.rows;

  useEffect(() => {
    const el = scrollAreaRef.current;
    if (!el) return;
    const MIN_CARD_HEIGHT = 72;
    const ROW_GAP = 16;
    const PADDING_Y = 16;
    const compute = () => {
      const cols =
        window.innerWidth >= 1280
          ? 4
          : window.innerWidth >= 768
            ? 3
            : window.innerWidth >= 440
              ? 2
              : 1;
      const rows = Math.max(
        1,
        Math.floor(
          (el.clientHeight - PADDING_Y + ROW_GAP) / (MIN_CARD_HEIGHT + ROW_GAP),
        ),
      );
      setLayout((prev) =>
        prev.cols === cols && prev.rows === rows ? prev : { cols, rows },
      );
    };
    compute();
    const observer = new ResizeObserver(compute);
    observer.observe(el);
    window.addEventListener("resize", compute);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", compute);
    };
  }, []);

  const bookItems = useMemo(
    () => items.filter((i) => i.media_type === "book"),
    [items],
  );

  const genreOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of bookItems) {
      for (const g of item.genres) {
        counts.set(g, (counts.get(g) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [bookItems]);

  const releaseYears = useMemo(
    () =>
      Array.from(
        new Set(
          bookItems
            .map((i) => i.year)
            .filter((y): y is number => y !== null && y > 0),
        ),
      ).sort((a, b) => b - a),
    [bookItems],
  );

  const filteredBooks = useMemo(() => {
    return bookItems.filter((item) => {
      if (
        selectedGenres.length > 0 &&
        !selectedGenres.every((g) => item.genres.includes(g))
      ) {
        return false;
      }
      if (selectedYear !== "all") {
        if (/^\d{4}s$/.test(selectedYear)) {
          const dec = Number(selectedYear.slice(0, 4));
          if (item.year === null || item.year < dec || item.year > dec + 9) return false;
        } else if (item.year !== Number(selectedYear)) {
          return false;
        }
      }
      return true;
    });
  }, [bookItems, selectedGenres, selectedYear]);

  const summaries = useMemo(() => {
    const map = new Map<string, { name: string; items: MediaItem[]; readCount: number; latestYear: number | null }>();
    for (const item of filteredBooks) {
      if (!item.director) continue;
      const isRead = item.track_status === "completed";
      for (const raw of item.director.split(",")) {
        const name = raw.trim();
        if (!name) continue;
        const cur = map.get(name) ?? {
          name,
          items: [],
          readCount: 0,
          latestYear: null,
        };
        cur.items.push(item);
        if (isRead) cur.readCount += 1;
        if (item.year && (!cur.latestYear || item.year > cur.latestYear)) {
          cur.latestYear = item.year;
        }
        map.set(name, cur);
      }
    }
    return Array.from(map.values()).map<AuthorSummary>((a) => {
      const totalCount = a.items.length;
      const readPct = totalCount > 0 ? Math.round((a.readCount / totalCount) * 100) : 0;
      return {
        name: a.name,
        items: a.items,
        totalCount,
        readCount: a.readCount,
        readPct,
        latestYear: a.latestYear,
      };
    });
  }, [filteredBooks]);

  const trimmedQuery = searchQuery.trim();
  const filtered = useMemo(() => {
    const q = trimmedQuery.toLowerCase();
    const list = summaries.filter((a) => {
      if (q && !a.name.toLowerCase().includes(q)) return false;
      if (progressFilter === "unread" && a.readCount > 0) return false;
      if (progressFilter === "partial" && (a.readCount === 0 || a.readCount === a.totalCount)) {
        return false;
      }
      if (progressFilter === "complete" && (a.totalCount === 0 || a.readCount < a.totalCount)) {
        return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      switch (sortBy) {
        case "read_desc":
          return b.readCount - a.readCount || b.totalCount - a.totalCount || a.name.localeCompare(b.name);
        case "pct_desc":
          return b.readPct - a.readPct || b.totalCount - a.totalCount || a.name.localeCompare(b.name);
        case "pct_asc":
          return a.readPct - b.readPct || b.totalCount - a.totalCount || a.name.localeCompare(b.name);
        case "latest_desc":
          return (b.latestYear ?? 0) - (a.latestYear ?? 0) || a.name.localeCompare(b.name);
        case "name_asc":
          return a.name.localeCompare(b.name);
        case "name_desc":
          return b.name.localeCompare(a.name);
        case "count_desc":
        default:
          return b.totalCount - a.totalCount || b.readCount - a.readCount || a.name.localeCompare(b.name);
      }
    });
  }, [summaries, trimmedQuery, progressFilter, sortBy]);

  const { data: olAuthors = [] } = useQuery({
    queryKey: ["ol-author-search", trimmedQuery],
    queryFn: () => searchAuthors(trimmedQuery),
    enabled: trimmedQuery.length >= 2,
    staleTime: 10 * 60 * 1000,
  });

  const activeFilterCount =
    (selectedGenres.length > 0 ? 1 : 0) +
    (selectedYear !== "all" ? 1 : 0) +
    (progressFilter !== "all" ? 1 : 0);

  const clearFilters = () => {
    setSelectedGenres([]);
    setSelectedYear("all");
    setProgressFilter("all");
    setPage(1);
  };

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  const pageAuthorNames = useMemo(() => pageItems.map((a) => a.name), [pageItems]);

  const { data: localAvatars = {} } = useQuery({
    queryKey: ["director-avatars", pageAuthorNames],
    queryFn: () => api.getDirectorAvatars(pageAuthorNames),
    enabled: pageAuthorNames.length > 0,
    staleTime: 30 * 60 * 1000,
  });

  const olAvatarKey = useMemo(
    () =>
      pageItems
        .map((a) => {
          const firstWid = a.items.find((i) => i.work_id)?.work_id ?? "";
          return `${a.name}:${firstWid}`;
        })
        .join("|"),
    [pageItems],
  );

  const { data: olAvatars = {} } = useQuery({
    queryKey: ["author-avatars-ol-v2", olAvatarKey],
    queryFn: async () => {
      const CACHE_KEY = "watchflow_author_avatars_v1";
      let cached: Record<string, string | null> = {};
      try {
        cached = JSON.parse(window.localStorage.getItem(CACHE_KEY) || "{}") as Record<
          string,
          string | null
        >;
      } catch {
        cached = {};
      }
      const map: Record<string, string | null> = { ...cached };
      const pending = pageItems.filter(
        (author) => !(author.name in cached) || cached[author.name] === undefined,
      );
      // Polite concurrency=2 lookup (1 work_id per author) so Open Library
      // never rate-limits the user's IP.
      const queue = [...pending];
      const workers = Array.from({ length: Math.min(2, queue.length) }, async () => {
        while (queue.length > 0) {
          const author = queue.shift();
          if (!author) break;
          const firstWid = author.items
            .map((i) => i.work_id)
            .find((id): id is string => Boolean(id && /^OL\d+W$/i.test(id)));
          try {
            const fromWorks = firstWid
              ? await findAuthorFromWorks([firstWid], author.name)
              : null;
            if (fromWorks?.photoUrl) {
              map[author.name] = fromWorks.photoUrl;
            } else {
              const byName = await findAuthorByName(author.name);
              map[author.name] = byName?.photoUrl ?? null;
            }
          } catch {
            // Do not cache transient errors / rate limits
            continue;
          }
          if (map[author.name]) {
            try {
              window.localStorage.setItem(CACHE_KEY, JSON.stringify(map));
            } catch {
              // ignore quota
            }
          }
          await new Promise((r) => setTimeout(r, 250));
        }
      });
      await Promise.all(workers);
      return map;
    },
    enabled: pageItems.length > 0,
    staleTime: 60 * 60 * 1000,
    refetchOnWindowFocus: false,
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5">
      {/* Sticky Toolbar matching DirectorsView */}
      <div className="sticky -top-6 z-30 -mx-6 -mt-6 flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/95 px-6 py-2 backdrop-blur-md">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <GenreMultiSelect
            selected={selectedGenres}
            onChange={(g) => {
              setSelectedGenres(g);
              setPage(1);
            }}
            options={genreOptions}
            align="right"
          />

          <YearDecadePicker
            value={selectedYear}
            onChange={(y) => {
              setSelectedYear(y);
              setPage(1);
            }}
            availableYears={releaseYears}
            align="right"
          />

          <Select
            size="sm"
            value={progressFilter}
            onChange={(e) => {
              setProgressFilter(e.target.value as AuthorProgressFilter);
              setPage(1);
            }}
            className="w-[120px]"
          >
            <option value="all">All Progress</option>
            <option value="unread">Unread</option>
            <option value="partial">Partial</option>
            <option value="complete">All Read</option>
          </Select>

          {activeFilterCount > 0 && <ClearFiltersButton onClick={clearFilters} />}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Select
            size="sm"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as AuthorSort)}
            className="w-44"
            icons={SORT_ICONS}
          >
            <option value="count_desc">Most Books</option>
            <option value="read_desc">Most Read</option>
            <option value="pct_desc">Highest Completion</option>
            <option value="pct_asc">Lowest Completion</option>
            <option value="latest_desc">Latest Published</option>
            <option value="name_asc">Name (A–Z)</option>
            <option value="name_desc">Name (Z–A)</option>
          </Select>

          <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
            {filtered.length} {filtered.length === 1 ? "author" : "authors"}
          </span>
        </div>
      </div>

      <div ref={scrollAreaRef} className="min-h-0 flex-1 overflow-y-auto py-2">
        {pageItems.length === 0 && olAuthors.length === 0 ? (
          <div className="flex h-48 flex-col items-center justify-center gap-2 text-center text-sm text-[hsl(var(--muted-foreground))]">
            <BookOpen className="h-8 w-8 opacity-40" />
            <p>
              {trimmedQuery
                ? `No authors matching "${trimmedQuery}"`
                : "No authors in your library yet. Track some books from Discover!"}
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {pageItems.length > 0 && (
              <div
                className="grid gap-4"
                style={{ gridTemplateColumns: `repeat(${layout.cols}, minmax(0, 1fr))` }}
              >
                {pageItems.map((author) => {
                  const avatarSrc =
                    olAvatars[author.name] ||
                    localImageUrl(localAvatars[author.name] ?? null) ||
                    null;
                  return (
                  <button
                    key={author.name}
                    type="button"
                    onClick={() => onOpenAuthor(author.name)}
                    className="group flex h-full items-center gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3 text-left transition-colors hover:border-white/25 hover:bg-[hsl(var(--accent))]/40 cursor-pointer"
                  >
                    <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full border border-emerald-500/20 bg-emerald-500/10 text-emerald-400">
                      {avatarSrc ? (
                        <img
                          src={avatarSrc}
                          alt={author.name}
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                          loading="lazy"
                        />
                      ) : (
                        <Feather className="h-5 w-5" strokeWidth={1.5} />
                      )}
                    </div>

                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                        {author.name}
                      </div>
                      <div className="truncate text-xs leading-snug text-[hsl(var(--muted-foreground))] tabular-nums">
                        {author.totalCount} {author.totalCount === 1 ? "book" : "books"} •{" "}
                        {author.readCount} read • {author.readPct}%
                      </div>
                      <div
                        className="mt-1 h-1 w-full overflow-hidden rounded-full bg-white/5"
                        role="progressbar"
                        aria-label={`${author.name} read percentage`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={author.readPct}
                      >
                        <div
                          className="h-full rounded-full bg-emerald-500/80 transition-all"
                          style={{ width: `${author.readPct}%` }}
                        />
                      </div>
                    </div>
                  </button>
                  );
                })}
              </div>
            )}

            {trimmedQuery.length >= 2 && olAuthors.length > 0 && (
              <div className="space-y-2.5">
                <div className="border-t border-[hsl(var(--border))] pt-4 text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                  <span>Open Library Authors ({olAuthors.length})</span>
                </div>
                <div
                  className="grid gap-3"
                  style={{ gridTemplateColumns: `repeat(${layout.cols}, minmax(0, 1fr))` }}
                >
                  {olAuthors.map((ol) => (
                    <button
                      key={ol.id}
                      type="button"
                      onClick={() => onOpenAuthor(ol.name, ol.id)}
                      className="flex items-center gap-3 rounded-xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))]/70 p-3 text-left transition-colors hover:border-white/25 hover:bg-[hsl(var(--accent))]/40 cursor-pointer"
                    >
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[hsl(var(--border))] bg-zinc-900 text-zinc-400">
                        <Feather className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                          {ol.name}
                        </div>
                        {ol.topWork && (
                          <div className="truncate text-xs text-[hsl(var(--muted-foreground))]">
                            {ol.topWork}
                          </div>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {totalPages > 1 && (
        <PaginationBar
          page={safePage}
          totalPages={totalPages}
          totalItems={filtered.length}
          onPageChange={setPage}
        />
      )}
    </div>
  );
}
