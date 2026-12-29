import type { Dispatch, SetStateAction } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { MediaContextMenu } from "@/components/MediaContextMenu";
import type { EntryComposerTarget } from "@/components/EntryComposerDialog";
import { showAppToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { toggleDiscoverItemWishlist } from "@/lib/wishlistActions";
import type { QuickPlayContext } from "@/lib/playback";
import type {
  AppSettings,
  DiscoverDetailTarget,
  ListMediaInput,
  MediaItem,
} from "@/types";
import type { NavTab } from "./appHelpers";
import type { NoticeInput } from "./noticeChannel";
import { POSTER_NOTICE_MS } from "./noticeChannel";
import {
  createDiscoverTitleActions,
  discoverDetailTargetFromItem,
  mediaMenuModelFromRequest,
  titleActionTargetFromModel,
  type ContextMenuRequest,
} from "./discoverTitleActions";
import {
  optimisticPatchTitleTracking,
  optimisticPatchWishlist,
} from "./optimisticCardUpdates";

interface AppContextMenuProps {
  contextMenu: ContextMenuRequest | null;
  allItems: MediaItem[];
  handleQuickPlay: (filePath: string, context?: QuickPlayContext) => void;
  setFixMatchItem: Dispatch<SetStateAction<MediaItem | null>>;
  setChangePosterItem: Dispatch<SetStateAction<MediaItem | null>>;
  /** Opens the title page and enters inline "Edit Details" mode. */
  onEditDetails: (item: MediaItem) => void;
  handleRematchItems: (ids: number[]) => Promise<void>;
  refreshAllLists: () => Promise<void>;
  setLogTarget: Dispatch<SetStateAction<EntryComposerTarget | null>>;
  setAddToListTarget: Dispatch<
    SetStateAction<{ items: ListMediaInput[]; titleLabel?: string } | null>
  >;
  tab: NavTab;
  selectedListId: number | null;
  queryClient: QueryClient;
  selectedIds: Set<number>;
  openDiscoverDetail: (target: DiscoverDetailTarget) => void;
  openDirectorPage: (
    dir: string,
    options?: { role?: "books" | "directed" | "acted"; authorId?: string },
  ) => void;
  settings: AppSettings | undefined;
  showNotice: (input: NoticeInput) => void;
  toggleSelectId: (id: number, shiftKey?: boolean) => void;
  openRemoveFromLibraryConfirm: (
    targets: { id: number; title: string }[],
  ) => void;
  onDeleteCustomTitle: (targets: { id: number; title: string }[]) => void;
  wishlistKeySet: Set<string>;
  setContextMenu: Dispatch<SetStateAction<ContextMenuRequest | null>>;
}

export function AppContextMenu({
  contextMenu,
  allItems,
  handleQuickPlay,
  setFixMatchItem,
  setChangePosterItem,
  onEditDetails,
  handleRematchItems,
  refreshAllLists,
  setLogTarget,
  setAddToListTarget,
  tab,
  selectedListId,
  queryClient,
  selectedIds,
  openDiscoverDetail,
  openDirectorPage,
  settings,
  showNotice,
  toggleSelectId,
  openRemoveFromLibraryConfirm,
  onDeleteCustomTitle,
  wishlistKeySet,
  setContextMenu,
}: AppContextMenuProps) {
  const model = contextMenu
    ? mediaMenuModelFromRequest(contextMenu, allItems)
    : null;
  const actions = createDiscoverTitleActions({
    api,
    refresh: refreshAllLists,
    showAppToast,
  });

  const tmdbWishlistKey =
    model?.identity.tmdbId != null && model.identity.tmdbId > 0
      ? `${model.identity.mediaType}:${model.identity.tmdbId}`
      : null;
  const isInWishlist =
    (tmdbWishlistKey != null && wishlistKeySet.has(tmdbWishlistKey)) ||
    Boolean(contextMenu?.discoverItem?.in_wishlist);
  const canToggleWishlist =
    Boolean(model) &&
    ((model!.identity.tmdbId != null && model!.identity.tmdbId > 0) ||
      Boolean(contextMenu?.discoverItem));

  return (
    <>
      {contextMenu && model && (
        <MediaContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          target={model}
          selected={model.libraryId != null && selectedIds.has(model.libraryId)}
          onClose={() => setContextMenu(null)}
          onPlay={handleQuickPlay}
          onFixMatch={(it) => setFixMatchItem(it)}
          onEditDetails={(it) => onEditDetails(it)}
          onChangePoster={(it) => setChangePosterItem(it)}
          onRematchAuto={(it) => handleRematchItems([it.id])}
          onSetStatus={async (target, status) => {
            if (target.libraryId != null) {
              await api.setWatchStatus(target.libraryId, status);
              await refreshAllLists();
            }
          }}
          onSetTrackStatus={(target, status) => {
            const actionTarget = titleActionTargetFromModel(target);
            optimisticPatchTitleTracking(queryClient, actionTarget, {
              track_status: status,
            });
            return actions.setTrackStatus(actionTarget, status);
          }}
          onToggleWantToWatch={(target) => {
            const actionTarget = titleActionTargetFromModel(target);
            const nextWant = !target.wantToWatch;
            optimisticPatchTitleTracking(queryClient, actionTarget, {
              want_to_watch: nextWant,
              planned_priority: nextWant ? target.plannedPriority ?? "normal" : null,
              ...(nextWant && (target.trackStatus ?? "none") === "none"
                ? { track_status: "planned" }
                : {}),
            });
            return actions.toggleWantToWatch(actionTarget);
          }}
          onSetPlannedPriority={(target, prio) => {
            const actionTarget = titleActionTargetFromModel(target);
            optimisticPatchTitleTracking(queryClient, actionTarget, {
              want_to_watch: prio !== null,
              planned_priority: prio,
              ...(prio !== null && (target.trackStatus ?? "none") === "none"
                ? { track_status: "planned" }
                : {}),
            });
            return actions.setPlannedPriority(actionTarget, prio);
          }}
          onSetTier={(target, tier) => {
            const actionTarget = titleActionTargetFromModel(target);
            optimisticPatchTitleTracking(queryClient, actionTarget, {
              tier,
              ...(tier !== null ? { track_status: "completed", want_to_watch: false, planned_priority: null } : {}),
            });
            return actions.setTier(actionTarget, tier);
          }}
          onToggleFavorite={(target) =>
            actions.toggleFavorite(titleActionTargetFromModel(target))
          }
          onClearTracking={(target) => {
            const actionTarget = titleActionTargetFromModel(target);
            optimisticPatchTitleTracking(queryClient, actionTarget, {
              track_status: "none",
              want_to_watch: false,
              planned_priority: null,
              tier: null,
            });
            return actions.clearTracking(actionTarget);
          }}
          onLogEntry={async (target) =>
            setLogTarget(
              await actions.logEntry(titleActionTargetFromModel(target)),
            )
          }
          onAddToList={(target) =>
            setAddToListTarget(
              actions.addToListTarget(titleActionTargetFromModel(target)),
            )
          }
          onRemoveFromList={
            tab === "lists" && selectedListId !== null
              ? async (target) => {
                  if (target.libraryId == null) return;
                  await api.removeItemsFromList(selectedListId, [target.libraryId]);
                  await Promise.all([
                    queryClient.invalidateQueries({
                      queryKey: ["custom-list-detail", selectedListId],
                    }),
                    queryClient.invalidateQueries({ queryKey: ["custom-lists"] }),
                    queryClient.invalidateQueries({ queryKey: ["lists-for-media"] }),
                  ]);
                }
              : undefined
          }
          onOpenDetail={
            contextMenu.discoverItem
              ? () => {
                  const d = contextMenu.discoverItem!;
                  openDiscoverDetail(discoverDetailTargetFromItem(d));
                }
              : undefined
          }
          onOpenDirector={(dir) =>
            openDirectorPage(
              dir,
              (contextMenu.discoverItem?.media_type ??
                contextMenu.item?.media_type) === "book"
                ? { role: "books" }
                : undefined,
            )
          }
          inWishlist={isInWishlist}
          onToggleWishlist={
            canToggleWishlist && model
              ? async () => {
                  const d = contextMenu?.discoverItem;
                  const nextInWishlist = !isInWishlist;
                  optimisticPatchWishlist(
                    queryClient,
                    {
                      libraryId: d?.in_library_id ?? model.libraryId,
                      tmdbId: d?.tmdb_id ?? model.identity.tmdbId ?? 0,
                      mediaType: model.identity.mediaType,
                      title: model.identity.title,
                      year: model.identity.year,
                      overview: model.identity.overview,
                      posterLocalPath: model.posterLocalPath,
                    },
                    nextInWishlist,
                  );
                  await toggleDiscoverItemWishlist({
                    tmdb_id: d?.tmdb_id ?? model.identity.tmdbId ?? 0,
                    in_library_id: d?.in_library_id ?? model.libraryId,
                    media_type: model.identity.mediaType,
                    title: model.identity.title,
                    year: model.identity.year,
                    overview: model.identity.overview,
                    in_wishlist: isInWishlist,
                  });
                  await Promise.all([
                    queryClient.invalidateQueries({ queryKey: ["want-to-download"] }),
                    queryClient.invalidateQueries({ queryKey: ["discover-media"] }),
                    queryClient.invalidateQueries({ queryKey: ["person"] }),
                    queryClient.invalidateQueries({ queryKey: ["media-list"] }),
                    queryClient.invalidateQueries({ queryKey: ["custom-list-detail"] }),
                  ]);
                }
              : undefined
          }
          showMoodFilter={Boolean(settings?.show_mood_filter)}
          onSetMood={async (target, nextMood) => {
            if (target.libraryId != null) {
              await api.setMood(target.libraryId, nextMood);
              await refreshAllLists();
            }
          }}
          onOpenExplorer={(path) => api.openInExplorer(path)}
          onApplyFolderPoster={async (it) => {
            const count = await api.applyFolderPosters([it.id]);
            showNotice({
              stage: "done",
              message:
                count > 0
                  ? `Folder icon updated for ${it.title}`
                  : `Skipped ${it.title} (no dedicated folder)`,
              current: 1,
              total: 1,
              dismissMs: POSTER_NOTICE_MS,
            });
          }}
          onResetFolderPoster={async (it) => {
            await api.resetFolderPosters([it.id]);
            showNotice({
              stage: "done",
              message: `Reset folder icon for ${it.title}`,
              current: 1,
              total: 1,
              dismissMs: POSTER_NOTICE_MS,
            });
          }}
          onToggleSelect={toggleSelectId}
          onRemoveFromLibrary={(it) =>
            openRemoveFromLibraryConfirm([{ id: it.id, title: it.title }])
          }
          onDeleteCustomTitle={(it) =>
            onDeleteCustomTitle([{ id: it.id, title: it.title }])
          }
        />
      )}
    </>
  );
}
