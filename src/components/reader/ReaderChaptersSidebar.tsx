import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { BookMarked, Bookmark, BookmarkPlus, Loader2, Pencil, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  MAX_BOOKMARK_TITLE_LENGTH,
  activeChapterIndex,
  mergeChapterRows,
  parseBookmarkPage,
  sanitizeBookmarkTitle,
  suggestBookmarkTitle,
  type CustomBookmark,
  type OutlineEntry,
} from "@/lib/reader/bookChapters";

interface ReaderChaptersSidebarProps {
  outline: OutlineEntry[];
  outlineLoading: boolean;
  fallbackProgress: { page: number; total: number } | null;
  bookmarks: CustomBookmark[];
  currentPage: number;
  totalPages: number | null;
  theme: "dark" | "light";
  onSelectPage: (page: number) => void;
  onAddBookmark: (input: { page: number; title: string }) => Promise<void>;
  onRenameBookmark: (id: number, title: string) => Promise<void>;
  onDeleteBookmark: (id: number) => Promise<void>;
  onDialogOpenChange?: (open: boolean) => void;
  onClose: () => void;
}

const iconButton =
  "inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--foreground)/0.08)] hover:text-[hsl(var(--foreground))] disabled:cursor-not-allowed disabled:opacity-35";

function errorMessage(err: unknown, fallback: string): string {
  if (typeof err === "string" && err.trim()) return err;
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}

/** Left-docked chapters sidebar: embedded PDF outline plus custom page bookmarks. */
export function ReaderChaptersSidebar({
  outline,
  outlineLoading,
  fallbackProgress,
  bookmarks,
  currentPage,
  totalPages,
  theme,
  onSelectPage,
  onAddBookmark,
  onRenameBookmark,
  onDeleteBookmark,
  onDialogOpenChange,
  onClose,
}: ReaderChaptersSidebarProps) {
  const listRef = useRef<HTMLDivElement | null>(null);

  const rows = useMemo(
    () => mergeChapterRows(outline, bookmarks),
    [outline, bookmarks],
  );
  const activeIndex = useMemo(
    () => activeChapterIndex(rows, currentPage),
    [rows, currentPage],
  );

  const [addOpen, setAddOpen] = useState(false);
  const [addPage, setAddPage] = useState(String(currentPage));
  const [addTitle, setAddTitle] = useState("");
  const [addTitleTouched, setAddTitleTouched] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [addSaving, setAddSaving] = useState(false);

  const [editTarget, setEditTarget] = useState<CustomBookmark | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [editSaving, setEditSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<CustomBookmark | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteSaving, setDeleteSaving] = useState(false);

  const modalOpen = addOpen || editTarget !== null || deleteTarget !== null;
  useEffect(() => {
    onDialogOpenChange?.(modalOpen);
  }, [modalOpen, onDialogOpenChange]);
  // If the sidebar unmounts while a dialog is open, release the modal guard.
  useEffect(() => () => onDialogOpenChange?.(false), [onDialogOpenChange]);

  useEffect(() => {
    if (activeIndex < 0) return;
    const el = listRef.current?.querySelector<HTMLElement>(
      '[data-chapter-active="true"]',
    );
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const suggestedTitleForPage = (page: number): string => {
    const match = outline.find((entry) => entry.page === page);
    return suggestBookmarkTitle(page, match?.title ?? null);
  };

  const openAdd = () => {
    setAddPage(String(Math.max(1, currentPage)));
    setAddTitle(suggestedTitleForPage(Math.max(1, currentPage)));
    setAddTitleTouched(false);
    setAddError(null);
    setAddSaving(false);
    setAddOpen(true);
  };

  const closeAdd = () => {
    if (addSaving) return;
    setAddOpen(false);
    setAddError(null);
  };

  const handleAddPageChange = (value: string) => {
    setAddPage(value);
    setAddError(null);
    if (!addTitleTouched) {
      const parsed = parseBookmarkPage(value, totalPages);
      if (parsed !== null) setAddTitle(suggestedTitleForPage(parsed));
    }
  };

  const handleAddSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const parsed = parseBookmarkPage(addPage, totalPages);
    if (parsed === null) {
      setAddError(
        totalPages && totalPages > 0
          ? `Enter a page between 1 and ${totalPages}.`
          : "Enter a page number of 1 or more.",
      );
      return;
    }
    const title = sanitizeBookmarkTitle(addTitle, parsed);
    setAddSaving(true);
    setAddError(null);
    try {
      await onAddBookmark({ page: parsed, title });
      setAddOpen(false);
    } catch (err) {
      setAddError(errorMessage(err, "Could not save bookmark."));
    } finally {
      setAddSaving(false);
    }
  };

  const openEdit = (bookmark: CustomBookmark) => {
    setEditTarget(bookmark);
    setEditTitle(bookmark.title);
    setEditError(null);
    setEditSaving(false);
  };

  const closeEdit = () => {
    if (editSaving) return;
    setEditTarget(null);
    setEditError(null);
  };

  const handleEditSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    const title = sanitizeBookmarkTitle(editTitle, editTarget.page);
    setEditSaving(true);
    setEditError(null);
    try {
      await onRenameBookmark(editTarget.id, title);
      setEditTarget(null);
    } catch (err) {
      setEditError(errorMessage(err, "Could not rename bookmark."));
    } finally {
      setEditSaving(false);
    }
  };

  const closeDelete = () => {
    if (deleteSaving) return;
    setDeleteTarget(null);
    setDeleteError(null);
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    setDeleteSaving(true);
    setDeleteError(null);
    try {
      await onDeleteBookmark(deleteTarget.id);
      setDeleteTarget(null);
    } catch (err) {
      setDeleteError(errorMessage(err, "Could not delete bookmark."));
    } finally {
      setDeleteSaving(false);
    }
  };

  const outlineCount = outline.length;
  const status = outlineLoading
    ? "Reading chapters."
    : fallbackProgress
      ? `Scanning ${fallbackProgress.page}/${fallbackProgress.total}.`
      : rows.length === 0
        ? "No chapters yet"
        : `${outlineCount} chapter${outlineCount === 1 ? "" : "s"} · ${bookmarks.length} bookmark${bookmarks.length === 1 ? "" : "s"}`;

  return (
    <>
      <aside
        aria-label="Chapters"
        className="flex w-72 shrink-0 flex-col border-r border-[hsl(var(--border))] bg-[hsl(var(--background))] text-[hsl(var(--foreground))]"
      >
        <div className="flex items-center gap-2 border-b border-[hsl(var(--border))] px-3 py-2.5">
          <BookMarked
            className="h-4 w-4 shrink-0 text-[hsl(var(--muted-foreground))]"
            strokeWidth={1.75}
          />
          <span className="min-w-0 flex-1 truncate text-sm font-medium">Chapters</span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close chapters"
            className={iconButton}
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 border-b border-[hsl(var(--border))] px-3 py-1.5">
          <span className="flex min-w-0 items-center gap-1.5 truncate font-mono text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
            {(outlineLoading || fallbackProgress) && (
              <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
            )}
            <span className="truncate">{status}</span>
          </span>
          <span className="shrink-0 font-mono text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
            p. {currentPage}
          </span>
        </div>

        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto py-1.5">
          {rows.length === 0 ? (
            <p className="px-3 py-4 text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
              {outlineLoading || fallbackProgress
                ? "Looking for chapters."
                : "No chapters found. Add a bookmark for this page."}
            </p>
          ) : (
            <div className="flex flex-col">
              {rows.map((row, index) => {
                const active = index === activeIndex;
                const rowState = active
                  ? "bg-[hsl(var(--foreground)/0.08)] text-[hsl(var(--foreground))]"
                  : "text-[hsl(var(--foreground)/0.72)] hover:bg-[hsl(var(--foreground)/0.06)] hover:text-[hsl(var(--foreground))]";
                if (row.kind === "outline") {
                  return (
                    <button
                      key={row.key}
                      type="button"
                      onClick={() => onSelectPage(row.page)}
                      aria-current={active ? "location" : undefined}
                      data-chapter-active={active ? "true" : undefined}
                      style={{ paddingLeft: 12 + Math.min(row.depth, 6) * 12 }}
                      className={cn(
                        "flex w-full min-w-0 cursor-pointer items-center gap-2 py-1.5 pr-2 text-left text-[13px] transition-colors focus-visible:outline-none",
                        rowState,
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate">{row.title}</span>
                      <span className="shrink-0 font-mono text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
                        {row.page}
                      </span>
                    </button>
                  );
                }
                const bookmark = row.bookmark!;
                return (
                  <div
                    key={row.key}
                    className={cn(
                      "flex items-center text-[13px] transition-colors",
                      active
                        ? "bg-[hsl(var(--foreground)/0.08)] text-[hsl(var(--foreground))]"
                        : "text-[hsl(var(--foreground)/0.72)] hover:bg-[hsl(var(--foreground)/0.06)]",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectPage(row.page)}
                      aria-current={active ? "location" : undefined}
                      data-chapter-active={active ? "true" : undefined}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-1.5 pl-3 pr-1 text-left focus-visible:outline-none"
                    >
                      <Bookmark
                        className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--primary)/0.85)]"
                        strokeWidth={1.75}
                      />
                      <span className="min-w-0 flex-1 truncate">{row.title}</span>
                      <span className="shrink-0 font-mono text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
                        {row.page}
                      </span>
                    </button>
                    <div className="flex shrink-0 items-center gap-0.5 pr-1.5">
                      <button
                        type="button"
                        onClick={() => openEdit(bookmark)}
                        aria-label={`Rename bookmark on page ${row.page}`}
                        className={iconButton}
                      >
                        <Pencil className="h-3.5 w-3.5" strokeWidth={1.75} />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteTarget(bookmark);
                        }}
                        aria-label={`Delete bookmark on page ${row.page}`}
                        className={iconButton}
                      >
                        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="border-t border-[hsl(var(--border))] p-2.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={openAdd}
            className="w-full justify-start gap-1.5"
          >
            <BookmarkPlus className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
            <span>Add bookmark</span>
            <span className="ml-auto font-mono text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
              p. {currentPage}
            </span>
          </Button>
        </div>
      </aside>

      <Dialog
        open={addOpen}
        theme={theme}
        onOpenChange={(open) => {
          if (!open) closeAdd();
        }}
      >
        <DialogContent className="max-w-md" onClose={closeAdd}>
          <DialogHeader>
            <DialogTitle>Add bookmark</DialogTitle>
            <DialogDescription>
              Bookmark page {currentPage} or enter another page number.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleAddSubmit} className="space-y-3">
            <label className="block space-y-1.5">
              <span className="text-xs text-[hsl(var(--muted-foreground))]">Page</span>
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                max={totalPages ?? undefined}
                value={addPage}
                autoFocus
                onChange={(e) => handleAddPageChange(e.target.value)}
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs text-[hsl(var(--muted-foreground))]">Title</span>
              <Input
                type="text"
                value={addTitle}
                maxLength={MAX_BOOKMARK_TITLE_LENGTH}
                placeholder={`Page ${currentPage}`}
                onChange={(e) => {
                  setAddTitle(e.target.value);
                  setAddTitleTouched(true);
                  setAddError(null);
                }}
              />
            </label>
            {addError && (
              <p className="text-xs text-[hsl(var(--destructive))]">{addError}</p>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={closeAdd}
                disabled={addSaving}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={addSaving}>
                {addSaving ? "Saving." : "Save bookmark"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={editTarget !== null}
        theme={theme}
        onOpenChange={(open) => {
          if (!open) closeEdit();
        }}
      >
        <DialogContent className="max-w-md" onClose={closeEdit}>
          <DialogHeader>
            <DialogTitle>Rename bookmark</DialogTitle>
            <DialogDescription>
              Page {editTarget?.page ?? 1}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleEditSubmit} className="space-y-3">
            <label className="block space-y-1.5">
              <span className="text-xs text-[hsl(var(--muted-foreground))]">Title</span>
              <Input
                type="text"
                value={editTitle}
                maxLength={MAX_BOOKMARK_TITLE_LENGTH}
                autoFocus
                onChange={(e) => {
                  setEditTitle(e.target.value);
                  setEditError(null);
                }}
              />
            </label>
            {editError && (
              <p className="text-xs text-[hsl(var(--destructive))]">{editError}</p>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={closeEdit}
                disabled={editSaving}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={editSaving}>
                {editSaving ? "Saving." : "Save"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        theme={theme}
        onOpenChange={(open) => {
          if (!open) closeDelete();
        }}
      >
        <DialogContent className="max-w-sm" onClose={closeDelete}>
          <DialogHeader>
            <DialogTitle>Delete bookmark?</DialogTitle>
            <DialogDescription>
              {deleteTarget
                ? `“${deleteTarget.title}” on page ${deleteTarget.page} will be removed. This can't be undone.`
                : ""}
            </DialogDescription>
          </DialogHeader>
          {deleteError && (
            <p className="mb-2 text-xs text-[hsl(var(--destructive))]">{deleteError}</p>
          )}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={closeDelete}
              disabled={deleteSaving}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => void handleDeleteConfirm()}
              disabled={deleteSaving}
            >
              {deleteSaving ? "Deleting." : "Delete bookmark"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
