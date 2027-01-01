import { useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  BookOpen,
  CheckCircle2,
  CircleDashed,
  Download,
  ExternalLink,
  Eye,
  FolderOpen,
  Headphones,
  Loader2,
  Paperclip,
  Play,
  Star,
  Subtitles,
  Tv,
} from "lucide-react";
import { api } from "@/lib/api";
import { FileContextMenu } from "@/components/FileContextMenu";
import { PlayableCard } from "@/components/PlayableCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CardBadge, CardProgressBar } from "@/components/ui/card-badge";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Tooltip } from "@/components/ui/tooltip";
import type { ToastContent } from "@/components/ui/toast";
import type { PlaybackMeta } from "@/lib/playback";
import { cn, formatBytes, formatDuration } from "@/lib/utils";
import type {
  MediaFile,
  MediaItem,
  NextEpisodeCard,
  PlaybackProgress,
  TmdbTvEpisode,
  TorrentItem,
} from "@/types";
import { FileThumbnail } from "./FileThumbnail";
import {
  formatFileDuration,
  saveRememberedTitleTab,
  type TitleSectionTab,
} from "./helpers";
import type { FileMenuState, SubtitleTarget } from "../MediaDetailView";

export interface EpisodesTabProps {
  backdropUrl: string | null;
  bookmarkLabel: (bookmark: PlaybackProgress) => string;
  bookmarkMap: Map<string, PlaybackProgress>;
  bookmarkProgressPct: (bookmark: PlaybackProgress) => number;
  completedTorrents?: TorrentItem[];
  currentSeason: number;
  effectiveMediaId: number | null;
  extraLocalFiles: MediaFile[];
  handleJumpToEpisodeDownload: (seasonNum: number, episodeNum: number) => void;
  handleMarkSeasonWatched: (watched: boolean) => Promise<void>;
  handlePlay: (path: string, meta?: PlaybackMeta) => Promise<void>;
  handleToggleEpisode: (fileId: number, watched: boolean) => Promise<void>;
  handleToggleShowEpisode: (
    seasonNumber: number,
    episodeNumber: number,
    episodeTitle?: string | null,
    epRuntime?: number | null,
  ) => Promise<void>;
  item: MediaItem | null;
  loadingEpisodes: boolean;
  localPlaybackMeta: (file: MediaFile | null, ep?: TmdbTvEpisode) => PlaybackMeta;
  mediaType: "movie" | "tv" | "book";
  mergedEpisodes: { ep: TmdbTvEpisode; file: MediaFile | null }[];
  nextEpisode: NextEpisodeCard | null;
  onFilesChanged?: () => void | Promise<void>;
  runtime: number | null;
  seasonFiles: MediaFile[];
  seasonProgressMap: Map<number, { downloaded: number; total: number }>;
  seasons: number[];
  setActiveSeason: Dispatch<SetStateAction<number | null>>;
  setActiveSectionTab: Dispatch<SetStateAction<TitleSectionTab>>;
  setFileMenu: Dispatch<SetStateAction<FileMenuState>>;
  setShowSubtitlesPicker: Dispatch<SetStateAction<boolean>>;
  setSubtitleTarget: Dispatch<SetStateAction<SubtitleTarget | null>>;
  showToast: (input: ToastContent) => void;
  title: string;
  tmdbEpisodes: TmdbTvEpisode[];
  userPickedTabRef: RefObject<boolean>;
  watchedEpSet: Set<string>;
}

const BOOK_FILE_FILTERS = [
  {
    name: "Books & Audiobooks",
    extensions: [
      "pdf",
      "epub",
      "cbz",
      "cbr",
      "mobi",
      "azw3",
      "docx",
      "txt",
      "m4b",
      "mp3",
      "m4a",
      "opus",
      "flac",
    ],
  },
];

function isAudioBookFile(fileName: string): boolean {
  return /\.(m4b|mp3|m4a|opus|flac)$/i.test(fileName);
}

function isReadableBookFile(fileName: string): boolean {
  return /\.(pdf|epub|txt)$/i.test(fileName);
}

function BookFilesSection({
  files,
  mediaId,
  title,
  onPlayAudio,
  onFilesChanged,
  showToast,
}: {
  files: MediaFile[];
  mediaId: number | null;
  title: string;
  onPlayAudio?: (filePath: string) => void;
  onFilesChanged?: () => void | Promise<void>;
  showToast: (input: ToastContent) => void;
}) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<"file" | "folder" | null>(null);
  const [bookMenu, setBookMenu] = useState<{ x: number; y: number; file: MediaFile } | null>(null);
  const { data: progressRows = [] } = useQuery({
    queryKey: ["reading-progress", mediaId],
    queryFn: () => api.listReadingProgressForMedia(mediaId!),
    enabled: mediaId != null,
    staleTime: 10_000,
  });
  const progressByPath = new Map(progressRows.map((p) => [p.file_path, p]));

  const handleSetPrimary = async (filePath: string) => {
    if (mediaId == null) return;
    try {
      await api.setPrimaryBookFile(mediaId, filePath);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["reading-progress", mediaId] }),
        queryClient.invalidateQueries({ queryKey: ["media-detail", mediaId] }),
        queryClient.invalidateQueries({ queryKey: ["media-list"] }),
      ]);
      await onFilesChanged?.();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUnlinkBookFile = async (file: MediaFile) => {
    try {
      await api.unlinkMediaFile(file.id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["media-detail", mediaId] }),
        queryClient.invalidateQueries({ queryKey: ["media-list"] }),
      ]);
      await onFilesChanged?.();
      showToast("File unlinked.");
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleOpenReader = async (filePath: string) => {
    if (mediaId == null) return;
    try {
      await api.openBookReaderWindow(mediaId, title, filePath);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  async function attach(kind: "file" | "folder") {
    if (mediaId == null || busy) return;
    if (kind === "file") {
      const selected = await openDialog({
        directory: false,
        multiple: false,
        title: "Select Book or Audiobook File",
        filters: BOOK_FILE_FILTERS,
      });
      if (typeof selected !== "string" || !selected.trim()) return;
      setBusy("file");
      try {
        await api.attachBookFile(mediaId, selected);
        await onFilesChanged?.();
        showToast("Book file attached.");
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(null);
      }
      return;
    }
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title: "Select Book or Audiobook Folder",
    });
    if (typeof selected !== "string" || !selected.trim()) return;
    setBusy("folder");
    try {
      const count = await api.attachBookFolder(mediaId, selected);
      await onFilesChanged?.();
      showToast(
        `${count} book file${count === 1 ? "" : "s"} attached.`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-[hsl(var(--muted-foreground))]">
          {files.length > 0
            ? `${files.length} file${files.length === 1 ? "" : "s"} attached to this book.`
            : "No book or audiobook files attached yet."}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={mediaId == null || busy !== null}
            onClick={() => void attach("file")}
          >
            {busy === "file" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Paperclip className="h-3.5 w-3.5" />
            )}
            Attach Book / Audiobook File
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={mediaId == null || busy !== null}
            onClick={() => void attach("folder")}
          >
            {busy === "folder" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FolderOpen className="h-3.5 w-3.5" />
            )}
            Attach Folder
          </Button>
        </div>
      </div>

      {files.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[hsl(var(--border))] p-6 text-center text-xs text-[hsl(var(--muted-foreground))]">
          Attach a PDF, EPUB, CBZ, MOBI, DOCX, TXT, M4B, MP3, M4A, OPUS or FLAC file to keep it with this book.
        </div>
      ) : (
        <div className="space-y-2">
          {files.map((file) => {
            const audio = isAudioBookFile(file.file_name);
            const readable = isReadableBookFile(file.file_name);
            const Icon = audio ? Headphones : BookOpen;
            const duration = formatFileDuration(file.duration_secs);
            const prog = progressByPath.get(file.file_path);
            const pct =
              prog?.total_pages && prog.total_pages > 0
                ? Math.min(100, Math.round((prog.current_page / prog.total_pages) * 100))
                : null;
            const isPrimary = Boolean(prog?.is_primary);
            return (
              <div
                key={file.id}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setBookMenu({ x: e.clientX, y: e.clientY, file });
                }}
                className="flex flex-wrap items-center gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-4 py-3"
              >
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]">
                  <Icon className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2">
                    <Tooltip content={file.file_name} side="top" className="min-w-0 flex-1" multiline>
                      <p className="truncate text-sm font-medium">{file.file_name}</p>
                    </Tooltip>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
                    {file.resolution && <span>{file.resolution}</span>}
                    {file.file_size > 0 && <span>{formatBytes(file.file_size)}</span>}
                    {duration && <span>{duration}</span>}
                    {audio && file.episode != null && <span>Part {file.episode}</span>}
                    {prog && (
                      <span>
                        · p. {prog.current_page}
                        {prog.total_pages ? ` / ${prog.total_pages}` : ""}
                        {pct !== null ? ` (${pct}%)` : ""}
                      </span>
                    )}
                  </div>
                  {pct !== null && (
                    <div className="h-1 w-full max-w-xs overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full rounded-full bg-[hsl(var(--primary))] transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {files.length > 1 && readable && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className={`h-8 gap-1 px-2 text-xs ${
                        isPrimary
                          ? "text-[hsl(var(--primary))]"
                          : "text-[hsl(var(--muted-foreground))]"
                      }`}
                      onClick={() => void handleSetPrimary(file.file_path)}
                    >
                      <Star
                        className="h-3.5 w-3.5"
                        fill={isPrimary ? "currentColor" : "none"}
                      />
                      {isPrimary ? "Primary" : "Set primary"}
                    </Button>
                  )}
                  {readable && (
                    <Button
                      type="button"
                      variant="default"
                      size="sm"
                      className="h-8 gap-1.5 text-xs"
                      onClick={() => void handleOpenReader(file.file_path)}
                    >
                      <BookOpen className="h-3.5 w-3.5" />
                      {prog && prog.current_page > 1 ? "Continue" : "Read"}
                    </Button>
                  )}
                  {readable && (
                    <Tooltip content="Open in default reader" side="top">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label="Open in default reader"
                        onClick={() =>
                          void api
                            .openBookExternally(file.file_path)
                            .catch((err) => showToast(String(err)))
                        }
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </Button>
                    </Tooltip>
                  )}
                  {audio && onPlayAudio && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="h-8 gap-1.5 text-xs"
                      onClick={() => onPlayAudio(file.file_path)}
                    >
                      <Play className="h-3.5 w-3.5" />
                      Play
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {bookMenu && (() => {
        const audio = isAudioBookFile(bookMenu.file.file_name);
        const readable = isReadableBookFile(bookMenu.file.file_name);
        const prog = progressByPath.get(bookMenu.file.file_path);
        const isPrimary = Boolean(prog?.is_primary);
        return (
          <FileContextMenu
            x={bookMenu.x}
            y={bookMenu.y}
            fileName={bookMenu.file.file_name}
            isBook={readable}
            primaryActionLabel={
              audio ? "Play Audiobook" : readable ? "Read in built-in reader" : "Open file"
            }
            onClose={() => setBookMenu(null)}
            onPlay={() => {
              if (audio && onPlayAudio) {
                onPlayAudio(bookMenu.file.file_path);
              } else if (readable) {
                void handleOpenReader(bookMenu.file.file_path);
              } else {
                void api
                  .openBookExternally(bookMenu.file.file_path)
                  .catch((err) => showToast(String(err)));
              }
            }}
            onOpenExternal={
              readable
                ? () =>
                    void api
                      .openBookExternally(bookMenu.file.file_path)
                      .catch((err) => showToast(String(err)))
                : undefined
            }
            onSetPrimary={
              files.length > 1 && readable
                ? () => void handleSetPrimary(bookMenu.file.file_path)
                : undefined
            }
            isPrimary={isPrimary}
            onShowInExplorer={() =>
              void api
                .openInExplorer(bookMenu.file.file_path)
                .catch((err) => showToast(String(err)))
            }
            onUnlink={() => void handleUnlinkBookFile(bookMenu.file)}
          />
        );
      })()}
    </div>
  );
}

export function EpisodesTab({
  backdropUrl,
  bookmarkLabel,
  bookmarkMap,
  bookmarkProgressPct,
  completedTorrents = [],
  currentSeason,
  effectiveMediaId,
  extraLocalFiles,
  handleJumpToEpisodeDownload,
  handleMarkSeasonWatched,
  handlePlay,
  handleToggleEpisode,
  handleToggleShowEpisode,
  item,
  loadingEpisodes,
  localPlaybackMeta,
  mediaType,
  mergedEpisodes,
  nextEpisode,
  onFilesChanged,
  runtime,
  seasonFiles,
  seasonProgressMap,
  seasons,
  setActiveSeason,
  setActiveSectionTab,
  setFileMenu,
  setShowSubtitlesPicker,
  setSubtitleTarget,
  showToast,
  title,
  tmdbEpisodes,
  userPickedTabRef,
  watchedEpSet,
}: EpisodesTabProps) {
  if (mediaType === "book") {
    return (
      <BookFilesSection
        files={extraLocalFiles}
        mediaId={effectiveMediaId ?? item?.id ?? null}
        title={item?.edition_title || item?.title || title}
        onPlayAudio={(path) => void handlePlay(path)}
        onFilesChanged={onFilesChanged}
        showToast={showToast}
      />
    );
  }
  return (
        <div className="space-y-4">
          {mediaType === "tv" && nextEpisode && (() => {
            const ep = nextEpisode;
            const tmdbEp =
              currentSeason === ep.season_number
                ? tmdbEpisodes.find((e) => e.episode_number === ep.episode_number)
                : undefined;
            const epName = ep.episode_title ?? tmdbEp?.name ?? null;
            const runtimeMins = ep.runtime ?? tmdbEp?.runtime ?? null;
            const still = ep.season_number === currentSeason ? tmdbEp?.still_url ?? backdropUrl : backdropUrl;
            const onDisk = Boolean(ep.file_path);
            const playOrFind = () => {
              if (ep.file_path) {
                void handlePlay(ep.file_path, {
                  title: item?.title ?? title ?? null,
                  mediaItemId: ep.media_item_id,
                  season: ep.season_number,
                  episode: ep.episode_number,
                  fileId: ep.file_id,
                  episodeTitle: epName,
                  runtime: runtimeMins,
                });
              } else {
                handleJumpToEpisodeDownload(ep.season_number, ep.episode_number);
              }
            };
            const markWatched = () => {
              void handleToggleShowEpisode(
                ep.season_number,
                ep.episode_number,
                epName,
                runtimeMins,
              ).catch((err) => {
                showToast(err instanceof Error ? err.message : String(err));
              });
            };
            return (
              <PlayableCard
                variant="detail"
                mediaType="tv"
                title={item?.title ?? title ?? ""}
                seasonNumber={ep.season_number}
                episodeNumber={ep.episode_number}
                episodeTitle={epName}
                stillUrl={still}
                onDisk={onDisk}
                runtimeLabel={runtimeMins ? formatDuration(runtimeMins) : null}
                highlightLabel="Next Episode"
                onPlay={playOrFind}
                onMarkWatched={markWatched}
              />
            );
          })()}

          {/* The tab already names this section (Local Files / Episodes), so the
              toolbar carries only the season progress, picker and watched
              controls. Movies have none of these, so no row is rendered. */}
          {mediaType === "tv" && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              {(() => {
                const prog = seasonProgressMap.get(currentSeason);
                if (!prog || prog.total === 0) return null;
                const complete = prog.downloaded >= prog.total;
                const partial = prog.downloaded > 0 && !complete;
                return (
                  <Badge
                    variant={complete ? "success" : "secondary"}
                    className={cn(
                      partial && "border-amber-500/30 bg-amber-500/15 text-amber-300",
                    )}
                  >
                    {complete ? (
                      <CheckCircle2 className="h-3 w-3" />
                    ) : partial ? (
                      <CircleDashed className="h-3 w-3" />
                    ) : null}
                    {prog.downloaded}/{prog.total} Downloaded
                  </Badge>
                );
              })()}

              {seasons.length > 0 && (
                <SegmentedTabs
                  ariaLabel="Seasons"
                  className="flex-wrap min-h-9 h-auto py-1"
                  value={String(currentSeason)}
                  onChange={(val) => setActiveSeason(Number(val))}
                  items={seasons.map((s) => {
                    const prog = seasonProgressMap.get(s);
                    const complete = prog && prog.total > 0 && prog.downloaded >= prog.total;
                    const partial = prog && prog.downloaded > 0 && !complete;
                    return {
                      id: String(s),
                      label: `S${String(s).padStart(2, "0")}`,
                      Icon: complete
                        ? CheckCircle2
                        : partial
                          ? CircleDashed
                          : undefined,
                      count: prog && prog.downloaded > 0 ? prog.downloaded : undefined,
                    };
                  })}
                />
              )}
              {tmdbEpisodes.length > 0 && (() => {
                const seasonWatchedCount = tmdbEpisodes.filter((ep) =>
                  watchedEpSet.has(`${currentSeason}:${ep.episode_number}`),
                ).length;
                const allSeasonWatched = seasonWatchedCount >= tmdbEpisodes.length;
                return (
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                      {seasonWatchedCount}/{tmdbEpisodes.length} watched
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 gap-1.5 text-xs"
                      onClick={() => handleMarkSeasonWatched(!allSeasonWatched)}
                    >
                      <Eye className="h-3.5 w-3.5" />
                      {allSeasonWatched ? "Unmark Season" : "Mark Season Watched"}
                    </Button>
                  </div>
                );
              })()}
            </div>
          )}

          {mediaType === "tv" && loadingEpisodes && tmdbEpisodes.length === 0 && extraLocalFiles.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-[hsl(var(--muted-foreground))]">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading Season {currentSeason} episodes...
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {mediaType === "tv" &&
                mergedEpisodes.map(({ ep, file }) => {
                  const epCode = `S${String(ep.season_number).padStart(2, "0")}E${String(
                    ep.episode_number,
                  ).padStart(2, "0")}`;

                  const epWatched = watchedEpSet.has(
                    `${ep.season_number}:${ep.episode_number}`,
                  );
                  const epBookmark =
                    bookmarkMap.get(
                      `${ep.season_number}:${ep.episode_number}`,
                    ) ?? null;

                  if (file) {
                    const cardTitle = file.episode_title || ep.name || file.file_name;
                    const showSubtitle = cardTitle !== file.file_name;
                    const durationText =
                      formatFileDuration(file.duration_secs) ||
                      (ep.runtime ? formatDuration(ep.runtime) : "") ||
                      (runtime ? formatDuration(runtime) : "");

                    return (
                      <div
                        key={`ep-${ep.episode_number}-file-${file.id}`}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setFileMenu({
                            x: e.clientX,
                            y: e.clientY,
                            file,
                          });
                        }}
                        className={cn(
                          "group flex flex-col overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] transition-[border-color,opacity] duration-150 hover:border-white/20",
                          epWatched && "opacity-55 hover:opacity-95",
                        )}
                      >
                        <div className="relative">
                          <FileThumbnail
                            fileId={file.id}
                            filePath={file.file_path}
                            fallbackUrl={ep.still_url ?? backdropUrl}
                            onPlay={() =>
                              handlePlay(file.file_path, localPlaybackMeta(file, ep))
                            }
                            playLabel={
                              epBookmark
                                ? bookmarkLabel(epBookmark)
                                : epWatched
                                  ? "Play again"
                                  : "Play"
                            }
                          />
                          <Tooltip
                            content={epWatched ? "Mark Unwatched" : "Mark Watched"}
                            side="top"
                            className="absolute left-2 top-2 z-10"
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleToggleShowEpisode(
                                  ep.season_number,
                                  ep.episode_number,
                                  ep.name,
                                  ep.runtime,
                                );
                              }}
                              className={cn(
                                "flex h-6 w-6 items-center justify-center rounded transition-colors cursor-pointer",
                                epWatched
                                  ? "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                                  : "bg-black/80 text-zinc-200 hover:bg-black/95 hover:text-white",
                              )}
                            >
                              <Eye className="h-3.5 w-3.5" />
                            </button>
                          </Tooltip>
                          <CardBadge className="pointer-events-none absolute right-2 top-2 z-10">
                            {epCode}
                          </CardBadge>
                          {(file.resolution || file.has_subtitles) && (
                            <div className="pointer-events-none absolute bottom-2 left-2 z-10 flex items-center gap-1">
                              {file.resolution && (
                                <CardBadge>{file.resolution}</CardBadge>
                              )}
                              {file.has_subtitles && (
                                <CardBadge tone="success">SRT</CardBadge>
                              )}
                            </div>
                          )}
                          {durationText && (
                            <CardBadge className="pointer-events-none absolute bottom-2 right-2 z-10">
                              {durationText}
                            </CardBadge>
                          )}
                        </div>
                        <CardProgressBar
                          percent={
                            epBookmark
                              ? bookmarkProgressPct(epBookmark)
                              : epWatched
                                ? 100
                                : 0
                          }
                        />

                        <div className="flex min-w-0 flex-1 items-center justify-between gap-2 p-3">
                          <div className="min-w-0 flex-1">
                            <Tooltip content={cardTitle} side="top" className="block w-full" multiline>
                              <p className="truncate text-sm font-medium">{cardTitle}</p>
                            </Tooltip>
                            {showSubtitle && (
                              <Tooltip
                                content={file.file_name}
                                side="top"
                                className="block w-full"
                                multiline
                              >
                                <span className="block truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                                  {file.file_name}
                                </span>
                              </Tooltip>
                            )}
                          </div>
                          {item && (
                            <Tooltip content="Find Subtitles" side="top">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSubtitleTarget({
                                    filePath: file.file_path,
                                    label: epCode,
                                    season: ep.season_number,
                                    episode: ep.episode_number,
                                  });
                                  setShowSubtitlesPicker(true);
                                  userPickedTabRef.current = true;
                                  setActiveSectionTab("subtitles");
                                  saveRememberedTitleTab(effectiveMediaId, "subtitles");
                                }}
                                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--muted-foreground))] transition hover:text-[hsl(var(--foreground))] cursor-pointer"
                              >
                                <Subtitles className="h-3.5 w-3.5" />
                              </button>
                            </Tooltip>
                          )}
                        </div>
                      </div>
                    );
                  }

                  // Episode not downloaded yet — show Download button
                  const epDuration = ep.runtime
                    ? formatDuration(ep.runtime)
                    : runtime
                      ? formatDuration(runtime)
                      : "";
                  return (
                    <div
                      key={`ep-${ep.season_number}-${ep.episode_number}`}
                      onClick={() =>
                        handleJumpToEpisodeDownload(ep.season_number, ep.episode_number)
                      }
                      className={cn(
                        "group flex cursor-pointer flex-col overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 transition hover:border-white/20",
                        epWatched && "opacity-55 hover:opacity-95",
                      )}
                    >
                      <div className="relative aspect-video w-full overflow-hidden bg-zinc-900">
                        {ep.still_url || backdropUrl ? (
                          <img
                            src={ep.still_url ?? backdropUrl!}
                            alt={ep.name}
                            loading="lazy"
                            className="h-full w-full object-cover opacity-75 transition duration-200 group-hover:opacity-100"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-zinc-600">
                            <Tv className="h-7 w-7 opacity-40" />
                          </div>
                        )}
                        <div className="absolute inset-0 flex items-center justify-center bg-black/35 opacity-0 transition-opacity group-hover:opacity-100">
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 shadow">
                            <Download className="h-3.5 w-3.5" />
                            Download {epCode}
                          </span>
                        </div>
                        <Tooltip
                          content={epWatched ? "Mark Unwatched" : "Mark Watched"}
                          side="top"
                          className="absolute left-2 top-2 z-10"
                        >
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleShowEpisode(
                                ep.season_number,
                                ep.episode_number,
                                ep.name,
                                ep.runtime,
                              );
                            }}
                            className={cn(
                              "flex h-6 w-6 items-center justify-center rounded transition-colors cursor-pointer",
                              epWatched
                                ? "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                                : "bg-black/80 text-zinc-200 hover:bg-black/95 hover:text-white",
                            )}
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </button>
                        </Tooltip>
                        <CardBadge className="pointer-events-none absolute right-2 top-2 z-10">
                          {epCode}
                        </CardBadge>
                        {epDuration && (
                          <CardBadge className="pointer-events-none absolute bottom-2 right-2 z-10">
                            {epDuration}
                          </CardBadge>
                        )}
                      </div>
                      <CardProgressBar percent={epWatched ? 100 : 0} />

                      <div className="flex min-w-0 flex-1 items-center justify-between gap-2 p-3">
                        <div className="min-w-0 flex-1">
                          <Tooltip content={ep.name} side="top" className="block w-full" multiline>
                            <p className="truncate text-sm font-medium">{ep.name}</p>
                          </Tooltip>
                          {ep.air_date && (
                            <span className="text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
                              {ep.air_date}
                            </span>
                          )}
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 shrink-0 px-2 text-[11px]"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleJumpToEpisodeDownload(ep.season_number, ep.episode_number);
                          }}
                        >
                          <Download className="h-3 w-3" />
                          Download
                        </Button>
                      </div>
                    </div>
                  );
                })}

              {/* Completed torrents not yet indexed into media_files */}
              {(mediaType === "movie" ? seasonFiles.length === 0 : extraLocalFiles.length === 0 && mergedEpisodes.every((m) => !m.file)) &&
                completedTorrents.map((t) => {
                  const targetPath = t.content_path || t.save_path || "";
                  return (
                    <div
                      key={`completed-torrent-${t.hash}`}
                      className="group flex flex-col overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] transition-[border-color] duration-150 hover:border-white/20"
                    >
                      <div className="relative">
                        <FileThumbnail
                          fileId={0}
                          filePath={targetPath}
                          fallbackUrl={backdropUrl}
                          onPlay={() => {
                            if (targetPath) {
                              void handlePlay(targetPath, {
                                mediaItemId: item?.id ?? null,
                                mediaType,
                                title,
                              });
                            }
                          }}
                          playLabel="Play"
                        />
                        <span className="pointer-events-none absolute left-2 top-2 z-10 inline-flex items-center gap-1 rounded border border-[var(--color-storage-on-disk)]/35 bg-zinc-900/90 px-1.5 py-0.5 text-[10px] font-medium text-[var(--color-storage-on-disk)]">
                          <CheckCircle2 className="h-2.5 w-2.5" />
                          On disk
                        </span>
                      </div>
                      <div className="flex items-start justify-between gap-2 p-3">
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <p className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                            {mediaType === "movie" ? title : t.name}
                          </p>
                          <p className="truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                            {t.name}
                          </p>
                        </div>
                        {targetPath && (
                          <Tooltip content="Open Folder" side="top">
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7 shrink-0"
                              aria-label="Open Folder"
                              onClick={() => void api.openInExplorer(targetPath)}
                            >
                              <FolderOpen className="h-3.5 w-3.5" />
                            </Button>
                          </Tooltip>
                        )}
                      </div>
                    </div>
                  );
                })}

              {(mediaType === "tv" ? extraLocalFiles : seasonFiles).map((file) => {
                const cardTitle =
                  mediaType === "movie"
                    ? title
                    : file.episode_title || file.file_name;
                const showSubtitle = cardTitle !== file.file_name;
                const durationText =
                  formatFileDuration(file.duration_secs) ||
                  (mediaType === "tv" && runtime ? formatDuration(runtime) : "");
                // Paused bookmark for this card (movie "0:0"; TV by S/E).
                const fileBookmark = !item
                  ? null
                  : mediaType === "movie"
                    ? (bookmarkMap.get("0:0") ?? null)
                    : file.episode != null
                      ? (bookmarkMap.get(
                          `${file.season ?? currentSeason}:${file.episode}`,
                        ) ?? null)
                      : null;
                return (
                  <div
                    key={file.id}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setFileMenu({
                        x: e.clientX,
                        y: e.clientY,
                        file,
                      });
                    }}
                    className={cn(
                      "group flex flex-col overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] transition-[border-color,opacity] duration-150 hover:border-white/20",
                      file.watched && "opacity-55 hover:opacity-95",
                    )}
                  >
                    <div className="relative">
                      <FileThumbnail
                        fileId={file.id}
                        filePath={file.file_path}
                        fallbackUrl={backdropUrl}
                        onPlay={() =>
                          handlePlay(file.file_path, localPlaybackMeta(file))
                        }
                        playLabel={
                          fileBookmark
                            ? bookmarkLabel(fileBookmark)
                            : file.watched
                              ? "Play again"
                              : "Play"
                        }
                      />
                      <Tooltip
                        content={file.watched ? "Mark Unwatched" : "Mark Watched"}
                        side="top"
                        className="absolute left-2 top-2 z-10"
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleEpisode(file.id, file.watched);
                          }}
                          className={cn(
                            "flex h-6 w-6 items-center justify-center rounded transition-colors cursor-pointer",
                            file.watched
                              ? "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                              : "bg-black/80 text-zinc-200 hover:bg-black/95 hover:text-white",
                          )}
                        >
                          <Eye className="h-3.5 w-3.5" />
                        </button>
                      </Tooltip>
                      {file.season !== null && file.episode !== null && (
                        <CardBadge className="pointer-events-none absolute right-2 top-2 z-10">
                          S{String(file.season).padStart(2, "0")}E
                          {String(file.episode).padStart(2, "0")}
                        </CardBadge>
                      )}
                      {(file.resolution || file.has_subtitles) && (
                        <div className="pointer-events-none absolute bottom-2 left-2 z-10 flex items-center gap-1">
                          {file.resolution && (
                            <CardBadge>{file.resolution}</CardBadge>
                          )}
                          {file.has_subtitles && (
                            <CardBadge tone="success">SRT</CardBadge>
                          )}
                        </div>
                      )}
                      {durationText && (
                        <CardBadge className="pointer-events-none absolute bottom-2 right-2 z-10">
                          {durationText}
                        </CardBadge>
                      )}
                    </div>
                    <CardProgressBar
                      percent={
                        fileBookmark
                          ? bookmarkProgressPct(fileBookmark)
                          : file.watched
                            ? 100
                            : 0
                      }
                    />

                    <div className="flex min-w-0 flex-1 flex-col justify-center gap-1 p-3">
                      <Tooltip content={cardTitle} side="top" className="block w-full" multiline>
                        <p className="truncate text-sm font-medium">{cardTitle}</p>
                      </Tooltip>
                      {showSubtitle && (
                        <Tooltip
                          content={file.file_name}
                          side="top"
                          className="block w-full"
                          multiline
                        >
                          <span className="block truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                            {file.file_name}
                          </span>
                        </Tooltip>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
  );
}
