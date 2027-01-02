import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { GoodreadsBookMetadata } from "@/lib/goodreadsImport";
import type {
  AiChatMessage,
  AiChatResponse,
  AiMoodSuggestion,
  AppSettings,
  AutoCategorizeResult,
  CreateCustomTitleInput,
  CreditInput,
  CustomListDetail,
  CustomListSummary,
  DetectedPlayer,
  IgnoredPathItem,
  DiaryActivityRow,
  DiaryQuery,
  DiaryEntryItem,
  DiaryResponse,
  DiscoverResponse,
  DuplicateTitleMatch,
  EntriesQuery,
  Entry,
  FilterOptions,
  HomeShelf,
  ImportCustomTitleInput,
  ImportCustomTitleOutcome,
  LibraryStats,
  ListMediaInput,
  AddBookChapterBookmarkInput,
  BookAudioMetadata,
  BookAudioProgress,
  BookChapterBookmark,
  BookDuplicateInfo,
  BookTtsProgress,
  SaveBookAudioProgressInput,
  SaveBookTtsProgressInput,
  TtsAudio,
  TtsComponentProgress,
  TtsStatus,
  MergeDuplicateBooksResult,
  ReadingProgress,
  OcrPageRecord,
  SaveOcrPageInput,
  SaveReadingProgressInput,
  ListMembershipInfo,
  ListPersonInput,
  MediaCredit,
  MediaDetail,
  MediaItem,
  MediaQuery,
  MoodUpdateItem,
  NextEpisodeCard,
  Person,
  PersonSummary,
  PlaybackCompletionOutcome,
  PlaybackProgress,
  PlaybackState,
  RewatchInfo,
  SaveEntryInput,
  SaveEntryResult,
  ScanResult,
  Screenshot,
  SkipSegment,
  DeleteScreenshotsResult,
  StreamBufferStatus,
  StreamSession,
  ClipExportResult,
  SubtitleOption,
  SubtitleSyncResult,
  TagSummary,
  TmdbPeopleResponse,
  TmdbPersonProfile,
  TmdbPosterOption,
  TmdbSearchCandidate,
  UnlinkedDirector,
  TitleTrailer,
  TmdbTitleDetail,
  TmdbTvEpisode,
  TmdbTvSeason,
  TorrentItem,
  TrackStatus,
  TrackStatusOutcome,
  UpdateMediaDetailsInput,
  PlannedPriority,
  SwitchBookEditionInput,
  Tier,
  TrackBookInput,
  UpdateBookProgressInput,
  LetterboxdExportFiles,
  ImportDiaryEntryInput,
  ImportDiaryEntriesResult,
  WatchedEpisode,
  UnifiedTorrentOption,
  UrlMetadata,
  WantToDownloadItem,
  WatchedFolder,
} from "@/types";

/**
 * Streamable URL for a file the backend allow-listed through the asset
 * protocol (audiobook files after `prepare_book_audio_file`).
 */
export function assetUrl(path: string): string {
  return convertFileSrc(path);
}

/** Subscribe to runtime/voice download progress events. */
export function listenTtsComponentProgress(
  handler: (progress: TtsComponentProgress) => void,
): Promise<UnlistenFn> {
  return listen<TtsComponentProgress>("tts-component-progress", (event) =>
    handler(event.payload),
  );
}

export function localImageUrl(path: string | null): string | null {
  if (!path) return null;
  if (
    path.startsWith("http://") ||
    path.startsWith("https://") ||
    path.startsWith("data:")
  ) {
    return path;
  }
  return convertFileSrc(path);
}

export const api = {
  getSettings: () => invoke<AppSettings>("get_settings"),
  saveSettings: (settings: AppSettings) =>
    invoke<void>("save_settings", { settings }),
  /** Installed font family names for the subtitle font picker. */
  listSystemFonts: () => invoke<string[]>("list_system_fonts"),
  setSpeedProfile: (profile: "low" | "medium" | "high") =>
    invoke<AppSettings>("set_speed_profile", { profile }),
  listFolders: () => invoke<WatchedFolder[]>("list_folders"),
  addFolder: (path: string, mediaHint: string) =>
    invoke<WatchedFolder>("add_folder", { path, mediaHint }),
  removeFolder: (folderId: number) =>
    invoke<void>("remove_folder", { folderId }),
  scanLibrary: (mediaType?: "movie" | "tv" | "book") =>
    invoke<ScanResult>("scan_library", { mediaType: mediaType ?? null }),
  cancelScan: () => invoke<void>("cancel_scan"),
  rematchUnmatched: () => invoke<ScanResult>("rematch_unmatched"),
  rematchItems: (mediaIds: number[]) =>
    invoke<ScanResult>("rematch_items", { mediaIds }),
  removeMediaItems: (mediaIds: number[], ignoreFiles = true, deleteEntries = false) =>
    invoke<void>("remove_media_items", { mediaIds, ignoreFiles, deleteEntries }),
  listIgnoredPaths: () =>
    invoke<IgnoredPathItem[]>("list_ignored_paths"),
  unignorePath: (filePath: string) =>
    invoke<void>("unignore_path", { filePath }),
  unignoreAllPaths: () => invoke<number>("unignore_all_paths"),
  resetLibrary: () => invoke<void>("reset_library"),
  clearAllData: () => invoke<void>("clear_all_data"),
  listMedia: (query: MediaQuery) => invoke<MediaItem[]>("list_media", { query }),
  getMediaDetail: (mediaId: number) =>
    invoke<MediaDetail>("get_media_detail", { mediaId }),
  findBookByWorkId: (workId: string) =>
    invoke<number | null>("find_book_by_work_id", { workId }),
  fetchGoodreadsBookMetadata: (bookId: string) =>
    invoke<GoodreadsBookMetadata | null>("fetch_goodreads_book_metadata", {
      bookId,
    }),
  trackBook: (input: TrackBookInput) =>
    invoke<number>("track_book", { input }),
  applyBookMetadataMatch: (mediaId: number, input: TrackBookInput) =>
    invoke<number>("apply_book_metadata_match", { mediaId, input }),
  findBookDuplicate: (input: TrackBookInput) =>
    invoke<BookDuplicateInfo | null>("find_book_duplicate", { input }),
  mergeDuplicateBooks: () =>
    invoke<MergeDuplicateBooksResult>("merge_duplicate_books"),
  getReadingProgress: (mediaId: number, filePath: string) =>
    invoke<ReadingProgress | null>("get_reading_progress", { mediaId, filePath }),
  listReadingProgressForMedia: (mediaId: number) =>
    invoke<ReadingProgress[]>("list_reading_progress_for_media", { mediaId }),
  saveReadingProgress: (input: SaveReadingProgressInput) =>
    invoke<ReadingProgress>("save_reading_progress", { input }),
  prepareBookAudioFile: (mediaId: number, filePath: string) =>
    invoke<void>("prepare_book_audio_file", { mediaId, filePath }),
  probeBookAudioFile: (filePath: string) =>
    invoke<BookAudioMetadata>("probe_book_audio_file", { filePath }),
  getBookAudioProgress: (mediaId: number, filePath: string) =>
    invoke<BookAudioProgress | null>("get_book_audio_progress", {
      mediaId,
      filePath,
    }),
  getBookAudioResumePosition: (mediaId: number, filePath: string) =>
    invoke<number>("get_book_audio_resume_position", { mediaId, filePath }),
  listBookAudioProgress: (mediaId: number) =>
    invoke<BookAudioProgress[]>("list_book_audio_progress", { mediaId }),
  saveBookAudioProgress: (input: SaveBookAudioProgressInput) =>
    invoke<BookAudioProgress>("save_book_audio_progress", { input }),
  ttsGetStatus: () => invoke<TtsStatus>("tts_get_status"),
  ttsPrepareRuntime: () => invoke<TtsStatus>("tts_prepare_runtime"),
  ttsDownloadVoice: (voiceId: string) =>
    invoke<TtsStatus>("tts_download_voice", { voiceId }),
  ttsRemoveVoice: (voiceId: string) =>
    invoke<TtsStatus>("tts_remove_voice", { voiceId }),
  ttsClearCache: () => invoke<TtsStatus>("tts_clear_cache"),
  ttsSynthesize: (text: string, lang: string, voiceId: string) =>
    invoke<TtsAudio>("tts_synthesize", { text, lang, voiceId }),
  getBookTtsProgress: (mediaId: number, filePath: string) =>
    invoke<BookTtsProgress | null>("get_book_tts_progress", {
      mediaId,
      filePath,
    }),
  saveBookTtsProgress: (input: SaveBookTtsProgressInput) =>
    invoke<void>("save_book_tts_progress", { input }),
  listBookChapterBookmarks: (mediaId: number, filePath: string) =>
    invoke<BookChapterBookmark[]>("list_book_chapter_bookmarks", {
      mediaId,
      filePath,
    }),
  addBookChapterBookmark: (input: AddBookChapterBookmarkInput) =>
    invoke<BookChapterBookmark>("add_book_chapter_bookmark", { input }),
  renameBookChapterBookmark: (id: number, title: string, page?: number) =>
    invoke<BookChapterBookmark>("rename_book_chapter_bookmark", {
      id,
      title,
      page: page ?? null,
    }),
  deleteBookChapterBookmark: (id: number) =>
    invoke<void>("delete_book_chapter_bookmark", { id }),
  setPrimaryBookFile: (mediaId: number, filePath: string) =>
    invoke<MediaItem>("set_primary_book_file", { mediaId, filePath }),
  getOcrPages: (filePath: string, lang: string) =>
    invoke<OcrPageRecord[]>("get_ocr_pages", { filePath, lang }),
  getAllOcrPages: (filePath: string) =>
    invoke<OcrPageRecord[]>("get_all_ocr_pages", { filePath }),
  saveOcrPage: (input: SaveOcrPageInput) =>
    invoke<OcrPageRecord>("save_ocr_page", { input }),
  deleteOcrPages: (filePath: string, lang: string, pages: number[]) =>
    invoke<void>("delete_ocr_pages", { filePath, lang, pages }),
  deleteOcrPage: (filePath: string, pageNumber: number) =>
    invoke<void>("delete_ocr_page", { filePath, pageNumber }),
  cleanupOcrPage: (
    filePath: string,
    pageNumber: number,
    lang: string,
    imageBase64: string,
  ) =>
    invoke<OcrPageRecord>("cleanup_ocr_page", {
      filePath,
      pageNumber,
      lang,
      imageBase64,
    }),
  cancelAiCleanup: () => invoke<void>("cancel_ai_cleanup"),
  clearOcrAiCleanup: (filePath: string, pageNumber: number) =>
    invoke<void>("clear_ocr_ai_cleanup", { filePath, pageNumber }),
  clearOcrCache: (filePath: string, lang?: string) =>
    invoke<void>("clear_ocr_cache", { filePath, lang: lang ?? null }),
  readLocalBookBytes: (path: string) =>
    invoke<number[]>("read_local_book_bytes", { path }),
  openBookExternally: (path: string) =>
    invoke<void>("open_book_externally", { path }),
  openBookReaderWindow: (mediaId: number, title: string, filePath: string) =>
    invoke<void>("open_book_reader_window", { mediaId, title, filePath }),
  updateBookReadingProgress: (input: UpdateBookProgressInput) =>
    invoke<MediaItem>("update_book_reading_progress", { input }),
  switchBookEdition: (input: SwitchBookEditionInput) =>
    invoke<MediaItem>("switch_book_edition", { input }),
  attachBookFile: (mediaId: number, filePath: string) =>
    invoke<void>("attach_book_file", { mediaId, filePath }),
  attachBookFolder: (mediaId: number, folderPath: string) =>
    invoke<number>("attach_book_folder", { mediaId, folderPath }),
  getFilterOptions: (mediaType?: string) =>
    invoke<FilterOptions>("get_filter_options", {
      mediaType: mediaType ?? null,
    }),
  setWatchStatus: (mediaId: number, status: string) =>
    invoke<void>("set_watch_status", { mediaId, status }),
  setMediaStatus: (
    mediaId: number,
    status: TrackStatus,
    options?: { wantToWatch?: boolean; plannedPriority?: PlannedPriority | null },
  ) =>
    invoke<TrackStatusOutcome>("set_media_status", {
      mediaId,
      status,
      wantToWatch: options?.wantToWatch ?? null,
      plannedPriority: options?.plannedPriority ?? null,
    }),
  /** "Mark Completed" on the title page: TV backfill + Undo support. */
  completeTitleManually: (
    mediaId: number,
    options?: { wantToWatch?: boolean; plannedPriority?: PlannedPriority | null },
  ) =>
    invoke<TrackStatusOutcome>("complete_title_manually", {
      mediaId,
      wantToWatch: options?.wantToWatch ?? null,
      plannedPriority: options?.plannedPriority ?? null,
    }),
  undoManualCompletion: (mediaId: number) =>
    invoke<void>("undo_manual_completion", { mediaId }),
  toggleWantToWatch: (
    mediaId: number,
    plannedPriority?: PlannedPriority | null,
  ) =>
    invoke<boolean>("toggle_want_to_watch", {
      mediaId,
      plannedPriority: plannedPriority === undefined ? null : plannedPriority,
    }),
  setPlannedPriority: (
    mediaId: number,
    priority: PlannedPriority | null,
  ) => invoke<void>("set_planned_priority", { mediaId, priority }),
  toggleFavorite: (mediaId: number) =>
    invoke<boolean>("toggle_favorite", { mediaId }),
  /** Applying a tier implies Completed unless the title already is. */
  setMediaTier: (mediaId: number, tier: Tier | null) =>
    invoke<TrackStatusOutcome>("set_media_tier", { mediaId, tier }),
  clearMediaTracking: (mediaId: number) =>
    invoke<void>("clear_media_tracking", { mediaId }),
  unlinkMediaFile: (fileId: number) =>
    invoke<number>("unlink_media_file", { fileId }),
  ignoreMediaFile: (fileId: number) =>
    invoke<void>("ignore_media_file", { fileId }),
  checkRewatchStatus: (mediaItemId: number) =>
    invoke<RewatchInfo>("check_rewatch_status", { mediaItemId }),
  saveEntry: (input: SaveEntryInput) =>
    invoke<SaveEntryResult>("save_entry", { input }),
  deleteEntry: (entryId: number) => invoke<void>("delete_entry", { entryId }),
  bulkDeleteEntries: (entryIds: number[]) =>
    invoke<number>("bulk_delete_entries", { entryIds }),
  bulkUpdateEntryTags: (params: {
    entryIds: number[];
    addTags?: string[];
    removeTags?: string[];
  }) =>
    invoke<number>("bulk_update_entry_tags", {
      entryIds: params.entryIds,
      addTags: params.addTags ?? [],
      removeTags: params.removeTags ?? [],
    }),
  listEntriesForMedia: (mediaItemId: number) =>
    invoke<Entry[]>("list_entries_for_media", { mediaItemId }),
  getUnifiedDiary: (query: DiaryQuery) =>
    invoke<DiaryResponse>("get_unified_diary", { query }),
  listAllEntries: (query: EntriesQuery) =>
    invoke<DiaryEntryItem[]>("list_all_entries", { query }),
  listDiaryActivity: () =>
    invoke<DiaryActivityRow[]>("list_diary_activity"),
  importTrackerItem: (params: {
    tmdbId?: number | null;
    externalId?: string | null;
    /** Target an existing media item (e.g. an imported custom title). */
    mediaId?: number | null;
    mediaType: "movie" | "tv" | "book";
    title: string;
    year?: number | null;
    status?: TrackStatus | null;
    wantToWatch?: boolean | null;
    plannedPriority?: PlannedPriority | null;
    tier?: Tier | null;
    addedAt?: string | null;
    completedAt?: string | null;
    skipExisting: boolean;
    /** Letterboxd film page link to remember on the imported title. */
    letterboxdUrl?: string | null;
  }) =>
    invoke<[number, boolean]>("import_tracker_item", {
      tmdbId: params.tmdbId ?? null,
      externalId: params.externalId ?? null,
      mediaId: params.mediaId ?? null,
      mediaType: params.mediaType,
      title: params.title,
      year: params.year ?? null,
      status: params.status ?? null,
      wantToWatch: params.wantToWatch ?? null,
      plannedPriority: params.plannedPriority ?? null,
      tier: params.tier ?? null,
      addedAt: params.addedAt ?? null,
      completedAt: params.completedAt ?? null,
      skipExisting: params.skipExisting,
      letterboxdUrl: params.letterboxdUrl ?? null,
    }),
  importWatchedEpisodes: (
    mediaItemId: number,
    episodes: {
      season_number: number;
      episode_number: number;
      episode_title?: string | null;
      watched_at?: string | null;
    }[],
  ) =>
    invoke<number>("import_watched_episodes", {
      mediaItemId,
      episodes: episodes.map((e) => ({
        season_number: e.season_number,
        episode_number: e.episode_number,
        episode_title: e.episode_title ?? null,
        watched_at: e.watched_at ?? null,
      })),
    }),
  saveTextFile: (path: string, content: string) =>
    invoke<void>("save_text_file", { path, content }),
  saveBinaryFile: (path: string, bytes: number[]) =>
    invoke<void>("save_binary_file", { path, bytes }),
  readLetterboxdExport: (path: string) =>
    invoke<LetterboxdExportFiles>("read_letterboxd_export", { path }),
  fetchLetterboxdList: (url: string) =>
    invoke<string[]>("fetch_letterboxd_list", { url }),
  importDiaryEntries: (
    inputs: ImportDiaryEntryInput[],
    mode: "skip" | "fill",
  ) =>
    invoke<ImportDiaryEntriesResult>("import_diary_entries", { inputs, mode }),
  getWatchedEpisodes: (mediaItemId: number) =>
    invoke<WatchedEpisode[]>("get_watched_episodes", { mediaItemId }),
  markEpisodeWatched: (params: {
    mediaItemId: number;
    seasonNumber: number;
    episodeNumber: number;
    episodeTitle?: string | null;
    runtime?: number | null;
  }) =>
    invoke<boolean>("mark_episode_watched", {
      mediaItemId: params.mediaItemId,
      seasonNumber: params.seasonNumber,
      episodeNumber: params.episodeNumber,
      episodeTitle: params.episodeTitle ?? null,
      runtime: params.runtime ?? null,
    }),
  unmarkEpisodeWatched: (params: {
    mediaItemId: number;
    seasonNumber: number;
    episodeNumber: number;
  }) =>
    invoke<void>("unmark_episode_watched", {
      mediaItemId: params.mediaItemId,
      seasonNumber: params.seasonNumber,
      episodeNumber: params.episodeNumber,
    }),
  markSeasonWatched: (params: {
    mediaItemId: number;
    seasonNumber: number;
    episodes: {
      episode_number: number;
      episode_title?: string | null;
      runtime?: number | null;
    }[];
    watched: boolean;
  }) =>
    invoke<void>("mark_season_watched", {
      mediaItemId: params.mediaItemId,
      seasonNumber: params.seasonNumber,
      episodes: params.episodes.map((e) => ({
        episode_number: e.episode_number,
        episode_title: e.episode_title ?? null,
        runtime: e.runtime ?? null,
      })),
      watched: params.watched,
    }),
  /** Player completion: ticks a playable only if not watched yet. */
  completePlayable: (params: {
    mediaItemId: number;
    seasonNumber: number;
    episodeNumber: number;
    episodeTitle?: string | null;
    runtime?: number | null;
    fileId?: number | null;
    durationMs?: number | null;
  }) =>
    invoke<PlaybackCompletionOutcome>("complete_playable", {
      mediaItemId: params.mediaItemId,
      seasonNumber: params.seasonNumber,
      episodeNumber: params.episodeNumber,
      episodeTitle: params.episodeTitle ?? null,
      runtime: params.runtime ?? null,
      fileId: params.fileId ?? null,
      durationMs: params.durationMs ?? null,
    }),
  /** Undoes one playback completion; turns the row back into a bookmark. */
  undoPlaybackCompletion: (params: {
    mediaItemId: number;
    seasonNumber: number;
    episodeNumber: number;
    positionMs: number;
  }) =>
    invoke<void>("undo_playback_completion", {
      mediaItemId: params.mediaItemId,
      seasonNumber: params.seasonNumber,
      episodeNumber: params.episodeNumber,
      positionMs: params.positionMs,
    }),
  trackDiscoverTitle: (params: {
    tmdbId?: number | null;
    imdbId?: string | null;
    mediaType: "movie" | "tv" | "book";
    title: string;
    year?: number | null;
    overview?: string | null;
    status?: TrackStatus;
    wantToWatch?: boolean;
    plannedPriority?: PlannedPriority;
    tier?: Tier;
    toggleFav?: boolean;
  }) =>
    invoke<number>("track_discover_title", {
      tmdbId: params.tmdbId ?? null,
      imdbId: params.imdbId ?? null,
      mediaType: params.mediaType,
      title: params.title,
      year: params.year ?? null,
      overview: params.overview ?? null,
      status: params.status ?? null,
      wantToWatch: params.wantToWatch ?? null,
      plannedPriority: params.plannedPriority ?? null,
      tier: params.tier ?? null,
      toggleFav: params.toggleFav ?? null,
    }),
  setMood: (mediaId: number, mood: string) =>
    invoke<void>("set_mood", { mediaId, mood }),
  autoCategorizeMoods: () =>
    invoke<AutoCategorizeResult>("auto_categorize_moods"),
  suggestMoodsWithAi: (
    scope: "uncategorized" | "all_unlocked" | "selected",
    mediaIds?: number[],
  ) =>
    invoke<AiMoodSuggestion[]>("suggest_moods_with_ai", {
      scope,
      mediaIds: mediaIds ?? null,
    }),
  applyMoodUpdates: (updates: MoodUpdateItem[]) =>
    invoke<number>("apply_mood_updates", { updates }),
  setFileWatched: (fileId: number, watched: boolean) =>
    invoke<void>("set_file_watched", { fileId, watched }),
  playInPlayer: (filePath: string) =>
    invoke<void>("play_in_player", { filePath }),
  detectVideoPlayers: () =>
    invoke<DetectedPlayer[]>("detect_video_players"),
  openInExplorer: (filePath: string) =>
    invoke<void>("open_in_explorer", { filePath }),
  /** Brings the main window to the front (player's "Log entry" action). */
  focusMainWindow: () => invoke<void>("focus_main_window"),
  /** Stored resume point for one playable plus the start position (0 = start). */
  getPlaybackState: (params: {
    mediaItemId: number;
    seasonNumber: number;
    episodeNumber: number;
    durationMs?: number | null;
  }) =>
    invoke<PlaybackState>("get_playback_state", {
      mediaItemId: params.mediaItemId,
      seasonNumber: params.seasonNumber,
      episodeNumber: params.episodeNumber,
      durationMs: params.durationMs ?? null,
    }),
  /** Saves a player heartbeat; `watchSeconds` is played time since the last save. */
  savePlaybackProgress: (params: {
    mediaItemId: number;
    seasonNumber: number;
    episodeNumber: number;
    positionMs: number;
    durationMs?: number | null;
    watchSeconds: number;
  }) =>
    invoke<void>("save_playback_progress", {
      mediaItemId: params.mediaItemId,
      seasonNumber: params.seasonNumber,
      episodeNumber: params.episodeNumber,
      positionMs: params.positionMs,
      durationMs: params.durationMs ?? null,
      watchSeconds: params.watchSeconds,
    }),
  /** Removes only the bookmark (X on a shelf card / Start over in the player). */
  clearPlaybackState: (params: {
    mediaItemId: number;
    seasonNumber: number;
    episodeNumber: number;
  }) =>
    invoke<void>("clear_playback_state", {
      mediaItemId: params.mediaItemId,
      seasonNumber: params.seasonNumber,
      episodeNumber: params.episodeNumber,
    }),
  /** X on a home-shelf card: clears only the bookmark (same as Start over). */
  dismissBookmark: (params: {
    mediaItemId: number;
    seasonNumber: number;
    episodeNumber: number;
  }) =>
    invoke<void>("dismiss_bookmark", {
      mediaItemId: params.mediaItemId,
      seasonNumber: params.seasonNumber,
      episodeNumber: params.episodeNumber,
    }),
  /** Resumable paused bookmarks of one title, newest first. */
  listTitleBookmarks: (mediaItemId: number) =>
    invoke<PlaybackProgress[]>("list_title_bookmarks", { mediaItemId }),
  /** Home shelf: paused cards split by title status plus Next Episode cards. */
  listHomeShelf: () => invoke<HomeShelf>("list_home_shelf"),
  /** Show-page Next Episode (plan 1.4): null unless Active, unpaused, with a next unticked episode. */
  getShowNextEpisode: (mediaItemId: number) =>
    invoke<NextEpisodeCard | null>("get_show_next_episode", { mediaItemId }),
  getFileThumbnail: (fileId: number, filePath: string) =>
    invoke<string | null>("get_file_thumbnail", { fileId, filePath }),
  /** Local image as a data URL (for canvas-based share images). */
  readImageDataUrl: (path: string) =>
    invoke<string>("read_image_data_url", { path }),
  searchTmdb: (query: string, mediaType: string, year?: number | null) =>
    invoke<TmdbSearchCandidate[]>("search_tmdb", {
      query,
      mediaType,
      year: year ?? null,
    }),
  fetchUrlMetadata: (url: string) =>
    invoke<UrlMetadata>("fetch_url_metadata", { url }),
  searchMetadataCandidates: (
    query: string,
    mediaType: string,
    year?: number | null,
  ) =>
    invoke<import("@/types").MetaCandidate[]>("search_metadata_candidates", {
      query,
      mediaType,
      year: year ?? null,
    }),
  getMetadataTitleDetail: (
    imdbId: string | null,
    tmdbId: number | null,
    mediaType: string,
  ) =>
    invoke<import("@/types").MetaTitleDetail>("get_metadata_title_detail", {
      imdbId,
      tmdbId,
      mediaType,
    }),
  applyMetadataMatch: (
    mediaId: number,
    imdbId: string | null,
    tmdbId: number | null,
    mediaType: string,
  ) =>
    invoke<number>("apply_metadata_match", {
      mediaId,
      imdbId,
      tmdbId,
      mediaType,
    }),
  /** Returns the surviving library row id (the match may merge into an existing title). */
  fixTmdbMatch: (mediaId: number, tmdbId: number, mediaType: string) =>
    invoke<number>("fix_tmdb_match", { mediaId, tmdbId, mediaType }),
  importFolderAsTitle: (
    folderPath: string,
    mediaType: "movie" | "tv" | "book",
    titleOrTmdb: string,
    year?: number | null,
  ) =>
    invoke<number>("import_folder_as_title", {
      folderPath,
      mediaType,
      titleOrTmdb,
      year: year ?? null,
    }),
  getTmdbPosters: (tmdbId: number, mediaType: string) =>
    invoke<TmdbPosterOption[]>("get_tmdb_posters", { tmdbId, mediaType }),
  getTmdbBackdrops: (tmdbId: number, mediaType: string) =>
    invoke<TmdbPosterOption[]>("get_tmdb_backdrops", { tmdbId, mediaType }),
  setCustomPoster: (
    itemId: number,
    tmdbId: number,
    mediaType: string,
    tmdbFilePath: string,
  ) =>
    invoke<string>("set_custom_poster", {
      itemId,
      tmdbId,
      mediaType,
      tmdbFilePath,
    }),
  setMediaPosterFromUrl: (mediaId: number, url: string) =>
    invoke<string>("set_media_poster_from_url", { mediaId, url }),
  setMediaPosterFromFile: (mediaId: number, path: string) =>
    invoke<string>("set_media_poster_from_file", { mediaId, path }),
  applyFolderPosters: (mediaIds: number[]) =>
    invoke<number>("apply_folder_posters", { mediaIds }),
  resetFolderPosters: (mediaIds: number[]) =>
    invoke<number>("reset_folder_posters", { mediaIds }),
  chatWithAi: (
    messages: AiChatMessage[],
    statuses: string[],
    allowOutside: boolean,
    mediaFilter: string,
  ) =>
    invoke<AiChatResponse>("chat_with_ai", {
      messages,
      statuses,
      allowOutside,
      mediaFilter,
    }),
  cancelAiChat: () => invoke<void>("cancel_ai_chat"),
  qbtListTorrents: () => invoke<TorrentItem[]>("qbt_list_torrents"),
  qbtPauseTorrents: (hashes: string[]) =>
    invoke<void>("qbt_pause_torrents", { hashes }),
  qbtResumeTorrents: (hashes: string[], contentPaths?: string[]) =>
    invoke<void>("qbt_resume_torrents", {
      hashes,
      contentPaths: contentPaths ?? null,
    }),
  qbtDeleteTorrents: (hashes: string[], deleteFiles: boolean) =>
    invoke<void>("qbt_delete_torrents", { hashes, deleteFiles }),
  qbtRecheckTorrents: (hashes: string[]) =>
    invoke<void>("qbt_recheck_torrents", { hashes }),
  qbtRematchUnmatched: () => invoke<number>("qbt_rematch_unmatched"),
  qbtSetLocation: (hash: string, location: string, moveFiles: boolean) =>
    invoke<void>("qbt_set_location", { hash, location, moveFiles }),
  qbtAddMagnet: (
    magnet: string,
    savePath?: string | null,
    paused = false,
    meta?: {
      category?: string;
      torrentUrl?: string;
      hash?: string;
      title?: string;
      year?: number;
      resolution?: string;
      tmdbId?: number;
      mediaType?: "movie" | "tv" | "book";
      onlyFiles?: number[] | null;
    },
  ) =>
    invoke<void>("qbt_add_magnet", {
      magnet,
      savePath: savePath ?? null,
      paused,
      category: meta?.category ?? null,
      torrentUrl: meta?.torrentUrl ?? null,
      hash: meta?.hash ?? null,
      title: meta?.title ?? null,
      year: meta?.year ?? null,
      resolution: meta?.resolution ?? null,
      tmdbId: meta?.tmdbId ?? null,
      mediaType: meta?.mediaType ?? null,
      onlyFiles: meta?.onlyFiles ?? null,
    }),
  qbtTorrentFiles: (hash: string) =>
    invoke<{ name: string; size: number; progress: number }[]>("qbt_torrent_files", {
      hash,
    }),
  previewTorrentMetadata: (source: string, torrentUrl?: string | null) =>
    invoke<import("@/types").TorrentMetadataPreview>("preview_torrent_metadata", {
      source,
      torrentUrl: torrentUrl ?? null,
    }),
  qbtFixMatch: (hash: string, tmdbId: number, mediaType: string) =>
    invoke<void>("qbt_fix_match", { hash, tmdbId, mediaType }),
  qbtClearMatch: (hash: string) =>
    invoke<number>("qbt_clear_match", { hash }),
  qbtSetTorrentType: (
    hash: string,
    title: string,
    mediaType: "movie" | "tv" | "game" | "program" | "other",
  ) => invoke<void>("qbt_set_torrent_type", { hash, title, mediaType }),
  providerSearchTorrents: (
    provider: "torznab",
    query: string,
    mediaType: "all" | "movie" | "tv" | "book" = "all",
  ) =>
    invoke<UnifiedTorrentOption[]>("provider_search_torrents", {
      provider,
      query,
      mediaType,
    }),
  discoverMedia: (
    query: string,
    mediaType: "all" | "movie" | "tv" | "book",
    options?: {
      page?: number;
      year?: string;
      genres?: string[];
      sortBy?: string;
      language?: string;
      country?: string;
      /** Page size; omit for the default (36). */
      limit?: number;
    },
  ) =>
    invoke<DiscoverResponse>("discover_media", {
      query,
      mediaType,
      page: options?.page ?? null,
      year: options?.year ?? null,
      genres: options?.genres ?? null,
      sortBy: options?.sortBy ?? null,
      language: options?.language ?? null,
      country: options?.country ?? null,
      limit: options?.limit ?? null,
    }),
  searchTmdbPeople: (query: string, page?: number, limit?: number) =>
    invoke<TmdbPeopleResponse>("search_tmdb_people", {
      query,
      page: page ?? null,
      limit: limit ?? null,
    }),
  getTmdbPersonAvatars: (tmdbIds: number[]) =>
    invoke<Record<string, string | null>>("get_tmdb_person_avatars", {
      tmdbIds,
    }),
  listWantToDownload: () =>
    invoke<WantToDownloadItem[]>("list_want_to_download"),
  addWantToDownload: (params: {
    tmdbId: number;
    mediaType: "movie" | "tv" | "book";
    title: string;
    year?: number | null;
    overview?: string | null;
    preferredQuality?: string | null;
  }) =>
    invoke<void>("add_want_to_download", {
      tmdbId: params.tmdbId,
      mediaType: params.mediaType,
      title: params.title,
      year: params.year ?? null,
      overview: params.overview ?? null,
      preferredQuality: params.preferredQuality ?? null,
    }),
  removeWantToDownload: (tmdbId: number, mediaType: "movie" | "tv" | "book") =>
    invoke<void>("remove_want_to_download", { tmdbId, mediaType }),
  addLocalTitleWantToDownload: (mediaId: number) =>
    invoke<void>("add_local_title_want_to_download", { mediaId }),
  removeLocalTitleWantToDownload: (
    mediaId: number,
    mediaType: "movie" | "tv" | "book",
  ) =>
    invoke<void>("remove_local_title_want_to_download", {
      mediaId,
      mediaType,
    }),
  checkDiscoverAvailability: (
    items: Array<{
      tmdb_id: number;
      imdb_id?: string | null;
      media_type: "movie" | "tv" | "book";
      title: string;
      year: number | null;
    }>,
  ) =>
    invoke<Record<string, boolean>>("check_discover_availability", { items }),
  recheckDiscoverAvailability: (
    items: Array<{
      tmdb_id: number;
      imdb_id?: string | null;
      media_type: "movie" | "tv" | "book";
      title: string;
      year: number | null;
    }>,
  ) =>
    invoke<Record<string, boolean>>("recheck_discover_availability", { items }),
  markTitleAvailable: (mediaType: "movie" | "tv" | "book", tmdbId: number) =>
    invoke<void>("mark_title_available", { mediaType, tmdbId }),
  refreshWishlistAvailability: (baselineOnly?: boolean) =>
    invoke<WantToDownloadItem[]>("refresh_wishlist_availability", {
      baselineOnly: baselineOnly ?? false,
    }),
  markWishlistNotificationRead: (
    tmdbId?: number,
    mediaType?: "movie" | "tv" | "book",
    externalKey?: string,
  ) =>
    invoke<void>("mark_wishlist_notification_read", {
      tmdbId: tmdbId ?? null,
      externalKey: externalKey ?? null,
      mediaType: mediaType ?? null,
    }),
  clearWishlistNotification: (
    tmdbId?: number,
    mediaType?: "movie" | "tv" | "book",
    externalKey?: string,
  ) =>
    invoke<void>("clear_wishlist_notification", {
      tmdbId: tmdbId ?? null,
      externalKey: externalKey ?? null,
      mediaType: mediaType ?? null,
    }),
  searchTorrentsForTitle: (params: {
    tmdbId: number;
    imdbId?: string | null;
    mediaType: "movie" | "tv" | "book";
    title: string;
    year?: number | null;
    season?: number | null;
    episode?: number | null;
    customQuery?: string | null;
  }) =>
    invoke<UnifiedTorrentOption[]>("search_torrents_for_title", {
      tmdbId: params.tmdbId,
      imdbId: params.imdbId ?? null,
      mediaType: params.mediaType,
      title: params.title,
      year: params.year ?? null,
      season: params.season ?? null,
      episode: params.episode ?? null,
      customQuery: params.customQuery ?? null,
    }),
  getTmdbTvSeasons: (tmdbId: number) =>
    invoke<TmdbTvSeason[]>("get_tmdb_tv_seasons", { tmdbId }),
  getTmdbTvSeasonEpisodes: (tmdbId: number, seasonNumber: number) =>
    invoke<TmdbTvEpisode[]>("get_tmdb_tv_season_episodes", {
      tmdbId,
      seasonNumber,
    }),
  getDirectorAvatars: (names: string[]) =>
    invoke<Record<string, string | null>>("get_director_avatars", { names }),
  getPersonFilmography: (params: {
    name?: string | null;
    personId?: number | null;
  }) =>
    invoke<TmdbPersonProfile>("get_person_filmography", {
      name: params.name ?? null,
      personId: params.personId ?? null,
    }),
  getLaunchAtStartup: () => invoke<boolean>("get_launch_at_startup"),
  setLaunchAtStartup: (enabled: boolean) =>
    invoke<boolean>("set_launch_at_startup", { enabled }),
  getCachedSubtitles: (params: {
    mediaId?: number | null;
    tmdbId?: number | null;
    mediaType?: string | null;
    filePath: string;
    season?: number | null;
    episode?: number | null;
    language?: string | null;
  }) =>
    invoke<SubtitleOption[] | null>("get_cached_subtitles", {
      mediaId: params.mediaId ?? null,
      tmdbId: params.tmdbId ?? null,
      mediaType: params.mediaType ?? null,
      filePath: params.filePath,
      season: params.season ?? null,
      episode: params.episode ?? null,
      language: params.language ?? null,
    }),
  searchSubtitles: (params: {
    mediaId?: number | null;
    tmdbId?: number | null;
    mediaType?: string | null;
    filePath: string;
    season?: number | null;
    episode?: number | null;
    language?: string | null;
    forceRefresh?: boolean;
  }) =>
    invoke<SubtitleOption[]>("search_subtitles", {
      mediaId: params.mediaId ?? null,
      tmdbId: params.tmdbId ?? null,
      mediaType: params.mediaType ?? null,
      filePath: params.filePath,
      season: params.season ?? null,
      episode: params.episode ?? null,
      language: params.language ?? null,
      forceRefresh: params.forceRefresh ?? false,
    }),
  listDownloadedSubtitles: (filePath: string) =>
    invoke<Record<string, string>>("list_downloaded_subtitles", { filePath }),
  listDownloadedSubtitleUrls: (filePath: string) =>
    invoke<Record<string, string>>("list_downloaded_subtitle_urls", { filePath }),
  /** Video screenshots linked to a library title, newest first (D6). */
  listScreenshots: (mediaItemId: number) =>
    invoke<Screenshot[]>("list_screenshots", { mediaItemId }),
  /** Deletes screenshots (PNG files on disk and their rows) (D8). */
  deleteScreenshots: (ids: number[]) =>
    invoke<DeleteScreenshotsResult>("delete_screenshots", { ids }),
  downloadSubtitle: (params: {
    mediaId?: number | null;
    filePath: string;
    downloadUrl: string;
    language: string;
    season?: number | null;
    episode?: number | null;
    /** Fallback title for cached stream subtitles when there is no library item. */
    title?: string | null;
  }) =>
    invoke<string>("download_subtitle", {
      mediaId: params.mediaId ?? null,
      filePath: params.filePath,
      downloadUrl: params.downloadUrl,
      language: params.language,
      season: params.season ?? null,
      episode: params.episode ?? null,
      title: params.title ?? null,
    }),
  syncSubtitle: (params: {
    videoPath: string;
    subtitlePath: string;
    audioStreamIndex?: number | null;
    referenceSubStreamIndex?: number | null;
    durationMs?: number | null;
  }) =>
    invoke<SubtitleSyncResult>("sync_subtitle", {
      videoPath: params.videoPath,
      subtitlePath: params.subtitlePath,
      audioStreamIndex: params.audioStreamIndex ?? null,
      referenceSubStreamIndex: params.referenceSubStreamIndex ?? null,
      durationMs: params.durationMs ?? null,
    }),
  revertSubtitleSync: (subtitlePath: string) =>
    invoke<void>("revert_subtitle_sync", { subtitlePath }),
  hasSubtitleSyncBackup: (subtitlePath: string) =>
    invoke<boolean>("has_subtitle_sync_backup", { subtitlePath }),
  cancelSubtitleSync: () => invoke<void>("cancel_subtitle_sync"),
  exportClip: (params: {
    videoPath: string;
    outputPath: string;
    startMs: number;
    endMs: number;
    audioStreamIndex?: number | null;
    includeSubtitles: boolean;
    subtitlePath?: string | null;
    embeddedSubIndex?: number | null;
    subtitleDelayMs?: number | null;
  }) =>
    invoke<ClipExportResult>("export_clip", {
      videoPath: params.videoPath,
      outputPath: params.outputPath,
      startMs: Math.round(params.startMs),
      endMs: Math.round(params.endMs),
      audioStreamIndex: params.audioStreamIndex ?? null,
      includeSubtitles: params.includeSubtitles,
      subtitlePath: params.subtitlePath ?? null,
      embeddedSubIndex: params.embeddedSubIndex ?? null,
      subtitleDelayMs:
        params.subtitleDelayMs != null ? Math.round(params.subtitleDelayMs) : 0,
    }),
  cancelClipExport: () => invoke<void>("cancel_clip_export"),
  resolveTmdbMovieByImdb: (params: {
    imdbId: string;
    title: string;
    year?: number | null;
  }) =>
    invoke<number | null>("resolve_tmdb_movie_by_imdb", {
      imdbId: params.imdbId,
      title: params.title,
      year: params.year ?? null,
    }),
  getTmdbTitleDetail: (tmdbId: number, mediaType: string) =>
    invoke<TmdbTitleDetail>("get_tmdb_title_detail", { tmdbId, mediaType }),
  getTitleTrailer: (tmdbId: number, mediaType: string) =>
    invoke<TitleTrailer | null>("get_title_trailer", { tmdbId, mediaType }),
  startTorrentStream: (params: {
    magnet: string;
    savePath?: string | null;
    torrentUrl?: string | null;
    hash?: string | null;
    title?: string | null;
    year?: number | null;
    resolution?: string | null;
    tmdbId?: number | null;
    mediaType?: string | null;
  }) =>
    invoke<StreamSession>("start_torrent_stream", {
      magnet: params.magnet,
      savePath: params.savePath ?? null,
      torrentUrl: params.torrentUrl ?? null,
      hash: params.hash ?? null,
      title: params.title ?? null,
      year: params.year ?? null,
      resolution: params.resolution ?? null,
      tmdbId: params.tmdbId ?? null,
      mediaType: params.mediaType ?? null,
    }),
  startDirectStream: (params: {
    directUrl: string;
    headers?: Record<string, string> | null;
    savePath?: string | null;
    title?: string | null;
    year?: number | null;
    mediaType?: string | null;
    tmdbId?: number | null;
  }) =>
    invoke<StreamSession>("start_direct_stream", {
      directUrl: params.directUrl,
      headers: params.headers ?? null,
      savePath: params.savePath ?? null,
      title: params.title ?? null,
      year: params.year ?? null,
      mediaType: params.mediaType ?? null,
      tmdbId: params.tmdbId ?? null,
    }),
  downloadDirectMedia: (params: {
    directUrl: string;
    headers?: Record<string, string> | null;
    savePath?: string | null;
    title: string;
    year?: number | null;
    mediaType?: string | null;
    tmdbId?: number | null;
  }) =>
    invoke<string>("download_direct_media", {
      directUrl: params.directUrl,
      headers: params.headers ?? null,
      savePath: params.savePath ?? null,
      title: params.title,
      year: params.year ?? null,
      mediaType: params.mediaType ?? null,
      tmdbId: params.tmdbId ?? null,
    }),
  getStreamBufferStatus: (hash: string) =>
    invoke<StreamBufferStatus>("get_stream_buffer_status", { hash }),
  cancelStream: (hash: string) => invoke<void>("cancel_stream", { hash }),
  streamExistingTorrent: (
    hash: string,
    tmdbId?: number | null,
    mediaType?: string | null,
  ) =>
    invoke<StreamSession>("stream_existing_torrent", {
      hash,
      tmdbId: tmdbId ?? null,
      mediaType: mediaType ?? null,
    }),
  launchStreamPlayer: (streamUrl: string, filePath?: string | null) =>
    invoke<void>("launch_stream_player", {
      streamUrl,
      filePath: filePath ?? null,
    }),
  takePendingExternalTorrents: () =>
    invoke<string[]>("take_pending_external_torrents"),
  getDefaultDownloadDir: () => invoke<string>("get_default_download_dir"),
  addExternalTorrent: (params: {
    source: string;
    savePath?: string | null;
    streamNow: boolean;
    paused?: boolean;
    onlyFiles?: number[] | null;
  }) =>
    invoke<StreamSession | null>("add_external_torrent", {
      source: params.source,
      savePath: params.savePath ?? null,
      streamNow: params.streamNow,
      paused: params.paused ?? false,
      onlyFiles: params.onlyFiles ?? null,
    }),
  openDefaultAppsSettings: () => invoke<void>("open_default_apps_settings"),
  testTorznabConnection: () => invoke<string>("test_torznab_connection"),
  testStremioAddon: (manifestUrl: string) =>
    invoke<import("../types").StremioAddonConfig>("test_stremio_addon", { manifestUrl }),
  refreshStremioAddon: (manifestUrl: string) =>
    invoke<import("../types").StremioAddonConfig>("stremio_refresh_addon", { manifestUrl }),
  forgetStremioAddon: (manifestUrl: string) =>
    invoke<void>("stremio_forget_addon", { manifestUrl }),
  /**
   * Skip intro / recap / credits segments for the playing playable (B2).
   * IntroDB needs no key; AniSkip is a season-1 TV fallback. Network errors
   * resolve to an empty list so playback is never affected.
   */
  getSkipSegments: (params: {
    mediaItemId?: number | null;
    mediaType?: string | null;
    tmdbId?: number | null;
    title?: string | null;
    season?: number | null;
    episode?: number | null;
    durationMs: number;
  }) =>
    invoke<SkipSegment[]>("get_skip_segments", {
      mediaItemId: params.mediaItemId ?? null,
      mediaType: params.mediaType ?? null,
      tmdbId: params.tmdbId ?? null,
      title: params.title ?? null,
      season: params.season ?? null,
      episode: params.episode ?? null,
      durationMs: Math.round(params.durationMs),
    }),
  prepareForUpdate: (quitting: boolean) =>
    invoke<void>("prepare_for_update", { quitting }),
  listProfiles: () => invoke<import("@/types").ProfilesManifest>("list_profiles"),
  createProfile: (name: string, copyCurrent: boolean, switchTo = true) =>
    invoke<import("@/types").ProfilesManifest>("create_profile", {
      name,
      copyCurrent,
      switchTo,
    }),
  renameProfile: (id: string, name: string) =>
    invoke<import("@/types").ProfilesManifest>("rename_profile", { id, name }),
  switchProfile: (id: string) =>
    invoke<import("@/types").ProfilesManifest>("switch_profile", { id }),
  deleteProfile: (id: string) =>
    invoke<import("@/types").ProfilesManifest>("delete_profile", { id }),
  listCustomLists: () => invoke<CustomListSummary[]>("list_custom_lists"),
  listAllTags: () => invoke<TagSummary[]>("list_all_tags"),
  renameTag: (oldTag: string, newTag: string) =>
    invoke<void>("rename_tag", { oldTag, newTag }),
  deleteTag: (tag: string) => invoke<void>("delete_tag", { tag }),
  bulkDeleteCustomLists: (listIds: number[]) =>
    invoke<number>("bulk_delete_custom_lists", { listIds }),
  bulkUpdateCustomListMode: (
    listIds: number[],
    listMode: "standard" | "ranked",
  ) =>
    invoke<number>("bulk_update_custom_list_mode", { listIds, listMode }),
  bulkUpdateListTags: (params: {
    listIds: number[];
    addTags?: string[];
    removeTags?: string[];
  }) =>
    invoke<number>("bulk_update_list_tags", {
      listIds: params.listIds,
      addTags: params.addTags ?? [],
      removeTags: params.removeTags ?? [],
    }),
  getCustomListDetail: (listId: number) =>
    invoke<CustomListDetail>("get_custom_list_detail", { listId }),
  createCustomList: (params: {
    name: string;
    description?: string | null;
    tags?: string[];
    listMode: "standard" | "ranked";
    listType?: "media" | "person";
  }) =>
    invoke<CustomListSummary>("create_custom_list", {
      name: params.name,
      description: params.description ?? null,
      tags: params.tags ?? null,
      listMode: params.listMode,
      listType: params.listType ?? "media",
    }),
  updateCustomList: (params: {
    listId: number;
    name: string;
    description?: string | null;
    tags?: string[];
    listMode: "standard" | "ranked";
    defaultViewMode?: string | null;
    defaultGroupBy?: string | null;
  }) =>
    invoke<CustomListSummary>("update_custom_list", {
      listId: params.listId,
      name: params.name,
      description: params.description ?? null,
      tags: params.tags ?? null,
      listMode: params.listMode,
      defaultViewMode: params.defaultViewMode ?? null,
      defaultGroupBy: params.defaultGroupBy ?? null,
    }),
  deleteCustomList: (listId: number) =>
    invoke<void>("delete_custom_list", { listId }),
  duplicateCustomList: (listId: number, newName?: string | null) =>
    invoke<CustomListSummary>("duplicate_custom_list", {
      listId,
      newName: newName ?? null,
    }),
  addItemsToList: (listId: number, items: ListMediaInput[]) =>
    invoke<number>("add_items_to_list", { listId, items }),
  removeItemsFromList: (listId: number, mediaItemIds: number[]) =>
    invoke<number>("remove_items_from_list", { listId, mediaItemIds }),
  updateListItem: (params: {
    listId: number;
    mediaItemId: number;
    notes?: string | null;
    tier?: string | null;
    clearTier?: boolean;
  }) =>
    invoke<void>("update_list_item", {
      listId: params.listId,
      mediaItemId: params.mediaItemId,
      notes: params.notes ?? null,
      tier: params.tier ?? null,
      clearTier: params.clearTier ?? false,
    }),
  reorderListItems: (listId: number, orderedMediaItemIds: number[]) =>
    invoke<void>("reorder_list_items", { listId, orderedMediaItemIds }),
  bulkSetListItemTier: (
    listId: number,
    mediaItemIds: number[],
    tier?: string | null,
  ) =>
    invoke<number>("bulk_set_list_item_tier", {
      listId,
      mediaItemIds,
      tier: tier ?? null,
    }),
  getListsForMedia: (mediaItemIds: number[]) =>
    invoke<ListMembershipInfo[]>("get_lists_for_media", { mediaItemIds }),
  addPeopleToList: (listId: number, people: ListPersonInput[]) =>
    invoke<number>("add_people_to_list", { listId, people }),
  removePeopleFromList: (listId: number, personRowIds: number[]) =>
    invoke<number>("remove_people_from_list", { listId, personRowIds }),
  updateListPerson: (params: {
    listId: number;
    personRowId: number;
    notes?: string | null;
    tier?: string | null;
    clearTier?: boolean;
  }) =>
    invoke<void>("update_list_person", {
      listId: params.listId,
      personRowId: params.personRowId,
      notes: params.notes ?? null,
      tier: params.tier ?? null,
      clearTier: params.clearTier ?? false,
    }),
  reorderListPeople: (listId: number, orderedPersonRowIds: number[]) =>
    invoke<void>("reorder_list_people", { listId, orderedPersonRowIds }),
  bulkSetListPersonTier: (
    listId: number,
    personRowIds: number[],
    tier?: string | null,
  ) =>
    invoke<number>("bulk_set_list_person_tier", {
      listId,
      personRowIds,
      tier: tier ?? null,
    }),
  createCustomTitle: (input: CreateCustomTitleInput) =>
    invoke<number>("create_custom_title", { input }),
  importCustomTitle: (input: ImportCustomTitleInput) =>
    invoke<ImportCustomTitleOutcome>("import_custom_title", { input }),
  updateMediaDetails: (mediaId: number, input: UpdateMediaDetailsInput) =>
    invoke<void>("update_media_details", { mediaId, input }),
  deleteCustomTitle: (mediaId: number) =>
    invoke<void>("delete_custom_title", { mediaId }),
  findDuplicateTitles: (
    title: string,
    mediaType: "movie" | "tv" | "book",
    year?: number | null,
    excludeMediaId?: number | null,
  ) =>
    invoke<DuplicateTitleMatch[]>("find_duplicate_titles", {
      title,
      mediaType,
      year: year ?? null,
      excludeMediaId: excludeMediaId ?? null,
    }),
  saveMediaCredits: (mediaId: number, credits: CreditInput[]) =>
    invoke<MediaCredit[]>("save_media_credits", { mediaId, credits }),
  searchLocalPeople: (query?: string | null, limit?: number | null) =>
    invoke<PersonSummary[]>("search_local_people", {
      query: query ?? null,
      limit: limit ?? null,
    }),
  getPerson: (personId: number) => invoke<Person>("get_person", { personId }),
  createPerson: (name: string, biography?: string | null, tmdbPersonId?: number | null) =>
    invoke<Person>("create_person", {
      name,
      biography: biography ?? null,
      tmdbPersonId: tmdbPersonId ?? null,
    }),
  updatePerson: (personId: number, name: string, biography?: string | null) =>
    invoke<Person>("update_person", {
      personId,
      name,
      biography: biography ?? null,
    }),
  linkPerson: (tmdbPersonId: number, personId?: number | null, name?: string | null) =>
    invoke<Person>("link_person", {
      personId: personId ?? null,
      name: name ?? null,
      tmdbPersonId,
    }),
  unlinkPersonTmdb: (personId: number) =>
    invoke<Person>("unlink_person_tmdb", { personId }),
  linkPersonOpenLibrary: (personId: number, openLibraryAuthorId: string) =>
    invoke<Person>("link_person_open_library", {
      personId,
      openLibraryAuthorId,
    }),
  unlinkPersonOpenLibrary: (personId: number) =>
    invoke<Person>("unlink_person_open_library", { personId }),
  /** Turn a provider-matched title into a local custom title in place. */
  convertMediaToCustomTitle: (mediaId: number) =>
    invoke<boolean>("convert_media_to_custom_title", { mediaId }),
  /** Unlinked directors/creators credited on the given titles. */
  listUnlinkedDirectors: (mediaIds: number[]) =>
    invoke<UnlinkedDirector[]>("list_unlinked_directors", { mediaIds }),
  deletePerson: (personId: number) => invoke<void>("delete_person", { personId }),
  listLibraryPeople: () => invoke<PersonSummary[]>("list_library_people"),
  getLibraryStats: (params?: {
    mediaType?: "all" | "movie" | "tv" | "book";
    timeframe?: string;
    mode?: "library" | "diary";
  }) =>
    invoke<LibraryStats>("get_library_stats", {
      mediaType: params?.mediaType ?? "all",
      timeframe: params?.timeframe ?? "all",
      mode: params?.mode ?? "library",
    }),
};

export interface AppUpdateProgress {
  phase: "downloading" | "installing";
  downloaded: number;
  total: number | null;
}

export async function installAppUpdate(
  update: {
    download: (
      onEvent?: (event: {
        event: string;
        data?: { contentLength?: number; chunkLength?: number };
      }) => void,
    ) => Promise<void>;
    install: () => Promise<void>;
  },
  onProgress?: (progress: AppUpdateProgress) => void,
): Promise<void> {
  let downloaded = 0;
  let total: number | null = null;
  onProgress?.({ phase: "downloading", downloaded: 0, total: null });
  await update.download((event) => {
    if (event.event === "Started") {
      total = event.data?.contentLength ?? null;
      downloaded = 0;
      onProgress?.({ phase: "downloading", downloaded, total });
    } else if (event.event === "Progress") {
      downloaded += event.data?.chunkLength ?? 0;
      onProgress?.({ phase: "downloading", downloaded, total });
    } else if (event.event === "Finished") {
      onProgress?.({
        phase: "downloading",
        downloaded: total ?? downloaded,
        total,
      });
    }
  });
  onProgress?.({
    phase: "installing",
    downloaded: total ?? downloaded,
    total,
  });
  await api.prepareForUpdate(true);
  try {
    await update.install();
  } catch (err) {
    await api.prepareForUpdate(false).catch(() => {});
    throw err;
  }
}
