import {
  Ban,
  BellRing,
  Clock,
  Download,
  HardDrive,
  Loader2,
} from "lucide-react";
import type { TorrentItem } from "@/types";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** Download availability for a title that is not on disk. */
export type StorageAvailability =
  | "available"
  | "checking"
  | "upcoming"
  /** No cached match yet; shown as "Check availability" since sources may have more. */
  | "not_available"
  /** Detail page searched sources and found no download options. */
  | "unavailable";

export interface StorageStateBadgeProps {
  onDisk: boolean;
  downloadMatch?: TorrentItem;
  availability?: StorageAvailability;
  className?: string;
}

/**
 * Single intelligent storage-state pill for media cards.
 * Priority: In Downloads / Downloaded > On disk > Available >
 * Checking... > Upcoming > Check availability > Not Available > Not on disk.
 */
export function StorageStateBadge({
  onDisk,
  downloadMatch,
  availability,
  className,
}: StorageStateBadgeProps) {
  const base =
    "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-medium leading-none";

  if (downloadMatch && downloadMatch.progress < 1) {
    const pct = Math.min(100, Math.round(downloadMatch.progress * 100));
    return (
      <Tooltip content={`In Downloads (${pct}%)`} side="top">
        <span
          className={cn(
            base,
            "border-[var(--color-storage-downloading)]/40 bg-zinc-900/90 font-mono tabular-nums text-[var(--color-storage-downloading)]",
            className,
          )}
        >
          <Download className="h-2.5 w-2.5 shrink-0" strokeWidth={1.75} />
          In Downloads {pct}%
        </span>
      </Tooltip>
    );
  }

  if (onDisk || (downloadMatch && downloadMatch.progress >= 1)) {
    return (
      <Tooltip content="On disk" side="top">
        <span
          className={cn(
            base,
            "border-[var(--color-storage-on-disk)]/35 bg-zinc-900/90 text-[var(--color-storage-on-disk)]",
            className,
          )}
        >
          <HardDrive className="h-2.5 w-2.5 shrink-0" />
          On disk
        </span>
      </Tooltip>
    );
  }

  if (availability === "available") {
    return (
      <Tooltip
        content="Available to download — open the title to choose a release"
        side="top"
      >
        <span
          className={cn(
            base,
            "border-[var(--color-storage-available)]/35 bg-zinc-900/90 text-[var(--color-storage-available)]",
            className,
          )}
        >
          <Download className="h-2.5 w-2.5 shrink-0" strokeWidth={1.75} />
          Available
        </span>
      </Tooltip>
    );
  }

  if (availability === "checking") {
    return (
      <Tooltip content="Checking download availability..." side="top">
        <span
          className={cn(
            base,
            "border-white/15 bg-zinc-900/90 text-zinc-300",
            className,
          )}
        >
          <Loader2
            className="h-2.5 w-2.5 shrink-0 animate-spin"
            strokeWidth={1.75}
          />
          Checking...
        </span>
      </Tooltip>
    );
  }

  if (availability === "upcoming") {
    return (
      <Tooltip
        content="Releases in a future year — add it to Notifying to be alerted when it is available"
        side="top"
      >
        <span
          className={cn(
            base,
            "border-[var(--color-storage-upcoming)]/35 bg-zinc-900/90 text-[var(--color-storage-upcoming)]",
            className,
          )}
        >
          <Clock className="h-2.5 w-2.5 shrink-0" strokeWidth={1.75} />
          Upcoming
        </span>
      </Tooltip>
    );
  }

  if (availability === "not_available" || availability === "unavailable") {
    return (
      <Tooltip
        content="No downloadable releases found across sources"
        side="top"
      >
        <span
          className={cn(
            base,
            "border-rose-500/35 bg-zinc-900/90 text-rose-300",
            className,
          )}
        >
          <Ban className="h-2.5 w-2.5 shrink-0" strokeWidth={1.75} />
          Not Available
        </span>
      </Tooltip>
    );
  }

  return (
    <Tooltip content="Not on disk" side="top">
      <span
        className={cn(
          base,
          "border-white/15 bg-zinc-900/90 text-zinc-300",
          className,
        )}
      >
        <HardDrive className="h-2.5 w-2.5 shrink-0 opacity-70" />
        Not on disk
      </span>
    </Tooltip>
  );
}

/**
 * Compact icon-only indicator showing that a title is in the Notifying list,
 * rendered beside StorageStateBadge so availability and notifying stay independent.
 */
export function NotifyingBadge({ className }: { className?: string }) {
  return (
    <Tooltip
      content="Notifying — alerts when a downloadable release appears"
      side="top"
    >
      <span
        className={cn(
          "inline-flex items-center justify-center rounded border border-sky-500/40 bg-zinc-900/90 px-1 py-0.5 text-sky-300 leading-none",
          className,
        )}
        aria-label="In Notifying list"
      >
        <BellRing className="h-2.5 w-2.5 shrink-0" strokeWidth={1.75} />
      </span>
    </Tooltip>
  );
}
