import type { LucideIcon } from "lucide-react";
import { TierIcon } from "@/components/ui/tier-badge";
import { localImageUrl } from "@/lib/api";
import { initials } from "@/lib/people";
import { TIERS, TIER_CONFIG } from "@/lib/tiers";
import { cn } from "@/lib/utils";
import type { Tier } from "@/types";

export const STATS_CARD =
  "rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5";
export const STATS_LABEL = "text-xs text-[hsl(var(--foreground))]/70";
export const STATS_META = "text-xs text-[hsl(var(--muted-foreground))]";
export const STATS_FIGURE =
  "font-mono font-medium tabular-nums text-[hsl(var(--foreground))]";
export const STATS_ROW =
  "-mx-2 flex h-9 w-[calc(100%+1rem)] items-center gap-3 rounded-md px-2 text-left text-xs transition-colors hover:bg-[hsl(var(--accent))] cursor-pointer";
export const STATS_TRACK =
  "h-1.5 flex-1 overflow-hidden rounded-sm bg-[hsl(var(--foreground))]/[0.06]";
export const STATS_TRACK_FILL = "h-full rounded-sm bg-[hsl(var(--foreground))]/40";

export const TIER_BAR_COLOR: Record<Tier, string> = {
  favorite: "bg-amber-400",
  loved: "bg-rose-400",
  liked: "bg-sky-400",
  mixed: "bg-slate-400",
  disliked: "bg-orange-400",
};

export function fmtStat(n: number): string {
  return n.toLocaleString("en-US");
}

export interface StatCardProps {
  label: string;
  value: string;
  sub: string;
  Icon: LucideIcon;
  iconClass: string;
}

/** Compact stat: label + colored icon, figure, one supporting line. */
export function StatCard({ label, value, sub, Icon, iconClass }: StatCardProps) {
  return (
    <div className={STATS_CARD}>
      <div className="flex items-center justify-between gap-2">
        <span className={STATS_LABEL}>{label}</span>
        <Icon className={cn("h-4 w-4 shrink-0", iconClass)} />
      </div>
      <div className={cn(STATS_FIGURE, "mt-3 text-2xl")}>{value}</div>
      <div className={cn(STATS_META, "mt-1")}>{sub}</div>
    </div>
  );
}

export interface HeroStatCardProps extends StatCardProps {
  className?: string;
}

/** Highlighted 2-column stat card used at the start of the headline row. */
export function HeroStatCard({
  label,
  value,
  sub,
  Icon,
  iconClass,
  className,
}: HeroStatCardProps) {
  return (
    <div className={cn(STATS_CARD, "col-span-2", className)}>
      <div className="flex items-center justify-between gap-2">
        <span className={STATS_LABEL}>{label}</span>
        <Icon className={cn("h-4 w-4 shrink-0", iconClass)} />
      </div>
      <div
        className={cn(
          STATS_FIGURE,
          "mt-2 text-4xl text-[hsl(var(--primary))]",
        )}
      >
        {value}
      </div>
      <div className={cn(STATS_META, "mt-2")}>{sub}</div>
    </div>
  );
}

export function StatAvatar({
  src,
  name,
  className,
}: {
  src: string | null;
  name: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-[hsl(var(--border))] bg-[hsl(var(--secondary))] text-[11px] font-medium text-[hsl(var(--muted-foreground))]",
        className,
      )}
    >
      {src ? (
        <img
          src={src}
          alt={name}
          loading="lazy"
          className="h-full w-full object-cover"
        />
      ) : (
        initials(name)
      )}
    </span>
  );
}

export interface BackdropArtworkSource {
  top_backdrop_local_path?: string | null;
  top_poster_local_path?: string | null;
}

export function PanelBackdrop({
  item,
}: {
  item: BackdropArtworkSource | undefined;
}) {
  const hasBackdrop = Boolean(item?.top_backdrop_local_path);
  const src =
    localImageUrl(item?.top_backdrop_local_path ?? null) ??
    localImageUrl(item?.top_poster_local_path ?? null);
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      {src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          onError={(e) => {
            e.currentTarget.style.display = "none";
          }}
          className={cn(
            "absolute inset-0 h-full w-full object-cover",
            hasBackdrop ? "opacity-90" : "scale-110 opacity-70 blur-sm",
          )}
        />
      ) : null}
      <div
        aria-hidden
        className="absolute inset-0"
        style={{
          background:
            "linear-gradient(to top, hsl(var(--card)) 0%, hsl(var(--card) / 0.97) 9%, hsl(var(--card) / 0.88) 20%, hsl(var(--card) / 0.7) 34%, hsl(var(--card) / 0.48) 50%, hsl(var(--card) / 0.26) 66%, hsl(var(--card) / 0.1) 82%, hsl(var(--card) / 0) 100%)",
        }}
      />
    </div>
  );
}

export function BottomFade() {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-12"
      style={{
        background:
          "linear-gradient(to top, hsl(var(--card)) 0%, hsl(var(--card) / 0.9) 25%, hsl(var(--card) / 0.55) 60%, hsl(var(--card) / 0) 100%)",
      }}
    />
  );
}

export interface TierDistributionRow {
  id: Tier | "unrated";
  label: string;
  count: number;
  tier: Tier | null;
  fill: string;
}

export function buildTierDistributionRows(
  counts: Record<Tier, number>,
  unrated: number,
): TierDistributionRow[] {
  return [
    ...TIERS.map((t) => ({
      id: t as Tier | "unrated",
      label: TIER_CONFIG[t].label,
      count: counts[t],
      tier: t as Tier | null,
      fill: TIER_BAR_COLOR[t],
    })),
    {
      id: "unrated" as const,
      label: "Unrated",
      count: unrated,
      tier: null,
      fill: "bg-zinc-600",
    },
  ];
}

export function TierDistributionCard({
  rows,
  onSelectTier,
  className,
}: {
  rows: TierDistributionRow[];
  onSelectTier?: (tier: Tier | "unrated") => void;
  className?: string;
}) {
  const maxTierCount = Math.max(1, ...rows.map((r) => r.count));
  return (
    <section className={cn(STATS_CARD, "space-y-3", className)}>
      <h2 className="text-sm font-medium text-[hsl(var(--foreground))]">
        Tier distribution
      </h2>

      <div className="space-y-0.5">
        {rows.map((row) => {
          const widthPct = (row.count / maxTierCount) * 100;
          return (
            <button
              key={row.id}
              type="button"
              disabled={!onSelectTier}
              onClick={() => onSelectTier?.(row.id)}
              className={cn(
                STATS_ROW,
                !onSelectTier && "cursor-default hover:bg-transparent",
              )}
            >
              <span className="flex w-24 shrink-0 items-center gap-2 text-[hsl(var(--foreground))]">
                {row.tier ? (
                  <TierIcon tier={row.tier} className="h-3.5 w-3.5" />
                ) : (
                  <span
                    aria-hidden
                    className="inline-block h-3.5 w-3.5 shrink-0 rounded-full border border-[hsl(var(--foreground))]/25"
                  />
                )}
                <span className="truncate">{row.label}</span>
              </span>
              <div className={STATS_TRACK}>
                <div
                  style={{ width: `${widthPct}%` }}
                  className={cn("h-full rounded-sm transition-colors", row.fill)}
                />
              </div>
              <span className="w-8 text-right font-mono tabular-nums text-[hsl(var(--muted-foreground))]">
                {fmtStat(row.count)}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
