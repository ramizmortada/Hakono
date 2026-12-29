import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BarChart3,
  CheckCheck,
  Clock,
  Film,
  HardDrive,
} from "lucide-react";
import {
  BottomFade,
  HeroStatCard,
  PanelBackdrop,
  STATS_CARD,
  STATS_META,
  STATS_ROW,
  STATS_TRACK,
  STATS_TRACK_FILL,
  StatAvatar,
  StatCard,
  TierDistributionCard,
  buildTierDistributionRows,
  fmtStat,
} from "@/components/stats/StatsPrimitives";
import { api, localImageUrl } from "@/lib/api";
import { computeListDetailedStats } from "@/lib/listStats";
import { cn, formatDuration } from "@/lib/utils";
import type { MediaItem } from "@/types";

interface ListStatsPanelProps {
  items: readonly MediaItem[];
  onOpenPerson?: (name: string) => void;
  onSelectGenre?: (genre: string) => void;
  onSelectDecade?: (decade: string) => void;
}

export function ListStatsPanel({
  items,
  onOpenPerson,
  onSelectGenre,
  onSelectDecade,
}: ListStatsPanelProps) {
  const stats = useMemo(() => computeListDetailedStats(items), [items]);
  const { completion } = stats;

  const personNames = useMemo(
    () => [
      ...stats.topDirectors.map((d) => d.name),
      ...stats.topCast.map((a) => a.name),
    ],
    [stats.topDirectors, stats.topCast],
  );
  const { data: personAvatars = {} } = useQuery({
    queryKey: ["director-avatars", personNames],
    queryFn: () => api.getDirectorAvatars(personNames),
    enabled: personNames.length > 0,
    staleTime: 30 * 60 * 1000,
  });

  const tierRows = useMemo(
    () =>
      buildTierDistributionRows(
        {
          favorite: stats.tierCounts.favorite,
          loved: stats.tierCounts.loved,
          liked: stats.tierCounts.liked,
          mixed: stats.tierCounts.mixed,
          disliked: stats.tierCounts.disliked,
        },
        stats.tierCounts.unrated,
      ),
    [stats.tierCounts],
  );

  const topDecade = useMemo(() => {
    let best = stats.decades[0];
    for (const d of stats.decades) {
      if (!best || d.count > best.count) best = d;
    }
    return best;
  }, [stats.decades]);

  if (completion.total === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[hsl(var(--border))] py-16 text-center">
        <BarChart3 className="mb-2 h-8 w-8 text-[hsl(var(--muted-foreground))]/50" />
        <p className="text-sm font-medium text-[hsl(var(--foreground))]">
          No titles in this list yet
        </p>
        <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
          Add movies or shows to see completion, runtime, genres, and tier stats.
        </p>
      </div>
    );
  }

  const maxGenreCount = Math.max(1, ...stats.topGenres.map((g) => g.count));
  const maxDirectorCount = Math.max(
    1,
    ...stats.topDirectors.map((d) => d.count),
  );
  const maxActorCount = Math.max(1, ...stats.topCast.map((a) => a.count));
  const maxDecadeCount = Math.max(1, ...stats.decades.map((d) => d.count));

  return (
    <div className="space-y-4">
      {/* Headline row */}
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-5">
        <HeroStatCard
          label="Completed"
          value={fmtStat(completion.completed)}
          sub={`${completion.percent}% of ${fmtStat(completion.total)} titles`}
          Icon={CheckCheck}
          iconClass="text-emerald-400"
        />
        <StatCard
          label="Watch time"
          value={
            stats.runtimeCount > 0 ? formatDuration(stats.totalMinutes) : "—"
          }
          sub={
            stats.remainingMinutes > 0
              ? `${formatDuration(stats.remainingMinutes)} remaining`
              : stats.runtimeCount > 0
                ? "All completed"
                : "No runtime data"
          }
          Icon={Clock}
          iconClass="text-sky-400"
        />
        <StatCard
          label="Titles"
          value={fmtStat(completion.total)}
          sub={`${fmtStat(stats.moviesCount)} movies · ${fmtStat(stats.showsCount)} shows`}
          Icon={Film}
          iconClass="text-indigo-400"
        />
        <StatCard
          label="On disk"
          value={fmtStat(stats.onDiskCount)}
          sub={`${fmtStat(completion.total - stats.onDiskCount)} off disk`}
          Icon={HardDrive}
          iconClass="text-amber-400"
        />
      </div>

      {/* Tier distribution */}
      <TierDistributionCard rows={tierRows} />

      {/* Row 1 — Top genres & Top decades */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Top genres */}
        <section
          className={cn(
            STATS_CARD,
            "relative flex h-full flex-col overflow-hidden p-0",
          )}
        >
          <div className="relative flex h-56 items-end p-5">
            <PanelBackdrop item={stats.topGenres[0]} />
            <h2 className="relative z-10 text-base font-medium text-[hsl(var(--foreground))]">
              Top genres
            </h2>
          </div>
          {stats.topGenres.length === 0 ? (
            <p className={cn(STATS_META, "relative flex-1 px-5 pb-8 pt-2 text-center")}>
              No genre data yet
            </p>
          ) : (
            <div className="relative flex-1 px-5 pb-6 pt-1">
              {stats.topGenres.map((g, i) => {
                const pct = (g.count / maxGenreCount) * 100;
                const isTop = i === 0;
                return (
                  <button
                    key={g.name}
                    type="button"
                    onClick={() => onSelectGenre?.(g.name)}
                    className={STATS_ROW}
                  >
                    <span
                      className={cn(
                        "w-36 shrink-0 truncate text-[hsl(var(--foreground))]",
                        isTop && "font-medium",
                      )}
                    >
                      {g.name}
                    </span>
                    <div className={STATS_TRACK}>
                      <div
                        style={{ width: `${pct}%` }}
                        className={cn(
                          STATS_TRACK_FILL,
                          isTop
                            ? "bg-[hsl(var(--primary))]/80"
                            : "bg-[hsl(var(--foreground))]/25",
                        )}
                      />
                    </div>
                    <span
                      className={cn(
                        "w-10 text-right font-mono tabular-nums",
                        isTop
                          ? "text-[hsl(var(--foreground))]"
                          : "text-[hsl(var(--muted-foreground))]",
                      )}
                    >
                      {fmtStat(g.count)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          <BottomFade />
        </section>

        {/* Top decades */}
        <section
          className={cn(
            STATS_CARD,
            "relative flex h-full flex-col overflow-hidden p-0",
          )}
        >
          <div className="relative flex h-56 items-end justify-between p-5">
            <PanelBackdrop item={topDecade} />
            <h2 className="relative z-10 text-base font-medium text-[hsl(var(--foreground))]">
              Top decades
            </h2>
            {stats.earliestYear && stats.latestYear && (
              <span className="relative z-10 font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                {stats.earliestYear === stats.latestYear
                  ? stats.earliestYear
                  : `${stats.earliestYear}–${stats.latestYear}`}
              </span>
            )}
          </div>
          {stats.decades.length === 0 ? (
            <p className={cn(STATS_META, "relative flex-1 px-5 pb-8 pt-2 text-center")}>
              No release years available
            </p>
          ) : (
            <div className="relative flex-1 space-y-0.5 px-5 pb-6 pt-1">
              {stats.decades.map((d) => {
                const pct = (d.count / maxDecadeCount) * 100;
                return (
                  <button
                    key={d.decade}
                    type="button"
                    onClick={() => onSelectDecade?.(d.decade)}
                    className={STATS_ROW}
                  >
                    <span className="w-12 shrink-0 font-mono text-[hsl(var(--foreground))]">
                      {d.decade}
                    </span>
                    <div className={STATS_TRACK}>
                      <div
                        style={{ width: `${pct}%` }}
                        className={STATS_TRACK_FILL}
                      />
                    </div>
                    <span className="w-12 text-right font-mono tabular-nums text-[hsl(var(--muted-foreground))]">
                      {fmtStat(d.count)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          <BottomFade />
        </section>
      </div>

      {/* Row 2 — Top directors & Top actors */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Top directors */}
        <section
          className={cn(
            STATS_CARD,
            "relative flex h-full flex-col overflow-hidden p-0",
          )}
        >
          <div className="relative flex h-56 items-end p-5">
            <PanelBackdrop item={stats.topDirectors[0]} />
            <h2 className="relative z-10 text-base font-medium text-[hsl(var(--foreground))]">
              Top directors
            </h2>
          </div>
          {stats.topDirectors.length === 0 ? (
            <p className={cn(STATS_META, "relative flex-1 px-5 pb-8 pt-2 text-center")}>
              No director data yet
            </p>
          ) : (
            <div className="relative flex-1 px-5 pb-6 pt-1">
              {stats.topDirectors.map((d, i) => {
                const pct = (d.count / maxDirectorCount) * 100;
                const isTop = i === 0;
                const avatarSrc = localImageUrl(personAvatars[d.name] ?? null);
                return (
                  <button
                    key={d.name}
                    type="button"
                    onClick={() => onOpenPerson?.(d.name)}
                    className={STATS_ROW}
                  >
                    <span className="flex w-36 shrink-0 items-center gap-2 text-[hsl(var(--foreground))]">
                      <StatAvatar
                        src={avatarSrc}
                        name={d.name}
                        className="h-6 w-6"
                      />
                      <span className={cn("truncate", isTop && "font-medium")}>
                        {d.name}
                      </span>
                    </span>
                    <div className={STATS_TRACK}>
                      <div
                        style={{ width: `${pct}%` }}
                        className={cn(
                          STATS_TRACK_FILL,
                          isTop
                            ? "bg-[hsl(var(--primary))]/80"
                            : "bg-[hsl(var(--foreground))]/25",
                        )}
                      />
                    </div>
                    <span
                      className={cn(
                        "w-10 text-right font-mono tabular-nums",
                        isTop
                          ? "text-[hsl(var(--foreground))]"
                          : "text-[hsl(var(--muted-foreground))]",
                      )}
                    >
                      {fmtStat(d.count)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          <BottomFade />
        </section>

        {/* Top actors */}
        <section
          className={cn(
            STATS_CARD,
            "relative flex h-full flex-col overflow-hidden p-0",
          )}
        >
          <div className="relative flex h-56 items-end p-5">
            <PanelBackdrop item={stats.topCast[0]} />
            <h2 className="relative z-10 text-base font-medium text-[hsl(var(--foreground))]">
              Top actors
            </h2>
          </div>
          {stats.topCast.length === 0 ? (
            <p className={cn(STATS_META, "relative flex-1 px-5 pb-8 pt-2 text-center")}>
              No cast data yet
            </p>
          ) : (
            <div className="relative flex-1 px-5 pb-6 pt-1">
              {stats.topCast.map((a, i) => {
                const pct = (a.count / maxActorCount) * 100;
                const isTop = i === 0;
                const avatarSrc = localImageUrl(personAvatars[a.name] ?? null);
                return (
                  <button
                    key={a.name}
                    type="button"
                    onClick={() => onOpenPerson?.(a.name)}
                    className={STATS_ROW}
                  >
                    <span className="flex w-36 shrink-0 items-center gap-2 text-[hsl(var(--foreground))]">
                      <StatAvatar
                        src={avatarSrc}
                        name={a.name}
                        className="h-6 w-6"
                      />
                      <span className={cn("truncate", isTop && "font-medium")}>
                        {a.name}
                      </span>
                    </span>
                    <div className={STATS_TRACK}>
                      <div
                        style={{ width: `${pct}%` }}
                        className={cn(
                          STATS_TRACK_FILL,
                          isTop
                            ? "bg-[hsl(var(--primary))]/80"
                            : "bg-[hsl(var(--foreground))]/25",
                        )}
                      />
                    </div>
                    <span
                      className={cn(
                        "w-10 text-right font-mono tabular-nums",
                        isTop
                          ? "text-[hsl(var(--foreground))]"
                          : "text-[hsl(var(--muted-foreground))]",
                      )}
                    >
                      {fmtStat(a.count)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          <BottomFade />
        </section>
      </div>
    </div>
  );
}
