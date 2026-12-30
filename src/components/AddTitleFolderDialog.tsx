import { useEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  BookOpen,
  Check,
  Film,
  FolderOpen,
  Loader2,
  PanelRightClose,
  Plus,
  Search,
  Tv,
  Wand2,
} from "lucide-react";
import { api } from "@/lib/api";
import { searchBooks, type BookItem } from "@/lib/books/client";
import type { TrackBookInput } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Tooltip } from "@/components/ui/tooltip";

type ImportMediaType = "movie" | "tv" | "book";
type BookSourceKind = "file" | "folder";

interface AddTitleFolderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultType: ImportMediaType;
  onImported: (mediaId: number) => void;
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

const BOOK_EXTENSIONS = new Set(
  BOOK_FILE_FILTERS[0].extensions.map((ext) => ext.toLowerCase()),
);

const BOOK_FORMAT_LABELS: Record<string, string> = {
  pdf: "PDF",
  epub: "EPUB",
  cbz: "CBZ",
  cbr: "CBR",
  mobi: "MOBI",
  azw3: "AZW3",
  docx: "DOCX",
  txt: "TXT",
  m4b: "M4B",
  mp3: "MP3",
  m4a: "M4A",
  opus: "OPUS",
  flac: "FLAC",
};

const GENERIC_BOOK_FOLDERS = new Set([
  "book",
  "books",
  "audiobook",
  "audiobooks",
  "ebook",
  "ebooks",
  "e-books",
  "library",
  "calibre",
  "calibre library",
  "downloads",
  "documents",
  "my books",
  "audio",
  "audio books",
]);

function bookFormatFromPath(path: string): string | null {
  const ext = path.split(/[\\/]/).pop()?.split(".").pop()?.toLowerCase() ?? "";
  if (!BOOK_EXTENSIONS.has(ext)) return null;
  return BOOK_FORMAT_LABELS[ext] ?? ext.toUpperCase();
}

function extractTitleAndYearFromFolder(path: string): {
  title: string;
  year: string;
} {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const raw = parts[parts.length - 1] ?? "";
  let working = raw
    .replace(/^(\[[^\]]+\]\s*[-–—]?\s*|www\.[a-z0-9.-]+\.[a-z]{2,}\s*[-–—]?\s*)+/i, "")
    .trim();

  let year = "";
  const yearMatch = working.match(/(?:^|[.\s_\-(\[])((?:19|20)\d{2})(?:[.\s_\-)\]]|$)/);
  if (yearMatch && yearMatch.index !== undefined) {
    year = yearMatch[1];
    if (yearMatch.index > 0) {
      working = working.slice(0, yearMatch.index);
    }
  }

  const junkMatch = working.match(
    /\b(2160p|4k|uhd|1080p|720p|480p|bluray|blu-ray|bdrip|brrip|webrip|web-dl|webdl|hdtv|dvdrip|remux|x264|x265|h264|h265|hevc|av1)\b/i,
  );
  if (junkMatch && junkMatch.index !== undefined && junkMatch.index > 0) {
    working = working.slice(0, junkMatch.index);
  }

  const cleaned = working
    .replace(/[._[\]()]/g, " ")
    .replace(/^[-\s]+|[-\s]+$/g, "")
    .replace(/\s+/g, " ");

  return { title: cleaned || raw, year };
}

function isValidIsbn10(raw: string): boolean {
  const s = raw.replace(/[^0-9Xx]/g, "").toUpperCase();
  if (s.length !== 10) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const v = s[i] === "X" ? 10 : Number(s[i]);
    if (Number.isNaN(v)) return false;
    sum += v * (10 - i);
  }
  return sum % 11 === 0;
}

function isValidIsbn13(raw: string): boolean {
  const s = raw.replace(/[^0-9]/g, "");
  if (s.length !== 13) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(s[i]) * (i % 2 === 0 ? 1 : 3);
  }
  const check = (10 - (sum % 10)) % 10;
  return Number(s[12]) === check;
}

function normalizeIsbn(raw: string): string | null {
  const cleaned = raw.replace(/[^0-9Xx]/g, "").toUpperCase();
  if (cleaned.length === 13 && isValidIsbn13(cleaned)) return cleaned;
  if (cleaned.length === 10 && isValidIsbn10(cleaned)) return cleaned;
  return null;
}

function looksLikePersonName(value: string): boolean {
  const words = value.trim().split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 4) return false;
  if (/\d/.test(value)) return false;
  return /^[\p{L}][\p{L}.'’-]*(?:\s+[\p{L}][\p{L}.'’-]*)+$/u.test(value.trim());
}

function bookSourceName(path: string, kind: BookSourceKind): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  if (kind === "file") {
    const base = parts[parts.length - 1] ?? "";
    return base.replace(/\.[^.]+$/, "");
  }
  for (let i = parts.length - 1; i >= 0; i--) {
    const name = parts[i];
    if (!GENERIC_BOOK_FOLDERS.has(name.toLowerCase())) {
      return name;
    }
  }
  return parts[parts.length - 1] ?? "";
}

function cleanBookText(value: string): string {
  return value
    .replace(/[_]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s\-–—]+|[\s\-–—]+$/g, "")
    .trim();
}

function parseBookSource(
  path: string,
  kind: BookSourceKind,
): { title: string; author: string; year: string; isbn: string } {
  const rawName = bookSourceName(path, kind);
  let working = rawName
    .replace(/^(\[[^\]]+\]\s*[-–—]?\s*|www\.[a-z0-9.-]+\.[a-z]{2,}\s*[-–—]?\s*)+/i, "")
    .trim();

  let isbn = "";

  const isbnPrefix = working.match(
    /(?:isbn(?:-?1[03])?\s*[:#-]?\s*)\(?\[?([0-9Xx][0-9Xx\s-]{8,16}[0-9Xx])\]?\)?/i,
  );
  if (isbnPrefix && isbnPrefix.index !== undefined) {
    const candidate = normalizeIsbn(isbnPrefix[1]);
    if (candidate) {
      isbn = candidate;
      working = cleanBookText(
        working.slice(0, isbnPrefix.index) + " " + working.slice(isbnPrefix.index + isbnPrefix[0].length),
      );
    }
  }

  if (!isbn) {
    const bracketRe = /[(\[{]([^)\]}]+)[)\]}]/g;
    let match: RegExpExecArray | null;
    while ((match = bracketRe.exec(working)) !== null) {
      const candidate = normalizeIsbn(match[1]);
      if (candidate) {
        isbn = candidate;
        working = cleanBookText(working.replace(match[0], " "));
        break;
      }
    }
  }

  let year = "";
  const yearInBrackets = working.match(/[([{]\s*((?:19|20)\d{2})\s*[)\]}]/);
  if (yearInBrackets && yearInBrackets.index !== undefined) {
    year = yearInBrackets[1];
    working = cleanBookText(working.replace(yearInBrackets[0], " "));
  } else {
    const yearAtEnd = working.match(/[\s._\-–—]((?:19|20)\d{2})$/);
    if (yearAtEnd && yearAtEnd.index !== undefined && yearAtEnd.index > 0) {
      year = yearAtEnd[1];
      working = cleanBookText(working.slice(0, yearAtEnd.index));
    }
  }

  let author = "";
  const authorInBrackets = working.match(/[([{]([^)\]}]+)[)\]}]/);
  if (authorInBrackets && authorInBrackets.index !== undefined) {
    const candidate = cleanBookText(authorInBrackets[1]);
    const lower = candidate.toLowerCase();
    const isJunk =
      !candidate ||
      lower === "unabridged" ||
      lower === "abridged" ||
      lower === "audiobook" ||
      lower === "retail" ||
      /^v\d+(\.\d+)*$/.test(lower) ||
      /^(?:19|20)\d{2}$/.test(candidate);
    if (!isJunk) {
      author = candidate;
      working = cleanBookText(working.replace(authorInBrackets[0], " "));
    }
  }

  let title = "";
  const dashMatch = working.match(/\s+[-–—]\s+/);
  if (dashMatch && dashMatch.index !== undefined) {
    const left = cleanBookText(working.slice(0, dashMatch.index));
    const right = cleanBookText(working.slice(dashMatch.index + dashMatch[0].length));
    if (left && right && !author) {
      const leftStartsArticle = /^(?:the|a|an)\s+/i.test(left);
      if (leftStartsArticle || (!looksLikePersonName(left) && looksLikePersonName(right))) {
        title = left;
        author = right;
      } else {
        author = left;
        title = right;
      }
    } else if (left && right) {
      title = right;
    }
  }

  if (!title) {
    title = cleanBookText(working) || cleanBookText(rawName);
  }

  // Preserve hyphens/spaces; strip leftover separators at the edges.
  title = title.replace(/\.$/, "").trim();
  author = author.replace(/\.$/, "").trim();

  return { title, author, year, isbn };
}

export function AddTitleFolderDialog({
  open,
  onOpenChange,
  defaultType,
  onImported,
}: AddTitleFolderDialogProps) {
  const [folderPath, setFolderPath] = useState("");
  const [mediaType, setMediaType] = useState<ImportMediaType>(defaultType);
  const [titleOrTmdb, setTitleOrTmdb] = useState("");
  const [year, setYear] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Book import state
  const [bookSourcePath, setBookSourcePath] = useState("");
  const [bookSourceKind, setBookSourceKind] = useState<BookSourceKind | null>(null);
  const [bookTitle, setBookTitle] = useState("");
  const [bookAuthor, setBookAuthor] = useState("");
  const [bookYear, setBookYear] = useState("");
  const [bookIsbn, setBookIsbn] = useState("");
  const [debouncedTitle, setDebouncedTitle] = useState("");
  const [debouncedAuthor, setDebouncedAuthor] = useState("");
  const [searchTick, setSearchTick] = useState(0);
  const [results, setResults] = useState<BookItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [customPicked, setCustomPicked] = useState(false);
  const customWorkIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setMediaType(defaultType);
    setFolderPath("");
    setTitleOrTmdb("");
    setYear("");
    setLoading(false);
    setError(null);
    setBookSourcePath("");
    setBookSourceKind(null);
    setBookTitle("");
    setBookAuthor("");
    setBookYear("");
    setBookIsbn("");
    setDebouncedTitle("");
    setDebouncedAuthor("");
    setResults([]);
    setSearching(false);
    setSearchError(null);
    setPickedId(null);
    setCustomPicked(false);
    setSearchTick(0);
    customWorkIdRef.current = null;
  }, [open, defaultType]);

  useEffect(() => {
    if (!open || mediaType !== "book") return;
    const trimmedTitle = bookTitle.trim();
    const trimmedAuthor = bookAuthor.trim();
    const timer = window.setTimeout(() => {
      setDebouncedTitle(trimmedTitle);
      setDebouncedAuthor(trimmedAuthor);
      setSearchTick((t) => t + 1);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [open, mediaType, bookTitle, bookAuthor]);

  useEffect(() => {
    if (!open || mediaType !== "book" || debouncedTitle.length < 2) {
      setResults([]);
      setSearching(false);
      setSearchError(null);
      return;
    }
    let cancelled = false;
    setSearching(true);
    setSearchError(null);
    const query = debouncedAuthor
      ? `${debouncedTitle} ${debouncedAuthor}`
      : debouncedTitle;
    searchBooks(query, 1, 6)
      .then((res) => {
        if (cancelled) return;
        const items = res.items.slice(0, 6);
        setResults(items);
        setPickedId((prev) =>
          prev && items.some((item) => item.id === prev) ? prev : (items[0]?.id ?? null),
        );
        setCustomPicked((prev) => {
          if (prev) return true;
          if (items.length > 0) return false;
          return true;
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setResults([]);
        setSearchError(err instanceof Error ? err.message : String(err));
        setCustomPicked(true);
      })
      .finally(() => {
        if (!cancelled) setSearching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, mediaType, debouncedTitle, debouncedAuthor, searchTick]);

  const selectedBook = customPicked
    ? null
    : (results.find((item) => item.id === pickedId) ?? null);

  function applyExtractFromFolder(path: string) {
    if (!path.trim()) return;
    const extracted = extractTitleAndYearFromFolder(path);
    setTitleOrTmdb(extracted.title);
    if (extracted.year) {
      setYear(extracted.year);
    }
  }

  function applyBookSource(path: string, kind: BookSourceKind) {
    const parsed = parseBookSource(path, kind);
    setBookSourcePath(path);
    setBookSourceKind(kind);
    setBookTitle(parsed.title);
    setBookAuthor(parsed.author);
    setBookYear(parsed.year);
    setBookIsbn(parsed.isbn);
    setDebouncedTitle(parsed.title);
    setDebouncedAuthor(parsed.author);
    setResults([]);
    setPickedId(null);
    setCustomPicked(false);
    setSearchError(null);
    setSearchTick((t) => t + 1);
    customWorkIdRef.current = null;
    setError(null);
  }

  async function handlePickBookFile() {
    const selected = await openDialog({
      directory: false,
      multiple: false,
      title: "Select Book or Audiobook File",
      filters: BOOK_FILE_FILTERS,
    });
    if (typeof selected === "string" && selected.trim()) {
      applyBookSource(selected, "file");
    }
  }

  async function handlePickBookFolder() {
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title: "Select Book or Audiobook Folder",
    });
    if (typeof selected === "string" && selected.trim()) {
      applyBookSource(selected, "folder");
    }
  }

  async function handlePickFolder() {
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title:
        mediaType === "book"
          ? "Select Book or Audiobook Folder"
          : "Select Folder for Movie or TV Show",
    });
    if (typeof selected === "string" && selected.trim()) {
      if (mediaType === "book") {
        applyBookSource(selected, "folder");
      } else {
        setFolderPath(selected);
        applyExtractFromFolder(selected);
      }
    }
  }

  function handleBookTitleChange(value: string) {
    setBookTitle(value);
    setPickedId(null);
    setCustomPicked(false);
    customWorkIdRef.current = null;
  }

  function handleBookAuthorChange(value: string) {
    setBookAuthor(value);
    setPickedId(null);
    setCustomPicked(false);
    customWorkIdRef.current = null;
  }

  async function handleBookSubmit() {
    if (loading) return;
    if (!bookSourcePath.trim()) {
      setError("Please select a book file or folder first.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const parsedYear = /^\d{4}$/.test(bookYear.trim())
        ? Number(bookYear.trim())
        : null;
      const authors = bookAuthor
        .split(/\s*[,;]\s*/)
        .map((name) => name.trim())
        .filter(Boolean);
      const isbn = bookIsbn.trim() ? normalizeIsbn(bookIsbn) ?? bookIsbn.trim() : null;
      const formatLabel =
        bookSourceKind === "file" ? bookFormatFromPath(bookSourcePath) : null;

      let input: TrackBookInput;
      if (selectedBook) {
        input = {
          work_id: selectedBook.id,
          title: selectedBook.title,
          authors:
            selectedBook.authors.length > 0 ? selectedBook.authors : authors,
          year: selectedBook.firstPublishYear ?? parsedYear,
          overview: selectedBook.overview || null,
          genres: selectedBook.genres.length > 0 ? selectedBook.genres : ["Fiction"],
          themes: selectedBook.themes ?? [],
          rating: null,
          cover_url: selectedBook.coverImage,
          edition_id: null,
          isbn,
          book_format: formatLabel,
          edition_title: selectedBook.title,
          page_count: selectedBook.pageCount ?? null,
          publishers: [],
          publish_date: null,
          status: null,
          want_to_watch: null,
          planned_priority: null,
          tier: null,
          current_page: null,
        };
      } else {
        if (!bookTitle.trim()) {
          setError("Enter a title for the custom book.");
          return;
        }
        if (!customWorkIdRef.current) {
          customWorkIdRef.current = `custom:${Date.now().toString(36)}`;
        }
        input = {
          work_id: customWorkIdRef.current,
          title: bookTitle.trim(),
          authors,
          year: parsedYear,
          overview: null,
          genres: ["Fiction"],
          themes: [],
          rating: null,
          cover_url: null,
          edition_id: null,
          isbn,
          book_format: formatLabel,
          edition_title: bookTitle.trim(),
          page_count: null,
          publishers: [],
          publish_date: null,
          status: null,
          want_to_watch: null,
          planned_priority: null,
          tier: null,
          current_page: null,
        };
      }

      const mediaId = await api.trackBook(input);
      if (bookSourceKind === "file") {
        await api.attachBookFile(mediaId, bookSourcePath);
      } else {
        await api.attachBookFolder(mediaId, bookSourcePath);
      }
      onImported(mediaId);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (mediaType === "book") {
      await handleBookSubmit();
      return;
    }
    if (!folderPath.trim()) {
      setError("Please select a folder first.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const parsedYear = year.trim() ? Number(year.trim()) : null;
      const newId = await api.importFolderAsTitle(
        folderPath,
        mediaType,
        titleOrTmdb,
        parsedYear,
      );
      onImported(newId);
      onOpenChange(false);
      setFolderPath("");
      setTitleOrTmdb("");
      setYear("");
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onOpenChange(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onOpenChange]);

  const isBook = mediaType === "book";
  const bookSubmitDisabled =
    loading ||
    !bookSourcePath.trim() ||
    (!selectedBook && !customPicked) ||
    (!selectedBook && customPicked && !bookTitle.trim());

  if (!open) return null;

  return (
    <aside
      role="dialog"
      aria-label={isBook ? "Import Book / Audiobook" : "Import Title Folder"}
      className="relative z-10 flex w-96 shrink-0 flex-col border-l border-[hsl(var(--border))] bg-[hsl(var(--sidebar))]"
    >
      {/* Header matching AI Sidebar */}
      <div className="flex h-16 shrink-0 items-center gap-2 border-b border-[hsl(var(--border))] px-3">
        <Tooltip content="Close Import Sidebar" side="bottom">
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="shrink-0 rounded-md p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
          >
            <PanelRightClose className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </Tooltip>

        <SegmentedTabs
          fullWidth
          ariaLabel="Import media type"
          value={mediaType}
          onChange={(next) => {
            setMediaType(next);
            setError(null);
          }}
          className="flex-1 min-w-0"
          items={[
            { id: "movie", label: "Movie", Icon: Film },
            { id: "tv", label: "TV Show", Icon: Tv },
            { id: "book", label: "Book", Icon: BookOpen },
          ]}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mb-4 space-y-1">
          <h2 className="text-sm font-medium text-[hsl(var(--foreground))]">
            {isBook ? "Import Book / Audiobook" : "Import Title Folder"}
          </h2>
          <p className="text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
            {isBook
              ? "Add a single ebook or audiobook (or a folder of audio parts) to your library, matched with Open Library or imported as a custom book."
              : "Scan a single folder as one Movie (including multi-part videos) or one TV Show without adding it as a source folder."}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
              {isBook ? "Book Source" : "Folder Path"}
            </label>
            {isBook ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handlePickBookFile}
                    className="shrink-0"
                  >
                    <BookOpen className="h-4 w-4" />
                    Select Book File
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handlePickBookFolder}
                    className="shrink-0"
                  >
                    <FolderOpen className="h-4 w-4" />
                    Select Book Folder
                  </Button>
                </div>
                <Input
                  value={bookSourcePath}
                  onChange={(e) => setBookSourcePath(e.target.value)}
                  placeholder="Choose a book file or audiobook folder..."
                  className="w-full min-w-0"
                  readOnly
                />
                {bookSourcePath && (
                  <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                    {bookSourceKind === "file"
                      ? "A single book/audiobook file will be attached to this title."
                      : "All ebook/audio files in the folder will be attached to this title."}
                  </p>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Input
                  value={folderPath}
                  onChange={(e) => setFolderPath(e.target.value)}
                  placeholder="Choose a movie or TV show folder..."
                  readOnly
                  className="flex-1 min-w-0"
                />
                <Button
                  type="button"
                  variant="secondary"
                  onClick={handlePickFolder}
                  className="shrink-0"
                >
                  <FolderOpen className="h-4 w-4" />
                  Browse
                </Button>
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
              Release Year (optional)
            </label>
            <Input
              value={isBook ? bookYear : year}
              onChange={(e) => (isBook ? setBookYear(e.target.value) : setYear(e.target.value))}
              placeholder="e.g. 2020"
            />
          </div>

          {isBook ? (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                    Title
                  </label>
                  <Input
                    value={bookTitle}
                    onChange={(e) => handleBookTitleChange(e.target.value)}
                    placeholder="Book title"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                    Author
                  </label>
                  <Input
                    value={bookAuthor}
                    onChange={(e) => handleBookAuthorChange(e.target.value)}
                    placeholder="Author name"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                  ISBN (optional)
                </label>
                <Input
                  value={bookIsbn}
                  onChange={(e) => setBookIsbn(e.target.value)}
                  placeholder="e.g. 9780307474278"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                    <Search className="h-3.5 w-3.5" />
                    Open Library Match
                  </span>
                  {searching && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-[hsl(var(--muted-foreground))]">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Searching...
                    </span>
                  )}
                </div>

                {searchError && (
                  <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-300">
                    Open Library search failed: {searchError}. You can still import as a custom book.
                  </p>
                )}

                {(results.length > 0 || (searching && bookTitle.trim().length >= 2)) && (
                  <div className="grid max-h-72 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                    {results.map((item) => {
                      const isSelected = !customPicked && pickedId === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            setPickedId(item.id);
                            setCustomPicked(false);
                          }}
                          className={
                            "flex items-start gap-2.5 rounded-xl border p-2.5 text-left transition-colors cursor-pointer " +
                            (isSelected
                              ? "border-[hsl(var(--primary))] bg-[hsl(var(--primary))]/10"
                              : "border-[hsl(var(--border))] bg-[hsl(var(--background))] hover:border-[hsl(var(--primary))]/50")
                          }
                        >
                          <div className="h-20 w-14 shrink-0 overflow-hidden rounded-md bg-[hsl(var(--muted))]">
                            {item.coverImage ? (
                              <img
                                src={item.coverImage}
                                alt={item.title}
                                className="h-full w-full object-cover"
                                loading="lazy"
                              />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]">
                                <BookOpen className="h-5 w-5" />
                              </div>
                            )}
                          </div>
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <p className="line-clamp-2 text-xs font-semibold leading-snug">
                              {item.title}
                            </p>
                            <p className="truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                              {item.authors.length > 0 ? item.authors.join(", ") : "Unknown author"}
                            </p>
                            <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                              {item.firstPublishYear ?? "—"}
                              {item.pageCount ? ` · ${item.pageCount} pages` : ""}
                            </p>
                          </div>
                          {isSelected && (
                            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[hsl(var(--primary))]" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setCustomPicked(true);
                    setPickedId(null);
                  }}
                  className={
                    "flex w-full items-center gap-2.5 rounded-xl border p-3 text-left transition-colors cursor-pointer " +
                    (customPicked
                      ? "border-[hsl(var(--primary))] bg-[hsl(var(--primary))]/10"
                      : "border-dashed border-[hsl(var(--border))] hover:border-[hsl(var(--primary))]/50")
                  }
                >
                  <Wand2 className="h-4 w-4 shrink-0 text-[hsl(var(--muted-foreground))]" />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold">Import as Custom Book</p>
                    <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                      Use your own title, author, and year without Open Library metadata.
                    </p>
                  </div>
                  {customPicked && (
                    <Check className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--primary))]" />
                  )}
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
                  Title, TMDB ID, or TMDB URL
                </label>
                {folderPath && (
                  <button
                    type="button"
                    onClick={() => applyExtractFromFolder(folderPath)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[hsl(var(--primary))] hover:underline cursor-pointer"
                  >
                    <Wand2 className="h-3 w-3" />
                    Extract from Folder Name
                  </button>
                )}
              </div>
              <Input
                value={titleOrTmdb}
                onChange={(e) => setTitleOrTmdb(e.target.value)}
                placeholder="e.g. Days, 654454, or https://www.themoviedb.org/..."
              />
            </div>
          )}

          {error && (
            <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2 border-t border-[hsl(var(--border))] pt-4">
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="secondary"
              disabled={isBook ? bookSubmitDisabled : loading || !folderPath}
            >
              {loading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Plus className="h-4 w-4" />
              )}
              {loading
                ? "Importing..."
                : isBook
                  ? selectedBook
                    ? "Import & Attach"
                    : "Import as Custom Book"
                  : "Import & Match"}
            </Button>
          </div>
        </form>
      </div>
    </aside>
  );
}
