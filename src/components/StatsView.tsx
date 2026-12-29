import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BookOpen,
  CheckCheck,
  Clock,
  Film,
  HardDrive,
  Library,
} from "lucide-react";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Select } from "@/components/ui/select";
import { TierIcon } from "@/components/ui/tier-badge";
import { Tooltip } from "@/components/ui/tooltip";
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
  type StatCardProps,
} from "@/components/stats/StatsPrimitives";
import { api, localImageUrl } from "@/lib/api";
import { TIER_CONFIG } from "@/lib/tiers";
import type { StatTitleItem, StatTopItem, Tier } from "@/types";
import { cn, formatDuration } from "@/lib/utils";

interface StatsViewProps {
  mediaType: "all" | "movie" | "tv" | "book";
  onOpenTier?: (tier: Tier | "unrated") => void;
  onOpenGenre?: (genre: string) => void;
  onOpenDirector?: (
    director: string,
    options?: { role?: "books" | "directed" | "acted"; authorId?: string },
  ) => void;
  onOpenTitle?: (id: number) => void;
}

type StatsMode = "library" | "diary";

const STATS_VIEW_KEY = "watchflow_stats_view";

interface SavedStatsView {
  mode: StatsMode;
  timeframe: string;
}

function loadSavedStatsView(): SavedStatsView {
  const defaults: SavedStatsView = { mode: "library", timeframe: "all" };
  try {
    const raw = localStorage.getItem(STATS_VIEW_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<SavedStatsView>;
    return {
      mode: parsed.mode === "diary" ? "diary" : "library",
      timeframe:
        typeof parsed.timeframe === "string" && parsed.timeframe.trim()
          ? parsed.timeframe
          : "all",
    };
  } catch {
    return defaults;
  }
}

const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** `YYYY-MM` -> { month: "Mar", year: "2026" }. Falls back to the raw value. */
function splitActivityPeriod(period: string): { month: string; year: string } {
  const [year, month] = period.split("-");
  const idx = Number(month) - 1;
  if (!year || !Number.isInteger(idx) || idx < 0 || idx > 11) {
    return { month: period, year: "" };
  }
  return { month: MONTH_SHORT[idx], year };
}

function fmt(n: number): string {
  return fmtStat(n);
}

const CARD = STATS_CARD;
const META = STATS_META;
const ROW = STATS_ROW;
const TRACK = STATS_TRACK;
const TRACK_FILL = STATS_TRACK_FILL;

/**
 * Soft backdrop of the number-one title behind the left side of the Top
 * titles card. Fades sideways into the card colour so the poster shelf stays
 * readable while the card starts with a full-bleed image.
 */
function TopTitlesBackdrop({ item }: { item: StatTitleItem | undefined }) {
  const hasBackdrop = Boolean(item?.backdrop_local_path);
  const src =
    localImageUrl(item?.backdrop_local_path ?? null) ??
    localImageUrl(item?.poster_local_path ?? null);
  if (!src) return null;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute -bottom-5 -left-5 -right-12 -top-5 overflow-hidden"
    >
      <img
        src={src}
        alt=""
        loading="lazy"
        onError={(e) => {
          e.currentTarget.style.display = "none";
        }}
        className={cn(
          "absolute inset-0 h-full w-full object-cover object-left",
          hasBackdrop ? "opacity-80" : "scale-110 opacity-35 blur-md",
        )}
      />
      <div
        className="absolute inset-0"
        style={{
          background:
            "linear-gradient(to right, hsl(var(--card) / 0.14) 0%, hsl(var(--card) / 0.3) 28%, hsl(var(--card) / 0.5) 56%, hsl(var(--card) / 0.78) 84%, hsl(var(--card)) 100%)",
        }}
      />
      {/* Dissolve into the card at the bottom so the image stays inside the
          card height instead of being cut by its bottom edge. */}
      <div
        className="absolute inset-x-0 bottom-0 h-1/3"
        style={{
          background:
            "linear-gradient(to top, hsl(var(--card)) 0%, hsl(var(--card) / 0.72) 45%, hsl(var(--card) / 0) 100%)",
        }}
      />
    </div>
  );
}

export function StatsView({
  mediaType,
  onOpenTier,
  onOpenGenre,
  onOpenDirector,
  onOpenTitle,
}: StatsViewProps) {
  const [savedView] = useState<SavedStatsView>(() => loadSavedStatsView());
  const [mode, setMode] = useState<StatsMode>(savedView.mode);
  const [timeframe, setTimeframe] = useState<string>(savedView.timeframe);
  const diaryMode = mode === "diary";

  // Remember the selected mode and diary timeframe across tab navigation and
  // restarts, matching how Discover/Settings keep their view state.
  useEffect(() => {
    try {
      localStorage.setItem(STATS_VIEW_KEY, JSON.stringify({ mode, timeframe }));
    } catch {
      // ignore storage errors
    }
  }, [mode, timeframe]);

  const { data: stats, isLoading } = useQuery({
    queryKey: ["library-stats", mediaType, mode, diaryMode ? timeframe : "all"],
    queryFn: async () => {
      const s = await api.getLibraryStats({
        mediaType,
        mode,
        timeframe: diaryMode ? timeframe : "all",
      });
      // Older backend builds may omit newer list fields; default them so the
      // page never crashes on a stale response.
      return {
        ...s,
        top_genres: s.top_genres ?? [],
        top_directors: s.top_directors ?? [],
        top_authors: s.top_authors ?? [],
        decades: s.decades ?? [],
        top_titles: s.top_titles ?? [],
        activity: s.activity ?? [],
      };
    },
  });

  // Person avatars for Top directors & Top actors panels.
  const personNames = useMemo(
    () => [
      ...(stats?.top_directors ?? []).map((d) => d.label),
      ...(stats?.top_actors ?? []).map((a) => a.label),
    ],
    [stats],
  );
  const { data: directorAvatars = {} } = useQuery({
    queryKey: ["director-avatars", personNames],
    queryFn: () => api.getDirectorAvatars(personNames),
    enabled: personNames.length > 0,
    staleTime: 30 * 60 * 1000,
  });

  const completionPct = useMemo(() => {
    if (!stats || stats.total_tracked === 0) return 0;
    return Math.round((stats.completed_count / stats.total_tracked) * 100);
  }, [stats]);

  const tierRows = useMemo(() => {
    if (!stats) return [];
    return buildTierDistributionRows(
      {
        favorite: stats.tier_favorite,
        loved: stats.tier_loved,
        liked: stats.tier_liked,
        mixed: stats.tier_mixed,
        disliked: stats.tier_disliked,
      },
      stats.tier_unrated,
    );
  }, [stats]);

  const maxGenreCount = useMemo(
    () => Math.max(1, ...(stats?.top_genres ?? []).map((g) => g.count)),
    [stats],
  );

  const maxDirectorCount = useMemo(
    () => Math.max(1, ...(stats?.top_directors ?? []).map((d) => d.count)),
    [stats],
  );

  const maxActorCount = useMemo(
    () => Math.max(1, ...(stats?.top_actors ?? []).map((a) => a.count)),
    [stats],
  );

  const maxAuthorCount = useMemo(
    () => Math.max(1, ...(stats?.top_authors ?? []).map((a) => a.count)),
    [stats],
  );

  const maxDecadeCount = useMemo(
    () => Math.max(1, ...(stats?.decades ?? []).map((d) => d.count)),
    [stats],
  );

  // The decade card's backdrop comes from the most common decade's top-tier
  // title (ties go to the newer decade).

  const topDecade = useMemo(() => {
    let best: StatTopItem | undefined;
    for (const d of stats?.decades ?? []) {
      if (
        !best ||
        d.count > best.count ||
        (d.count === best.count && d.label > best.label)
      ) {
        best = d;
      }
    }
    return best;
  }, [stats]);

  const maxActivityCount = useMemo(
    () => Math.max(1, ...(stats?.activity ?? []).map((a) => a.count)),
    [stats],
  );

  // Compact stats beside the highlighted one; library mode leads with
  // Completed, diary mode leads with Diary titles.
  const compactStats: StatCardProps[] = stats
    ? diaryMode
      ? [
          {
            label: "Watch time",
            value: formatDuration(stats.total_watch_minutes),
            sub: "Estimated from dated movie entries",
            Icon: Clock,
            iconClass: "text-sky-400",
          },
          {
            label: "Completed",
            value: fmt(stats.completed_count),
            sub: `${completionPct}% of logged titles`,
            Icon: CheckCheck,
            iconClass: "text-emerald-400",
          },
          {
            label: "Reviews",
            value: fmt(stats.reviews_count),
            sub: "With written text",
            Icon: BookOpen,
            iconClass: "text-amber-400",
          },
          {
            label: "On disk",
            value: fmt(stats.on_disk_count),
            sub: `${fmt(stats.off_disk_count)} off disk`,
            Icon: HardDrive,
            iconClass: "text-violet-400",
          },
        ]
      : mediaType === "book"
        ? [
            {
              label: "Tracked books",
              value: fmt(stats.books_count ?? stats.total_tracked),
              sub: `${fmt(stats.books_read ?? stats.completed_count)} read`,
              Icon: BookOpen,
              iconClass: "text-emerald-400",
            },
            {
              label: "Pages read",
              value: fmt(stats.total_pages_read ?? 0),
              sub: "Completed + active pages",
              Icon: Library,
              iconClass: "text-sky-400",
            },
            {
              label: "Reviews",
              value: fmt(stats.reviews_count),
              sub: "With written text",
              Icon: BookOpen,
              iconClass: "text-amber-400",
            },
            {
              label: "Reading",
              value: fmt(stats.in_progress_count),
              sub: `${fmt(stats.planned_count)} want to read`,
              Icon: CheckCheck,
              iconClass: "text-violet-400",
            },
          ]
        : [
          {
            label: "Tracked titles",
            value: fmt(stats.total_tracked),
            sub: `${fmt(stats.movies_count)} movies · ${fmt(stats.tv_count)} shows${(stats.books_count ?? 0) > 0 ? ` · ${fmt(stats.books_count ?? 0)} books` : ""}`,
            Icon: Film,
            iconClass: "text-emerald-400",
          },
          {
            label: (stats.total_pages_read ?? 0) > 0 && stats.total_watch_minutes === 0
              ? "Pages read"
              : "Watch time",
            value: (stats.total_pages_read ?? 0) > 0 && stats.total_watch_minutes === 0
              ? fmt(stats.total_pages_read ?? 0)
              : formatDuration(stats.total_watch_minutes),
            sub: (stats.total_pages_read ?? 0) > 0
              ? `${fmt(stats.total_pages_read ?? 0)} pages read`
              : "Films, episodes and rewatches",
            Icon: Clock,
            iconClass: "text-sky-400",
          },
          {
            label: "Reviews",
            value: fmt(stats.reviews_count),
            sub: "With written text",
            Icon: BookOpen,
            iconClass: "text-amber-400",
          },
          {
            label: "On disk",
            value: fmt(stats.on_disk_count),
            sub: `${fmt(stats.off_disk_count)} off disk`,
            Icon: HardDrive,
            iconClass: "text-violet-400",
          },
        ]
    : [];

  return (
    <div className="space-y-6 pb-16">
      {/* F2: standard sticky full-bleed toolbar row — the page name lives in
          the header pill. Library is an all-time snapshot; Diary filters by
          diary entry dates only, so imports never look like watch activity. */}
      <div className="sticky -top-6 z-30 -mx-6 -mt-6 flex h-16 flex-nowrap items-center justify-between gap-3 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/95 px-6 backdrop-blur-md">
        <div className="flex min-w-0 items-center gap-2">
          <SegmentedTabs
            ariaLabel="Stats mode"
            value={mode}
            onChange={setMode}
            className="shrink-0"
            items={[
              { id: "library", label: "Library", Icon: Library },
              { id: "diary", label: "Diary", Icon: BookOpen },
            ]}
          />
          {diaryMode && (
            <div className="w-44 shrink-0">
              <Select
                size="sm"
                value={timeframe}
                onChange={(e) => setTimeframe(e.target.value)}
                className="w-full"
              >
                <option value="all">All time</option>
                <option value="this_year">This year</option>
                <option value="past_year">Past 12 months</option>
                <option value="past_30_days">Past 30 days</option>
                {(stats?.available_years ?? []).map((yr) => (
                  <option key={yr} value={String(yr)}>
                    {yr}
                  </option>
                ))}
              </Select>
            </div>
          )}
        </div>
        <span className="truncate text-xs text-[hsl(var(--muted-foreground))]">
          {diaryMode
            ? "Filtered by diary entry dates"
            : "All-time library snapshot"}
        </span>
      </div>

      {isLoading || !stats ? (
        <div
          aria-hidden
          className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-6"
        >
          {[1, 2, 1, 1, 1].map((span, i) => (
            <div
              key={i}
              className={cn(
                "h-28 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]",
                span === 2 && "col-span-2",
              )}
            />
          ))}
        </div>
      ) : (
        <>
          {/* Headline figures — the highlighted stat leads the row: Completed
              in library mode, Diary titles in diary mode. */}
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-6">
            <HeroStatCard
              label={diaryMode ? "Diary titles" : "Completed"}
              value={
                diaryMode
                  ? fmt(stats.total_tracked)
                  : fmt(stats.completed_count)
              }
              sub={
                diaryMode
                  ? `${fmt(stats.movies_count)} movies · ${fmt(stats.tv_count)} shows`
                  : `${completionPct}% of tracked · ${fmt(stats.episodes_watched)} eps`
              }
              Icon={diaryMode ? Film : CheckCheck}
              iconClass="text-emerald-400"
            />

            {compactStats.map((stat) => (
              <StatCard key={stat.label} {...stat} />
            ))}
          </div>

          {/* Top titles — mini poster cards in your tier order, leading the page.
              The top title's backdrop washes in from the left behind the shelf
              so the row starts with real artwork instead of dead space. */}
          <section className={cn(CARD, "relative overflow-hidden")}>
            {stats.top_titles.length === 0 ? (
              <div className="relative z-10">
                <h2 className="text-sm font-medium text-[hsl(var(--foreground))]">
                  Top titles
                </h2>
                <p className={cn(META, "py-10 text-center")}>
                  No titles yet
                </p>
              </div>
            ) : (
              <div className="relative z-10 flex items-stretch">
                <div className="relative w-[30%] min-w-56 shrink-0">
                  <TopTitlesBackdrop item={stats.top_titles[0]} />
                  <h2 className="relative z-10 text-sm font-medium text-[hsl(var(--foreground))]">
                    Top titles
                  </h2>
                </div>
                <div className="flex min-w-0 flex-1 flex-wrap justify-end gap-2.5">
                {stats.top_titles.map((t) => {
                  const posterSrc = localImageUrl(t.poster_local_path);
                  return (
                    <button
                      key={t.media_id}
                      type="button"
                      title={t.year != null ? `${t.title} (${t.year})` : t.title}
                      aria-label={t.year != null ? `${t.title} (${t.year})` : t.title}
                      onClick={() => onOpenTitle?.(t.media_id)}
                      className="group block w-[clamp(64px,calc((100%_-_5.625rem)/10),112px)] min-w-0 shrink-0 cursor-pointer"
                    >
                      <div className="relative aspect-[2/3] w-full overflow-hidden rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--secondary))]">
                        {posterSrc ? (
                          <img
                            src={posterSrc}
                            alt=""
                            loading="lazy"
                            onError={(e) => {
                              e.currentTarget.style.display = "none";
                            }}
                            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                          />
                        ) : (
                          <span className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]">
                            <Film className="h-5 w-5" />
                          </span>
                        )}
                        {t.tier && (
                          <span
                            className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-[hsl(var(--background))]/80 backdrop-blur-sm"
                            title={TIER_CONFIG[t.tier].label}
                          >
                            <TierIcon tier={t.tier} className="h-3 w-3" />
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
                </div>
              </div>
            )}
          </section>

          {/* Recent activity spans two of three columns; Tier distribution takes
              the third. */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <section className={cn(CARD, "flex h-full flex-col gap-4 lg:col-span-2")}>
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="text-sm font-medium text-[hsl(var(--foreground))]">
                  Recent activity
                </h2>
                <span className={META}>Last 12 active months</span>
              </div>

              {stats.activity.length === 0 ? (
                <p className={cn(META, "py-24 text-center")}>
                  No dated diary entries yet
                </p>
              ) : (
                <div className="relative flex min-h-56 flex-1 items-end gap-2 pt-2">
                  <div
                    aria-hidden
                    className="pointer-events-none absolute inset-x-0 top-2 bottom-6 flex flex-col justify-between"
                  >
                    {[0, 1, 2, 3].map((i) => (
                      <div
                        key={i}
                        className="h-px w-full bg-[hsl(var(--foreground))]/[0.06]"
                      />
                    ))}
                  </div>
                  {stats.activity.map((b, i) => {
                    const heightPct = Math.max(4, (b.count / maxActivityCount) * 100);
                    const isLatest = i === stats.activity.length - 1;
                    const { month, year } = splitActivityPeriod(b.period);
                    const showYear = i === 0 || month === "Jan";
                    const unit = b.count === 1 ? "entry" : "entries";
                    return (
                      <Tooltip
                        key={b.period}
                        content={`${month} ${year} · ${b.count} ${unit}`}
                        side="top"
                        className="h-full flex-1 flex-col justify-end"
                      >
                        <div className="flex w-full flex-1 items-end">
                          <div
                            style={{ height: `${heightPct}%` }}
                            className={cn(
                              "w-full rounded-t-[3px] transition-colors",
                              isLatest
                                ? "bg-[hsl(var(--primary))]"
                                : "bg-[hsl(var(--foreground))]/20 hover:bg-[hsl(var(--foreground))]/35",
                            )}
                          />
                        </div>
                        <span className="mt-2 block h-4 text-center font-mono text-[11px] leading-4 text-[hsl(var(--muted-foreground))]">
                          {showYear ? `${month} ${year.slice(2)}` : month}
                        </span>
                      </Tooltip>
                    );
                  })}
                </div>
              )}
            </section>

            <TierDistributionCard rows={tierRows} onSelectTier={onOpenTier} />
          </div>

          {/* Row 2 — Top genres & Top decades */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Top Genres */}
            <section className={cn(CARD, "relative flex h-full flex-col overflow-hidden p-0")}>
              <div className="relative flex h-56 items-end p-5">
                <PanelBackdrop item={stats.top_genres[0]} />
                <h2 className="relative z-10 text-base font-medium text-[hsl(var(--foreground))]">
                  Top genres
                </h2>
              </div>
              {stats.top_genres.length === 0 ? (
                <p className={cn(META, "relative flex-1 px-5 pb-8 pt-2 text-center")}>
                  No genre data yet
                </p>
              ) : (
                <div className="relative flex-1 px-5 pb-6 pt-1">
                  {stats.top_genres.map((g, i) => {
                    const pct = (g.count / maxGenreCount) * 100;
                    const isTop = i === 0;
                    return (
                      <button
                        key={g.label}
                        type="button"
                        onClick={() => onOpenGenre?.(g.label)}
                        className={ROW}
                      >
                        <span
                          className={cn(
                            "w-36 shrink-0 truncate text-[hsl(var(--foreground))]",
                            isTop && "font-medium",
                          )}
                        >
                          {g.label}
                        </span>
                        <div className={TRACK}>
                          <div
                            style={{ width: `${pct}%` }}
                            className={cn(
                              TRACK_FILL,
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
                          {fmt(g.count)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
              <BottomFade />
            </section>

            {/* Top decades */}
            <section className={cn(CARD, "relative flex h-full flex-col overflow-hidden p-0")}>
              <div className="relative flex h-56 items-end p-5">
                <PanelBackdrop item={topDecade} />
                <h2 className="relative z-10 text-base font-medium text-[hsl(var(--foreground))]">
                  Top decades
                </h2>
              </div>
              {stats.decades.length === 0 ? (
                <p className={cn(META, "relative flex-1 px-5 pb-8 pt-2 text-center")}>
                  No release years available
                </p>
              ) : (
                <div className="relative flex-1 space-y-0.5 px-5 pb-6 pt-1">
                  {stats.decades.map((d) => {
                    const pct = (d.count / maxDecadeCount) * 100;
                    return (
                      <div key={d.label} className="flex h-9 items-center gap-3 text-xs">
                        <span className="w-12 shrink-0 font-mono text-[hsl(var(--foreground))]">
                          {d.label}
                        </span>
                        <div className={TRACK}>
                          <div
                            style={{ width: `${pct}%` }}
                            className={TRACK_FILL}
                          />
                        </div>
                        <span className="w-12 text-right font-mono tabular-nums text-[hsl(var(--muted-foreground))]">
                          {fmt(d.count)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
              <BottomFade />
            </section>
          </div>

          {/* Row 3 — Top directors, actors & authors */}
          {mediaType === "book" ? (
            <section className={cn(CARD, "relative flex h-full flex-col overflow-hidden p-0")}>
              <div className="relative flex h-56 items-end p-5">
                <PanelBackdrop item={(stats.top_authors ?? [])[0]} />
                <h2 className="relative z-10 text-base font-medium text-[hsl(var(--foreground))]">
                  Top authors
                </h2>
              </div>
              {(stats.top_authors ?? []).length === 0 ? (
                <p className={cn(META, "relative flex-1 px-5 pb-8 pt-2 text-center")}>
                  No author data yet
                </p>
              ) : (
                <div className="relative flex-1 px-5 pb-6 pt-1">
                  {(stats.top_authors ?? []).map((a, i) => {
                    const pct = (a.count / maxAuthorCount) * 100;
                    const isTop = i === 0;
                    return (
                      <button
                        key={a.label}
                        type="button"
                        onClick={() => onOpenDirector?.(a.label, { role: "books" })}
                        className={ROW}
                      >
                        <span className="flex w-36 shrink-0 items-center gap-2 text-[hsl(var(--foreground))]">
                          <StatAvatar
                            src={null}
                            name={a.label}
                            className="h-6 w-6"
                          />
                          <span className={cn("truncate", isTop && "font-medium")}>
                            {a.label}
                          </span>
                        </span>
                        <div className={TRACK}>
                          <div
                            style={{ width: `${pct}%` }}
                            className={cn(
                              TRACK_FILL,
                              isTop
                                ? "bg-emerald-500/80"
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
                          {fmt(a.count)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
              <BottomFade />
            </section>
          ) : (
          <div className={cn("grid grid-cols-1 gap-4", (stats.top_authors ?? []).length > 0 ? "lg:grid-cols-3" : "lg:grid-cols-2")}>
            {/* Top Directors */}
            <section className={cn(CARD, "relative flex h-full flex-col overflow-hidden p-0")}>
              <div className="relative flex h-56 items-end p-5">
                <PanelBackdrop item={stats.top_directors[0]} />
                <h2 className="relative z-10 text-base font-medium text-[hsl(var(--foreground))]">
                  Top directors
                </h2>
              </div>
              {stats.top_directors.length === 0 ? (
                <p className={cn(META, "relative flex-1 px-5 pb-8 pt-2 text-center")}>
                  No director data yet
                </p>
              ) : (
                <div className="relative flex-1 px-5 pb-6 pt-1">
                  {stats.top_directors.map((d, i) => {
                    const pct = (d.count / maxDirectorCount) * 100;
                    const isTop = i === 0;
                    const avatarSrc = localImageUrl(
                      directorAvatars[d.label] ?? null,
                    );
                    return (
                      <button
                        key={d.label}
                        type="button"
                        onClick={() => onOpenDirector?.(d.label)}
                        className={ROW}
                      >
                        <span className="flex w-36 shrink-0 items-center gap-2 text-[hsl(var(--foreground))]">
                          <StatAvatar
                            src={avatarSrc}
                            name={d.label}
                            className="h-6 w-6"
                          />
                          <span
                            className={cn("truncate", isTop && "font-medium")}
                          >
                            {d.label}
                          </span>
                        </span>
                        <div className={TRACK}>
                          <div
                            style={{ width: `${pct}%` }}
                            className={cn(
                              TRACK_FILL,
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
                          {fmt(d.count)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
              <BottomFade />
            </section>

            {/* Top Actors */}
            <section className={cn(CARD, "relative flex h-full flex-col overflow-hidden p-0")}>
              <div className="relative flex h-56 items-end p-5">
                <PanelBackdrop item={stats.top_actors[0]} />
                <h2 className="relative z-10 text-base font-medium text-[hsl(var(--foreground))]">
                  Top actors
                </h2>
              </div>
              {stats.top_actors.length === 0 ? (
                <p className={cn(META, "relative flex-1 px-5 pb-8 pt-2 text-center")}>
                  No cast data yet
                </p>
              ) : (
                <div className="relative flex-1 px-5 pb-6 pt-1">
                  {stats.top_actors.map((a, i) => {
                    const pct = (a.count / maxActorCount) * 100;
                    const isTop = i === 0;
                    const avatarSrc = localImageUrl(
                      directorAvatars[a.label] ?? null,
                    );
                    return (
                      <button
                        key={a.label}
                        type="button"
                        onClick={() => onOpenDirector?.(a.label)}
                        className={ROW}
                      >
                        <span className="flex w-36 shrink-0 items-center gap-2 text-[hsl(var(--foreground))]">
                          <StatAvatar
                            src={avatarSrc}
                            name={a.label}
                            className="h-6 w-6"
                          />
                          <span
                            className={cn("truncate", isTop && "font-medium")}
                          >
                            {a.label}
                          </span>
                        </span>
                        <div className={TRACK}>
                          <div
                            style={{ width: `${pct}%` }}
                            className={cn(
                              TRACK_FILL,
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
                          {fmt(a.count)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
              <BottomFade />
            </section>

            {(stats.top_authors ?? []).length > 0 && (
              <section className={cn(CARD, "relative flex h-full flex-col overflow-hidden p-0")}>
                <div className="relative flex h-56 items-end p-5">
                  <PanelBackdrop item={(stats.top_authors ?? [])[0]} />
                  <h2 className="relative z-10 text-base font-medium text-[hsl(var(--foreground))]">
                    Top authors
                  </h2>
                </div>
                <div className="relative flex-1 px-5 pb-6 pt-1">
                  {(stats.top_authors ?? []).map((a, i) => {
                    const pct = (a.count / maxAuthorCount) * 100;
                    const isTop = i === 0;
                    return (
                      <button
                        key={a.label}
                        type="button"
                        onClick={() => onOpenDirector?.(a.label, { role: "books" })}
                        className={ROW}
                      >
                        <span className="flex w-36 shrink-0 items-center gap-2 text-[hsl(var(--foreground))]">
                          <StatAvatar
                            src={null}
                            name={a.label}
                            className="h-6 w-6"
                          />
                          <span className={cn("truncate", isTop && "font-medium")}>
                            {a.label}
                          </span>
                        </span>
                        <div className={TRACK}>
                          <div
                            style={{ width: `${pct}%` }}
                            className={cn(
                              TRACK_FILL,
                              isTop
                                ? "bg-emerald-500/80"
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
                          {fmt(a.count)}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <BottomFade />
              </section>
            )}
          </div>
          )}
        </>
      )}
    </div>
  );
}
