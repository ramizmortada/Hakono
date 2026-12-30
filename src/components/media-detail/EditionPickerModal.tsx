import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, BookOpen, Check, Loader2, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { getBookEditions, type BookEditionItem } from "@/lib/books/client";
import { api } from "@/lib/api";
import type { MediaItem } from "@/types";

interface EditionPickerModalProps {
  open: boolean;
  onClose: () => void;
  item: MediaItem;
  onSwitched: (updated: MediaItem) => void;
}

const FORMAT_FILTERS = ["All", "Paperback", "Hardcover", "E-Book", "Audiobook"] as const;

export function EditionPickerModal({
  open,
  onClose,
  item,
  onSwitched,
}: EditionPickerModalProps) {
  const workId = item.work_id ?? item.external_id ?? "";
  const [search, setSearch] = useState("");
  const [formatFilter, setFormatFilter] = useState<string>("All");
  const [languageFilter, setLanguageFilter] = useState<string>("All");
  const [progressMode, setProgressMode] = useState<"preserve_percentage" | "keep_page">(
    "preserve_percentage",
  );
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [customTitle, setCustomTitle] = useState(item.edition_title || item.title);
  const [customFormat, setCustomFormat] = useState(item.book_format || "Paperback");
  const [customPages, setCustomPages] = useState(
    item.page_count ? String(item.page_count) : "",
  );
  const [customIsbn, setCustomIsbn] = useState(item.isbn || "");

  const { data: editions = [], isLoading } = useQuery({
    queryKey: ["book-editions", workId],
    queryFn: () => getBookEditions(workId, 120),
    enabled: open && Boolean(workId),
    staleTime: 60 * 60 * 1000,
  });

  const languages = useMemo(() => {
    const set = new Set<string>();
    for (const ed of editions) {
      if (ed.language) set.add(ed.language);
    }
    return ["All", ...Array.from(set).sort()];
  }, [editions]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return editions.filter((ed) => {
      if (formatFilter !== "All" && ed.format !== formatFilter) return false;
      if (languageFilter !== "All" && ed.language !== languageFilter) return false;
      if (!q) return true;
      return (
        ed.title.toLowerCase().includes(q) ||
        (ed.isbn13 ?? "").toLowerCase().includes(q) ||
        (ed.isbn10 ?? "").toLowerCase().includes(q) ||
        (ed.publishers ?? []).some((p) => p.toLowerCase().includes(q))
      );
    });
  }, [editions, formatFilter, languageFilter, search]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleSelect = async (ed: BookEditionItem) => {
    setSwitchingId(ed.editionId);
    try {
      const updated = await api.switchBookEdition({
        media_id: item.id,
        edition_id: ed.editionId,
        isbn: ed.isbn13 ?? ed.isbn10 ?? null,
        book_format: ed.format ?? null,
        edition_title: ed.title,
        page_count: ed.pageCount ?? null,
        cover_url: ed.coverImage ?? null,
        publishers: ed.publishers ?? null,
        publish_date: ed.publishDate ?? null,
        progress_mode: progressMode,
      });
      onSwitched(updated);
      onClose();
    } finally {
      setSwitchingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="flex h-full w-full max-w-xl flex-col border-l border-[hsl(var(--border))] bg-[hsl(var(--sidebar))] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[hsl(var(--border))] px-5 py-4">
          <div className="flex items-center gap-2.5 min-w-0">
            {customOpen && (
              <button
                type="button"
                onClick={() => setCustomOpen(false)}
                aria-label="Back to editions"
                className="rounded-lg p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-white/10 hover:text-[hsl(var(--foreground))] cursor-pointer"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <div className="min-w-0">
              <h2 className="truncate text-base font-semibold text-[hsl(var(--foreground))]">
                {customOpen ? "Custom Edition" : "Switch Edition"}
              </h2>
              <p className="truncate text-xs text-[hsl(var(--muted-foreground))]">
                {customOpen
                  ? `Create a custom edition for ${item.title}`
                  : `Choose a different cover, format, language, or page count for ${item.title}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-white/10 hover:text-[hsl(var(--foreground))] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {!customOpen && (
        <div className="space-y-3 border-b border-[hsl(var(--border))]/70 px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search title, publisher, ISBN..."
                className="h-8 pl-8 text-xs"
              />
            </div>

            <Select
              size="sm"
              value={languageFilter}
              onChange={(e) => setLanguageFilter(e.target.value)}
              className="w-40"
            >
              {languages.map((lang) => (
                <option key={lang} value={lang}>
                  {lang === "All" ? "All Languages" : lang}
                </option>
              ))}
            </Select>

            {(item.current_page ?? 0) > 0 && (
              <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setProgressMode("preserve_percentage")}
                  className={`rounded-md px-2 py-1 cursor-pointer ${
                    progressMode === "preserve_percentage"
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "text-[hsl(var(--muted-foreground))]"
                  }`}
                >
                  Preserve %
                </button>
                <button
                  type="button"
                  onClick={() => setProgressMode("keep_page")}
                  className={`rounded-md px-2 py-1 cursor-pointer ${
                    progressMode === "keep_page"
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "text-[hsl(var(--muted-foreground))]"
                  }`}
                >
                  Keep Page #
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap gap-1.5">
              {FORMAT_FILTERS.map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  onClick={() => {
                    setCustomOpen(false);
                    setFormatFilter(fmt);
                  }}
                  className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors cursor-pointer ${
                    !customOpen && formatFilter === fmt
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                      : "border-white/10 bg-white/5 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                  }`}
                >
                  {fmt}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setCustomOpen(true)}
              className="rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 text-xs text-[hsl(var(--muted-foreground))] transition-colors hover:text-[hsl(var(--foreground))] cursor-pointer"
            >
              + Custom Edition
            </button>
          </div>
        </div>
        )}

        <div className="flex-1 overflow-y-auto p-4">
          {customOpen ? (
            <div className="mx-auto max-w-md space-y-3 rounded-xl border border-white/10 bg-[hsl(var(--card))]/70 p-4">
              <div className="text-sm font-medium text-[hsl(var(--foreground))]">
                Custom Edition Details
              </div>
              <div className="space-y-1">
                <label className="text-xs text-[hsl(var(--muted-foreground))]">
                  Edition Title
                </label>
                <Input
                  value={customTitle}
                  onChange={(e) => setCustomTitle(e.target.value)}
                  className="h-8 text-xs"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs text-[hsl(var(--muted-foreground))]">
                    Format
                  </label>
                  <Select
                    size="sm"
                    value={customFormat}
                    onChange={(e) => setCustomFormat(e.target.value)}
                    className="w-full"
                  >
                    <option value="Paperback">Paperback</option>
                    <option value="Hardcover">Hardcover</option>
                    <option value="E-Book">E-Book</option>
                    <option value="Audiobook">Audiobook</option>
                  </Select>
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-[hsl(var(--muted-foreground))]">
                    Page Count
                  </label>
                  <Input
                    type="number"
                    min={1}
                    value={customPages}
                    onChange={(e) => setCustomPages(e.target.value)}
                    placeholder="e.g. 320"
                    className="h-8 text-xs"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-xs text-[hsl(var(--muted-foreground))]">
                  ISBN (optional)
                </label>
                <Input
                  value={customIsbn}
                  onChange={(e) => setCustomIsbn(e.target.value)}
                  placeholder="ISBN-10 or ISBN-13"
                  className="h-8 text-xs"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setCustomOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={Boolean(switchingId)}
                  onClick={async () => {
                    const pages = parseInt(customPages, 10);
                    setSwitchingId("custom");
                    try {
                      const updated = await api.switchBookEdition({
                        media_id: item.id,
                        edition_id: `custom:${Date.now()}`,
                        isbn: customIsbn.trim() || null,
                        book_format: customFormat,
                        edition_title: customTitle.trim() || item.title,
                        page_count: Number.isFinite(pages) && pages > 0 ? pages : null,
                        progress_mode: progressMode,
                      });
                      onSwitched(updated);
                      onClose();
                    } finally {
                      setSwitchingId(null);
                    }
                  }}
                >
                  Save Custom Edition
                </Button>
              </div>
            </div>
          ) : isLoading ? (
            <div className="flex items-center justify-center py-12 text-sm text-[hsl(var(--muted-foreground))]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Loading editions from Open Library...
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-12 text-center text-sm text-[hsl(var(--muted-foreground))]">
              No matching editions found.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {filtered.map((ed) => {
                const isCurrent = item.edition_id === ed.editionId;
                const isSwitching = switchingId === ed.editionId;
                return (
                  <button
                    key={ed.editionId}
                    type="button"
                    disabled={Boolean(switchingId)}
                    onClick={() => void handleSelect(ed)}
                    className={`flex items-start gap-3 rounded-xl border p-3 text-left transition-colors cursor-pointer ${
                      isCurrent
                        ? "border-emerald-500/50 bg-emerald-500/10"
                        : "border-white/[0.08] bg-[hsl(var(--card))]/60 hover:border-white/20 hover:bg-white/[0.04]"
                    }`}
                  >
                    <div className="h-20 w-14 shrink-0 overflow-hidden rounded-md bg-white/5">
                      {ed.coverImage ? (
                        <img
                          src={ed.coverImage}
                          alt={ed.title}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]">
                          <BookOpen className="h-5 w-5" />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <span className="line-clamp-2 text-xs font-semibold text-[hsl(var(--foreground))]">
                          {ed.title}
                        </span>
                        {isSwitching ? (
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-400" />
                        ) : isCurrent ? (
                          <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        ) : null}
                      </div>
                      <div className="flex flex-wrap gap-1.5 text-[11px] text-[hsl(var(--muted-foreground))]">
                        {ed.format && <span>{ed.format}</span>}
                        {ed.pageCount && (
                          <span>
                            • {ed.pageCount}p{ed.isPageCountEstimated ? " (est.)" : ""}
                          </span>
                        )}
                        {ed.language && <span>• {ed.language}</span>}
                      </div>
                      <div className="truncate text-[11px] text-[hsl(var(--muted-foreground))]/80">
                        {[ed.publishers?.[0], ed.publishDate, ed.isbn13 || ed.isbn10]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
