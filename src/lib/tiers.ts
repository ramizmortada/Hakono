import type { Tier } from "@/types";

export const TIERS: readonly Tier[] = [
  "favorite",
  "loved",
  "liked",
  "mixed",
  "disliked",
] as const;

export interface TierMeta {
  key: Tier;
  label: string;
  glyph: string;
  description: string;
  textColor: string;
  bgColor: string;
  borderColor: string;
  badgeClasses: string;
}

export const TIER_CONFIG: Record<Tier, TierMeta> = {
  favorite: {
    key: "favorite",
    label: "Favorite",
    glyph: "★",
    description: "All-time favorite",
    textColor: "text-[var(--color-tier-favorite)]",
    bgColor: "bg-[var(--color-tier-favorite)]/15",
    borderColor: "border-[var(--color-tier-favorite)]/35",
    badgeClasses: "text-[var(--color-tier-favorite)] bg-[var(--color-tier-favorite)]/15 border-[var(--color-tier-favorite)]/35",
  },
  loved: {
    key: "loved",
    label: "Loved",
    glyph: "♥",
    description: "High personal enthusiasm",
    textColor: "text-[var(--color-tier-loved)]",
    bgColor: "bg-[var(--color-tier-loved)]/15",
    borderColor: "border-[var(--color-tier-loved)]/35",
    badgeClasses: "text-[var(--color-tier-loved)] bg-[var(--color-tier-loved)]/15 border-[var(--color-tier-loved)]/35",
  },
  liked: {
    key: "liked",
    label: "Liked",
    glyph: "▲",
    description: "Solid enjoyment",
    textColor: "text-[var(--color-tier-liked)]",
    bgColor: "bg-[var(--color-tier-liked)]/15",
    borderColor: "border-[var(--color-tier-liked)]/35",
    badgeClasses: "text-[var(--color-tier-liked)] bg-[var(--color-tier-liked)]/15 border-[var(--color-tier-liked)]/35",
  },
  mixed: {
    key: "mixed",
    label: "Mixed",
    glyph: "●",
    description: "Divided or lukewarm feelings",
    textColor: "text-[var(--color-tier-mixed)]",
    bgColor: "bg-[var(--color-tier-mixed)]/15",
    borderColor: "border-[var(--color-tier-mixed)]/35",
    badgeClasses: "text-[var(--color-tier-mixed)] bg-[var(--color-tier-mixed)]/15 border-[var(--color-tier-mixed)]/35",
  },
  disliked: {
    key: "disliked",
    label: "Disliked",
    glyph: "▼",
    description: "Didn't land",
    textColor: "text-[var(--color-tier-disliked)]",
    bgColor: "bg-[var(--color-tier-disliked)]/15",
    borderColor: "border-[var(--color-tier-disliked)]/35",
    badgeClasses: "text-[var(--color-tier-disliked)] bg-[var(--color-tier-disliked)]/15 border-[var(--color-tier-disliked)]/35",
  },
};

export function mapRatingToTier(score: number, maxScore: 5 | 10 = 5): Tier {
  const normalizedOutOf5 = maxScore === 10 ? score / 2 : score;
  if (normalizedOutOf5 >= 4.75) return "favorite";
  if (normalizedOutOf5 >= 3.75) return "loved";
  if (normalizedOutOf5 >= 2.75) return "liked";
  if (normalizedOutOf5 >= 1.75) return "mixed";
  return "disliked";
}
