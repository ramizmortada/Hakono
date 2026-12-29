import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, localImageUrl } from "@/lib/api";
import type { QuickPlayContext } from "@/lib/playback";
import type { NextEpisodeCard } from "@/types";
import { PlayableCard } from "@/components/PlayableCard";
import { showAppToast } from "@/components/ui/toast";
import { episodeTag } from "@/lib/utils";

interface HomeShelfProps {
  onQuickPlay: (filePath: string, context?: QuickPlayContext) => void;
  onOpenDetail: (mediaItemId: number) => void;
  /** Match the compact library grid while the AI panel is open. */
  compact?: boolean;
}

function stillUrlFor(card: {
  backdrop_local_path: string | null;
  poster_local_path: string | null;
}): string | null {
  return (
    localImageUrl(card.backdrop_local_path) ??
    localImageUrl(card.poster_local_path)
  );
}

function ShelfSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-medium text-[hsl(var(--foreground))]">
        {title}
      </h2>
      <div className="flex gap-4 overflow-x-auto pb-1">{children}</div>
    </section>
  );
}

/**
 * Home shelf at the top of the home view (plan 1.6): Continue Watching,
 * Next Episode, Continue Rewatching. Sections are hidden when empty. Cards
 * share PlayableCard with the show-page Next Episode card: Play resumes the
 * bookmark (or opens the title page when the file is not on disk), Eye marks
 * the playable watched, the arrow opens the title page, and X clears only
 * the bookmark.
 */
export function HomeShelf({
  onQuickPlay,
  onOpenDetail,
  compact = false,
}: HomeShelfProps) {
  const queryClient = useQueryClient();
  const [marking, setMarking] = useState<string | null>(null);

  const { data: shelf } = useQuery({
    // Prefix ["media-list", ...] so every existing ["media-list"] invalidation
    // refreshes the shelf as well.
    queryKey: ["media-list", "home-shelf"],
    queryFn: api.listHomeShelf,
  });

  if (!shelf) return null;
  const { next_episode } = shelf;
  if (next_episode.length === 0) {
    return null;
  }

  async function handleMarkWatched(card: NextEpisodeCard) {
    const key = `${card.media_item_id}:${card.season_number}:${card.episode_number}`;
    setMarking(key);
    try {
      if (card.media_type === "tv") {
        await api.markEpisodeWatched({
          mediaItemId: card.media_item_id,
          seasonNumber: card.season_number,
          episodeNumber: card.episode_number,
          episodeTitle: card.episode_title,
          runtime: card.runtime ?? null,
        });
      } else {
        await api.completePlayable({
          mediaItemId: card.media_item_id,
          seasonNumber: 0,
          episodeNumber: 0,
          fileId: card.file_id,
          durationMs: null,
        });
      }
      await queryClient.invalidateQueries({ queryKey: ["media-list"] });
      await queryClient.invalidateQueries({
        queryKey: ["media-detail", card.media_item_id],
      });
      await queryClient.invalidateQueries({
        queryKey: ["watched-episodes", card.media_item_id],
      });
      showAppToast(
        card.media_type === "tv"
          ? `Marked ${episodeTag("tv", card.season_number, card.episode_number)} as watched`
          : `Marked ${card.title} as watched`,
      );
    } catch (err) {
      showAppToast(err instanceof Error ? err.message : String(err));
    } finally {
      setMarking(null);
    }
  }

  function playOrOpen(
    filePath: string | null,
    mediaItemId: number,
    mediaType: "movie" | "tv",
  ) {
    if (filePath) {
      onQuickPlay(filePath, { libraryId: mediaItemId, mediaType });
    } else {
      onOpenDetail(mediaItemId);
    }
  }

  return (
    <div className="space-y-6">
      {next_episode.length > 0 && (
        <ShelfSection title="Next Episode">
          {next_episode.map((card) => {
            const key = `${card.media_item_id}:${card.season_number}:${card.episode_number}`;
            const epCode = episodeTag("tv", card.season_number, card.episode_number);
            return (
              <PlayableCard
                key={key}
                variant="shelf"
                compact={compact}
                mediaType="tv"
                title={card.title}
                seasonNumber={card.season_number}
                episodeNumber={card.episode_number}
                episodeTitle={card.episode_title}
                stillUrl={stillUrlFor(card)}
                onDisk={Boolean(card.file_path)}
                metaLabel={
                  card.episode_title
                    ? `${epCode} · ${card.episode_title}`
                    : epCode
                }
                onPlay={() => playOrOpen(card.file_path, card.media_item_id, "tv")}
                onMarkWatched={() => void handleMarkWatched(card)}
                marking={marking === key}
                onOpenTitle={() => onOpenDetail(card.media_item_id)}
              />
            );
          })}
        </ShelfSection>
      )}
    </div>
  );
}
