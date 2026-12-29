import type { QueryClient } from "@tanstack/react-query";
import type { TitleActionTarget } from "@/app/discoverTitleActions";
import type {
  CustomListDetail,
  DiscoverItem,
  DiscoverResponse,
  MediaItem,
  PlannedPriority,
  Tier,
  TmdbPersonProfile,
  TrackStatus,
  WantToDownloadItem,
} from "@/types";

export interface TrackingPatch {
  track_status?: TrackStatus;
  want_to_watch?: boolean;
  planned_priority?: PlannedPriority | null;
  tier?: Tier | null;
}

function matchesMediaItem(
  item: MediaItem,
  libraryId: number | null,
  tmdbId: number | null,
  mediaType: "movie" | "tv" | "book",
): boolean {
  if (libraryId != null && item.id === libraryId) return true;
  if (tmdbId != null && tmdbId > 0 && item.tmdb_id === tmdbId && item.media_type === mediaType) {
    return true;
  }
  return false;
}

function matchesDiscoverItem(
  item: DiscoverItem,
  libraryId: number | null,
  tmdbId: number | null,
  mediaType: "movie" | "tv" | "book",
): boolean {
  if (libraryId != null && item.in_library_id === libraryId) return true;
  if (tmdbId != null && tmdbId > 0 && item.tmdb_id === tmdbId && item.media_type === mediaType) {
    return true;
  }
  return false;
}

function applyMediaPatch(item: MediaItem, patch: TrackingPatch): MediaItem {
  const nextStatus = patch.track_status ?? item.track_status;
  const nextWatchStatus: MediaItem["watch_status"] =
    nextStatus === "completed"
      ? "watched"
      : nextStatus === "in_progress"
        ? "watching"
        : "to_watch";
  return {
    ...item,
    ...(patch.track_status !== undefined ? { track_status: patch.track_status, watch_status: nextWatchStatus } : {}),
    ...(patch.want_to_watch !== undefined ? { want_to_watch: patch.want_to_watch } : {}),
    ...(patch.planned_priority !== undefined ? { planned_priority: patch.planned_priority } : {}),
    ...(patch.tier !== undefined ? { tier: patch.tier } : {}),
  };
}

function applyDiscoverPatch(item: DiscoverItem, patch: TrackingPatch): DiscoverItem {
  return {
    ...item,
    ...(patch.track_status !== undefined ? { track_status: patch.track_status } : {}),
    ...(patch.want_to_watch !== undefined ? { want_to_watch: patch.want_to_watch } : {}),
    ...(patch.planned_priority !== undefined ? { planned_priority: patch.planned_priority } : {}),
    ...(patch.tier !== undefined ? { tier: patch.tier } : {}),
  };
}

/**
 * Optimistically updates status, want-to-watch priority, and tier across all
 * cached card queries so card icons update immediately on the next frame.
 */
export function optimisticPatchTitleTracking(
  queryClient: QueryClient,
  target: Pick<TitleActionTarget, "libraryId" | "identity">,
  patch: TrackingPatch,
): void {
  const { libraryId, identity } = target;
  const { tmdbId, mediaType } = identity;

  queryClient.setQueriesData<MediaItem[]>(
    { queryKey: ["media-list"] },
    (prev) => {
      if (!Array.isArray(prev)) return prev;
      return prev.map((item) =>
        matchesMediaItem(item, libraryId, tmdbId, mediaType)
          ? applyMediaPatch(item, patch)
          : item,
      );
    },
  );

  queryClient.setQueriesData<DiscoverResponse>(
    { queryKey: ["discover-media"] },
    (prev) => {
      if (!prev || !Array.isArray(prev.items)) return prev;
      return {
        ...prev,
        items: prev.items.map((item) =>
          matchesDiscoverItem(item, libraryId, tmdbId, mediaType)
            ? applyDiscoverPatch(item, patch)
            : item,
        ),
      };
    },
  );

  queryClient.setQueriesData<TmdbPersonProfile>(
    { queryKey: ["person"] },
    (prev) => {
      if (!prev || !Array.isArray(prev.filmography)) return prev;
      return {
        ...prev,
        filmography: prev.filmography.map((item) =>
          matchesDiscoverItem(item, libraryId, tmdbId, mediaType)
            ? applyDiscoverPatch(item, patch)
            : item,
        ),
      };
    },
  );

  queryClient.setQueriesData<CustomListDetail>(
    { queryKey: ["custom-list-detail"] },
    (prev) => {
      if (!prev || !Array.isArray(prev.items)) return prev;
      return {
        ...prev,
        items: prev.items.map((entry) =>
          matchesMediaItem(entry.media, libraryId, tmdbId, mediaType)
            ? { ...entry, media: applyMediaPatch(entry.media, patch) }
            : entry,
        ),
      };
    },
  );
}

/**
 * Optimistically updates Notifying membership across cached Discover, Person,
 * and Want-to-Download lists so the Notifying icon updates immediately.
 */
export function optimisticPatchWishlist(
  queryClient: QueryClient,
  target: {
    libraryId: number | null;
    tmdbId: number | null;
    mediaType: "movie" | "tv" | "book";
    title: string;
    year: number | null;
    overview: string | null;
    posterLocalPath: string | null;
  },
  nextInWishlist: boolean,
): void {
  const { libraryId, tmdbId, mediaType } = target;

  queryClient.setQueriesData<DiscoverResponse>(
    { queryKey: ["discover-media"] },
    (prev) => {
      if (!prev || !Array.isArray(prev.items)) return prev;
      return {
        ...prev,
        items: prev.items.map((item) =>
          matchesDiscoverItem(item, libraryId, tmdbId, mediaType)
            ? { ...item, in_wishlist: nextInWishlist }
            : item,
        ),
      };
    },
  );

  queryClient.setQueriesData<TmdbPersonProfile>(
    { queryKey: ["person"] },
    (prev) => {
      if (!prev || !Array.isArray(prev.filmography)) return prev;
      return {
        ...prev,
        filmography: prev.filmography.map((item) =>
          matchesDiscoverItem(item, libraryId, tmdbId, mediaType)
            ? { ...item, in_wishlist: nextInWishlist }
            : item,
        ),
      };
    },
  );

  queryClient.setQueryData<WantToDownloadItem[]>(
    ["want-to-download"],
    (prev) => {
      if (!Array.isArray(prev)) return prev;
      if (!nextInWishlist) {
        return prev.filter(
          (w) =>
            !(
              (tmdbId != null && tmdbId > 0 && w.tmdb_id === tmdbId && w.media_type === mediaType) ||
              (libraryId != null && w.external_key === `local:${libraryId}`)
            ),
        );
      }
      const alreadyExists = prev.some(
        (w) =>
          (tmdbId != null && tmdbId > 0 && w.tmdb_id === tmdbId && w.media_type === mediaType) ||
          (libraryId != null && w.external_key === `local:${libraryId}`),
      );
      if (alreadyExists) return prev;
      const optimisticRow: WantToDownloadItem = {
        id: -Date.now(),
        tmdb_id: tmdbId != null && tmdbId > 0 ? tmdbId : null,
        external_key: tmdbId != null && tmdbId > 0 ? null : libraryId != null ? `local:${libraryId}` : null,
        media_type: mediaType,
        title: target.title,
        year: target.year,
        director: null,
        genres: [],
        runtime: null,
        poster_local_path: target.posterLocalPath,
        overview: target.overview,
        preferred_quality: null,
        added_at: new Date().toISOString(),
        is_available: false,
        available_at: null,
        notified_read: false,
        notified_cleared: false,
        last_seen_season: null,
        last_seen_episode: null,
        latest_release_label: null,
      };
      return [optimisticRow, ...prev];
    },
  );
}
