import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpDown, Plus, Settings, SlidersHorizontal, X } from "lucide-react";
import { api } from "@/lib/api";
import { OFFICIAL_GENRES, normalizeGenreNames } from "@/lib/genres";
import { discoverDetailTargetFromItem } from "@/app/discoverTitleActions";
import { toggleDiscoverItemWishlist } from "@/lib/wishlistActions";
import type { DiscoverDetailTarget, DiscoverItem, TorrentItem } from "@/types";
import { MediaCard, mediaFromDiscoverItem } from "@/components/MediaCard";
import { MediaGridSkeleton } from "@/components/ui/skeleton";
import { DiscoverContextMenu } from "@/components/DiscoverContextMenu";
import { Button } from "@/components/ui/button";
import { ClearFiltersButton } from "@/components/ui/clear-filters-button";
import { Select } from "@/components/ui/select";
import {
  StorageFilterSelect,
  type StorageFilter,
} from "@/components/ui/storage-filter-select";
import { StatusFilterSelect } from "@/components/ui/status-filter-select";
import { FacetCombobox } from "@/components/ui/facet-combobox";
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";
import { Toast, useToast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { PaginationBar } from "@/components/ui/pagination-bar";
import { TMDB_COUNTRY_OPTIONS, TMDB_LANGUAGE_OPTIONS } from "@/lib/tmdbFacets";
import { matchesStatusFilter } from "@/lib/mediaStatus";
import {
  TMDB_SEARCH_QUERY_OPTIONS,
  discoverMediaQueryKey,
  normalizeSearchText,
} from "@/lib/search";
import { rerankByQuery } from "@/lib/fuzzy";
import { fetchDiscoverSearch } from "@/lib/searchRecovery";
import { getTrendingBooks, searchBooks } from "@/lib/books/client";
import { OFFICIAL_BOOK_GENRES } from "@/lib/books/genres";
import { SearchCorrectionNote } from "@/components/SearchCorrectionNote";

const BOOK_LANGUAGE_OPTIONS = [
  { value: "en", label: "English" },
  { value: "ar", label: "Arabic" },
  { value: "any", label: "All Languages" },
];

interface DiscoverViewProps {
  mediaType: "all" | "movie" | "tv" | "book";
  onResetMediaType?: () => void;
  query: string;
  onQueryChange: (q: string) => void;
  submittedQuery: string;
  onSubmitQuery: (q: string) => void;
  yearOverride?: { year: string; nonce: number } | null;
  page?: number;
  onPageChange?: (page: number) => void;
  onOpenSettings: () => void;
  onOpenMedia: (id: number) => void;
  onOpenDiscoverDetail: (target: DiscoverDetailTarget) => void;
  onOpenDirector?: (
    director: string,
    options?: { role?: "books" | "directed" | "acted"; authorId?: string },
  ) => void;
  onLibraryContextMenu?: (e: React.MouseEvent, mediaId: number) => void;
  onDiscoverContextMenu?: (e: React.MouseEvent, item: DiscoverItem) => void;
  onCreateCustomTitle?: (query: string) => void;
}

const DISCOVER_FILTERS_KEY = "watchflow_discover_filters";

type DiscoverSort =
  | "popularity.desc"
  | "vote_average.desc"
  | "primary_release_date.desc"
  | "vote_count.desc";

interface SavedDiscoverFilters {
  mediaType: "all" | "movie" | "tv" | "book";
  storageFilter: StorageFilter;
  trackStatusFilter: string;
  genres: string[];
  year: string;
  sortBy: DiscoverSort;
  language: string;
  country: string;
}

function loadSavedDiscoverFilters(): SavedDiscoverFilters {
  const defaults: SavedDiscoverFilters = {
    mediaType: "all",
    storageFilter: "all",
    trackStatusFilter: "all",
    genres: [],
    year: "all",
    sortBy: "popularity.desc",
    language: "all",
    country: "all",
  };
  try {
    const raw = localStorage.getItem(DISCOVER_FILTERS_KEY);
    if (!raw) return defaults;
    const p = JSON.parse(raw) as Partial<SavedDiscoverFilters>;
    const validSorts: DiscoverSort[] = [
      "popularity.desc",
      "vote_average.desc",
      "primary_release_date.desc",
      "vote_count.desc",
    ];
    return {
      mediaType: p.mediaType ?? "all",
      storageFilter: p.storageFilter ?? "all",
      trackStatusFilter: typeof p.trackStatusFilter === "string" ? p.trackStatusFilter : "all",
      genres: Array.isArray(p.genres)
        ? normalizeGenreNames(p.genres.filter((g): g is string => typeof g === "string"))
        : [],
      year: typeof p.year === "string" ? p.year : "all",
      sortBy: p.sortBy && validSorts.includes(p.sortBy) ? p.sortBy : "popularity.desc",
      language: typeof p.language === "string" ? p.language : "all",
      country: typeof p.country === "string" ? p.country : "all",
    };
  } catch {
    return defaults;
  }
}

export function DiscoverView({
  mediaType,
  onResetMediaType,
  query: _query,
  onQueryChange,
  submittedQuery,
  onSubmitQuery,
  yearOverride,
  page: controlledPage,
  onPageChange,
  onOpenSettings,
  onOpenMedia,
  onOpenDiscoverDetail,
  onOpenDirector,
  onLibraryContextMenu,
  onDiscoverContextMenu,
  onCreateCustomTitle,
}: DiscoverViewProps) {
  const queryClient = useQueryClient();
  const [initialFilters] = useState<SavedDiscoverFilters>(() => loadSavedDiscoverFilters());
  const [storageFilter, setStorageFilter] = useState<StorageFilter>(
    initialFilters.storageFilter,
  );
  const [trackStatusFilter, setTrackStatusFilter] = useState<string>(
    initialFilters.trackStatusFilter,
  );
  const [selectedGenres, setSelectedGenres] = useState<string[]>(initialFilters.genres);
  const [selectedYear, setSelectedYear] = useState<string>(
    yearOverride?.year ?? initialFilters.year,
  );
  const [sortBy, setSortBy] = useState<DiscoverSort>(initialFilters.sortBy);
  const [selectedLanguage, setSelectedLanguage] = useState<string>(initialFilters.language);
  const [selectedCountry, setSelectedCountry] = useState<string>(initialFilters.country);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!filtersOpen) return;
    const onDown = (e: MouseEvent) => {
      if (filtersRef.current && !filtersRef.current.contains(e.target as Node)) {
        setFiltersOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [filtersOpen]);
  const [localPage, setLocalPage] = useState(1);
  const page = controlledPage ?? localPage;
  const setPage = (nextPage: number) => {
    if (onPageChange) onPageChange(nextPage);
    else setLocalPage(nextPage);
  };

  useEffect(() => {
    if (!yearOverride) return;
    setSelectedYear(yearOverride.year);
    setPage(1);
  }, [yearOverride?.nonce, yearOverride?.year]);
  // Set when the user clicks "Search ... instead" on a corrected search: the
  // next query for this text skips auto-correction and shows TMDB's raw result.
  const [bypassCorrectionFor, setBypassCorrectionFor] = useState<string | null>(
    null,
  );

  const prevDiscoverFilterKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const key = JSON.stringify([submittedQuery, mediaType, selectedYear, selectedGenres, sortBy, selectedLanguage, selectedCountry]);
    if (prevDiscoverFilterKeyRef.current === null) {
      prevDiscoverFilterKeyRef.current = key;
      return;
    }
    if (prevDiscoverFilterKeyRef.current !== key) {
      prevDiscoverFilterKeyRef.current = key;
      setPage(1);
      setBypassCorrectionFor(null);
    }
  }, [submittedQuery, mediaType, selectedYear, selectedGenres, sortBy, selectedLanguage, selectedCountry]);

  useEffect(() => {
    try {
      const payload: SavedDiscoverFilters = {
        mediaType,
        storageFilter,
        trackStatusFilter,
        genres: selectedGenres,
        year: selectedYear,
        sortBy,
        language: selectedLanguage,
        country: selectedCountry,
      };
      localStorage.setItem(DISCOVER_FILTERS_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage errors
    }
  }, [mediaType, storageFilter, trackStatusFilter, selectedGenres, selectedYear, sortBy, selectedLanguage, selectedCountry]);
  const { toast, showToast } = useToast(3500);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    item: DiscoverItem;
  } | null>(null);

  const openDiscoverItem = (item: DiscoverItem) => {
    onOpenDiscoverDetail(discoverDetailTargetFromItem(item));
  };

  // Normalize once so case/whitespace-only differences hit the same cache
  // entry and never trigger a new TMDB request.
  const normalizedSubmittedQuery = normalizeSearchText(submittedQuery);
  const discoverParams = {
    page,
    year: selectedYear !== "all" ? selectedYear : undefined,
    genres: selectedGenres.length > 0 ? selectedGenres : undefined,
    sortBy: !normalizedSubmittedQuery ? sortBy : undefined,
    language:
      !normalizedSubmittedQuery && selectedLanguage !== "all"
        ? selectedLanguage
        : undefined,
    country:
      !normalizedSubmittedQuery && selectedCountry !== "all"
        ? selectedCountry
        : undefined,
  };

  const bypassCorrection =
    normalizedSubmittedQuery.length > 0 &&
    bypassCorrectionFor === normalizedSubmittedQuery;

  const {
    data: discoverData,
    isLoading,
    error,
  } = useQuery({
    queryKey:
      mediaType === "book"
        ? [
            "discover-books-v2",
            normalizedSubmittedQuery,
            page,
            selectedGenres,
            selectedYear,
            selectedLanguage,
            sortBy,
          ]
        : discoverMediaQueryKey(
            normalizedSubmittedQuery,
            mediaType,
            discoverParams,
            { bypassCorrection },
          ),
    queryFn: async () => {
      if (mediaType === "book") {
        const useTrending =
          !normalizedSubmittedQuery &&
          selectedGenres.length === 0 &&
          selectedYear === "all" &&
          selectedLanguage === "all" &&
          sortBy === "popularity.desc";
        const [{ items: bookItems, totalResults }, libraryBooks] = await Promise.all([
          useTrending
            ? getTrendingBooks(page, 24)
            : searchBooks(normalizedSubmittedQuery, page, 24, {
                genres: selectedGenres,
                year: selectedYear,
                language: selectedLanguage,
                sortBy,
              }),
          api.listMedia({ media_type: "book" }).catch(() => []),
        ]);
        const byWorkId = new Map(
          libraryBooks
            .filter((b) => b.work_id)
            .map((b) => [b.work_id as string, b]),
        );
        const mapped: DiscoverItem[] = bookItems.map((b) => {
          const lib = byWorkId.get(b.id);
          return {
            tmdb_id: 0,
            media_type: "book",
            work_id: b.id,
            title: lib?.edition_title || b.title,
            year: b.firstPublishYear,
            director: b.authors.join(", ") || null,
            authors: b.authors,
            author_ids: b.authorIds,
            genres: b.genres,
            runtime: b.pageCount,
            page_count: b.pageCount,
            overview: b.overview || null,
            poster_url: lib?.poster_local_path || b.coverImage,
            imdb_id: null,
            in_library_id: lib?.id ?? null,
            on_disk: (lib?.file_count ?? 0) > 0,
            track_status: lib?.track_status ?? null,
            want_to_watch: lib?.want_to_watch,
            planned_priority: lib?.planned_priority ?? null,
            tier: lib?.tier ?? null,
            in_wishlist: false,
            poster_local_path: lib?.poster_local_path ?? null,
          };
        });
        return {
          items: mapped,
          page,
          total_pages: Math.max(1, Math.ceil(totalResults / 24)),
          total_results: totalResults,
          correctedQuery: null,
        };
      }
      return fetchDiscoverSearch(
        queryClient,
        normalizedSubmittedQuery,
        mediaType,
        discoverParams,
        undefined,
        { bypassCorrection },
      );
    },
    ...TMDB_SEARCH_QUERY_OPTIONS,
    staleTime: 15 * 60 * 1000,
    // Keep the previous page visible while a new one loads (no skeleton flash,
    // no extra request triggered by layout changes).
    placeholderData: keepPreviousData,
  });

  const items = discoverData?.items ?? [];
  const correctedQuery = discoverData?.correctedQuery ?? null;
  const totalPages = Math.max(1, discoverData?.total_pages ?? 1);
  const totalResults = discoverData?.total_results ?? 0;
  const safePage = Math.min(page, totalPages);

  const { data: qbtTorrents = [] } = useQuery({
    queryKey: ["qbt-torrents"],
    queryFn: api.qbtListTorrents,
    retry: false,
  });

  function findInDownloads(item: DiscoverItem): TorrentItem | undefined {
    const titleLc = item.title.trim().toLowerCase();
    return qbtTorrents.find(
      (t) =>
        t.is_media &&
        ((t.tmdb_id !== null &&
          t.tmdb_id === item.tmdb_id &&
          t.media_type === item.media_type) ||
          (t.media_type === item.media_type &&
            t.title.trim().toLowerCase() === titleLc &&
            (item.year === null || t.year === null || t.year === item.year))),
    );
  }

  const genreOptions = useMemo(() => {
    const counts = new Map<string, number>();
    const baseGenres = mediaType === "book" ? OFFICIAL_BOOK_GENRES : OFFICIAL_GENRES;
    for (const g of baseGenres) {
      counts.set(g, 0);
    }
    for (const i of items) {
      const itemGenres =
        mediaType === "book" ? i.genres : normalizeGenreNames(i.genres);
      for (const g of itemGenres) {
        counts.set(g, (counts.get(g) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [items, mediaType]);

  const filteredItems = items.filter((i) => {
    const dl = findInDownloads(i);
    if (storageFilter === "available") {
      const avail =
        Boolean(i.on_disk) ||
        Boolean(dl) ||
        queryClient.getQueryData<boolean>([
          "title-availability",
          i.media_type,
          i.tmdb_id,
        ]) === true;
      if (!avail) return false;
    }
    if (storageFilter === "on_disk" && !i.on_disk) return false;
    if (storageFilter === "not_on_disk" && i.on_disk) return false;
    if (storageFilter === "downloads" && !dl) return false;
    if (storageFilter === "wishlist" && !i.in_wishlist) return false;

    if (!matchesStatusFilter(i, trackStatusFilter)) return false;

    if (selectedGenres.length > 0 && i.genres.length > 0 && !selectedGenres.every((g) => i.genres.includes(g))) {
      return false;
    }
    if (selectedYear !== "all" && i.year !== null) {
      if (/^\d{4}s$/.test(selectedYear)) {
        const dec = Number(selectedYear.slice(0, 4));
        if (i.year === null || i.year < dec || i.year > dec + 9) return false;
      } else if (i.year !== Number(selectedYear)) {
        return false;
      }
    }
    return true;
  });

  // When a search is active, rerank the returned page by local relevance
  // (TMDB's order is the tie-break). Non-matching rows are kept at the end.
  const rankingQuery = correctedQuery ?? normalizedSubmittedQuery;
  const rankedItems = rankingQuery
    ? rerankByQuery(filteredItems, rankingQuery, (item) => ({
        title: item.title,
        director: item.director,
        genres: item.genres,
        year: item.year,
      }))
    : filteredItems;

  const trimmedSubmittedQuery = submittedQuery.trim();
  const hasActiveFilters =
    mediaType !== "all" ||
    selectedGenres.length > 0 ||
    selectedYear !== "all" ||
    selectedLanguage !== "all" ||
    selectedCountry !== "all" ||
    storageFilter !== "all" ||
    trackStatusFilter !== "all";

  function clearFilters() {
    onResetMediaType?.();
    setSelectedGenres([]);
    setSelectedYear("all");
    setSelectedLanguage("all");
    setSelectedCountry("all");
    setStorageFilter("all");
    setTrackStatusFilter("all");
  }

  function clearSearch() {
    onQueryChange("");
    onSubmitQuery("");
  }

  async function toggleWishlist(item: DiscoverItem) {
    await toggleDiscoverItemWishlist(item);
    showToast(
      item.in_wishlist
        ? `Removed "${item.title}" from Notifying`
        : `Added "${item.title}" to Notifying`,
    );
    queryClient.invalidateQueries({ queryKey: ["want-to-download"] });
    queryClient.invalidateQueries({ queryKey: ["discover-media"] });
  }

  return (
    <div className="space-y-5">
      <Toast message={toast} />

      {/* Filter Toolbar */}
      <div className="sticky -top-6 z-30 -mx-6 -mt-6 flex h-16 flex-nowrap items-center justify-start gap-3 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/95 px-6 backdrop-blur-md">

        <div className="flex flex-1 flex-wrap items-center justify-start gap-2">
          <StorageFilterSelect
            value={storageFilter}
            onChange={setStorageFilter}
          />

          <StatusFilterSelect
            value={trackStatusFilter}
            onChange={setTrackStatusFilter}
            mediaType={mediaType}
          />

          <div className="hidden 2xl:flex items-center gap-2">
            <GenreMultiSelect
              selected={selectedGenres}
              onChange={setSelectedGenres}
              options={genreOptions}
              align="right"
            />

            <YearDecadePicker
              value={selectedYear}
              onChange={setSelectedYear}
              align="right"
            />

            {(!submittedQuery.trim() || mediaType === "book") && (
              <>
                <FacetCombobox
                  value={selectedLanguage}
                  onChange={setSelectedLanguage}
                  options={mediaType === "book" ? BOOK_LANGUAGE_OPTIONS : TMDB_LANGUAGE_OPTIONS}
                  allLabel={mediaType === "book" ? "English (Default)" : "All Languages"}
                  searchPlaceholder="Search languages..."
                  align="right"
                  className="w-40"
                />

                {mediaType !== "book" && !submittedQuery.trim() && (
                  <FacetCombobox
                    value={selectedCountry}
                    onChange={setSelectedCountry}
                    options={TMDB_COUNTRY_OPTIONS}
                    allLabel="All Countries"
                    searchPlaceholder="Search countries..."
                    showFlags
                    align="right"
                    className="w-44"
                  />
                )}
              </>
            )}
          </div>

          {(() => {
            const collapsedCount =
              (selectedGenres.length > 0 ? 1 : 0) +
              (selectedYear !== "all" ? 1 : 0) +
              (selectedLanguage !== "all" ? 1 : 0) +
              (mediaType !== "book" && !submittedQuery.trim() && selectedCountry !== "all" ? 1 : 0);
            return (
              <div ref={filtersRef} className="relative inline-block 2xl:hidden">
                <Tooltip content="More filters" side="bottom">
                  <Button
                    type="button"
                    variant={collapsedCount > 0 ? "secondary" : "outline"}
                    size="sm"
                    onClick={() => setFiltersOpen((o) => !o)}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span>Filters</span>
                    {collapsedCount > 0 && (
                      <span className="rounded-full bg-[hsl(var(--primary))]/20 px-1.5 font-mono text-[10px] font-semibold text-[hsl(var(--primary))] tabular-nums">
                        {collapsedCount}
                      </span>
                    )}
                  </Button>
                </Tooltip>
                {filtersOpen && (
                  <div className="absolute left-0 z-50 mt-1.5 w-72 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-3 shadow-xl space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                        Filters
                      </span>
                      {collapsedCount > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedGenres([]);
                            setSelectedYear("all");
                            setSelectedLanguage("all");
                            setSelectedCountry("all");
                          }}
                          className="text-[11px] font-medium text-[hsl(var(--primary))] hover:underline cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-[64px_1fr] items-center gap-2">
                      <span className="text-xs text-[hsl(var(--muted-foreground))]">Genres</span>
                      <GenreMultiSelect
                        selected={selectedGenres}
                        onChange={setSelectedGenres}
                        options={genreOptions}
                        align="left"
                        className="w-full"
                      />
                      <span className="text-xs text-[hsl(var(--muted-foreground))]">Year</span>
                      <YearDecadePicker
                        value={selectedYear}
                        onChange={setSelectedYear}
                        align="left"
                        className="w-full"
                      />
                      {(!submittedQuery.trim() || mediaType === "book") && (
                        <>
                          <span className="text-xs text-[hsl(var(--muted-foreground))]">Language</span>
                          <FacetCombobox
                            value={selectedLanguage}
                            onChange={setSelectedLanguage}
                            options={mediaType === "book" ? BOOK_LANGUAGE_OPTIONS : TMDB_LANGUAGE_OPTIONS}
                            allLabel={mediaType === "book" ? "English (Default)" : "All Languages"}
                            searchPlaceholder="Search languages..."
                            align="left"
                            className="w-full"
                            popoverClassName="w-60"
                          />
                          {mediaType !== "book" && !submittedQuery.trim() && (
                            <>
                              <span className="text-xs text-[hsl(var(--muted-foreground))]">Country</span>
                              <FacetCombobox
                                value={selectedCountry}
                                onChange={setSelectedCountry}
                                options={TMDB_COUNTRY_OPTIONS}
                                allLabel="All Countries"
                                searchPlaceholder="Search countries..."
                                showFlags
                                align="left"
                                className="w-full"
                                popoverClassName="w-64"
                              />
                            </>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {!submittedQuery.trim() && (
            <Select
              size="sm"
              align="right"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as DiscoverSort)}
              icons={{
                "popularity.desc": <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                "vote_average.desc": <ArrowUpDown className="h-3.5 w-3.5 text-amber-400" />,
                "primary_release_date.desc": <ArrowUpDown className="h-3.5 w-3.5 text-sky-400" />,
                "vote_count.desc": <ArrowUpDown className="h-3.5 w-3.5 text-emerald-400" />,
              }}
            >
              <option value="popularity.desc">
                {mediaType === "book" ? "Trending" : "Most Popular"}
              </option>
              <option value="vote_average.desc">Highest Rated</option>
              <option value="primary_release_date.desc">
                {mediaType === "book" ? "Newest Published" : "Newest Release"}
              </option>
              <option value="vote_count.desc">
                {mediaType === "book" ? "Most Editions" : "Most Voted"}
              </option>
            </Select>
          )}

          {hasActiveFilters && <ClearFiltersButton onClick={clearFilters} />}

          <Tooltip content="TMDB & Torrent Search Settings" side="bottom">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onOpenSettings}
            >
              <Settings className="h-4 w-4" />
            </Button>
          </Tooltip>
        </div>
      </div>

      {correctedQuery && trimmedSubmittedQuery && rankedItems.length > 0 && (
        <SearchCorrectionNote
          correctedQuery={correctedQuery}
          originalQuery={trimmedSubmittedQuery}
          onSearchOriginal={() => {
            // Re-run the user's text without auto-correction (the automatic
            // retry was already used for this query).
            onQueryChange(trimmedSubmittedQuery);
            setBypassCorrectionFor(normalizedSubmittedQuery);
          }}
        />
      )}

      {error ? (
        <div className="rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] p-8 text-center space-y-3">
          <p className="text-sm text-red-300">{String(error)}</p>
          <Button size="sm" variant="outline" onClick={onOpenSettings}>
            Open Settings
          </Button>
        </div>
      ) : isLoading ? (
        <MediaGridSkeleton count={18} />
      ) : rankedItems.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] p-10 text-center space-y-3">
          {trimmedSubmittedQuery ? (
            <>
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                No Movies or TV Shows found for "{trimmedSubmittedQuery}"
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {onCreateCustomTitle && (
                  <Button
                    size="sm"
                    onClick={() => onCreateCustomTitle(trimmedSubmittedQuery)}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Create custom movie "{trimmedSubmittedQuery}"
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={clearSearch}>
                  <X className="h-3.5 w-3.5" />
                  Clear search
                </Button>
              </div>
            </>
          ) : hasActiveFilters ? (
            <>
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                No titles match the current filters
              </p>
              <Button size="sm" variant="outline" onClick={clearFilters} className="mx-auto">
                <X className="h-3.5 w-3.5" />
                Clear filters
              </Button>
            </>
          ) : (
            <p className="text-sm text-[hsl(var(--muted-foreground))]">
              No titles to show right now
            </p>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4">
          {rankedItems.map((item, idx) => {
            const key = `${item.media_type}-${item.imdb_id ?? item.tmdb_id}-${idx}`;
            return (
              <MediaCard
                key={key}
                media={mediaFromDiscoverItem(item)}
                downloadMatch={findInDownloads(item)}
                selectedGenres={selectedGenres}
                onSelect={() => openDiscoverItem(item)}
                onSelectDirector={
                  onOpenDirector
                    ? (dir, opts) =>
                        onOpenDirector(
                          dir,
                          opts ??
                            (item.media_type === "book"
                              ? { role: "books" }
                              : undefined),
                        )
                    : undefined
                }
                onSelectYear={(y) => setSelectedYear(String(y))}
                onToggleGenre={(g) =>
                  setSelectedGenres((prev) =>
                    prev.includes(g) ? prev.filter((x) => x !== g) : [...prev, g],
                  )
                }
                onContextMenu={(e) => {
                  if (onDiscoverContextMenu) {
                    onDiscoverContextMenu(e, item);
                  } else if (item.in_library_id && onLibraryContextMenu) {
                    onLibraryContextMenu(e, item.in_library_id);
                  } else {
                    setContextMenu({ x: e.clientX, y: e.clientY, item });
                  }
                }}
              />
            );
          })}
        </div>
      )}

      {!isLoading && !error && (
        <PaginationBar
          page={safePage}
          totalPages={totalPages}
          totalItems={totalResults}
          pageSize={36}
          itemCountOnPage={items.length}
          onPageChange={setPage}
        />
      )}

      {contextMenu && (
        <DiscoverContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          title={contextMenu.item.title}
          director={contextMenu.item.director}
          inLibraryId={contextMenu.item.in_library_id}
          inWishlist={contextMenu.item.in_wishlist}
          onClose={() => setContextMenu(null)}
          onOpenDetail={() => openDiscoverItem(contextMenu.item)}
          onOpenLibrary={onOpenMedia}
          onOpenDirector={
            onOpenDirector
              ? (dir) =>
                  onOpenDirector(
                    dir,
                    contextMenu.item.media_type === "book"
                      ? {
                          role: "books",
                          authorId: contextMenu.item.author_ids?.[0],
                        }
                      : undefined,
                  )
              : undefined
          }
          onToggleWishlist={() => toggleWishlist(contextMenu.item)}
        />
      )}
    </div>
  );
}
