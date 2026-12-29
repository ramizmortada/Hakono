/**
 * Pure completion statistics for a list's items, used by the list header's
 * progress card. No DOM / Tauri imports, so the check script can import this
 * file directly in Node.
 */

export type CompletionStatus =
  | "none"
  | "in_progress"
  | "planned"
  | "completed"
  | "on_hold"
  | "dropped"
  | null
  | undefined;

export interface ListCompletionStats {
  total: number;
  completed: number;
  inProgress: number;
  planned: number;
  onHold: number;
  dropped: number;
  untracked: number;
  /** Whole-number share of completed titles, 0 when the list is empty. */
  percent: number;
}

export function computeListCompletion(
  statuses: CompletionStatus[],
): ListCompletionStats {
  const stats: ListCompletionStats = {
    total: statuses.length,
    completed: 0,
    inProgress: 0,
    planned: 0,
    onHold: 0,
    dropped: 0,
    untracked: 0,
    percent: 0,
  };
  for (const status of statuses) {
    switch (status) {
      case "completed":
        stats.completed += 1;
        break;
      case "in_progress":
        stats.inProgress += 1;
        break;
      case "planned":
        stats.planned += 1;
        break;
      case "on_hold":
        stats.onHold += 1;
        break;
      case "dropped":
        stats.dropped += 1;
        break;
      default:
        stats.untracked += 1;
    }
  }
  stats.percent =
    stats.total > 0 ? Math.round((stats.completed / stats.total) * 100) : 0;
  return stats;
}

export interface ListStatsMediaItem {
  media_type: "movie" | "tv" | "book";
  year: number | null;
  director: string | null;
  genres: string[];
  cast_members: string[];
  rating: number | null;
  runtime: number | null;
  poster_local_path?: string | null;
  backdrop_local_path?: string | null;
  track_status?: CompletionStatus;
  tier?: "favorite" | "loved" | "liked" | "mixed" | "disliked" | null;
  file_count?: number;
}

export interface RankedCount {
  name: string;
  count: number;
  percent: number;
  top_backdrop_local_path?: string | null;
  top_poster_local_path?: string | null;
}

export interface DecadeCount {
  decade: string;
  decadeStart: number;
  count: number;
  percent: number;
  top_backdrop_local_path?: string | null;
  top_poster_local_path?: string | null;
}

export interface ListDetailedStats {
  completion: ListCompletionStats;
  totalMinutes: number;
  remainingMinutes: number;
  runtimeCount: number;
  moviesCount: number;
  showsCount: number;
  onDiskCount: number;
  avgRating: number | null;
  ratedRatingCount: number;
  tierCounts: {
    favorite: number;
    loved: number;
    liked: number;
    mixed: number;
    disliked: number;
    unrated: number;
  };
  ratedTierCount: number;
  ratedTierPercent: number;
  topGenres: RankedCount[];
  decades: DecadeCount[];
  earliestYear: number | null;
  latestYear: number | null;
  topDirectors: RankedCount[];
  topCast: RankedCount[];
}

const TIER_RANK: Record<string, number> = {
  favorite: 5,
  loved: 4,
  liked: 3,
  mixed: 2,
  disliked: 1,
};

interface BucketAcc {
  count: number;
  bestRank: number;
  top_backdrop_local_path: string | null;
  top_poster_local_path: string | null;
}

function addToBucket<K>(
  map: Map<K, BucketAcc>,
  key: K,
  item: ListStatsMediaItem,
) {
  const rank = item.tier ? (TIER_RANK[item.tier] ?? 0) : 0;
  const backdrop = item.backdrop_local_path ?? null;
  const poster = item.poster_local_path ?? null;
  const prev = map.get(key);
  if (!prev) {
    map.set(key, {
      count: 1,
      bestRank: rank,
      top_backdrop_local_path: backdrop,
      top_poster_local_path: poster,
    });
    return;
  }
  prev.count += 1;
  if (
    rank > prev.bestRank ||
    (!prev.top_backdrop_local_path && backdrop) ||
    (!prev.top_poster_local_path && poster)
  ) {
    if (rank > prev.bestRank) prev.bestRank = rank;
    if (backdrop) prev.top_backdrop_local_path = backdrop;
    if (poster) prev.top_poster_local_path = poster;
  }
}

function toRankedCounts(
  counts: Map<string, BucketAcc>,
  total: number,
  limit: number,
): RankedCount[] {
  return [...counts.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name, acc]) => ({
      name,
      count: acc.count,
      percent: total > 0 ? Math.round((acc.count / total) * 100) : 0,
      top_backdrop_local_path: acc.top_backdrop_local_path,
      top_poster_local_path: acc.top_poster_local_path,
    }));
}

export function computeListDetailedStats(
  items: readonly ListStatsMediaItem[],
): ListDetailedStats {
  const completion = computeListCompletion(items.map((i) => i.track_status));
  const total = items.length;

  let totalMinutes = 0;
  let remainingMinutes = 0;
  let runtimeCount = 0;
  let moviesCount = 0;
  let showsCount = 0;
  let onDiskCount = 0;
  let ratingSum = 0;
  let ratedRatingCount = 0;
  let earliestYear: number | null = null;
  let latestYear: number | null = null;

  const tierCounts = {
    favorite: 0,
    loved: 0,
    liked: 0,
    mixed: 0,
    disliked: 0,
    unrated: 0,
  };

  const genreMap = new Map<string, BucketAcc>();
  const decadeMap = new Map<number, BucketAcc>();
  const directorMap = new Map<string, BucketAcc>();
  const castMap = new Map<string, BucketAcc>();

  for (const item of items) {
    if (item.media_type === "tv") showsCount += 1;
    else moviesCount += 1;

    if ((item.file_count ?? 0) > 0) onDiskCount += 1;

    if (typeof item.runtime === "number" && item.runtime > 0) {
      totalMinutes += item.runtime;
      runtimeCount += 1;
      if (item.track_status !== "completed") {
        remainingMinutes += item.runtime;
      }
    }

    if (typeof item.rating === "number" && item.rating > 0) {
      ratingSum += item.rating;
      ratedRatingCount += 1;
    }

    if (item.tier && item.tier in tierCounts) {
      tierCounts[item.tier] += 1;
    } else {
      tierCounts.unrated += 1;
    }

    if (typeof item.year === "number" && item.year > 1800) {
      if (earliestYear === null || item.year < earliestYear) earliestYear = item.year;
      if (latestYear === null || item.year > latestYear) latestYear = item.year;
      const decadeStart = Math.floor(item.year / 10) * 10;
      addToBucket(decadeMap, decadeStart, item);
    }

    const seenGenres = new Set<string>();
    for (const g of item.genres ?? []) {
      const trimmed = g.trim();
      if (trimmed && !seenGenres.has(trimmed)) {
        seenGenres.add(trimmed);
        addToBucket(genreMap, trimmed, item);
      }
    }

    if (item.director) {
      for (const d of item.director.split(",")) {
        const trimmed = d.trim();
        if (trimmed) {
          addToBucket(directorMap, trimmed, item);
        }
      }
    }

    const seenCast = new Set<string>();
    for (const c of item.cast_members ?? []) {
      const trimmed = c.trim();
      if (trimmed && !seenCast.has(trimmed)) {
        seenCast.add(trimmed);
        addToBucket(castMap, trimmed, item);
      }
    }
  }

  const ratedTierCount = total - tierCounts.unrated;
  const ratedTierPercent =
    total > 0 ? Math.round((ratedTierCount / total) * 100) : 0;

  const decades: DecadeCount[] = [...decadeMap.entries()]
    .sort((a, b) => b[1].count - a[1].count || b[0] - a[0])
    .map(([decadeStart, acc]) => ({
      decade: `${decadeStart}s`,
      decadeStart,
      count: acc.count,
      percent: total > 0 ? Math.round((acc.count / total) * 100) : 0,
      top_backdrop_local_path: acc.top_backdrop_local_path,
      top_poster_local_path: acc.top_poster_local_path,
    }));

  return {
    completion,
    totalMinutes,
    remainingMinutes,
    runtimeCount,
    moviesCount,
    showsCount,
    onDiskCount,
    avgRating:
      ratedRatingCount > 0
        ? Math.round((ratingSum / ratedRatingCount) * 10) / 10
        : null,
    ratedRatingCount,
    tierCounts,
    ratedTierCount,
    ratedTierPercent,
    topGenres: toRankedCounts(genreMap, total, 8),
    decades,
    earliestYear,
    latestYear,
    topDirectors: toRankedCounts(directorMap, total, 8),
    topCast: toRankedCounts(castMap, total, 8),
  };
}
