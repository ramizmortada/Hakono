import type { PlannedPriority, Tier, TrackStatus } from "@/types";

export interface ParsedGoodreadsBook {
  bookId: string;
  title: string;
  cleanTitle: string;
  author: string;
  additionalAuthors?: string;
  isbn?: string;
  isbn13?: string;
  myRating: number;
  tier?: Tier;
  publisher?: string;
  binding?: string;
  pageCount?: number;
  yearPublished?: number;
  originalPublicationYear?: number;
  dateRead?: string;
  dateAdded?: string;
  exclusiveShelf: string;
  status: TrackStatus;
  plannedPriority?: PlannedPriority;
  bookshelves: string[];
  review?: string;
}

export interface ParsedGoodreadsFile {
  items: ParsedGoodreadsBook[];
  totalRows: number;
  readCount: number;
  currentlyReadingCount: number;
  toReadCount: number;
  ratedCount: number;
}

function tokenizeCSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim() !== "")) rows.push(row);
  }
  return rows;
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Strip Excel's sandboxed formula wrapper (e.g. =""0439708184"") and punctuation. */
export function cleanIsbnValue(raw?: string): string | undefined {
  if (!raw) return undefined;
  const stripped = raw
    .trim()
    .replace(/^=?"?|"?$/g, "")
    .replace(/[^0-9Xx]/g, "")
    .toUpperCase();
  return stripped.length >= 9 ? stripped : undefined;
}

/**
 * Goodreads titles often carry a series suffix, including localized names such
 * as "(روبرت لانغدون، #2)". Strip anything bracketed that contains a #number.
 */
export function cleanBookTitle(raw: string): string {
  if (!raw) return "";
  return collapseWhitespace(
    raw.replace(/\s*[\(\[][^()\[\]]*#\d+[^()\[\]]*[\)\]]/gi, " ")
  );
}

function mapGoodreadsRatingToTier(rating: number): Tier | undefined {
  if (rating >= 5) return "favorite";
  if (rating === 4) return "loved";
  if (rating === 3) return "liked";
  if (rating === 2) return "mixed";
  if (rating === 1) return "disliked";
  return undefined;
}

/** Normalize Goodreads date fields ("2020/12/31", "2020/12", "2020") to ISO-ish. */
export function normalizeGoodreadsDate(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parts = trimmed.replace(/\//g, "-").split("-");
  const year = parts[0]?.match(/^\d{4}$/)?.[0];
  if (!year) return undefined;
  const monthRaw = parts[1]?.match(/^\d{1,2}$/)?.[0];
  if (!monthRaw) return year;
  const month = monthRaw.padStart(2, "0");
  const dayRaw = parts[2]?.match(/^\d{1,2}$/)?.[0];
  if (!dayRaw) return `${year}-${month}`;
  return `${year}-${month}-${dayRaw.padStart(2, "0")}`;
}

function parseShelves(raw?: string): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(",")) {
    const shelf = collapseWhitespace(part);
    if (!shelf) continue;
    const key = shelf.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(shelf);
  }
  return result;
}

function shelfHasNext(shelves: string[]): boolean {
  return shelves.some((shelf) => /\bnext\b/i.test(shelf));
}

export function parseGoodreadsCSV(csvText: string): ParsedGoodreadsFile {
  const empty: ParsedGoodreadsFile = {
    items: [],
    totalRows: 0,
    readCount: 0,
    currentlyReadingCount: 0,
    toReadCount: 0,
    ratedCount: 0,
  };
  if (!csvText?.trim()) return empty;
  const rows = tokenizeCSV(csvText);
  if (rows.length < 2) return empty;

  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const col = (name: string) => headers.indexOf(name);

  const idxId = col("book id");
  const idxTitle = col("title");
  const idxAuthor = col("author");
  const idxAddAuthors = col("additional authors");
  const idxIsbn = col("isbn");
  const idxIsbn13 = col("isbn13");
  const idxRating = col("my rating");
  const idxPublisher = col("publisher");
  const idxBinding = col("binding");
  const idxPages = col("number of pages");
  const idxYear = col("year published");
  const idxOrigYear = col("original publication year");
  const idxDateRead = col("date read");
  const idxDateAdded = col("date added");
  const idxShelf = col("exclusive shelf");
  const idxShelves = col("bookshelves");
  const idxReview = col("my review");

  const items: ParsedGoodreadsBook[] = [];
  let readCount = 0;
  let currentlyReadingCount = 0;
  let toReadCount = 0;
  let ratedCount = 0;

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const rawTitle = collapseWhitespace(idxTitle >= 0 ? r[idxTitle] ?? "" : "");
    if (!rawTitle) continue;

    const shelf = collapseWhitespace(
      (idxShelf >= 0 ? r[idxShelf] : "") || "to-read"
    ).toLowerCase();
    const bookshelves = parseShelves(idxShelves >= 0 ? r[idxShelves] : undefined);

    let status: TrackStatus = "planned";
    let plannedPriority: PlannedPriority | undefined;
    if (shelf === "read") {
      status = "completed";
      readCount++;
    } else if (shelf === "currently-reading") {
      status = "in_progress";
      currentlyReadingCount++;
    } else if (shelf === "did-not-finish" || shelf === "dnf") {
      status = "dropped";
    } else if (shelf === "to-read") {
      status = "planned";
      toReadCount++;
      if (shelfHasNext(bookshelves)) plannedPriority = "up_next";
    } else {
      status = "planned";
      toReadCount++;
      if (shelfHasNext(bookshelves)) plannedPriority = "up_next";
    }

    const myRating = Number(idxRating >= 0 ? r[idxRating] : 0) || 0;
    if (myRating > 0) ratedCount++;

    const parseIntOpt = (idx: number) => {
      if (idx < 0) return undefined;
      const n = parseInt(r[idx], 10);
      return Number.isFinite(n) && n > 0 ? n : undefined;
    };

    const authorRaw = collapseWhitespace(idxAuthor >= 0 ? r[idxAuthor] ?? "" : "");
    const additionalRaw = collapseWhitespace(
      idxAddAuthors >= 0 ? r[idxAddAuthors] ?? "" : ""
    );

    items.push({
      bookId: collapseWhitespace(idxId >= 0 ? r[idxId] ?? "" : "") || `${i}`,
      title: rawTitle,
      cleanTitle: cleanBookTitle(rawTitle),
      author: authorRaw || "Unknown Author",
      additionalAuthors: additionalRaw || undefined,
      isbn: cleanIsbnValue(idxIsbn >= 0 ? r[idxIsbn] : undefined),
      isbn13: cleanIsbnValue(idxIsbn13 >= 0 ? r[idxIsbn13] : undefined),
      myRating,
      tier: mapGoodreadsRatingToTier(myRating),
      publisher: idxPublisher >= 0 ? collapseWhitespace(r[idxPublisher] ?? "") || undefined : undefined,
      binding: idxBinding >= 0 ? collapseWhitespace(r[idxBinding] ?? "") || undefined : undefined,
      pageCount: parseIntOpt(idxPages),
      yearPublished: parseIntOpt(idxYear),
      originalPublicationYear: parseIntOpt(idxOrigYear),
      dateRead: idxDateRead >= 0 ? normalizeGoodreadsDate(r[idxDateRead]) : undefined,
      dateAdded: idxDateAdded >= 0 ? normalizeGoodreadsDate(r[idxDateAdded]) : undefined,
      exclusiveShelf: shelf,
      status,
      plannedPriority,
      bookshelves,
      review: idxReview >= 0 ? (r[idxReview] ?? "").trim() || undefined : undefined,
    });
  }

  return {
    items,
    totalRows: items.length,
    readCount,
    currentlyReadingCount,
    toReadCount,
    ratedCount,
  };
}
