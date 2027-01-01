import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  Link2,
  MapPin,
  User,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import {
  findAuthorByName,
  findAuthorFromWorks,
  getAuthorDetails,
  getAuthorWorks,
  normalizeBookTitleKey,
} from "@/lib/books/client";
import { getAllowedBookLanguages, useBookLanguagePrefs } from "@/lib/books/preferences";
import { discoverDetailTargetFromItem } from "@/app/discoverTitleActions";
import { toggleDiscoverItemWishlist } from "@/lib/wishlistActions";
import { rankByQuery } from "@/lib/fuzzy";
import type { DiscoverDetailTarget, DiscoverItem, MediaItem, TorrentItem } from "@/types";
import { MediaCard, mediaFromDiscoverItem } from "@/components/MediaCard";
import { MediaDetailSkeleton } from "@/components/ui/skeleton";
import { DiscoverContextMenu } from "@/components/DiscoverContextMenu";
import { LinkTmdbPersonDialog } from "@/components/LinkTmdbPersonDialog";
import { LinkOpenLibraryAuthorDialog } from "@/components/LinkOpenLibraryAuthorDialog";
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
  const savedRoleKey = "watchflow_person_role_filter_v1";
  const readSavedRole = (name: string): "books" | "directed" | "acted" | "all" | null => {
    try {
      const map = JSON.parse(window.localStorage.getItem(savedRoleKey) || "{}") as Record<
        string,
        string
      >;
      const val = map[name.trim().toLowerCase()];
      if (val === "books" || val === "directed" || val === "acted" || val === "all") {
        return val;
      }
    } catch {
      // ignore storage errors
    }
    return null;
  };
  const writeSavedRole = (name: string, role: "books" | "directed" | "acted" | "all") => {
    try {
      const map = JSON.parse(window.localStorage.getItem(savedRoleKey) || "{}") as Record<
        string,
        string
      >;
      map[name.trim().toLowerCase()] = role;
      window.localStorage.setItem(savedRoleKey, JSON.stringify(map));
    } catch {
      // ignore storage errors
    }
  };
  const [roleFilter, setRoleFilter] = useState<"books" | "directed" | "acted" | "all">(
    () => readSavedRole(personName) ?? preferredRole ?? "all",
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
  const [olLinkOpen, setOlLinkOpen] = useState(false);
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
    queryKey: ["person", "v2", personName],
    queryFn: () => api.getPersonFilmography({ name: personName }),
    staleTime: 30 * 60 * 1000,
    gcTime: 60 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const { data: libraryBooks = [] } = useQuery({
    queryKey: ["media-list", "book", "include-untracked"],
    queryFn: () => api.listMedia({ media_type: "book", include_untracked: true }),
    staleTime: 5 * 60 * 1000,
  });
  const { data: allLibraryItems = [] } = useQuery({
    queryKey: ["media-list", "all", "include-untracked"],
    queryFn: () => api.listMedia({ media_type: "all", include_untracked: true }),
    staleTime: 5 * 60 * 1000,
  });

  const libraryWorkIds = useMemo(() => {
    const lower = personName.trim().toLowerCase();
    if (!lower) return [];
    return libraryBooks
      .filter((b) => {
        if (!b.work_id) return false;
        const authors = (b.director ?? "").split(",").map((s) => s.trim().toLowerCase());
        return authors.includes(lower);
      })
      .map((b) => b.work_id as string);
  }, [libraryBooks, personName]);

  const savedOlAuthorId = profile?.open_library_author_id ?? null;

  const { data: olAuthor, isLoading: olAuthorLoading } = useQuery({
    queryKey: [
      "ol-author-v4",
      personName,
      savedOlAuthorId ?? explicitAuthorId ?? null,
      libraryWorkIds.join(","),
    ],
    queryFn: async () => {
      if (savedOlAuthorId) return getAuthorDetails(savedOlAuthorId);
      if (explicitAuthorId) return getAuthorDetails(explicitAuthorId);
      if (libraryWorkIds.length > 0) {
        const fromWorks = await findAuthorFromWorks(libraryWorkIds, personName).catch(
          () => null,
        );
        if (fromWorks) return fromWorks;
      }
      return findAuthorByName(personName);
    },
    staleTime: 30 * 60 * 1000,
    retry: false,
  });

  const [langPrefs] = useBookLanguagePrefs();
  const allowedLanguages = useMemo(
    () => getAllowedBookLanguages(langPrefs),
    [langPrefs],
  );

  const { data: olWorks = [] } = useQuery({
    queryKey: [
      "ol-author-works-v3",
      olAuthor?.id,
      langPrefs.primaryLanguage,
      langPrefs.secondaryLanguage,
    ],
    queryFn: () =>
      getAuthorWorks(olAuthor!.id, olAuthor!.name, 50, { allowedLanguages }),
    enabled: Boolean(olAuthor?.id),
    staleTime: 30 * 60 * 1000,
    retry: false,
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
    const lowerPerson = personName.trim().toLowerCase();
    const authorNameSet = new Set<string>([lowerPerson]);
    if (olAuthor?.name) authorNameSet.add(olAuthor.name.trim().toLowerCase());
    for (const alt of olAuthor?.alternateNames ?? []) {
      if (alt.trim()) authorNameSet.add(alt.trim().toLowerCase());
    }
    const authorLibBooks = libraryBooks.filter((lib) => {
      const authors = (lib.director ?? "")
        .split(",")
        .map((s) => s.trim().toLowerCase());
      return authors.some((a) => authorNameSet.has(a));
    });

    const STOP_TOKENS = new Set([
      "the", "and", "for", "from", "with", "into", "over", "under", "about",
      "that", "this", "your", "their", "more", "most", "some", "only", "also",
      "very", "like", "make", "know", "good", "best", "true", "dark", "open",
      "real", "free", "long", "high", "deep", "back", "down", "here", "away",
      "home", "days", "year", "years", "time", "times", "life", "lives", "love",
      "book", "books", "world", "story", "stories", "tale", "tales", "note",
      "notes", "essay", "essays", "search", "modern", "history", "selected",
      "complete", "works", "work", "part", "edition", "novel", "mind", "soul",
      "heart", "light", "night", "human", "death", "miss", "mr", "mrs", "srta",
      "saint", "will", "what", "when", "where", "which", "have", "been", "were",
      "just", "even", "than", "then", "they", "them", "self", "last", "first",
    ]);

    const phoneticFold = (tok: string): string =>
      tok
        .replace(/qu/g, "k")
        .replace(/ch/g, "k")
        .replace(/ph/g, "f")
        .replace(/c([eiy])/g, "s$1")
        .replace(/c/g, "k")
        .replace(/y/g, "i")
        .replace(/w/g, "v")
        .replace(/(?:ista|istas|ismo|ist|ion|cion|sions|ment|ness|ity|ies|es|s)$/g, "");

    const charEditDistance = (a: string, b: string): number => {
      if (a === b) return 0;
      if (Math.abs(a.length - b.length) > 2) return 3;
      let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
      for (let i = 1; i <= a.length; i++) {
        const curr = [i];
        for (let j = 1; j <= b.length; j++) {
          curr[j] = Math.min(
            prev[j] + 1,
            curr[j - 1] + 1,
            prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
          );
        }
        prev = curr;
      }
      return prev[b.length];
    };

    const extractMatchTokens = (raw: string): string[] =>
      raw
        .normalize("NFKD")
        .replace(/[\u0300-\u036f\u064B-\u065F\u0670]/g, "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .split(/\s+/)
        .filter((t) => t.length >= 4 && !STOP_TOKENS.has(t));

    const tokensAreCognates = (a: string, b: string): boolean => {
      if (a === b) return true;
      // Only fold Latin words for cross-language cognate checks
      if (!/^[a-z0-9]+$/.test(a) || !/^[a-z0-9]+$/.test(b)) return false;
      const fa = phoneticFold(a);
      const fb = phoneticFold(b);
      if (!fa || !fb) return false;
      if (fa === fb && fa.length >= 4) return true;
      if (fa.length >= 5 && fb.length >= 5) {
        if (fa.startsWith(fb) || fb.startsWith(fa)) return true;
        if (charEditDistance(fa, fb) <= 1) return true;
      }
      return false;
    };

    const seenWorkIds = new Set<string>();
    const seenTitleKeys = new Set<string>();
    const distinctiveTokens: string[] = [];

    const recordBookKeys = (title: string, editionTitle?: string | null, workId?: string | null) => {
      if (workId) seenWorkIds.add(workId);
      const tKey = normalizeBookTitleKey(title);
      if (tKey) seenTitleKeys.add(tKey);
      if (editionTitle) {
        const eKey = normalizeBookTitleKey(editionTitle);
        if (eKey) seenTitleKeys.add(eKey);
      }
      for (const tok of extractMatchTokens(title)) {
        if (!distinctiveTokens.includes(tok)) distinctiveTokens.push(tok);
      }
      if (editionTitle) {
        for (const tok of extractMatchTokens(editionTitle)) {
          if (!distinctiveTokens.includes(tok)) distinctiveTokens.push(tok);
        }
      }
    };

    const isDuplicateOfSeen = (wTitle: string, wId?: string | null): boolean => {
      if (wId && seenWorkIds.has(wId)) return true;
      const key = normalizeBookTitleKey(wTitle);
      if (key && seenTitleKeys.has(key)) return true;
      const wToks = extractMatchTokens(wTitle);
      return wToks.some((wt) =>
        distinctiveTokens.some((dt) => tokensAreCognates(wt, dt)),
      );
    };

    const out: DiscoverItem[] = [];

    // 1. Imported / library books always go first so the user's chosen edition
    // is the canonical card for that title on the author page. Deduplicate
    // library rows with identical work_id or normalized title too (e.g.
    // two editions of "The Undiscovered Self" imported separately).
    for (const lib of authorLibBooks) {
      const tKey = normalizeBookTitleKey(lib.title);
      if (
        (lib.work_id && seenWorkIds.has(lib.work_id)) ||
        (tKey && seenTitleKeys.has(tKey))
      ) {
        continue;
      }
      recordBookKeys(lib.title, lib.edition_title, lib.work_id);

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

    // 2. Append remaining Open Library works in the user's preferred languages
    // without duplicating any already-imported work/edition (including cross-language
    // cognates like "Onze minutos" vs "Eleven Minutes" or "O Alquimista" vs "Alchemist").
    for (const w of olWorks) {
      if (isDuplicateOfSeen(w.title, w.id)) continue;
      seenWorkIds.add(w.id);
      const wKey = normalizeBookTitleKey(w.title);
      if (wKey) seenTitleKeys.add(wKey);

      out.push({
        tmdb_id: 0,
        media_type: "book",
        work_id: w.id,
        title: w.title,
        year: w.firstPublishYear,
        // Use the profile's display name (e.g. "Osho") instead of Open Library's
        // alternate/former name (e.g. "Bhagwan Rajneesh") so all cards match.
        director: personName.trim() || w.authors.join(", ") || olAuthor?.name || personName,
        authors: [personName.trim() || olAuthor?.name || w.authors[0] || personName],
        genres: w.genres,
        runtime: w.pageCount,
        page_count: w.pageCount,
        overview: w.overview || null,
        poster_url: w.coverImage,
        imdb_id: null,
        in_library_id: null,
        on_disk: false,
        track_status: null,
        in_wishlist: false,
        poster_local_path: null,
      });
    }

    return out;
  }, [olWorks, libraryBooks, olAuthor?.name, personName]);

  const isAuthorMode =
    preferredRole === "books" ||
    Boolean(explicitAuthorId) ||
    (!profile && bookItems.length > 0);

  // Merge Author + Director on the same unified person page when TMDB matches a
  // real director (e.g. Andrei Tarkovsky, Robert Bresson, David Lynch, Wim Wenders),
  // while still suppressing bogus actor-only name collisions (e.g. William Shakespeare).
  const hasTmdbDirecting =
    Boolean(profile?.directed_keys?.length) ||
    profile?.department?.toLowerCase() === "directing";
  const effectiveProfile = isAuthorMode && !hasTmdbDirecting ? undefined : profile;

  const localPhotoSrc = localImageUrl(effectiveProfile?.photo_local_path ?? null);
  const localAvatarSrc = localImageUrl(cachedAvatars[personName] ?? null);
  // Both AuthorsView and PersonView prefer the resolved Open Library author
  // photo first for authors (preventing random TMDB name collisions like Osho),
  // then fall back to the verified local/TMDB portrait.
  const heroAvatarSrc =
    isAuthorMode && !hasTmdbDirecting
      ? olAuthor?.photoUrl || localPhotoSrc
      : olAuthor?.photoUrl || localPhotoSrc || localAvatarSrc || effectiveProfile?.profile_url;

  const items = useMemo(() => {
    const byId = new Map<number, MediaItem>();
    const byTmdb = new Map<string, MediaItem>();
    for (const lib of allLibraryItems) {
      byId.set(lib.id, lib);
      if (lib.tmdb_id && lib.tmdb_id > 0) {
        byTmdb.set(`${lib.media_type}:${lib.tmdb_id}`, lib);
      }
    }
    const videoItems = (effectiveProfile?.filmography ?? [])
      .filter((i) => i.media_type !== "book")
      .map((credit) => {
        const lib =
          (credit.in_library_id != null ? byId.get(credit.in_library_id) : undefined) ??
          (credit.tmdb_id > 0 ? byTmdb.get(`${credit.media_type}:${credit.tmdb_id}`) : undefined);
        if (!lib) return credit;
        return {
          ...credit,
          in_library_id: credit.in_library_id ?? lib.id,
          poster_local_path: lib.poster_local_path ?? credit.poster_local_path,
        };
      });
    return [...videoItems, ...bookItems];
  }, [effectiveProfile?.filmography, bookItems, allLibraryItems]);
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
    const saved = readSavedRole(personName);
    if (saved) {
      setRoleFilter(saved);
      return;
    }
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
      queryClient.invalidateQueries({ queryKey: ["ol-author-v4"] }),
      queryClient.invalidateQueries({ queryKey: ["ol-author-works-v3"] }),
      queryClient.invalidateQueries({ queryKey: ["author-avatars-ol-v2"] }),
    ]);
  }

  async function handleUnlinkOpenLibrary() {
    if (profile?.person_id == null) return;
    await api.unlinkPersonOpenLibrary(profile.person_id);
    await invalidatePersonQueries();
    showToast(`Unlinked ${profile.name} from Open Library`);
  }

  async function handleLinkedOpenLibrary(authorId: string) {
    try {
      const CACHE_KEY = "watchflow_author_avatars_v1";
      const cached = JSON.parse(window.localStorage.getItem(CACHE_KEY) || "{}") as Record<
        string,
        string | null
      >;
      delete cached[personName];
      window.localStorage.setItem(CACHE_KEY, JSON.stringify(cached));
    } catch {
      // ignore storage errors
    }
    await invalidatePersonQueries();
    showToast(`Linked ${profile?.name ?? personName} to Open Library (${authorId})`);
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
    await api.unlinkPersonTmdb(profile.person_id);
    await invalidatePersonQueries();
    showToast(`Unlinked ${profile.name} from TMDB`);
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
    ? personName.trim() || olAuthor?.name || effectiveProfile?.name || personName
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
                      onClick={() => setLinkOpen(true)}
                      title={`Change or unlink TMDB person (#${effectiveProfile.tmdb_person_id})`}
                    >
                      <Link2 className="h-3 w-3" />
                      Fix match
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
              {profile?.person_id != null &&
                (profile.open_library_author_id ? (
                  <>
                    <Badge variant="secondary">Open Library linked</Badge>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-xs"
                      onClick={() => setOlLinkOpen(true)}
                      title={`Change or unlink Open Library author (${profile.open_library_author_id})`}
                    >
                      <Link2 className="h-3 w-3" />
                      Fix match
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setOlLinkOpen(true)}
                  >
                    <Link2 className="h-3.5 w-3.5" />
                    Fix match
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
              onChange={(e) => {
                const next = e.target.value as "books" | "directed" | "acted" | "all";
                setRoleFilter(next);
                writeSavedRole(personName, next);
              }}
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
        <>
          <LinkTmdbPersonDialog
            open={linkOpen}
            onOpenChange={setLinkOpen}
            personId={profile.person_id}
            initialQuery={profile.name}
            currentTmdbId={profile.tmdb_person_id}
            onLinked={handleLinked}
            onUnlink={handleUnlink}
          />
          <LinkOpenLibraryAuthorDialog
            open={olLinkOpen}
            onOpenChange={setOlLinkOpen}
            personId={profile.person_id}
            initialQuery={profile.name}
            currentAuthorId={profile.open_library_author_id}
            onLinked={handleLinkedOpenLibrary}
            onUnlink={handleUnlinkOpenLibrary}
          />
        </>
      )}
    </div>
  );
}
