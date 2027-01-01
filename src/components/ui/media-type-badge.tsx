import { AppWindow, BookOpen, Film, Gamepad2, Tv } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

interface MediaTypeBadgeProps {
  mediaType: "movie" | "tv" | "book" | "game" | "program";
  className?: string;
}

const LABELS: Record<MediaTypeBadgeProps["mediaType"], string> = {
  movie: "Movie",
  tv: "TV Show",
  book: "Book",
  game: "Game",
  program: "Program",
};

export function MediaTypeBadge({ mediaType, className }: MediaTypeBadgeProps) {
  const label = LABELS[mediaType];
  return (
    <Tooltip content={label} side="top">
      <span
        aria-label={label}
        className={cn(
          "inline-flex h-5 w-5 items-center justify-center rounded bg-black/80 text-zinc-100",
          className,
        )}
      >
        {mediaType === "game" ? (
          <Gamepad2 className="h-3 w-3 shrink-0 text-[var(--color-media-game)]" strokeWidth={1.75} />
        ) : mediaType === "program" ? (
          <AppWindow className="h-3 w-3 shrink-0 text-[var(--color-media-program)]" strokeWidth={1.75} />
        ) : mediaType === "book" ? (
          <BookOpen className="h-3 w-3 shrink-0 text-[var(--color-media-book)]" strokeWidth={1.75} />
        ) : mediaType === "tv" ? (
          <Tv className="h-3 w-3 shrink-0 text-[var(--color-media-tv)]" strokeWidth={1.75} />
        ) : (
          <Film className="h-3 w-3 shrink-0 text-[var(--color-media-movie)]" strokeWidth={1.75} />
        )}
      </span>
    </Tooltip>
  );
}
