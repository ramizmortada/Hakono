import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  Link2,
  Loader2,
  MapPin,
  Unlink,
  User,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import { findAuthorByName, getAuthorDetails, getAuthorWorks } from "@/lib/books/client";
import { discoverDetailTargetFromItem } from "@/app/discoverTitleActions";
import { toggleDiscoverItemWishlist } from "@/lib/wishlistActions";
import { rankByQuery } from "@/lib/fuzzy";
import type { DiscoverDetailTarget, DiscoverItem, TorrentItem } from "@/types";
import { MediaCard, mediaFromDiscoverItem } from "@/components/MediaCard";
import { MediaDetailSkeleton } from "@/components/ui/skeleton";
import { DiscoverContextMenu } from "@/components/DiscoverContextMenu";
import { LinkTmdbPersonDialog } from "@/components/LinkTmdbPersonDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ClearFiltersButton } from "@/components/ui/clear-filters-button";
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { PaginationBar } from "@/components/ui/pagination-bar";
import { Select } from "@/components/ui/select";
import {
  StorageFilterSelect,
  type StorageFilter,
} from "@/components/ui/storage-filter-select";
import { StatusFilterSelect } from "@/components/ui/status-filter-select";
import { Toast, useToast } from "@/components/ui/toast";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";
import { matchesStatusFilter } from "@/lib/mediaStatus";

type PersonFilmographySort =
  | "year_desc"
  | "year_asc"
  | "title_asc"
  | "title_desc"
  | "library_first";

interface PersonViewProps {
  personName: string;
  preferredRole?: "books" | "directed" | "acted";
  explicitAuthorId?: string;
  mediaType: "all" | "movie" | "tv" | "book";
  searchQuery?: string;
  onSearchChange?: (q: string) => void;
  page?: number;
  onPageChange?: (page: number) => void;
  onBack: () => void;
  onOpenMedia: (id: number) => void;
  onOpenDiscoverDetail: (target: DiscoverDetailTarget) => void;
  onLibraryContextMenu?: (e: React.MouseEvent, mediaId: number) => void;
  onDiscoverContextMenu?: (e: React.MouseEvent, item: DiscoverItem) => void;
}

export function PersonView({
  personName,
  preferredRole,
  explicitAuthorId,
  mediaType: _mediaType,
  searchQuery: controlledSearch,
  onSearchChange,
  page: controlledPage,
  onPageChange,
  onBack,
  onOpenMedia,
  onOpenDiscoverDetail,
  onLibraryContextMenu,
  onDiscoverContextMenu,
}: PersonViewProps) {
  const queryClient = useQueryClient();
  const [storageFilter, setStorageFilter] = useState<StorageFilter>("all");
  const [roleFilter, setRoleFilter] = useState<"books" | "directed" | "acted" | "all">(
    preferredRole ?? "all",
  );
  const [sortBy, setSortBy] = useState<PersonFilmographySort>("year_desc");
  const [trackStatusFilter, setTrackStatusFilter] = useState<string>("all");
  const [selectedGenres, setSelectedGenres] = useState<string[]>([]);
  const [selectedYear, setSelectedYear] = useState<string>("all");
  const [localSearchQuery, setLocalSearchQuery] = useState("");
  const searchQuery = controlledSearch ?? localSearchQuery;
  const setSearchQuery = onSearchChange ?? setLocalSearchQuery;
  const [localPage, setLocalPage] = useState(1);
  const page = controlledPage ?? localPage;
  const setPage = (nextPage: number) => {
    if (onPageChange) onPageChange(nextPage);
    else setLocalPage(nextPage);
  };
  const pageSize = 36;
  const [linkOpen, setLinkOpen] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    item: DiscoverItem;
  } | null>(null);
  const { toast, showToast } = useToast(2600);

  const {
    data: profile,
    isLoading,
    isError,
    error,
  } = useQuery({
    queryKey: ["person", "v1", personName],
    queryFn: () => api.getPersonFilmography({ name: personName }),
    staleTime: 30 * 60 * 1000,
    gcTime: 60 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const { data: olAuthor, isLoading: olAuthorLoading } = useQuery({
    queryKey: ["ol-author", personName, explicitAuthorId ?? null],
    queryFn: () =>
      explicitAuthorId
        ? getAuthorDetails(explicitAuthorId)
        : findAuthorByName(personName),
    staleTime: 30 * 60 * 1000,
    retry: false,
  });

  const { data: olWorks = [] } = useQuery({
    queryKey: ["ol-author-works-v2", olAuthor?.id],
    queryFn: () => getAuthorWorks(olAuthor!.id, olAuthor!.name, 50),
    enabled: Boolean(olAuthor?.id),
    staleTime: 30 * 60 * 1000,
    retry: false,
  });

  const { data: libraryBooks = [] } = useQuery({
    queryKey: ["media-list", "book"],
    queryFn: () => api.listMedia({ media_type: "book" }),
    staleTime: 5 * 60 * 1000,
  });

  const { data: qbtTorrents = [] } = useQuery({
    queryKey: ["qbt-torrents"],
    queryFn: api.qbtListTorrents,
    retry: false,
  });

  const { data: cachedAvatars = {} } = useQuery({
    queryKey: ["director-avatars", [personName]],
    queryFn: () => api.getDirectorAvatars([personName]),
    staleTime: 30 * 60 * 1000,
  });

  const bookItems = useMemo<DiscoverItem[]>(() => {
    const byWorkId = new Map(
      libraryBooks.filter((b) => b.work_id).map((b) => [b.work_id as string, b]),
    );
    const byTitle = new Map(
      libraryBooks.map((b) => [b.title.trim().toLowerCase(), b]),
    );
    const seenWorkIds = new Set<string>();
    const seenTitles = new Set<string>();
    const out: DiscoverItem[] = [];

    for (const w of olWorks) {
      const normTitle = w.title.trim().toLowerCase();
      if (seenWorkIds.has(w.id) || (normTitle && seenTitles.has(normTitle))) {
        continue;
      }
      seenWorkIds.add(w.id);
      if (normTitle) seenTitles.add(normTitle);
      const lib = byWorkId.get(w.id) ?? byTitle.get(normTitle);
      out.push({
        tmdb_id: 0,
        media_type: "book",
        work_id: w.id,
        title: lib?.edition_title || w.title,
        year: w.firstPublishYear,
        director: w.authors.join(", ") || olAuthor?.name || personName,
        authors: w.authors.length > 0 ? w.authors : [olAuthor?.name || personName],
        genres: w.genres,
        runtime: lib?.page_count ?? w.pageCount,
        page_count: lib?.page_count ?? w.pageCount,
        overview: w.overview || null,
        poster_url: lib?.poster_local_path || w.coverImage,
        imdb_id: null,
        in_library_id: lib?.id ?? null,
        on_disk: (lib?.file_count ?? 0) > 0,
        track_status: lib?.track_status ?? null,
        want_to_watch: lib?.want_to_watch,
        planned_priority: lib?.planned_priority ?? null,
        tier: lib?.tier ?? null,
        in_wishlist: false,
        poster_local_path: lib?.poster_local_path ?? null,
      });
    }

    const lowerPerson = personName.trim().toLowerCase();
    for (const lib of libraryBooks) {
      if (lib.work_id && seenWorkIds.has(lib.work_id)) continue;
      const authors = (lib.director ?? "")
        .split(",")
        .map((s) => s.trim().toLowerCase());
      if (!authors.includes(lowerPerson)) continue;
      out.push({
        tmdb_id: 0,
        media_type: "book",
        work_id: lib.work_id ?? null,
        title: lib.edition_title || lib.title,
        year: lib.year,
        director: lib.director,
        genres: lib.genres,
        runtime: lib.page_count ?? lib.runtime,
        page_count: lib.page_count ?? lib.runtime,
        overview: lib.overview,
        poster_url: lib.poster_local_path,
        imdb_id: null,
        in_library_id: lib.id,
        on_disk: lib.file_count > 0,
        track_status: lib.track_status ?? null,
        want_to_watch: lib.want_to_watch,
        planned_priority: lib.planned_priority ?? null,
        tier: lib.tier ?? null,
        in_wishlist: false,
        poster_local_path: lib.poster_local_path,
      });
    }
    return out;
  }, [olWorks, libraryBooks, olAuthor?.name, personName]);

  const isAuthorMode =
    preferredRole === "books" ||
    Boolean(explicitAuthorId) ||
    (!profile && bookItems.length > 0);

  // When opened as an Author, keep the page focused on the Author & their books
  // so TMDB actor/cameo collisions (e.g. "Acted In" for William Shakespeare) never appear.
  const effectiveProfile = isAuthorMode ? undefined : profile;

  const localPhotoSrc = localImageUrl(effectiveProfile?.photo_local_path ?? null);
  const localAvatarSrc = localImageUrl(cachedAvatars[personName] ?? null);
  const heroAvatarSrc = isAuthorMode
    ? olAuthor?.photoUrl || localPhotoSrc || effectiveProfile?.profile_url || localAvatarSrc
    : localPhotoSrc || effectiveProfile?.profile_url || olAuthor?.photoUrl || localAvatarSrc;

  const items = useMemo(
    () => [...(effectiveProfile?.filmography ?? []), ...bookItems],
    [effectiveProfile?.filmography, bookItems],
  );
  const directedSet = useMemo(
    () => new Set(effectiveProfile?.directed_keys ?? []),
    [effectiveProfile?.directed_keys],
  );
  const actedSet = useMemo(
    () => new Set(effectiveProfile?.acted_keys ?? []),
    [effectiveProfile?.acted_keys],
  );

  useEffect(() => {
    setStorageFilter("all");
    setTrackStatusFilter("all");
    setSelectedGenres([]);
    setSelectedYear("all");
    setSearchQuery("");
    setPage(1);
    setLinkOpen(false);
  }, [personName]);

  useEffect(() => {
    if (preferredRole === "books") {
      setRoleFilter("books");
      return;
    }
    if (preferredRole === "directed" || preferredRole === "acted") {
      setRoleFilter(preferredRole);
      return;
    }
    if (!profile) {
      if (bookItems.length > 0) setRoleFilter("books");
      return;
    }
    const isActorDept = profile.department?.toLowerCase() === "actor";
    const actedLen = profile.acted_keys?.length ?? 0;
    const directedLen = profile.directed_keys?.length ?? 0;
    if (bookItems.length > 0 && directedLen === 0 && actedLen === 0) {
      setRoleFilter("books");
    } else if (isActorDept && actedLen > 0) {
      setRoleFilter("acted");
    } else if (directedLen > 0) {
      setRoleFilter("directed");
    } else if (actedLen > 0) {
      setRoleFilter("acted");
    } else if (bookItems.length > 0) {
      setRoleFilter("books");
    } else {
      setRoleFilter("all");
    }
  }, [profile, bookItems.length, preferredRole]);

  async function invalidatePersonQueries() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["person"] }),
      queryClient.invalidateQueries({
        queryKey: ["person-list-backdrop-filmography"],
      }),
      queryClient.invalidateQueries({ queryKey: ["director-avatars"] }),
      queryClient.invalidateQueries({ queryKey: ["tmdb-people-search"] }),
    ]);
  }

  const findInDownloads = (item: DiscoverItem): TorrentItem | undefined => {
    if (item.tmdb_id <= 0) return undefined;
    return qbtTorrents.find(
      (t) =>
        t.is_media &&
        t.tmdb_id === item.tmdb_id &&
        t.media_type === item.media_type,
    );
  };

  const genreOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const i of items) {
      for (const g of i.genres) {
        counts.set(g, (counts.get(g) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [items]);

  const availableYears = useMemo(
    () =>
      Array.from(
        new Set(
          items
            .map((i) => i.year)
            .filter((y): y is number => y !== null && y > 0),
        ),
      ).sort((a, b) => b - a),
    [items],
  );

  const filteredItems = useMemo(() => {
    // Mirrors the backend role-key format for local titles:
    // {media_type}-{tmdb_id|imdb_id|local media id}.
    const itemRoleKey = (i: DiscoverItem) =>
      `${i.media_type}-${
        i.tmdb_id > 0
          ? i.tmdb_id
          : (i.imdb_id ?? i.in_library_id ?? i.title.toLowerCase())
      }`;
    const hasAnyDirected = items.some((i) => directedSet.has(itemRoleKey(i)));
    const hasAnyActed = items.some((i) => actedSet.has(itemRoleKey(i)));
    const list = items.filter((i) => {
      const key = itemRoleKey(i);
      if (roleFilter === "books" && i.media_type !== "book") {
        return false;
      }
      if (roleFilter === "directed" && (i.media_type === "book" || (hasAnyDirected && !directedSet.has(key)))) {
        return false;
      }
      if (roleFilter === "acted" && (i.media_type === "book" || (hasAnyActed && !actedSet.has(key)))) {
        return false;
      }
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

      if (selectedGenres.length > 0 && !selectedGenres.every((g) => i.genres.includes(g))) {
        return false;
      }
      if (selectedYear !== "all") {
        if (/^\d{4}s$/.test(selectedYear)) {
          const dec = Number(selectedYear.slice(0, 4));
          if (i.year === null || i.year < dec || i.year > dec + 9) return false;
        } else if (i.year !== Number(selectedYear)) {
          return false;
        }
      }
      return true;
    });

    const sorted = [...list].sort((a, b) => {
      switch (sortBy) {
        case "year_asc":
          return (a.year ?? 0) - (b.year ?? 0) || a.title.localeCompare(b.title);
        case "title_asc":
          return a.title.localeCompare(b.title);
        case "title_desc":
          return b.title.localeCompare(a.title);
        case "library_first":
          return (
            Number(Boolean(b.on_disk)) - Number(Boolean(a.on_disk)) ||
            (b.year ?? 0) - (a.year ?? 0) ||
            a.title.localeCompare(b.title)
          );
        case "year_desc":
        default:
          return (b.year ?? 0) - (a.year ?? 0) || a.title.localeCompare(b.title);
      }
    });
    if (!searchQuery.trim()) return sorted;
    // Relevance first; the selected sort stays as the tie-break.
    return rankByQuery(sorted, searchQuery, (i) => ({ title: i.title })).map(
      (r) => r.item,
    );
  }, [
    items,
    qbtTorrents,
    storageFilter,
    trackStatusFilter,
    roleFilter,
    directedSet,
    actedSet,
    searchQuery,
    selectedGenres,
    selectedYear,
    sortBy,
  ]);

  const hasActiveFilters =
    storageFilter !== "all" ||
    roleFilter !== "all" ||
    trackStatusFilter !== "all" ||
    selectedGenres.length > 0 ||
    selectedYear !== "all" ||
    searchQuery.trim() !== "";

  function clearFilters() {
    setStorageFilter("all");
    setRoleFilter("all");
    setTrackStatusFilter("all");
    setSelectedGenres([]);
    setSelectedYear("all");
    setSearchQuery("");
  }

  const prevPersonFilterKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const key = JSON.stringify([personName, storageFilter, trackStatusFilter, roleFilter, searchQuery, selectedGenres, selectedYear, sortBy]);
    if (prevPersonFilterKeyRef.current === null) {
      prevPersonFilterKeyRef.current = key;
      return;
    }
    if (prevPersonFilterKeyRef.current !== key) {
      prevPersonFilterKeyRef.current = key;
      setPage(1);
    }
  }, [personName, storageFilter, trackStatusFilter, roleFilter, searchQuery, selectedGenres, selectedYear, sortBy]);

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedItems = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredItems.slice(start, start + pageSize);
  }, [filteredItems, safePage, pageSize]);

  async function toggleWishlist(item: DiscoverItem) {
    await toggleDiscoverItemWishlist(item);
    showToast(
      item.in_wishlist
        ? `Removed "${item.title}" from Notifying`
        : `Added "${item.title}" to Notifying`,
    );
    queryClient.invalidateQueries({ queryKey: ["want-to-download"] });
    queryClient.invalidateQueries({ queryKey: ["person"] });
  }

  async function handleUnlink() {
    if (profile?.person_id == null) return;
    setUnlinking(true);
    try {
      await api.unlinkPersonTmdb(profile.person_id);
      await invalidatePersonQueries();
      showToast(`Unlinked ${profile.name} from TMDB`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setUnlinking(false);
    }
  }

  async function handleLinked() {
    await invalidatePersonQueries();
    if (profile) showToast(`Linked ${profile.name} to TMDB`);
  }

  const openDiscoverItem = (item: DiscoverItem) => {
    onOpenDiscoverDetail(
      discoverDetailTargetFromItem(item, {
        director: item.director ?? profile?.name ?? personName,
      }),
    );
  };

  if (isLoading && olAuthorLoading) {
    return <MediaDetailSkeleton />;
  }

  const hasAnyPersonData = Boolean(effectiveProfile) || Boolean(olAuthor) || bookItems.length > 0;
  if (!hasAnyPersonData && isError) {
    return (
      <div className="space-y-4">
        <Button variant="secondary" size="sm" onClick={onBack}>
          <ArrowLeft className="h-4 w-4" />
          Back
        </Button>
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-6 text-sm text-red-300">
          {error instanceof Error ? error.message : String(error ?? "Person not found")}
        </div>
      </div>
    );
  }

  const displayName = isAuthorMode
    ? olAuthor?.name ?? effectiveProfile?.name ?? personName
    : effectiveProfile?.name ?? olAuthor?.name ?? personName;
  const displayBio = isAuthorMode
    ? olAuthor?.bio || effectiveProfile?.biography || null
    : effectiveProfile?.biography || olAuthor?.bio || null;
  const displayBirthday = isAuthorMode
    ? olAuthor?.birthDate || effectiveProfile?.birthday || null
    : effectiveProfile?.birthday || olAuthor?.birthDate || null;

  return (
    <div className="space-y-6">
      <Toast message={toast} />

      {/* Person Hero */}
      <div className="relative rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 md:p-8">
        <div className="flex flex-col gap-6 md:flex-row">
          <div className="aspect-[2/3] w-36 shrink-0 self-start overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-zinc-900 shadow-xl">
            {heroAvatarSrc ? (
              <img
                src={heroAvatarSrc}
                alt={displayName}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]">
                <User className="h-10 w-10 opacity-40" />
              </div>
            )}
          </div>

          <div className="flex-1 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              {(isAuthorMode || olAuthor || bookItems.length > 0) && (
                <Badge variant="secondary">Author</Badge>
              )}
              {effectiveProfile?.department && (
                <Badge variant="secondary">
                  {effectiveProfile.department.toLowerCase() === "directing"
                    ? "Director"
                    : effectiveProfile.department.toLowerCase() === "acting"
                      ? "Actor"
                      : effectiveProfile.department}
                </Badge>
              )}
              <Badge variant="outline">
                {items.length} {items.length === 1 ? "Title" : "Titles"}
              </Badge>
              {effectiveProfile &&
                effectiveProfile.person_id != null &&
                (effectiveProfile.tmdb_person_id != null ? (
                  <>
                    <Badge variant="secondary">TMDB linked</Badge>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-xs"
                      disabled={unlinking}
                      onClick={handleUnlink}
                      title="Unlink this person from their TMDB profile"
                    >
                      {unlinking ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Unlink className="h-3 w-3" />
                      )}
                      Unlink
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setLinkOpen(true)}
                  >
                    <Link2 className="h-3.5 w-3.5" />
                    Link to TMDB person
                  </Button>
                ))}
            </div>
            <h1 className="text-3xl font-medium tracking-tight">{displayName}</h1>
            {(displayBirthday || profile?.place_of_birth) && (
              <div className="flex flex-wrap items-center gap-3 text-xs text-[hsl(var(--muted-foreground))]">
                {displayBirthday && <span>Born {displayBirthday}</span>}
                {profile?.place_of_birth && (
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="h-3 w-3" />
                    {profile.place_of_birth}
                  </span>
                )}
              </div>
            )}
            {displayBio && (
              <p className="max-w-3xl text-sm leading-relaxed text-zinc-300 line-clamp-5">
                {displayBio}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Filmography Filters */}
      <div className="flex flex-wrap items-center justify-start gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
            {filteredItems.length} title{filteredItems.length === 1 ? "" : "s"}
          </span>

          {(bookItems.length > 0 || directedSet.size > 0 || actedSet.size > 0) && (
            <Select
              size="sm"
              value={roleFilter}
              onChange={(e) =>
                setRoleFilter(e.target.value as "books" | "directed" | "acted" | "all")
              }
              className="w-36"
            >
              {bookItems.length > 0 && (
                <option value="books">Books ({bookItems.length})</option>
              )}
              {directedSet.size > 0 && (
                <option value="directed">Directed ({directedSet.size})</option>
              )}
              {actedSet.size > 0 && (
                <option value="acted">Acted In ({actedSet.size})</option>
              )}
              <option value="all">All ({items.length})</option>
            </Select>
          )}

          <StorageFilterSelect
            value={storageFilter}
            onChange={setStorageFilter}
            align="right"
          />

          <StatusFilterSelect
            value={trackStatusFilter}
            onChange={setTrackStatusFilter}
            mediaType="all"
          />

          <Select
            size="sm"
            align="right"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as PersonFilmographySort)}
            className="w-44"
            icons={{
              year_desc: <ArrowDownWideNarrow className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              year_asc: <ArrowDownWideNarrow className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              title_asc: <ArrowDownWideNarrow className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              title_desc: <ArrowDownWideNarrow className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              library_first: <ArrowDownWideNarrow className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
            }}
          >
            <option value="year_desc">Sort: Newest First</option>
            <option value="year_asc">Sort: Oldest First</option>
            <option value="title_asc">Sort: Title (A–Z)</option>
            <option value="title_desc">Sort: Title (Z–A)</option>
            <option value="library_first">Sort: On Disk First</option>
          </Select>

          <GenreMultiSelect
            selected={selectedGenres}
            onChange={setSelectedGenres}
            options={genreOptions}
            align="right"
          />

          <YearDecadePicker
            value={selectedYear}
            onChange={setSelectedYear}
            availableYears={availableYears}
            align="right"
          />

          {hasActiveFilters && <ClearFiltersButton onClick={clearFilters} />}
        </div>
      </div>

      {/* Filmography Grid */}
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
        {paginatedItems.map((item, idx) => {
          const key = `${item.media_type}-${item.imdb_id ?? item.tmdb_id}-${item.in_library_id ?? idx}-${idx}`;
          return (
            <MediaCard
              key={key}
              media={mediaFromDiscoverItem(item)}
              downloadMatch={findInDownloads(item)}
              selectedGenres={selectedGenres}
              onSelect={() => openDiscoverItem(item)}
              onSelectYear={(y) =>
                setSelectedYear((prev) => (prev === String(y) ? "all" : String(y)))
              }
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

      {filteredItems.length > 0 && (
        <PaginationBar
          page={safePage}
          totalPages={totalPages}
          totalItems={filteredItems.length}
          pageSize={pageSize}
          onPageChange={setPage}
        />
      )}

      {contextMenu && (
        <DiscoverContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          title={contextMenu.item.title}
          inLibraryId={contextMenu.item.in_library_id}
          inWishlist={contextMenu.item.in_wishlist}
          onClose={() => setContextMenu(null)}
          onOpenDetail={() => openDiscoverItem(contextMenu.item)}
          onOpenLibrary={onOpenMedia}
          onToggleWishlist={() => toggleWishlist(contextMenu.item)}
        />
      )}

      {profile?.person_id != null && (
        <LinkTmdbPersonDialog
          open={linkOpen}
          onOpenChange={setLinkOpen}
          personId={profile.person_id}
          initialQuery={profile.name}
          onLinked={handleLinked}
        />
      )}
    </div>
  );
}
