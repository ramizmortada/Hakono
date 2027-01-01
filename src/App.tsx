import {
  Suspense,
  lazy,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Update } from "@tauri-apps/plugin-updater";
import {
  autoScannedCompletedHashes,
  inProgressHashes,
} from "@/components/downloads/downloadsViewHelpers";
import { api } from "@/lib/api";
import {
  openInPlayer,
  type PlaybackMeta,
  type QuickPlayContext,
} from "@/lib/playback";
import type {
  DiscoverDetailTarget,
  DiscoverItem,
  ListMediaInput,
  MediaItem,
  MediaQuery,
  ScanResult,
  Tier,
} from "@/types";
import { ToastHost } from "@/components/ui/toast";
import { collectVisibleAvailabilityTargets } from "@/lib/visibleAvailability";
import { runPageAvailabilityRecheck } from "@/lib/useTitleAvailability";
import { isKeyCaptureActive } from "@/lib/ui/keyCapture";
import type { StorageFilter } from "@/components/ui/storage-filter-select";
import {
  DiaryPageSkeleton,
  EntriesPageSkeleton,
  MediaDetailSkeleton,
  MediaGridSkeleton,
  SettingsSkeleton,
} from "@/components/ui/skeleton";
import type { SortDirection, SortField } from "@/lib/mediaSort";
import { isTrackedItem } from "@/lib/mediaStatus";
const MediaDetailView = lazy(() =>
  import("@/components/MediaDetailView").then((m) => ({ default: m.MediaDetailView })),
);
const CustomTitleDraftPage = lazy(() =>
  import("@/components/CustomTitleDraftPage").then((m) => ({
    default: m.CustomTitleDraftPage,
  })),
);
import type { TitleEditRequest } from "@/components/MediaDetailView";
const SettingsView = lazy(() =>
  import("@/components/SettingsView").then((m) => ({ default: m.SettingsView })),
);
const ColorDebuggerView = lazy(() =>
  import("@/components/ColorDebuggerView").then((m) => ({ default: m.ColorDebuggerView })),
);
const CommandSearch = lazy(() =>
  import("@/components/CommandSearch").then((m) => ({ default: m.CommandSearch })),
);
import { ListsView } from "@/components/ListsView";
import { ListDetailView } from "@/components/ListDetailView";
import { StatsView } from "@/components/StatsView";
const EntryComposerDialog = lazy(() =>
  import("@/components/EntryComposerDialog").then((m) => ({ default: m.EntryComposerDialog })),
);
import { AddTitleFolderDialog } from "@/components/AddTitleFolderDialog";
const AiAdvisorSidebar = lazy(() =>
  import("@/components/AiAdvisorSidebar").then((m) => ({ default: m.AiAdvisorSidebar })),
);
const DownloadsView = lazy(() =>
  import("@/components/DownloadsView").then((m) => ({ default: m.DownloadsView })),
);
const DiscoverView = lazy(() =>
  import("@/components/DiscoverView").then((m) => ({ default: m.DiscoverView })),
);
const PersonView = lazy(() =>
  import("@/components/PersonView").then((m) => ({ default: m.PersonView })),
);
const DirectorsView = lazy(() =>
  import("@/components/DirectorsView").then((m) => ({ default: m.DirectorsView })),
);
const AuthorsView = lazy(() =>
  import("@/components/AuthorsView").then((m) => ({ default: m.AuthorsView })),
);
const WantToDownloadView = lazy(() =>
  import("@/components/WantToDownloadView").then((m) => ({ default: m.WantToDownloadView })),
);
const DiaryView = lazy(() =>
  import("@/components/DiaryView").then((m) => ({ default: m.DiaryView })),
);
const EntriesView = lazy(() =>
  import("@/components/EntriesView").then((m) => ({ default: m.EntriesView })),
);
const ShareStudioPage = lazy(() =>
  import("@/components/ShareStudioPage").then((m) => ({ default: m.ShareStudioPage })),
);
import type { ShareTarget } from "@/lib/shareImage";
import type { EntryComposerTarget } from "@/components/EntryComposerDialog";
import { cn } from "@/lib/utils";
import PlayerWindow from "@/components/player/PlayerWindow";
import PlayerChromeOverlay from "@/components/player/PlayerChromeOverlay";
import SeekPreviewOverlay from "@/components/player/SeekPreviewOverlay";
import { AppTitleBar } from "@/app/AppTitleBar";
import { AppSidebar } from "@/app/AppSidebar";
import { AppTopBar } from "@/app/AppTopBar";
import { HomePage } from "@/app/HomePage";
import { LibraryPage } from "@/app/LibraryPage";
import { AppContextMenu } from "@/app/AppContextMenu";
import {
  AppDialogs,
  AddToListPrompt,
  UpdateAvailableDialog,
  DeleteDiskDialog,
  type CreateCustomTitleRequest,
} from "@/app/AppDialogs";
import { FloatingActionBar } from "@/app/FloatingActionBar";
import {
  PaginationFooterProvider,
  usePaginationFooterState,
} from "@/components/ui/pagination-bar";
import { NoticeToast } from "@/app/NoticeToast";
import { ImportProgressToast } from "@/app/ImportProgressToast";
import { AI_MOOD_NOTICE_MS } from "@/app/noticeChannel";
import { useNoticeChannel } from "@/app/useNoticeChannel";
import {
  FILTERS_STORAGE_KEY,
  LAST_PAGE_KEY,
  loadDownloadsTypeFilter,
  loadLastPage,
  loadSavedFilters,
  type DownloadsTypeFilter,
  type MediaTypeFilter,
  type NavEntry,
  type NavTab,
  type SavedFilters,
  type ViewMode,
} from "@/app/appHelpers";
import {
  applyPresenceFilter,
  buildLibraryQuery,
  computeSearchScores,
  createWishlistKeySet,
  deriveCountrySelectOptions,
  deriveFilterOptions,
  deriveHomeSections,
  deriveLanguageSelectOptions,
  deriveMoodCounts,
  derivePriorityCounts,
  deriveSidebarCounts,
  deriveTierCounts,
  filterLibraryItems,
  filterSearchableItems,
  findDownloadTorrentForItem,
  hasActiveLibraryFilters,
  incompleteTorrentPrefixes,
  LIBRARY_PAGE_SIZE,
  paginateLibraryItems,
  sortLibraryItems,
} from "@/app/libraryViewModel";
import { useLibrarySelection } from "@/app/useLibrarySelection";
import { useSelectionDismiss } from "@/lib/useSelectionDismiss";
import { useAppEventListeners } from "@/app/useAppEventListeners";
import type { SettingsFocusSection } from "@/app/appEventPolicy";
import {
  discoverLibraryRefFromTarget,
  resolveDiscoverLibraryId,
  type ContextMenuRequest,
} from "@/app/discoverTitleActions";

export function App() {
  const queryClient = useQueryClient();
  const paginationFooter = usePaginationFooterState();
  const initialFilters = useMemo(() => loadSavedFilters(), []);
  const initialPage = useMemo(() => loadLastPage(initialFilters.tab), [initialFilters.tab]);

  const [tab, setTab] = useState<NavTab>(initialPage.tab);
  const [mediaTypeFilter, setMediaTypeFilter] = useState<MediaTypeFilter>(
    initialFilters.mediaTypeFilter,
  );
  // The sidebar Movies / Shows entries open the plain library page for that
  // type without touching the header media-type filter.
  const [libraryType, setLibraryType] = useState<MediaTypeFilter>(
    initialFilters.libraryType,
  );
  const [selectedId, setSelectedId] = useState<number | null>(initialPage.selectedId);
  const [targetLogId, setTargetLogId] = useState<number | null>(null);
  const [discoverDetailTarget, setDiscoverDetailTarget] =
    useState<DiscoverDetailTarget | null>(initialPage.discoverDetailTarget);
  const [directorTarget, setDirectorTarget] = useState<string | null>(initialPage.directorTarget);
  const [personContext, setPersonContext] = useState<{
    role?: "books" | "directed" | "acted";
    authorId?: string;
  } | null>(null);
  const [shareCardTarget, setShareCardTarget] = useState<ShareTarget | null>(null);
  const [navHistory, setNavHistory] = useState<NavEntry[]>(() => {
    if (
      initialPage.selectedId !== null ||
      initialPage.discoverDetailTarget !== null ||
      initialPage.directorTarget !== null
    ) {
      return [
        {
          tab: initialPage.tab,
          selectedId: null,
          discoverDetailTarget: null,
          directorTarget: null,
          scrollTop: 0,
        },
        initialPage,
      ];
    }
    return [initialPage];
  });
  const [navIndex, setNavIndex] = useState(() =>
    initialPage.selectedId !== null ||
    initialPage.discoverDetailTarget !== null ||
    initialPage.directorTarget !== null
      ? 1
      : 0,
  );
  const [notifOpen, setNotifOpen] = useState(false);
  const [checkingNotifications, setCheckingNotifications] = useState(false);
  const notifRef = useRef<HTMLDivElement>(null);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [addProfileOpen, setAddProfileOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [switchingProfile, setSwitchingProfile] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const scrollPositionsRef = useRef<Record<string, number>>({});
  const [settingsSection, setSettingsSection] = useState<SettingsFocusSection | null>(null);
  const [selectedListId, setSelectedListId] = useState<number | null>(null);
  const [listTagFilter, setListTagFilter] = useState<string[]>([]);
  const { data: customListsForHeader = [] } = useQuery({
    queryKey: ["custom-lists"],
    queryFn: () => api.listCustomLists(),
    enabled: tab === "lists",
  });
  const activeListSummary = useMemo(
    () =>
      selectedListId !== null
        ? customListsForHeader.find((l) => l.id === selectedListId) ?? null
        : null,
    [customListsForHeader, selectedListId],
  );
  const [addToListTarget, setAddToListTarget] = useState<{
    items: ListMediaInput[];
    titleLabel?: string;
  } | null>(null);
  const [downloadsSearch, setDownloadsSearch] = useState("");
  const [downloadsTypeFilter, setDownloadsTypeFilter] = useState<DownloadsTypeFilter>(
    loadDownloadsTypeFilter,
  );
  const [wishlistSearch, setWishlistSearch] = useState("");
  const [discoverQuery, setDiscoverQuery] = useState("");
  const [discoverSubmitted, setDiscoverSubmitted] = useState("");
  const [directorsSearch, setDirectorsSearch] = useState("");
  const [authorsSearch, setAuthorsSearch] = useState("");
  const [personSearch, setPersonSearch] = useState("");
  const [diarySearch, setDiarySearch] = useState("");
  const [entriesSearch, setEntriesSearch] = useState("");
  const [listsSearch, setListsSearch] = useState("");
  const [listDetailSearch, setListDetailSearch] = useState("");
  const discoverYearNonceRef = useRef(0);
  const [discoverYearRequest, setDiscoverYearRequest] = useState<{
    year: string;
    nonce: number;
  } | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    const saved = localStorage.getItem("watchflow_card_size");
    return saved === "table" ? "table" : "medium";
  });
  const [dimWatched, setDimWatched] = useState<boolean>(() => {
    return localStorage.getItem("watchflow_dim_watched") === "true";
  });

  function toggleDimWatched() {
    setDimWatched((prev) => {
      const next = !prev;
      localStorage.setItem("watchflow_dim_watched", String(next));
      return next;
    });
  }

  function updateViewMode(mode: ViewMode) {
    setViewMode(mode);
    localStorage.setItem("watchflow_card_size", mode);
  }

  const [cmdOpen, setCmdOpen] = useState(false);
  const [scanTarget, setScanTarget] = useState<"movie" | "tv" | "book" | "all" | null>(null);
  const scanning = scanTarget !== null;
  const silentScanRef = useRef(false);
  const {
    notice,
    applyingPosters,
    show: showNotice,
    clear: clearNotice,
    cancelScan,
  } = useNoticeChannel();
  const [contextMenu, setContextMenu] = useState<ContextMenuRequest | null>(null);

  function openDiscoverContextMenu(e: React.MouseEvent, dItem: DiscoverItem) {
    setContextMenu({ x: e.clientX, y: e.clientY, item: null, discoverItem: dItem });
  }
  const [fixMatchItem, setFixMatchItem] = useState<MediaItem | null>(null);
  const [changePosterItem, setChangePosterItem] = useState<MediaItem | null>(null);
  const [editDetailRequest, setEditDetailRequest] =
    useState<TitleEditRequest | null>(null);
  const editDetailNonceRef = useRef(0);
  const [createCustomRequest, setCreateCustomRequest] =
    useState<CreateCustomTitleRequest | null>(null);
  const createCustomNonceRef = useRef(0);
  function openCreateCustomTitle(query = "", returnToLog = false) {
    setCmdOpen(false);
    setGlobalLogOpen(false);
    setLogTarget(null);
    createCustomNonceRef.current += 1;
    setCreateCustomRequest({
      query: query.trim(),
      returnToLog,
      nonce: createCustomNonceRef.current,
    });
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = 0;
    });
  }
  const [logTarget, setLogTarget] = useState<EntryComposerTarget | null>(null);
  const [globalLogOpen, setGlobalLogOpen] = useState(false);

  /** Leave the draft page: go to the new/existing title, or back to the log sheet. */
  async function finishCustomTitleDraft(id: number, attachLog: boolean) {
    const openLogSheet = attachLog && (createCustomRequest?.returnToLog ?? false);
    setCreateCustomRequest(null);
    await refreshAllLists();
    if (openLogSheet) {
      try {
        const detail = await api.getMediaDetail(id);
        setLogTarget({
          mediaItemId: id,
          mediaType: detail.item.media_type === "tv" ? "tv" : "movie",
          title: detail.item.title,
          year: detail.item.year,
          posterLocalPath: detail.item.poster_local_path,
          currentStatus: detail.item.track_status,
          currentTier: detail.item.tier ?? null,
        });
        setGlobalLogOpen(true);
      } catch {
        openDetail(id);
      }
    } else {
      openDetail(id);
    }
  }

  function cancelCreateCustomTitle() {
    const returnToLog = createCustomRequest?.returnToLog ?? false;
    setCreateCustomRequest(null);
    if (returnToLog) {
      setLogTarget(null);
      setGlobalLogOpen(true);
    }
  }
  const [addFolderOpen, setAddFolderOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [filtersPopoverOpen, setFiltersPopoverOpen] = useState(false);
  const filtersPopoverRef = useRef<HTMLDivElement>(null);
  const [aiMoodTrigger, setAiMoodTrigger] = useState<{
    ids: number[];
    seq: number;
  } | null>(null);

  useEffect(() => {
    if (!filtersPopoverOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        filtersPopoverRef.current &&
        !filtersPopoverRef.current.contains(e.target as Node)
      ) {
        setFiltersPopoverOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFiltersPopoverOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
  return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [filtersPopoverOpen]);

  // Dynamic auto-fill columns based on available container width so cards
  // never squish when zooming/scaling or toggling sidebars.
  const gridClass = "grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4";
  void aiOpen;
  const [availableUpdate, setAvailableUpdate] = useState<Update | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateUpToDateFlash, setUpdateUpToDateFlash] = useState(false);
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState(initialFilters.search);
  const [genres, setGenres] = useState<string[]>(initialFilters.genres);
  const [year, setYear] = useState<string>(initialFilters.year);
  const [watchStatus, setWatchStatus] = useState(initialFilters.watchStatus);
  const [moodWatchStatus, setMoodWatchStatus] = useState(initialFilters.moodWatchStatus);
  const [mood, setMood] = useState(initialFilters.mood);
  const [libraryPresence, setLibraryPresence] = useState<StorageFilter>(
    initialFilters.libraryPresence,
  );
  const [tierFilter, setTierFilter] = useState<"all" | Tier | "unrated">(
    initialFilters.tierFilter,
  );
  const [languageFilter, setLanguageFilter] = useState<string>(initialFilters.language);
  const [countryFilter, setCountryFilter] = useState<string>(initialFilters.country);
  const showInlineStatusFilter =
    mood !== "all" || (tab === "library" && watchStatus === "all");
  const effectiveWatchStatus = showInlineStatusFilter ? moodWatchStatus : watchStatus;
  // Plain library pages (Movies / Shows / Library in the sidebar) take their
  // media type from the sidebar; every other page uses the header filter.
  const isLibraryTypePage =
    tab === "library" && watchStatus === "all" && mood === "all";
  const libraryMediaTypeFilter: MediaTypeFilter = isLibraryTypePage
    ? libraryType
    : tab === "library"
      ? mediaTypeFilter
      : "all";
  // The "Custom movies" filter only applies to movie rows; leaving it active
  // while browsing Shows would always show an empty library.
  useEffect(() => {
    if (libraryPresence === "custom" && libraryMediaTypeFilter === "tv") {
      setLibraryPresence("all");
    }
  }, [libraryPresence, libraryMediaTypeFilter]);
  const [sidebarSections, setSidebarSections] = useState<{
    moodsOpen: boolean;
    libraryOpen: boolean;
    browseOpen: boolean;
    priorityOpen: boolean;
    tiersOpen: boolean;
  }>(() => {
    try {
      const raw = localStorage.getItem("watchflow_sidebar_sections");
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          moodsOpen: parsed.moodsOpen ?? true,
          libraryOpen: parsed.libraryOpen ?? true,
          browseOpen: parsed.browseOpen ?? true,
          priorityOpen: parsed.priorityOpen ?? true,
          tiersOpen: parsed.tiersOpen ?? true,
        };
      }
    } catch {
      // ignore
    }
    return {
      moodsOpen: true,
      libraryOpen: true,
      browseOpen: true,
      priorityOpen: true,
      tiersOpen: true,
    };
  });
  const moodsOpen = sidebarSections.moodsOpen;
  const libraryOpen = sidebarSections.libraryOpen;
  const browseOpen = sidebarSections.browseOpen;
  const priorityOpen = sidebarSections.priorityOpen;
  const tiersOpen = sidebarSections.tiersOpen;
  const setMoodsOpen = (updater: boolean | ((prev: boolean) => boolean)) =>
    setSidebarSections((s) => ({
      ...s,
      moodsOpen: typeof updater === "function" ? updater(s.moodsOpen) : updater,
    }));
  const setLibraryOpen = (updater: boolean | ((prev: boolean) => boolean)) =>
    setSidebarSections((s) => ({
      ...s,
      libraryOpen: typeof updater === "function" ? updater(s.libraryOpen) : updater,
    }));
  const setBrowseOpen = (updater: boolean | ((prev: boolean) => boolean)) =>
    setSidebarSections((s) => ({
      ...s,
      browseOpen: typeof updater === "function" ? updater(s.browseOpen) : updater,
    }));
  const setPriorityOpen = (updater: boolean | ((prev: boolean) => boolean)) =>
    setSidebarSections((s) => ({
      ...s,
      priorityOpen: typeof updater === "function" ? updater(s.priorityOpen) : updater,
    }));
  const setTiersOpen = (updater: boolean | ((prev: boolean) => boolean)) =>
    setSidebarSections((s) => ({
      ...s,
      tiersOpen: typeof updater === "function" ? updater(s.tiersOpen) : updater,
    }));

  useEffect(() => {
    try {
      localStorage.setItem("watchflow_sidebar_sections", JSON.stringify(sidebarSections));
    } catch {
      // ignore
    }
  }, [sidebarSections]);
  const [sortBy, setSortBy] = useState<`${SortField}:${SortDirection}`>(initialFilters.sortBy);

  useEffect(() => {
    const payload: SavedFilters = {
      tab:
        tab === "settings" ||
        tab === "colors" ||
        tab === "downloads" ||
        tab === "discover" ||
        tab === "diary" ||
        tab === "entries" ||
        tab === "wishlist"
          ? "home"
          : tab,
      mediaTypeFilter,
      libraryType,
      search,
      genres,
      director: "all",
      year,
      watchStatus,
      moodWatchStatus,
      mood,
      libraryPresence,
      tierFilter,
      sortBy,
      language: languageFilter,
      country: countryFilter,
    };
    try {
      localStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage quota errors
    }
  }, [tab, mediaTypeFilter, libraryType, search, genres, year, watchStatus, moodWatchStatus, mood, libraryPresence, tierFilter, sortBy, languageFilter, countryFilter]);

  const [sortField, sortDir] = sortBy.split(":") as [SortField, SortDirection];

  const activeQuery: MediaQuery = useMemo(
    () =>
      buildLibraryQuery({
        libraryMediaTypeFilter,
        search,
        genres,
        year,
        effectiveWatchStatus,
        mood,
        libraryPresence,
        tierFilter,
        languageFilter,
        countryFilter,
      }),
    [libraryMediaTypeFilter, search, genres, year, effectiveWatchStatus, mood, libraryPresence, tierFilter, languageFilter, countryFilter],
  );

  const { data: allItems = [], isLoading } = useQuery({
    queryKey: ["media-list", "all-unfiltered"],
    // Every row, including untracked list/diary-only reference titles, so
    // search, detail lookups and the Untracked view still resolve them.
    queryFn: () =>
      api.listMedia({ sort_by: "added_desc", include_untracked: true }),
  });

  // The Library only browses tracked titles. Untracked rows stay in allItems
  // for search, context menus, diary/list lookups and the file-backed
  // "Untracked" view.
  const libraryItems = useMemo(
    () => allItems.filter(isTrackedItem),
    [allItems],
  );
  const isUntrackedView = activeQuery.library_presence === "untracked";
  // The library view works over the tracked pool; the "Custom movies" presence
  // filter narrows it client-side (see applyPresenceFilter), so custom movies
  // sit in the Movies page alongside everything else. The Untracked view is
  // the one Library page that reads the full list.
  const pagePool = isUntrackedView ? allItems : libraryItems;

  const { data: qbtTorrents = [] } = useQuery({
    queryKey: ["qbt-torrents"],
    queryFn: api.qbtListTorrents,
    refetchInterval: (query) =>
      query.state.data?.some((t) => t.is_media && t.progress < 1) ? 2500 : false,
    retry: false,
  });

  // Automatically index only the newly finished download (no full-library scan)
  // regardless of which page is open or whether media_item_id was already set.
  useEffect(() => {
    const newlyCompleted: typeof qbtTorrents = [];
    for (const t of qbtTorrents) {
      if (!t.is_media) continue;
      if (t.progress < 1) {
        inProgressHashes.add(t.hash);
        continue;
      }
      if (inProgressHashes.has(t.hash) && !autoScannedCompletedHashes.has(t.hash)) {
        autoScannedCompletedHashes.add(t.hash);
        inProgressHashes.delete(t.hash);
        newlyCompleted.push(t);
      }
    }
    if (newlyCompleted.length === 0) return;
    void (async () => {
      for (const t of newlyCompleted) {
        const targetPath = t.content_path || t.save_path;
        if (!targetPath) continue;
        const mt =
          t.media_type === "tv" || t.media_type === "book" ? t.media_type : "movie";
        const titleOrTmdb =
          t.tmdb_id && t.tmdb_id > 0 ? String(t.tmdb_id) : t.title || t.name;
        await api
          .importFolderAsTitle(targetPath, mt, titleOrTmdb, t.year ?? null)
          .catch(() => {});
      }
      queryClient.invalidateQueries({ queryKey: ["media-list"] });
      queryClient.invalidateQueries({ queryKey: ["media-detail"] });
      queryClient.invalidateQueries({ queryKey: ["filter-options"] });
      queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
    })();
  }, [qbtTorrents, queryClient]);

  const { data: wishlistItems = [] } = useQuery({
    queryKey: ["want-to-download"],
    queryFn: api.listWantToDownload,
    retry: false,
  });

  const wishlistKeySet = useMemo(
    () => createWishlistKeySet(wishlistItems),
    [wishlistItems],
  );

  const languageSelectOptions = useMemo(
    () => deriveLanguageSelectOptions(libraryItems),
    [libraryItems],
  );

  const countrySelectOptions = useMemo(
    () => deriveCountrySelectOptions(libraryItems),
    [libraryItems],
  );

  const findDownloadForItem = (item: MediaItem) =>
    findDownloadTorrentForItem(item, qbtTorrents);

  useQuery({
    queryKey: ["want-to-download-refresh"],
    queryFn: async () => {
      const updated = await api.refreshWishlistAvailability();
      queryClient.setQueryData(["want-to-download"], updated);
      return updated;
    },
    refetchInterval: 30 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const availableNotifications = useMemo(
    () => wishlistItems.filter((item) => item.is_available && !item.notified_cleared),
    [wishlistItems],
  );
  const unreadNotifications = useMemo(
    () => availableNotifications.filter((item) => !item.notified_read),
    [availableNotifications],
  );

  useEffect(() => {
    if (!notifOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
  return () => window.removeEventListener("mousedown", onMouseDown);
  }, [notifOpen]);

  const { data: profilesManifest } = useQuery({
    queryKey: ["profiles"],
    queryFn: api.listProfiles,
    staleTime: 60_000,
  });

  const activeProfile = useMemo(() => {
    if (!profilesManifest) return null;
  return (
      profilesManifest.profiles.find((p) => p.id === profilesManifest.active_profile_id) ??
      profilesManifest.profiles[0] ??
      null
    );
  }, [profilesManifest]);

  useEffect(() => {
    if (!profileMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
  return () => window.removeEventListener("mousedown", onMouseDown);
  }, [profileMenuOpen]);

  async function runProfileTransition(action: () => Promise<unknown>) {
    setSwitchingProfile(true);
    try {
      await action();
      setSelectedId(null);
      setTargetLogId(null);
      setDiscoverDetailTarget(null);
      setDirectorTarget(null);
      clearSelection();
      queryClient.clear();
      await queryClient.prefetchQuery({
        queryKey: ["profiles"],
        queryFn: api.listProfiles,
      });
    } finally {
      window.setTimeout(() => setSwitchingProfile(false), 180);
    }
  }

  async function handleSwitchProfile(profileId: string) {
    setProfileMenuOpen(false);
    if (profileId === profilesManifest?.active_profile_id) return;
    await runProfileTransition(() => api.switchProfile(profileId));
  }

  async function handleCreateProfile(name: string, copyCurrent: boolean) {
    setProfileMenuOpen(false);
    await runProfileTransition(() => api.createProfile(name, copyCurrent, true));
  }

  const incompletePrefixes = useMemo(
    () => incompleteTorrentPrefixes(qbtTorrents),
    [qbtTorrents],
  );

  const searchableItems = useMemo(
    () => filterSearchableItems(allItems, incompletePrefixes),
    [allItems, incompletePrefixes],
  );

  const { data: folders = [], isSuccess: foldersLoaded } = useQuery({
    queryKey: ["folders"],
    queryFn: api.listFolders,
  });

  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: api.getSettings,
  });

  function markOnboardingCompleted(profileId: string) {
    try {
      localStorage.setItem(`watchflow_onboarding_done_${profileId}`, "1");
    } catch {
      // ignore storage errors
    }
  }

  useEffect(() => {
    if (!activeProfile || isLoading || !foldersLoaded) return;
    if (folders.length > 0 || allItems.length > 0) return;
    try {
      if (localStorage.getItem(`watchflow_onboarding_done_${activeProfile.id}`) === "1") {
        return;
      }
    } catch {
      // ignore storage errors
    }
    setOnboardingOpen(true);
  }, [activeProfile, isLoading, foldersLoaded, folders.length, allItems.length]);

  // Fuzzy relevance scores for the active search, computed once and shared by
  // the list filter, the facet pool and the relevance sort.
  const searchScoreById = useMemo(
    () => computeSearchScores(pagePool, activeQuery.search),
    [pagePool, activeQuery.search],
  );

  const filteredItems = useMemo(
    () => filterLibraryItems(pagePool, activeQuery, searchScoreById),
    [pagePool, activeQuery, searchScoreById],
  );

  const presenceFilteredItems = useMemo(
    () =>
      applyPresenceFilter(filteredItems, {
        libraryPresence,
        qbtTorrents,
        wishlistKeySet,
        isAvailable: (item) => {
          const keyId = item.tmdb_id != null && item.tmdb_id > 0 ? item.tmdb_id : -item.id;
          return (
            queryClient.getQueryData<boolean>([
              "title-availability",
              item.media_type,
              keyId,
            ]) === true
          );
        },
      }),
    [filteredItems, libraryPresence, qbtTorrents, wishlistKeySet],
  );

  const sortedItems = useMemo(
    () =>
      sortLibraryItems(
        presenceFilteredItems,
        sortField,
        sortDir,
        searchScoreById,
      ),
    [presenceFilteredItems, sortField, sortDir, searchScoreById],
  );

  const [page, setPage] = useState(1);
  const pageSize = LIBRARY_PAGE_SIZE;
  const skipNextLibraryPageResetRef = useRef(false);

  useEffect(() => {
    if (skipNextLibraryPageResetRef.current) {
      skipNextLibraryPageResetRef.current = false;
      return;
    }
    setPage(1);
  }, [tab, libraryMediaTypeFilter, search, genres, year, effectiveWatchStatus, mood, libraryPresence, tierFilter, languageFilter, countryFilter, sortField, sortDir]);

  const {
    totalPages,
    safePage,
    items: paginatedItems,
  } = useMemo(
    () => paginateLibraryItems(sortedItems, page, pageSize),
    [sortedItems, page, pageSize],
  );

  // Faceted filter options: only show values available in the current view & active filters
  const filterOptions = useMemo(
    () =>
      deriveFilterOptions({
        items: pagePool,
        libraryMediaTypeFilter,
        query: activeQuery,
        mood,
        genres,
        year,
        languageFilter,
        countryFilter,
        searchScores: searchScoreById,
        libraryPresence,
      }),
    [pagePool, libraryMediaTypeFilter, activeQuery, mood, searchScoreById, genres, year, languageFilter, countryFilter, libraryPresence],
  );

  const {
    appVersion,
    downloadStats,
    isMaximized,
    externalTorrentSource,
    dismissExternalTorrent,
    detailDownloadTarget,
    clearDetailDownloadTarget,
  } = useAppEventListeners({
    folders,
    qbtTorrents,
    handleScan,
    silentScanRef,
    queryClient,
    showNotice,
    clearNotice,
    onUpdateAvailable: (upd) => {
      setAvailableUpdate(upd);
      setUpdateDialogOpen(true);
    },
    commands: {
      openTitle: openTitleFromPlayer,
      openSettings: openSettingsFromPlayer,
      openEntryComposer: (target) => {
        setLogTarget(target);
        setGlobalLogOpen(true);
      },
    },
  });

  const { rewatchItems } = useMemo(
    () => deriveHomeSections(libraryItems),
    [libraryItems],
  );

  const { sidebarCounts, priorityCounts, tierCounts, moodCounts } = useMemo(
    () => ({
      // Full list so the Untracked count still sees file-backed rows; the
      // derivation itself ignores untracked reference rows for every other count.
      sidebarCounts: deriveSidebarCounts(allItems, libraryMediaTypeFilter),
      priorityCounts: derivePriorityCounts(libraryItems, libraryMediaTypeFilter),
      tierCounts: deriveTierCounts(libraryItems, libraryMediaTypeFilter),
      moodCounts: deriveMoodCounts(libraryItems, libraryMediaTypeFilter),
    }),
    [allItems, libraryItems, libraryMediaTypeFilter],
  );

  const hasActiveFilters =
    hasActiveLibraryFilters({
      search,
      genres,
      year,
      libraryPresence,
      tierFilter,
      languageFilter,
      countryFilter,
      showInlineStatusFilter,
      moodWatchStatus,
    }) ||
    (!isLibraryTypePage && mediaTypeFilter !== "all");

  function clearFilters() {
    setSearch("");
    setGenres([]);
    setYear("all");
    setLibraryPresence("all");
    setTierFilter("all");
    setLanguageFilter("all");
    setCountryFilter("all");
    if (showInlineStatusFilter) {
      setMoodWatchStatus("all");
    }
    if (!isLibraryTypePage) {
      setMediaTypeFilter("all");
    }
  }

  async function handleScan(
    mediaType?: "movie" | "tv" | "book",
    options?: { silent?: boolean }
  ): Promise<ScanResult | null> {
    if (scanning) return null;
    const silent = Boolean(options?.silent);
    silentScanRef.current = silent;
    setScanTarget(mediaType ?? "all");
    if (!silent) {
      showNotice({
        stage: "scanning",
        message:
          mediaType === "movie"
            ? "Scanning movie folders..."
            : mediaType === "tv"
              ? "Scanning show folders..."
              : mediaType === "book"
                ? "Scanning book folders..."
                : "Starting library scan...",
        current: 0,
        total: 0,
      });
    }
    try {
      const res = await api.scanLibrary(mediaType);
      await queryClient.invalidateQueries({ queryKey: ["media-list"] });
      await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
      return res;
    } catch (err) {
      showNotice({
        stage: "error",
        message: String(err),
        current: 0,
        total: 0,
      });
      return null;
    } finally {
      silentScanRef.current = false;
      setScanTarget(null);
    }
  }

  async function handleRematchUnmatched(): Promise<ScanResult | null> {
    if (scanning) return null;
    setScanTarget("all");
    showNotice({
      stage: "matching",
      message: "Re-matching unmatched items...",
      current: 0,
      total: 0,
    });
    try {
      const res = await api.rematchUnmatched();
      await queryClient.invalidateQueries({ queryKey: ["media-list"] });
      await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
      return res;
    } catch (err) {
      showNotice({
        stage: "error",
        message: String(err),
        current: 0,
        total: 0,
      });
      return null;
    } finally {
      setScanTarget(null);
    }
  }

  async function handleQuickPlay(filePath: string, context?: QuickPlayContext) {
    let meta: PlaybackMeta | undefined;
    if (context?.libraryId != null) {
      try {
        const detail = await api.getMediaDetail(context.libraryId);
        const item = detail.item;
        const file = detail.files.find((f) => f.file_path === filePath) ?? null;
        if (item.media_type === "movie") {
          meta = {
            title: item.title,
            mediaItemId: item.id,
            season: 0,
            episode: 0,
            fileId: file?.id ?? null,
            runtime: item.runtime,
          };
        } else if (file && file.episode != null) {
          meta = {
            title: item.title,
            mediaItemId: item.id,
            season: file.season ?? 1,
            episode: file.episode,
            fileId: file.id,
            episodeTitle: file.episode_title,
            runtime: item.runtime,
          };
        }
        // TV file not found in the title: leave the playback untracked.
      } catch {
        // Fall back to an untracked playback.
      }
    }
    await openInPlayer({ kind: "local", path: filePath }, meta);
    await queryClient.invalidateQueries({ queryKey: ["media-list"] });
  }

  const {
    selectionMode,
    selectedIds,
    toggleSelectId,
    clearSelection,
    deselectAll,
    selectAll,
    toggleSelectionMode,
    bulkBusy,
    diskDeleteTarget,
    clearDiskDeleteTarget,
    refreshAllLists,
    handleRematchItems,
    handleRemoveFromLibrary,
    openRemoveFromLibraryConfirm,
    openCustomTitleDeleteConfirm,
    handleDeleteCustomTitle,
    handleBulkClearTracking,
    handleBulkTrackStatus,
    handleBulkPlannedPriority,
    handleBulkTier,
  } = useLibrarySelection({
    tab,
    paginatedItems,
    scanning,
    setScanTarget,
    showNotice,
    queryClient,
  });

  // Library selection uses the same outside-click / Escape dismissal contract
  // as Diary, Entries, Lists, Downloads and List Detail.
  useSelectionDismiss({
    active: selectionMode,
    onExit: clearSelection,
    overlayOpen:
      diskDeleteTarget !== null ||
      addToListTarget !== null ||
      filtersPopoverOpen ||
      cmdOpen ||
      globalLogOpen ||
      updateDialogOpen ||
      onboardingOpen ||
      addProfileOpen,
  });

  function handleRandomPick() {
    const pool = filteredItems.filter((i) => i.watch_status !== "watched");
    const source = pool.length > 0 ? pool : filteredItems;
    if (source.length === 0) return;
    const pick = source[Math.floor(Math.random() * source.length)];
    openDetail(pick.id);
  }

  useEffect(() => {
    try {
      localStorage.setItem(
        LAST_PAGE_KEY,
        JSON.stringify({
          tab,
          selectedId,
          discoverDetailTarget,
          directorTarget,
        }),
      );
    } catch {
      // ignore storage errors
    }
  }, [tab, selectedId, discoverDetailTarget, directorTarget]);

  function pushNav(next: NavEntry) {
    const currentScroll = mainRef.current?.scrollTop ?? 0;
    const nextListId = next.selectedListId ?? null;
    const nextShare = next.shareCardTarget ?? null;
    setCreateCustomRequest(null);
    setShareCardTarget(nextShare);
    setSelectedId(next.selectedId);
    setDiscoverDetailTarget(next.discoverDetailTarget);
    setDirectorTarget(next.directorTarget);
    setPersonContext(next.personContext ?? null);
    setSelectedListId(nextListId);
    setTab(next.tab);
    setNavHistory((prev) => {
      const cur = prev[navIndex];
      if (
        cur &&
        cur.tab === next.tab &&
        cur.selectedId === next.selectedId &&
        (cur.selectedListId ?? null) === nextListId &&
        cur.directorTarget === next.directorTarget &&
        cur.discoverDetailTarget?.tmdbId === next.discoverDetailTarget?.tmdbId &&
        cur.discoverDetailTarget?.imdbId === next.discoverDetailTarget?.imdbId &&
        cur.discoverDetailTarget?.mediaType === next.discoverDetailTarget?.mediaType &&
        (cur.libraryType ?? libraryType) === (next.libraryType ?? libraryType) &&
        (cur.watchStatus ?? watchStatus) === (next.watchStatus ?? watchStatus) &&
        (cur.mood ?? mood) === (next.mood ?? mood) &&
        (cur.year ?? year) === (next.year ?? year) &&
        (cur.discoverYear ?? undefined) === (next.discoverYear ?? undefined) &&
        (cur.page ?? 1) === (next.page ?? 1) &&
        (cur.shareCardTarget ?? null) === nextShare &&
        JSON.stringify(cur.genres ?? genres) === JSON.stringify(next.genres ?? genres)
      ) {
        return prev;
      }
      const trimmed = prev.slice(0, navIndex + 1).map((entry, idx) =>
        idx === navIndex ? { ...entry, scrollTop: currentScroll } : entry,
      );
      trimmed.push({ ...next, scrollTop: next.scrollTop ?? 0 });
      if (trimmed.length > 50) trimmed.shift();
      setNavIndex(trimmed.length - 1);
      return trimmed;
    });
  }

  function applyNavEntry(entry: NavEntry) {
    setTargetLogId(null);
    setCreateCustomRequest(null);
    setSelectedId(entry.selectedId);
    setDiscoverDetailTarget(entry.discoverDetailTarget);
    setDirectorTarget(entry.directorTarget);
    setPersonContext(entry.personContext ?? null);
    setSelectedListId(entry.selectedListId ?? null);
    setShareCardTarget(entry.shareCardTarget ?? null);
    if (entry.libraryType !== undefined) setLibraryType(entry.libraryType);
    if (entry.watchStatus !== undefined) setWatchStatus(entry.watchStatus);
    if (entry.mood !== undefined) setMood(entry.mood);
    if (entry.year !== undefined) setYear(entry.year);
    if (entry.genres !== undefined) setGenres(entry.genres);
    if (entry.discoverYear !== undefined) {
      discoverYearNonceRef.current += 1;
      setDiscoverYearRequest({
        year: entry.discoverYear,
        nonce: discoverYearNonceRef.current,
      });
    }
    skipNextLibraryPageResetRef.current = true;
    setPage(entry.page ?? 1);
    setTab(entry.tab);
    const targetScroll = entry.scrollTop ?? 0;
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = targetScroll;
      setTimeout(() => {
        if (mainRef.current && targetScroll > 0) {
          mainRef.current.scrollTop = targetScroll;
        }
      }, 40);
    });
  }

  function goBack() {
    // The draft page is its own screen: Back leaves it like Cancel does
    // (returning to the log sheet when it was opened from there).
    if (createCustomRequest !== null) {
      cancelCreateCustomTitle();
      return;
    }
    if (navIndex > 0) {
      const currentScroll = mainRef.current?.scrollTop ?? 0;
      const nextIdx = navIndex - 1;
      const targetEntry = navHistory[nextIdx];
      setNavHistory((prev) =>
        prev.map((entry, idx) =>
          idx === navIndex ? { ...entry, scrollTop: currentScroll } : entry,
        ),
      );
      setNavIndex(nextIdx);
      applyNavEntry(targetEntry);
      return;
    }
    if (
      selectedId !== null ||
      discoverDetailTarget !== null ||
      directorTarget !== null ||
      selectedListId !== null ||
      shareCardTarget !== null
    ) {
      setSelectedId(null);
      setDiscoverDetailTarget(null);
      setDirectorTarget(null);
      setSelectedListId(null);
      setShareCardTarget(null);
    }
  }

  function goForward() {
    if (navIndex < navHistory.length - 1) {
      const currentScroll = mainRef.current?.scrollTop ?? 0;
      const nextIdx = navIndex + 1;
      const targetEntry = navHistory[nextIdx];
      setNavHistory((prev) =>
        prev.map((entry, idx) =>
          idx === navIndex ? { ...entry, scrollTop: currentScroll } : entry,
        ),
      );
      setNavIndex(nextIdx);
      applyNavEntry(targetEntry);
    }
  }

  function navigateToPage(nextPage: number) {
    setPage(nextPage);
    setNavHistory((prev) => {
      const cur = prev[navIndex];
      if (!cur || (cur.page ?? 1) === nextPage) return prev;
      const currentScroll = mainRef.current?.scrollTop ?? 0;
      const trimmed = prev.slice(0, navIndex + 1).map((entry, idx) =>
        idx === navIndex ? { ...entry, scrollTop: currentScroll } : entry,
      );
      trimmed.push({ ...cur, page: nextPage, scrollTop: 0 });
      if (trimmed.length > 50) trimmed.shift();
      setNavIndex(trimmed.length - 1);
      return trimmed;
    });
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = 0;
    });
  }

  function openShareStudio(card: ShareTarget) {
    const cur = navHistory[navIndex];
    pushNav({
      tab: cur?.tab ?? tab,
      selectedId: cur?.selectedId ?? selectedId,
      discoverDetailTarget: cur?.discoverDetailTarget ?? discoverDetailTarget,
      directorTarget: cur?.directorTarget ?? directorTarget,
      selectedListId: cur?.selectedListId ?? selectedListId,
      libraryType: cur?.libraryType ?? libraryType,
      watchStatus: cur?.watchStatus ?? watchStatus,
      mood: cur?.mood ?? mood,
      year: cur?.year ?? year,
      genres: cur?.genres ?? genres,
      discoverYear: cur?.discoverYear,
      page: cur?.page ?? page,
      shareCardTarget: card,
    });
  }

  function openDetail(id: number, logId?: number) {
    setTargetLogId(logId ?? null);
    if (mainRef.current) {
      const key = `${tab}:${mediaTypeFilter}:${libraryType}:${watchStatus}`;
      scrollPositionsRef.current[key] = mainRef.current.scrollTop;
    }
    pushNav({
      tab,
      selectedId: id,
      discoverDetailTarget: null,
      directorTarget: null,
      selectedListId: tab === "lists" ? selectedListId : null,
    });
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = 0;
    });
  }

  /**
   * Fix Match can fold the open title into an existing library row. Swap the
   * current history entry to the surviving id so Back still returns to the
   * library rather than the removed title.
   */
  function replaceDetail(id: number) {
    setTargetLogId(null);
    setSelectedId(id);
    setNavHistory((prev) =>
      prev.map((entry, idx) =>
        idx === navIndex ? { ...entry, selectedId: id } : entry,
      ),
    );
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = 0;
    });
  }

  /** Opens a library title on its page and enters inline "Edit Details" mode. */
  function openDetailInEdit(item: MediaItem) {
    editDetailNonceRef.current += 1;
    setEditDetailRequest({ id: item.id, nonce: editDetailNonceRef.current });
    openDetail(item.id);
  }

  /** D7: opens a title page requested by the built-in player (header title). */
  function openTitleFromPlayer(id: number) {
    setTargetLogId(null);
    if (mainRef.current) {
      const key = `${tab}:${mediaTypeFilter}:${libraryType}:${watchStatus}`;
      scrollPositionsRef.current[key] = mainRef.current.scrollTop;
    }
    pushNav({
      tab: "library",
      selectedId: id,
      discoverDetailTarget: null,
      directorTarget: null,
      selectedListId: null,
    });
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = 0;
    });
  }

  function openDiscoverDetail(target: DiscoverDetailTarget) {
    setTargetLogId(null);
    const resolvedLibraryId = resolveDiscoverLibraryId(
      discoverLibraryRefFromTarget(target),
      allItems,
    );
    pushNav({
      tab,
      selectedId: null,
      discoverDetailTarget:
        resolvedLibraryId !== null && target.inLibraryId == null
          ? { ...target, inLibraryId: resolvedLibraryId }
          : target,
      directorTarget: null,
      selectedListId: tab === "lists" ? selectedListId : null,
    });
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = 0;
    });
  }

  function openDirectorPage(
    dir: string,
    options?: { role?: "books" | "directed" | "acted"; authorId?: string },
  ) {
    setPersonSearch("");
    setPage(1);
    const ctx = options ?? null;
    setPersonContext(ctx);
    pushNav({
      tab,
      selectedId: null,
      discoverDetailTarget: null,
      directorTarget: dir,
      personContext: ctx,
      selectedListId: tab === "lists" ? selectedListId : null,
      page: 1,
    });
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = 0;
    });
  }

  function switchTab(
    nextTab: NavTab,
    nextStatus?: string,
    nextMood?: string,
    nextLibraryType?: MediaTypeFilter,
  ) {
    if (nextTab === "lists") {
      setListTagFilter([]);
      setMediaTypeFilter("all");
    }
    if (mainRef.current && selectedId === null && !discoverDetailTarget && !directorTarget) {
      const prevKey = `${tab}:${mediaTypeFilter}:${libraryType}:${watchStatus}:${mood}`;
      scrollPositionsRef.current[prevKey] = mainRef.current.scrollTop;
    }
    if (selectionMode || selectedIds.size > 0) {
      clearSelection();
    }
    setCreateCustomRequest(null);
    const targetStatus = nextStatus ?? watchStatus;
    const targetMood = nextMood ?? mood;
    const targetLibraryType = nextLibraryType ?? libraryType;
    if (nextLibraryType !== undefined) {
      setLibraryType(nextLibraryType);
    }
    setPage(1);
    pushNav({
      tab: nextTab,
      selectedId: null,
      discoverDetailTarget: null,
      directorTarget: null,
      selectedListId: null,
      libraryType: targetLibraryType,
      watchStatus: targetStatus,
      mood: targetMood,
      year,
      genres,
      page: 1,
    });
    if (nextStatus !== undefined) {
      setWatchStatus(nextStatus);
      if (nextStatus === "watched" && watchStatus !== "watched") {
        setSortBy("last_watched_at:desc");
      } else if (
        (nextStatus === "to_watch" || nextStatus === "untracked") &&
        sortBy.startsWith("last_watched_at:")
      ) {
        setSortBy("added_at:desc");
      }
    }
    if (nextMood !== undefined) {
      setMood(nextMood);
    }
    const nextKey = `${nextTab}:${mediaTypeFilter}:${targetLibraryType}:${targetStatus}:${targetMood}`;
    const saved = scrollPositionsRef.current[nextKey] ?? 0;
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = saved;
    });
  }

  function openList(listId: number) {
    if (selectionMode || selectedIds.size > 0) {
      clearSelection();
    }
    setListDetailSearch("");
    setPage(1);
    pushNav({
      tab: "lists",
      selectedId: null,
      discoverDetailTarget: null,
      directorTarget: null,
      selectedListId: listId,
      page: 1,
    });
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = 0;
    });
  }

  /** Opens the Lists page filtered by a tag clicked on a list detail page. */
  function openTagInLists(tag: string) {
    if (selectionMode || selectedIds.size > 0) {
      clearSelection();
    }
    setListTagFilter([tag]);
    pushNav({
      tab: "lists",
      selectedId: null,
      discoverDetailTarget: null,
      directorTarget: null,
      selectedListId: null,
    });
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = 0;
    });
  }

  function notifyMessage(message: string) {
    showNotice({ stage: "done", message, current: 0, total: 0 });
  }

  // E3: opens Settings at a specific section when the built-in player asks.
  function openSettingsFromPlayer(section?: SettingsFocusSection) {
    setSettingsSection(section ?? null);
    switchTab("settings");
  }

  // Support Alt+Left / Alt+Right and selection shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // The Settings shortcut recorder (D2) owns every key while it is active.
      if (isKeyCaptureActive()) return;
      if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        goBack();
      }
      if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault();
        goForward();
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        (e.key.toLowerCase() === "a" || e.code === "KeyA") &&
        tab === "library" &&
        selectedId === null
      ) {
        const active = document.activeElement;
        const isTyping =
          active instanceof HTMLInputElement ||
          active instanceof HTMLTextAreaElement ||
          active instanceof HTMLSelectElement ||
          (active instanceof HTMLElement && active.isContentEditable);
        if (!isTyping) {
          e.preventDefault();
          e.stopPropagation();
          window.getSelection()?.removeAllRanges();
          if (paginatedItems.length > 0) {
            selectAll(paginatedItems.map((i) => i.id));
          }
        }
      }
    };
    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault();
        goBack();
      } else if (e.button === 4) {
        e.preventDefault();
        goForward();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mouseup", onMouseUp);
  return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [selectedId, tab, watchStatus, paginatedItems, navIndex, navHistory, selectedListId]);

  function filterByYear(y: number) {
    const nextLibraryType = tab === "library" ? libraryType : "all";
    const nextWatchStatus = tab === "library" ? watchStatus : "all";
    const nextMood = tab === "library" ? mood : "all";
    const nextGenres = tab === "library" ? genres : [];
    const nextYear = String(y);
    if (tab !== "library") {
      setMediaTypeFilter("all");
      setLibraryType("all");
      setWatchStatus("all");
      setMood("all");
      setGenres([]);
    }
    setYear(nextYear);
    pushNav({
      tab: "library",
      selectedId: null,
      discoverDetailTarget: null,
      directorTarget: null,
      selectedListId: null,
      libraryType: nextLibraryType,
      watchStatus: nextWatchStatus,
      mood: nextMood,
      year: nextYear,
      genres: nextGenres,
    });
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = 0;
    });
  }

  function openDiscoverYear(y: number) {
    const nextYear = String(y);
    setDiscoverQuery("");
    setDiscoverSubmitted("");
    discoverYearNonceRef.current += 1;
    setDiscoverYearRequest({
      year: nextYear,
      nonce: discoverYearNonceRef.current,
    });
    pushNav({
      tab: "discover",
      selectedId: null,
      discoverDetailTarget: null,
      directorTarget: null,
      selectedListId: null,
      discoverYear: nextYear,
    });
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = 0;
    });
  }

  function filterByDirector(
    dir: string,
    options?: { role?: "books" | "directed" | "acted"; authorId?: string },
  ) {
    openDirectorPage(dir, options);
  }

  const [refreshingPage, setRefreshingPage] = useState(false);


  /**
   * Queues an availability recheck for every card on the active page that
   * currently needs checking (skipping cards already on disk, available,
   * notifying, or downloading) and updates badges live without reloading.
   */
  async function handleRefreshPage() {
    if (refreshingPage) return;
    const targets = collectVisibleAvailabilityTargets();
    if (targets.length === 0) return;
    setRefreshingPage(true);
    try {
      await runPageAvailabilityRecheck(targets, queryClient);
    } finally {
      setRefreshingPage(false);
    }
  }

  function filterByGenre(g: string) {
    const nextLibraryType = tab === "library" ? libraryType : "all";
    const nextWatchStatus = tab === "library" ? watchStatus : "all";
    const nextMood = tab === "library" ? mood : "all";
    const nextYear = tab === "library" ? year : "all";
    if (tab !== "library") {
      setMediaTypeFilter("all");
      setLibraryType("all");
      setWatchStatus("all");
      setMood("all");
      setYear("all");
    }
    setGenres([g]);
    pushNav({
      tab: "library",
      selectedId: null,
      discoverDetailTarget: null,
      directorTarget: null,
      selectedListId: null,
      libraryType: nextLibraryType,
      watchStatus: nextWatchStatus,
      mood: nextMood,
      year: nextYear,
      genres: [g],
    });
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = 0;
    });
  }

  function openGenreFilter(g: string) {
    setMediaTypeFilter("all");
    setLibraryType("all");
    setWatchStatus("all");
    setMood("all");
    setYear("all");
    setGenres([g]);
    pushNav({
      tab: "library",
      selectedId: null,
      discoverDetailTarget: null,
      directorTarget: null,
      selectedListId: null,
      libraryType: "all",
      watchStatus: "all",
      mood: "all",
      year: "all",
      genres: [g],
    });
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = 0;
    });
  }

  const appWindow = getCurrentWindow();

  const headerSearch = (() => {
    if (
      createCustomRequest !== null ||
      shareCardTarget !== null ||
      selectedId !== null ||
      discoverDetailTarget !== null
    ) {
      return null;
    }
    if (directorTarget !== null) {
      return {
        value: personSearch,
        onChange: setPersonSearch,
        placeholder: `Search ${directorTarget}'s titles`,
      };
    }
    switch (tab) {
      case "library":
        return {
          value: search,
          onChange: setSearch,
          placeholder: "Filter library",
        };
      case "discover":
        return {
          value: discoverQuery,
          onChange: setDiscoverQuery,
          placeholder: "Search movies & TV shows",
          onSubmit: () => setDiscoverSubmitted(discoverQuery.trim()),
          onClear: () => {
            setDiscoverQuery("");
            setDiscoverSubmitted("");
          },
        };
      case "directors":
        return {
          value: directorsSearch,
          onChange: setDirectorsSearch,
          placeholder: "Filter directors",
        };
      case "authors":
        return {
          value: authorsSearch,
          onChange: setAuthorsSearch,
          placeholder: "Filter authors",
        };
      case "diary":
        return {
          value: diarySearch,
          onChange: setDiarySearch,
          placeholder: "Search diary...",
        };
      case "entries":
        return {
          value: entriesSearch,
          onChange: setEntriesSearch,
          placeholder: "Search entries...",
        };
      case "lists":
        return selectedListId !== null
          ? {
              value: listDetailSearch,
              onChange: setListDetailSearch,
              placeholder:
                activeListSummary?.list_type === "person"
                  ? "Filter artists..."
                  : "Filter titles...",
            }
          : {
              value: listsSearch,
              onChange: setListsSearch,
              placeholder: "Filter lists...",
            };
      case "wishlist":
        return {
          value: wishlistSearch,
          onChange: setWishlistSearch,
          placeholder: "Filter notifying",
        };
      case "downloads":
        return {
          value: downloadsSearch,
          onChange: setDownloadsSearch,
          placeholder: "Filter downloads",
        };
      default:
        return null;
    }
  })();

  return (
    <PaginationFooterProvider value={paginationFooter.contextValue}>
    <div className="flex h-screen flex-col overflow-hidden bg-[hsl(var(--background))] text-[hsl(var(--foreground))]">
      {/* Custom Frameless Window Titlebar */}
      <AppTitleBar
        appVersion={appVersion}
        downloadStats={downloadStats}
        profilesManifest={profilesManifest}
        activeProfile={activeProfile}
        profileMenuOpen={profileMenuOpen}
        setProfileMenuOpen={setProfileMenuOpen}
        profileMenuRef={profileMenuRef}
        handleSwitchProfile={handleSwitchProfile}
        setAddProfileOpen={setAddProfileOpen}
        availableUpdate={availableUpdate}
        setUpdateDialogOpen={setUpdateDialogOpen}
        checkingUpdate={checkingUpdate}
        setCheckingUpdate={setCheckingUpdate}
        setUpdateUpToDateFlash={setUpdateUpToDateFlash}
        updateUpToDateFlash={updateUpToDateFlash}
        setAvailableUpdate={setAvailableUpdate}
        appWindow={appWindow}
        isMaximized={isMaximized}
        colorsActive={tab === "colors"}
        onOpenColors={() => switchTab("colors")}
      />

      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar */}
      <AppSidebar
        allItems={libraryItems}
        unreadNotifications={unreadNotifications}
        tab={tab}
        selectedId={selectedId}
        switchTab={switchTab}
        setCmdOpen={setCmdOpen}
        setLogTarget={setLogTarget}
        setGlobalLogOpen={setGlobalLogOpen}
        priorityCounts={priorityCounts}
        priorityOpen={priorityOpen}
        setPriorityOpen={setPriorityOpen}
        sidebarCounts={sidebarCounts}
        libraryOpen={libraryOpen}
        setLibraryOpen={setLibraryOpen}
        browseOpen={browseOpen}
        setBrowseOpen={setBrowseOpen}
        mood={mood}
        watchStatus={watchStatus}
        isLibraryTypePage={isLibraryTypePage}
        libraryType={libraryType}
        directorTarget={directorTarget}
        libraryMediaTypeFilter={libraryMediaTypeFilter}
        setSelectedListId={setSelectedListId}
        tierCounts={tierCounts}
        tiersOpen={tiersOpen}
        setTiersOpen={setTiersOpen}
        settings={settings}
        moodsOpen={moodsOpen}
        setMoodsOpen={setMoodsOpen}
        moodCounts={moodCounts}
      />

      {/* Main Content */}
      <div className="flex flex-1 flex-col overflow-hidden">
        {/* Top Bar */}
      <AppTopBar
        navIndex={navIndex}
        goBack={goBack}
        goForward={goForward}
        navHistory={navHistory}
        refreshingPage={refreshingPage}
        handleRefreshPage={handleRefreshPage}
        selectedId={selectedId}
        discoverDetailTarget={discoverDetailTarget}
        directorTarget={directorTarget}
        tab={tab}
        selectedListId={selectedListId}
        activeListSummary={activeListSummary}
        watchStatus={watchStatus}
        mood={mood}
        libraryType={libraryType}
        downloadsTypeFilter={downloadsTypeFilter}
        setDownloadsTypeFilter={setDownloadsTypeFilter}
        mediaTypeFilter={mediaTypeFilter}
        setMediaTypeFilter={setMediaTypeFilter}
        allItems={allItems}
        filteredItems={filteredItems}
        setAddFolderOpen={setAddFolderOpen}
        handleRandomPick={handleRandomPick}
        notifRef={notifRef}
        notifOpen={notifOpen}
        setNotifOpen={setNotifOpen}
        unreadNotifications={unreadNotifications}
        checkingNotifications={checkingNotifications}
        setCheckingNotifications={setCheckingNotifications}
        queryClient={queryClient}
        availableNotifications={availableNotifications}
        openDiscoverDetail={openDiscoverDetail}
        aiOpen={aiOpen}
        setAiOpen={setAiOpen}
        switchTab={switchTab}
        customTitleDraftOpen={createCustomRequest !== null}
        shareCardTarget={shareCardTarget}
        headerSearch={headerSearch}
      />

        {/* Scrollable Body */}
        <main
          ref={mainRef}
          className={cn(
            "relative z-20 flex-1",
            shareCardTarget !== null
              ? "flex flex-col overflow-hidden"
              : createCustomRequest !== null
              ? "overflow-y-auto scroll-gutter-stable"
              : directorTarget === null && selectedId === null && tab === "library" && viewMode === "table"
              ? "flex flex-col overflow-hidden p-6"
              : directorTarget === null &&
                  selectedId === null &&
                  discoverDetailTarget === null &&
                  (tab === "directors" || tab === "authors")
                ? "flex flex-col overflow-hidden p-6"
              : directorTarget === null && selectedId === null && discoverDetailTarget === null && tab === "settings"
                ? "flex overflow-hidden"
                : selectedId !== null || discoverDetailTarget !== null
                  ? "overflow-y-auto scroll-gutter-stable"
                  : "overflow-y-auto scroll-gutter-stable p-6",
          )}
        >
          <Suspense
            fallback={
              tab === "settings" ? (
                <SettingsSkeleton />
              ) : tab === "diary" &&
                selectedId === null &&
                discoverDetailTarget === null &&
                directorTarget === null &&
                createCustomRequest === null ? (
                <DiaryPageSkeleton />
              ) : tab === "entries" &&
                selectedId === null &&
                discoverDetailTarget === null &&
                directorTarget === null &&
                createCustomRequest === null ? (
                <EntriesPageSkeleton />
              ) : selectedId !== null || discoverDetailTarget !== null ? (
                <MediaDetailSkeleton />
              ) : createCustomRequest !== null || shareCardTarget !== null ? (
                <MediaGridSkeleton count={12} showSectionTitle className="p-6" />
              ) : (
                <MediaGridSkeleton count={12} showSectionTitle />
              )
            }
          >
          {createCustomRequest !== null ? (
            <CustomTitleDraftPage
              key={createCustomRequest.nonce}
              initialTitle={createCustomRequest.query}
              onCancel={cancelCreateCustomTitle}
              onCreated={(id) => finishCustomTitleDraft(id, true)}
              onOpenExisting={(id) => finishCustomTitleDraft(id, true)}
            />
          ) : shareCardTarget !== null ? (
            <ShareStudioPage target={shareCardTarget} />
          ) : selectedId !== null || discoverDetailTarget !== null ? (
            <MediaDetailView
              mediaId={selectedId}
              discoverTarget={discoverDetailTarget}
              targetLogId={targetLogId}
              downloadTarget={detailDownloadTarget}
              onDownloadTargetConsumed={clearDetailDownloadTarget}
              editRequest={editDetailRequest}
              onEditRequestConsumed={() => setEditDetailRequest(null)}
              onBack={goBack}
              onOpenMedia={(id) => replaceDetail(id)}
              onFilterByDirector={openDirectorPage}
              onFilterByGenre={openGenreFilter}
              onOpenYearInDiscover={openDiscoverYear}
              onShareImage={openShareStudio}
              onOpenSettings={() => {
                setSettingsSection("yts");
                switchTab("settings");
              }}
              onOpenList={openList}
            />
          ) : directorTarget !== null ? (
            <PersonView
              key={`${directorTarget}:${personContext?.role ?? ""}:${personContext?.authorId ?? ""}`}
              personName={directorTarget}
              preferredRole={personContext?.role}
              explicitAuthorId={personContext?.authorId}
              mediaType={mediaTypeFilter}
              searchQuery={personSearch}
              onSearchChange={setPersonSearch}
              page={page}
              onPageChange={navigateToPage}
              onBack={goBack}
              onOpenMedia={(id) => openDetail(id)}
              onOpenDiscoverDetail={openDiscoverDetail}
              onLibraryContextMenu={(e, mediaId) => {
                const found = allItems.find((i) => i.id === mediaId);
                if (found) setContextMenu({ x: e.clientX, y: e.clientY, item: found });
              }}
              onDiscoverContextMenu={openDiscoverContextMenu}
            />
          ) : tab === "discover" ? (
            <DiscoverView
              mediaType={mediaTypeFilter}
              onResetMediaType={() => setMediaTypeFilter("all")}
              query={discoverQuery}
              onQueryChange={setDiscoverQuery}
              submittedQuery={discoverSubmitted}
              onSubmitQuery={(q) => setDiscoverSubmitted(q)}
              yearOverride={discoverYearRequest}
              page={page}
              onPageChange={navigateToPage}
              onOpenSettings={() => {
                setSettingsSection("yts");
                switchTab("settings");
              }}
              onOpenMedia={(id) => openDetail(id)}
              onOpenDiscoverDetail={openDiscoverDetail}
              onOpenDirector={openDirectorPage}
              onLibraryContextMenu={(e, mediaId) => {
                const found = allItems.find((i) => i.id === mediaId);
                if (found) setContextMenu({ x: e.clientX, y: e.clientY, item: found });
              }}
              onDiscoverContextMenu={openDiscoverContextMenu}
              onCreateCustomTitle={openCreateCustomTitle}
            />
          ) : tab === "diary" ? (
            <DiaryView
              mediaType={mediaTypeFilter}
              searchQuery={diarySearch}
              onSearchChange={setDiarySearch}
              page={page}
              onPageChange={navigateToPage}
              onOpenDetail={(id, entryId) => openDetail(id, entryId)}
              onShareImage={openShareStudio}
              onNotify={notifyMessage}
            />
          ) : tab === "entries" ? (
            <EntriesView
              mediaType={mediaTypeFilter}
              searchQuery={entriesSearch}
              onSearchChange={setEntriesSearch}
              page={page}
              onPageChange={navigateToPage}
              onOpenDetail={(id, entryId) => openDetail(id, entryId)}
              onShareImage={openShareStudio}
              onNotify={notifyMessage}
            />
          ) : tab === "lists" ? (
            selectedListId !== null ? (
              <ListDetailView
                listId={selectedListId}
                mediaType={mediaTypeFilter}
                onResetMediaType={() => setMediaTypeFilter("all")}
                searchQuery={listDetailSearch}
                onSearchChange={setListDetailSearch}
                page={page}
                onPageChange={navigateToPage}
                onBack={goBack}
                onOpenTitle={(id) => openDetail(id)}
                onOpenPerson={(name) => openDirectorPage(name)}
                onOpenList={openList}
                onQuickPlay={handleQuickPlay}
                findDownloadForItem={findDownloadForItem}
                onContextMenu={(e, item) =>
                  setContextMenu({ x: e.clientX, y: e.clientY, item })
                }
                wishlistKeySet={wishlistKeySet}
                onNotify={notifyMessage}
                onOpenTag={openTagInLists}
                onShareImage={openShareStudio}
              />
            ) : (
              <ListsView
                onOpenList={openList}
                onNotify={notifyMessage}
                searchQuery={listsSearch}
                onSearchChange={setListsSearch}
                selectedTags={listTagFilter}
                onSelectedTagsChange={setListTagFilter}
              />
            )
          ) : tab === "stats" ? (
            <StatsView
              mediaType={mediaTypeFilter}
              onOpenTier={(t) => {
                setSelectedId(null);
                setTierFilter(t);
                setWatchStatus("all");
                setTab("library");
              }}
              onOpenGenre={(g) => openGenreFilter(g)}
              onOpenDirector={(d) => openDirectorPage(d)}
              onOpenTitle={openDetail}
            />
          ) : tab === "wishlist" ? (
            <WantToDownloadView
              mediaType={mediaTypeFilter}
              searchText={wishlistSearch}
              onSearchChange={setWishlistSearch}
              allItems={allItems}
              findDownloadForItem={findDownloadForItem}
              onOpenDetail={(id) => openDetail(id)}
              onOpenDiscoverDetail={openDiscoverDetail}
              onOpenDirector={openDirectorPage}
              onSelectYear={filterByYear}
              onToggleGenre={filterByGenre}
              onQuickPlay={handleQuickPlay}
              onLibraryContextMenu={(e, tmdbId, mt) => {
                const found = allItems.find((i) => i.tmdb_id === tmdbId && i.media_type === mt);
                if (found) {
                  setContextMenu({ x: e.clientX, y: e.clientY, item: found });
                  return true;
                }
                return false;
              }}
              onDiscoverContextMenu={openDiscoverContextMenu}
            />
          ) : tab === "downloads" ? (
            <DownloadsView
              mediaType={mediaTypeFilter}
              typeFilter={downloadsTypeFilter}
              onTypeFilterChange={setDownloadsTypeFilter}
              searchText={downloadsSearch}
              onSearchChange={setDownloadsSearch}
              page={page}
              onPageChange={navigateToPage}
              onOpenSettings={() => {
                setSettingsSection("torrents");
                switchTab("settings");
              }}
              onOpenMedia={(id) => openDetail(id)}
              onOpenDiscoverDetail={openDiscoverDetail}
              onOpenYts={() => switchTab("discover")}
              onOpenDirector={openDirectorPage}
            />
          ) : tab === "settings" ? (
            <SettingsView
              scanTarget={scanTarget}
              onStartScan={handleScan}
              onRematchUnmatched={handleRematchUnmatched}
              focusSection={settingsSection}
              onFocusedSection={() => setSettingsSection(null)}
              onProfileChanged={runProfileTransition}
              onOpenAddProfile={() => setAddProfileOpen(true)}
              onOpenOnboarding={() => setOnboardingOpen(true)}
            />
          ) : tab === "colors" ? (
            <ColorDebuggerView />
          ) : tab === "directors" ? (
            <DirectorsView
              items={libraryItems}
              mediaType="all"
              searchQuery={directorsSearch}
              onSearchChange={setDirectorsSearch}
              page={page}
              onPageChange={navigateToPage}
              onOpenDirector={openDirectorPage}
            />
          ) : tab === "authors" ? (
            <AuthorsView
              items={libraryItems}
              searchQuery={authorsSearch}
              page={page}
              onPageChange={navigateToPage}
              onOpenAuthor={(name, authorId) =>
                openDirectorPage(name, { role: "books", authorId })
              }
            />
          ) : null}
          </Suspense>
          {createCustomRequest === null &&
          shareCardTarget === null &&
          selectedId === null &&
          discoverDetailTarget === null &&
          directorTarget === null &&
          tab === "home" ? (
      <HomePage
        isLoading={isLoading}
        allItems={libraryItems}
        folders={folders}
        setTab={setTab}
        scanning={scanning}
        handleScan={handleScan}
        settings={settings}
        aiOpen={aiOpen}
        handleQuickPlay={handleQuickPlay}
        openDetail={openDetail}
        rewatchItems={rewatchItems}
        openLibrary={(status, mediaType) => {
          // Plain library pages read the sidebar type; filtered pages
          // (completed, to_watch, ...) read the header type filter.
          if (status === "all") setLibraryType(mediaType);
          else setMediaTypeFilter(mediaType);
          switchTab("library", status, "all");
        }}
        onOpenList={openList}
        onOpenLists={() => {
          switchTab("lists");
        }}
        onOpenEntries={() => switchTab("entries")}
        gridClass={gridClass}
        wishlistKeySet={wishlistKeySet}
        findDownloadForItem={findDownloadForItem}
        setContextMenu={setContextMenu}
        filterByYear={filterByYear}
        filterByDirector={filterByDirector}
        filterByGenre={filterByGenre}
        selectionMode={selectionMode}
        selectedIds={selectedIds}
        toggleSelectId={toggleSelectId}
      />
          ) : createCustomRequest === null &&
            shareCardTarget === null &&
            selectedId === null &&
            discoverDetailTarget === null &&
            directorTarget === null &&
            tab === "library" ? (
      <LibraryPage
        viewMode={viewMode}
        emptyMessage="No items match your current filters"
        hasActiveFilters={hasActiveFilters}
        clearFilters={clearFilters}
        updateViewMode={updateViewMode}
        setLibraryType={setLibraryType}
        setMediaTypeFilter={setMediaTypeFilter}
        dimWatched={dimWatched}
        toggleDimWatched={toggleDimWatched}
        selectionMode={selectionMode}
        toggleSelectionMode={toggleSelectionMode}
        aiOpen={aiOpen}
        showInlineStatusFilter={showInlineStatusFilter}
        moodWatchStatus={moodWatchStatus}
        setMoodWatchStatus={setMoodWatchStatus}
        libraryPresence={libraryPresence}
        setLibraryPresence={setLibraryPresence}
        tierFilter={tierFilter}
        setTierFilter={setTierFilter}
        genres={genres}
        setGenres={setGenres}
        filterOptions={filterOptions}
        year={year}
        setYear={setYear}
        languageFilter={languageFilter}
        setLanguageFilter={setLanguageFilter}
        languageSelectOptions={languageSelectOptions}
        countryFilter={countryFilter}
        setCountryFilter={setCountryFilter}
        countrySelectOptions={countrySelectOptions}
        sortBy={sortBy}
        setSortBy={setSortBy}
        effectiveWatchStatus={effectiveWatchStatus}
        libraryMediaTypeFilter={libraryMediaTypeFilter}
        filtersPopoverRef={filtersPopoverRef}
        filtersPopoverOpen={filtersPopoverOpen}
        setFiltersPopoverOpen={setFiltersPopoverOpen}
        isLoading={isLoading}
        sortedItems={sortedItems}
        paginatedItems={paginatedItems}
        sortField={sortField}
        sortDir={sortDir}
        openDetail={openDetail}
        handleQuickPlay={handleQuickPlay}
        setContextMenu={setContextMenu}
        selectedIds={selectedIds}
        toggleSelectId={toggleSelectId}
        isLibraryTypePage={isLibraryTypePage}
        switchTab={switchTab}
        filterByYear={filterByYear}
        filterByDirector={filterByDirector}
        filterByGenre={filterByGenre}
        gridClass={gridClass}
        wishlistKeySet={wishlistKeySet}
        findDownloadForItem={findDownloadForItem}
        safePage={safePage}
        totalPages={totalPages}
        pageSize={pageSize}
        setPage={navigateToPage}
      />
          ) : null}
        </main>

        {/* Persistent pagination footer: lives outside the scroll area so
            pages always keep their pager visible, styled like the header. */}
        {paginationFooter.footerActive && (
          <footer
            ref={paginationFooter.footerRef}
            className="flex h-10 shrink-0 items-center gap-4 border-t border-[hsl(var(--border))] px-6"
          />
        )}
      </div>

      <AddTitleFolderDialog
        open={addFolderOpen}
        onOpenChange={setAddFolderOpen}
        defaultType={(() => {
          const activeType = tab === "library" ? libraryMediaTypeFilter : mediaTypeFilter;
          if (activeType === "tv") return "tv";
          if (activeType === "book") return "book";
          return "movie";
        })()}
        onImported={async (newId) => {
          await refreshAllLists();
          openDetail(newId);
        }}
      />

      <Suspense fallback={null}>
        <AiAdvisorSidebar
          open={aiOpen}
          onClose={() => setAiOpen(false)}
          allItems={libraryItems}
          hasApiKey={Boolean(settings?.gemini_api_key?.trim())}
          onSelectMedia={(id) => openDetail(id)}
          onPlayFile={handleQuickPlay}
          onOpenSettings={() => switchTab("settings")}
          selectedIds={Array.from(selectedIds)}
          aiMoodTrigger={aiMoodTrigger}
          onMoodsApplied={async (count) => {
            await refreshAllLists();
            showNotice({
              stage: "done",
              message: `Applied ${count} AI mood update${count === 1 ? "" : "s"}`,
              current: count,
              total: count,
              dismissMs: AI_MOOD_NOTICE_MS,
            });
          }}
        />
      </Suspense>
      </div>

      <Suspense fallback={null}>
        <CommandSearch
          open={cmdOpen}
          onOpenChange={setCmdOpen}
          items={searchableItems}
          onSelect={(item) => openDetail(item.id)}
          onOpenDiscoverDetail={openDiscoverDetail}
          onOpenDirector={openDirectorPage}
          onCreateCustomTitle={openCreateCustomTitle}
        />
      </Suspense>

      {/* Right-click Context Menu */}
      <AppContextMenu
        contextMenu={contextMenu}
        allItems={allItems}
        handleQuickPlay={handleQuickPlay}
        setFixMatchItem={setFixMatchItem}
        setChangePosterItem={setChangePosterItem}
        onEditDetails={openDetailInEdit}
        handleRematchItems={handleRematchItems}
        refreshAllLists={refreshAllLists}
        setLogTarget={setLogTarget}
        setAddToListTarget={setAddToListTarget}
        tab={tab}
        selectedListId={selectedListId}
        queryClient={queryClient}
        selectedIds={selectedIds}
        openDiscoverDetail={openDiscoverDetail}
        openDirectorPage={openDirectorPage}
        settings={settings}
        showNotice={showNotice}
        toggleSelectId={toggleSelectId}
        openRemoveFromLibraryConfirm={openRemoveFromLibraryConfirm}
        onDeleteCustomTitle={openCustomTitleDeleteConfirm}
        wishlistKeySet={wishlistKeySet}
        setContextMenu={setContextMenu}
      />

      <AppDialogs
        fixMatchItem={fixMatchItem}
        setFixMatchItem={setFixMatchItem}
        refreshAllLists={refreshAllLists}
        addFolderOpen={addFolderOpen}
        setAddFolderOpen={setAddFolderOpen}
        tab={tab}
        libraryMediaTypeFilter={libraryMediaTypeFilter}
        mediaTypeFilter={mediaTypeFilter}
        openDetail={openDetail}
        onEditDetails={openDetailInEdit}
        externalTorrentSource={externalTorrentSource}
        onExternalTorrentClose={dismissExternalTorrent}
        queryClient={queryClient}
        switchTab={switchTab}
        logTarget={logTarget}
        globalLogOpen={globalLogOpen}
        setLogTarget={setLogTarget}
        setGlobalLogOpen={setGlobalLogOpen}
        changePosterItem={changePosterItem}
        setChangePosterItem={setChangePosterItem}
        openCreateCustomTitle={openCreateCustomTitle}
        EntryComposerDialog={EntryComposerDialog}
        addProfileOpen={addProfileOpen}
        setAddProfileOpen={setAddProfileOpen}
        activeProfile={activeProfile}
        handleCreateProfile={handleCreateProfile}
        onboardingOpen={onboardingOpen}
        setOnboardingOpen={setOnboardingOpen}
        settings={settings}
        folders={folders}
        handleScan={handleScan}
        markOnboardingCompleted={markOnboardingCompleted}
        switchingProfile={switchingProfile}
      />

      {/* Floating Multi-Action Bar */}
      <FloatingActionBar
        selectionMode={selectionMode}
        tab={tab}
        pageItems={paginatedItems}
        allItems={allItems}
        selectedIds={selectedIds}
        bulkBusy={bulkBusy}
        selectAll={selectAll}
        deselectAll={deselectAll}
        scanning={scanning}
        handleRematchItems={handleRematchItems}
        applyingPosters={applyingPosters}
        showNotice={showNotice}
        handleBulkTrackStatus={handleBulkTrackStatus}
        handleBulkPlannedPriority={handleBulkPlannedPriority}
        handleBulkTier={handleBulkTier}
        settings={settings}
        setAiOpen={setAiOpen}
        setAiMoodTrigger={setAiMoodTrigger}
        setAddToListTarget={setAddToListTarget}
        handleBulkClearTracking={handleBulkClearTracking}
        openRemoveFromLibraryConfirm={openRemoveFromLibraryConfirm}
        openCustomTitleDeleteConfirm={openCustomTitleDeleteConfirm}
        raised={paginationFooter.footerActive}
        clearSelection={clearSelection}
      />

      {/* Persistent Scan Progress Toast */}
      <AddToListPrompt
        addToListTarget={addToListTarget}
        setAddToListTarget={setAddToListTarget}
        openList={openList}
      />
      <NoticeToast
        notice={notice}
        onDismiss={clearNotice}
        onCancel={cancelScan}
      />
      {/* Background Letterboxd import progress (visible on every tab). */}
      <ImportProgressToast />
      {/* Update Available Dialog */}
      <UpdateAvailableDialog
        availableUpdate={availableUpdate}
        updateDialogOpen={updateDialogOpen}
        setUpdateDialogOpen={setUpdateDialogOpen}
        installingUpdate={installingUpdate}
        setInstallingUpdate={setInstallingUpdate}
        updateError={updateError}
        setUpdateError={setUpdateError}
      />
      <DeleteDiskDialog
        diskDeleteTarget={diskDeleteTarget}
        clearDiskDeleteTarget={clearDiskDeleteTarget}
        bulkBusy={bulkBusy}
        handleDeleteCustomTitle={handleDeleteCustomTitle}
        handleRemoveFromLibrary={handleRemoveFromLibrary}
      />
      <ToastHost />
    </div>
    </PaginationFooterProvider>
  );
}

/**
 * Routes on the Tauri window label: the dedicated `player` window renders the
 * player shell, the two transparent fullscreen chrome overlay windows render
 * only their bar (Round 5), and every other window renders the main app.
 */
function WindowRouter() {
  const label = getCurrentWindow().label;
  if (label === "player") return <PlayerWindow />;
  if (label === "player-chrome-header") return <PlayerChromeOverlay role="header" />;
  if (label === "player-chrome-footer") return <PlayerChromeOverlay role="footer" />;
  if (label === "player-seek-preview") return <SeekPreviewOverlay />;
  return <App />;
}

export default WindowRouter;
