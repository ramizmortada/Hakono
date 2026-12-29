import type {
  DatePrecision,
  PlannedPriority,
  SaveEntryInput,
  TrackBookInput,
} from "@/types";
import { api } from "@/lib/api";
import {
  getBookDetails,
  normalizeBookFormat,
  resolveBookByIsbn,
  searchBooks,
  searchBooksByTitleAuthor,
  type BookDetails,
  type BookItem,
} from "@/lib/books/client";
import type { ParsedGoodreadsBook } from "@/lib/goodreads";

export type GoodreadsMatchSource = "openlibrary" | "googlebooks" | "custom";

/** 1 = ISBN, 2 = translated non-Latin bridge, 3 = title+author, 0 = custom. */
export type GoodreadsMatchTier = 0 | 1 | 2 | 3;

export interface GoodreadsBookMatch {
  source: GoodreadsMatchSource;
  tier: GoodreadsMatchTier;
  workId: string;
  title: string;
  authors: string[];
  year: number | null;
  overview: string;
  genres: string[];
  themes: string[];
  coverUrl: string | null;
  editionId: string | null;
  isbn: string | null;
  bookFormat: string | null;
  editionTitle: string | null;
  pageCount: number | null;
  publishers: string[];
  publishDate: string | null;
  rating: number | null;
}

interface GoogleBooksVolume {
  title: string;
  authors: string[];
  pageCount: number | null;
  publishedDate: string | null;
  publisher: string | null;
  description: string | null;
  thumbnail: string | null;
  isbn: string | null;
}

const NON_LATIN_RE =
  /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0400-\u04FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/;

export function isNonLatinText(value: string): boolean {
  return NON_LATIN_RE.test(value);
}

/** Normalize a person's name for loose comparison (case, accents, punctuation). */
export function normalizeNameForCompare(name: string): string {
  return name
    .replace(/\s*\([^)]*\)/g, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f\u064B-\u065F\u0670]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function nameTokens(normalized: string): string[] {
  return normalized.split(" ").filter(Boolean);
}

/**
 * True when a CSV author name plausibly refers to a candidate author name.
 * Matches full names, or last names when both names have at least two tokens.
 */
export function authorNameMatches(csvAuthor: string, candidate: string): boolean {
  const a = normalizeNameForCompare(csvAuthor);
  const b = normalizeNameForCompare(candidate);
  if (!a || !b) return false;
  if (a === b) return true;

  const aTokens = nameTokens(a);
  const bTokens = nameTokens(b);
  if (aTokens.length >= 2 && bTokens.length >= 2) {
    if (aTokens[aTokens.length - 1] === bTokens[bTokens.length - 1]) return true;
  }
  const shorter = aTokens.length <= bTokens.length ? aTokens : bTokens;
  const longer = aTokens.length <= bTokens.length ? bTokens : aTokens;
  const shorterText = shorter.join(" ");
  const longerText = longer.join(" ");
  if (shorterText.length >= 3) {
    if (` ${longerText} `.includes(` ${shorterText} `)) return true;
  }
  return false;
}

function csvAuthorNames(book: ParsedGoodreadsBook): string[] {
  const names: string[] = [];
  if (book.author && book.author !== "Unknown Author") names.push(book.author);
  if (book.additionalAuthors) {
    for (const part of book.additionalAuthors.split(",")) {
      const clean = part.trim();
      if (clean) names.push(clean);
    }
  }
  return names;
}

export function authorsMatchBook(book: ParsedGoodreadsBook, candidates: string[]): boolean {
  const authors = csvAuthorNames(book);
  if (authors.length === 0 || candidates.length === 0) return false;
  return authors.some((author) =>
    candidates.some((candidate) => authorNameMatches(author, candidate))
  );
}

function pickVerifiedBook(
  candidates: BookItem[],
  book: ParsedGoodreadsBook
): BookItem | null {
  for (const candidate of candidates) {
    if (candidate.authors.length === 0) continue;
    if (authorsMatchBook(book, candidate.authors)) return candidate;
  }
  return null;
}

function bookItemToMatch(
  book: BookItem,
  tier: GoodreadsMatchTier,
  extra?: {
    source?: GoodreadsMatchSource;
    overview?: string;
    pageCount?: number | null;
    publishers?: string[];
    publishDate?: string | null;
    bookFormat?: string | null;
    coverUrl?: string | null;
  }
): GoodreadsBookMatch {
  return {
    source: extra?.source ?? "openlibrary",
    tier,
    workId: book.id,
    title: book.title,
    authors: book.authors,
    year: book.firstPublishYear,
    // Open Library search docs only expose the first sentence, not a synopsis.
    overview: extra?.overview ?? "",
    genres: book.genres.length > 0 ? book.genres : ["Fiction"],
    themes: book.themes,
    coverUrl: extra?.coverUrl ?? book.coverImage,
    editionId: null,
    isbn: null,
    bookFormat: extra?.bookFormat ?? null,
    editionTitle: null,
    pageCount: extra?.pageCount ?? book.pageCount,
    publishers: extra?.publishers ?? [],
    publishDate: extra?.publishDate ?? null,
    rating: book.rating > 0 ? book.rating : null,
  };
}

/** Build a match from an Open Library search result (manual override / tier 3). */
export function bookItemToGoodreadsMatch(
  book: BookItem,
  tier: GoodreadsMatchTier = 3
): GoodreadsBookMatch {
  return bookItemToMatch(book, tier);
}

export function customWorkIdForBook(book: ParsedGoodreadsBook, index = 0): string {
  const raw = book.bookId?.trim() || `${book.cleanTitle || book.title}-${book.author}-${book.yearPublished ?? ""}-${index}`;
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return `custom:goodreads:${slug || `book-${index}`}`;
}

export function customMatchForBook(
  book: ParsedGoodreadsBook,
  index = 0
): GoodreadsBookMatch {
  const author =
    book.author && book.author !== "Unknown Author" ? [book.author] : [];
  return {
    source: "custom",
    tier: 0,
    workId: customWorkIdForBook(book, index),
    title: book.cleanTitle || book.title,
    authors: author,
    year: book.yearPublished ?? null,
    overview: "",
    genres: ["Fiction"],
    themes: [],
    coverUrl: null,
    editionId: null,
    isbn: book.isbn13 ?? book.isbn ?? null,
    bookFormat: normalizeBookFormat(book.binding),
    editionTitle: book.title,
    pageCount: book.pageCount ?? null,
    publishers: book.publisher ? [book.publisher] : [],
    publishDate: book.yearPublished ? String(book.yearPublished) : null,
    rating: null,
  };
}

async function searchGoogleBooks(
  query: string,
  maxResults = 5
): Promise<GoogleBooksVolume[]> {
  if (!query.trim()) return [];
  try {
    const res = await fetch(
      `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(query)}&maxResults=${maxResults}`
    );
    if (!res.ok) return [];
    const data = await res.json();
    const items = Array.isArray(data?.items) ? data.items : [];
    return items
      .map((item: unknown): GoogleBooksVolume | null => {
        const volume = item as { volumeInfo?: Record<string, unknown> };
        const info = volume?.volumeInfo;
        if (!info) return null;
        const title = typeof info.title === "string" ? info.title.trim() : "";
        if (!title) return null;
        const ids = Array.isArray(info.industryIdentifiers)
          ? (info.industryIdentifiers as Array<{ type?: string; identifier?: string }>)
          : [];
        const isbn13 = ids.find((id) => id.type === "ISBN_13")?.identifier;
        const isbn10 = ids.find((id) => id.type === "ISBN_10")?.identifier;
        const thumbnail =
          typeof info.imageLinks === "object" && info.imageLinks
            ? (info.imageLinks as { thumbnail?: string }).thumbnail
            : undefined;
        return {
          title,
          authors: Array.isArray(info.authors)
            ? info.authors.filter((a: unknown): a is string => typeof a === "string")
            : [],
          pageCount:
            typeof info.pageCount === "number" && info.pageCount > 0
              ? info.pageCount
              : null,
          publishedDate:
            typeof info.publishedDate === "string" ? info.publishedDate : null,
          publisher: typeof info.publisher === "string" ? info.publisher : null,
          description:
            typeof info.description === "string" ? info.description : null,
          thumbnail:
            typeof thumbnail === "string"
              ? thumbnail.replace("http://", "https://")
              : null,
          isbn: isbn13 ?? isbn10 ?? null,
        };
      })
      .filter((v: GoogleBooksVolume | null): v is GoogleBooksVolume => v !== null);
  } catch {
    return [];
  }
}

export async function translateToEnglish(text: string): Promise<string | null> {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const res = await fetch(
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=en&dt=t&q=${encodeURIComponent(trimmed)}`
    );
    if (!res.ok) return null;
    const data = await res.json();
    const segments = Array.isArray(data?.[0]) ? data[0] : [];
    const translated = segments
      .map((seg: unknown) =>
        Array.isArray(seg) && typeof seg[0] === "string" ? seg[0] : ""
      )
      .join("")
      .trim();
    return translated || null;
  } catch {
    return null;
  }
}

async function matchByIsbn(
  book: ParsedGoodreadsBook
): Promise<GoodreadsBookMatch | null> {
  const isbn = book.isbn13 ?? book.isbn;
  if (!isbn) return null;

  let resolved: Awaited<ReturnType<typeof resolveBookByIsbn>> = null;
  try {
    resolved = await resolveBookByIsbn(isbn);
  } catch {
    resolved = null;
  }
  if (!resolved?.workId) return null;

  let details: BookDetails | null = null;
  try {
    details = await getBookDetails(resolved.workId);
  } catch {
    details = null;
  }

  const authors =
    details && details.authors.length > 0 ? details.authors : resolved.authors;
  return {
    source: "openlibrary",
    tier: 1,
    workId: resolved.workId,
    title: details?.title || resolved.title || book.title,
    authors,
    year: details?.firstPublishYear ?? book.yearPublished ?? null,
    overview: details?.overview ?? "",
    genres: details?.genres?.length ? details.genres : ["Fiction"],
    themes: details?.themes ?? [],
    coverUrl: details?.coverImage || resolved.coverImage || null,
    editionId: resolved.editionId ?? null,
    isbn,
    bookFormat: resolved.bookFormat ?? null,
    editionTitle: null,
    pageCount: details?.pageCount ?? resolved.pageCount ?? null,
    publishers: details?.publishers ?? [],
    publishDate: details?.publishDate ?? null,
    rating: details && details.rating > 0 ? details.rating : null,
  };
}

async function matchNonLatinBridge(
  book: ParsedGoodreadsBook
): Promise<GoodreadsBookMatch | null> {
  if (!isNonLatinText(book.title) && !isNonLatinText(book.author)) return null;

  const isbn = book.isbn13 ?? book.isbn ?? null;
  const gbCandidates: GoogleBooksVolume[] = [];
  if (isbn) {
    gbCandidates.push(...(await searchGoogleBooks(`isbn:${isbn}`, 3)));
  }
  const hasAuthor = book.author && book.author !== "Unknown Author";
  const titlePart = book.cleanTitle || book.title;
  const gbQuery = hasAuthor
    ? `intitle:${titlePart} inauthor:${book.author}`
    : `intitle:${titlePart}`;
  gbCandidates.push(...(await searchGoogleBooks(gbQuery, 5)));

  const [translatedTitle, translatedAuthor] = await Promise.all([
    translateToEnglish(titlePart),
    hasAuthor ? translateToEnglish(book.author) : Promise.resolve(null),
  ]);

  const queries: Array<{ title: string; author: string }> = [];
  const seen = new Set<string>();
  const pushQuery = (title: string | null | undefined, author: string | null | undefined) => {
    const t = (title ?? "").trim();
    if (!t) return;
    const a = (author ?? "").trim();
    const key = `${t.toLowerCase()}|${a.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    queries.push({ title: t, author: a });
  };

  pushQuery(translatedTitle, translatedAuthor);
  for (const gb of gbCandidates.slice(0, 3)) {
    const gbTitle = isNonLatinText(gb.title)
      ? await translateToEnglish(gb.title)
      : gb.title;
    pushQuery(gbTitle, gb.authors[0] ?? translatedAuthor);
  }

  let picked: BookItem | null = null;
  let usedGoogleVolume: GoogleBooksVolume | null = null;
  for (const q of queries) {
    const items = await searchBooksByTitleAuthor(q.title, q.author, 3);
    if (items.length > 0) {
      picked = items[0];
      usedGoogleVolume =
        gbCandidates.find(
          (gb) =>
            gb.title.toLowerCase() === q.title.toLowerCase() ||
            gb.authors[0]?.toLowerCase() === (q.author || "").toLowerCase()
        ) ??
        gbCandidates[0] ??
        null;
      break;
    }
  }
  if (!picked) return null;

  const gb = usedGoogleVolume;
  return bookItemToMatch(picked, 2, {
    overview: gb?.description ?? "",
    pageCount: gb?.pageCount ?? picked.pageCount,
    publishers: gb?.publisher ? [gb.publisher] : [],
    publishDate: gb?.publishedDate ?? null,
    coverUrl: picked.coverImage || gb?.thumbnail || null,
  });
}

async function matchByTitleAuthor(
  book: ParsedGoodreadsBook
): Promise<GoodreadsBookMatch | null> {
  const title = book.cleanTitle || book.title;

  try {
    const candidates = await searchBooksByTitleAuthor(title, book.author, 3);
    const picked = pickVerifiedBook(candidates, book);
    if (picked) return bookItemToMatch(picked, 3);
  } catch {
    // fall through to free-text search
  }

  try {
    const res = await searchBooks(`${title} ${book.author}`.trim(), 1, 5);
    const picked = pickVerifiedBook(res.items, book);
    if (picked) return bookItemToMatch(picked, 3);
  } catch {
    // unmatched
  }
  return null;
}

/**
 * Resolve one Goodreads row against Open Library / Google Books.
 * Tier 1: ISBN. Tier 2: non-Latin bridge via Google Books + translation.
 * Tier 3: Open Library title + author search with author verification.
 */
export async function matchGoodreadsBook(
  book: ParsedGoodreadsBook
): Promise<GoodreadsBookMatch | null> {
  try {
    const byIsbn = await matchByIsbn(book);
    if (byIsbn) return byIsbn;
  } catch {
    // continue to next tier
  }
  try {
    const bridge = await matchNonLatinBridge(book);
    if (bridge) return bridge;
  } catch {
    // continue to next tier
  }
  return matchByTitleAuthor(book);
}

/** Convert a match + CSV row into the track_book payload; CSV edition data wins. */
export function toTrackBookInput(
  book: ParsedGoodreadsBook,
  match: GoodreadsBookMatch
): TrackBookInput {
  const csvAuthors = csvAuthorNames(book);
  const authors = match.authors.length > 0 ? match.authors : csvAuthors;
  const publisher = book.publisher?.trim();
  const pageCount = book.pageCount ?? match.pageCount ?? null;
  const bookFormat =
    normalizeBookFormat(book.binding) ?? match.bookFormat ?? null;
  const isbn = book.isbn13 ?? book.isbn ?? match.isbn ?? null;
  const publishDate = book.yearPublished
    ? String(book.yearPublished)
    : match.publishDate ?? null;
  const plannedPriority: PlannedPriority | null =
    book.status === "planned" ? book.plannedPriority ?? null : null;
  // Read books with a known page count should show as finished in the reader.
  const currentPage =
    book.status === "completed" && pageCount && pageCount > 0 ? pageCount : null;

  return {
    work_id: match.workId,
    title: match.title || book.cleanTitle || book.title,
    authors,
    year: book.yearPublished ?? match.year ?? null,
    overview: match.overview || null,
    genres: match.genres.length > 0 ? match.genres : ["Fiction"],
    themes: match.themes,
    rating: match.rating,
    cover_url: match.coverUrl,
    edition_id: match.editionId,
    isbn,
    book_format: bookFormat,
    edition_title: book.title || match.editionTitle || null,
    page_count: pageCount,
    publishers: publisher ? [publisher] : match.publishers,
    publish_date: publishDate,
    status: book.status,
    want_to_watch: book.status === "planned",
    planned_priority: plannedPriority,
    tier: book.tier ?? null,
    current_page: currentPage,
  };
}

export function hasDiaryEntry(book: ParsedGoodreadsBook): boolean {
  return Boolean(book.dateRead || book.review?.trim());
}

function datePrecisionFor(date: string | undefined): DatePrecision | null {
  if (!date) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return "day";
  if (/^\d{4}-\d{2}$/.test(date)) return "month";
  if (/^\d{4}$/.test(date)) return "year";
  return null;
}

/** Build a diary entry for a Goodreads row with a date read and/or review. */
export function toSaveEntryInput(
  mediaItemId: number,
  book: ParsedGoodreadsBook
): SaveEntryInput | null {
  if (!hasDiaryEntry(book)) return null;
  const review = book.review?.trim() || null;
  return {
    media_item_id: mediaItemId,
    status: book.status,
    logged_date: book.dateRead ?? null,
    date_precision: datePrecisionFor(book.dateRead),
    tier: book.tier ?? null,
    body: review,
    is_review: Boolean(review),
    has_spoilers: false,
  };
}

/** Book cover image URL suitable for preview <img> tags (Open Library fallback). */
export function matchCoverUrl(match: GoodreadsBookMatch): string | null {
  return match.coverUrl;
}

export const GOODREADS_IMPORT_CONCURRENCY = 4;

export async function ensureListForShelf(
  shelfName: string,
  existingLists: Array<{ id: number; name: string; list_type: string }>
): Promise<number> {
  const normalized = shelfName.trim();
  if (!normalized) throw new Error("Shelf name is empty");
  const found = existingLists.find(
    (list) =>
      list.list_type === "media" &&
      list.name.trim().toLowerCase() === normalized.toLowerCase()
  );
  if (found) return found.id;
  const created = await api.createCustomList({
    name: normalized,
    listMode: "standard",
    listType: "media",
  });
  existingLists.push({
    id: created.id,
    name: created.name,
    list_type: created.list_type,
  });
  return created.id;
}

export async function addBookToShelfList(listId: number, mediaItemId: number) {
  await api.addItemsToList(listId, [{ media_item_id: mediaItemId }]);
}
