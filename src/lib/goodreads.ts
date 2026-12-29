import type { Tier, TrackStatus } from "@/types";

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

export function cleanIsbnValue(raw?: string): string | undefined {
  if (!raw) return undefined;
  const stripped = raw
    .replace(/^="?|"?$/g, "")
    .replace(/[^0-9Xx]/g, "")
    .toUpperCase()
    .trim();
  return stripped.length >= 9 ? stripped : undefined;
}

export function cleanBookTitle(raw: string): string {
  if (!raw) return "";
  return raw.replace(/\s*[\(\[][^()\[\]]*#\d+[^()\[\]]*[\)\]]/gi, "").trim();
}

function mapGoodreadsRatingToTier(rating: number): Tier | undefined {
  if (rating >= 5) return "favorite";
  if (rating === 4) return "loved";
  if (rating === 3) return "liked";
  if (rating === 2) return "mixed";
  if (rating === 1) return "disliked";
  return undefined;
}

export function parseGoodreadsCSV(csvText: string): ParsedGoodreadsFile {
  if (!csvText?.trim()) {
    return { items: [], totalRows: 0, readCount: 0, currentlyReadingCount: 0, toReadCount: 0, ratedCount: 0 };
  }
  const rows = tokenizeCSV(csvText);
  if (rows.length < 2) {
    return { items: [], totalRows: 0, readCount: 0, currentlyReadingCount: 0, toReadCount: 0, ratedCount: 0 };
  }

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
    const title = (idxTitle >= 0 ? r[idxTitle] : "")?.trim();
    if (!title) continue;

    const shelf = ((idxShelf >= 0 ? r[idxShelf] : "") || "to-read").trim().toLowerCase();
    let status: TrackStatus = "planned";
    if (shelf === "read") {
      status = "completed";
      readCount++;
    } else if (shelf === "currently-reading") {
      status = "in_progress";
      currentlyReadingCount++;
    } else if (shelf === "to-read") {
      status = "planned";
      toReadCount++;
    } else if (shelf === "did-not-finish" || shelf === "dnf") {
      status = "dropped";
    } else {
      toReadCount++;
    }

    const myRating = Number(idxRating >= 0 ? r[idxRating] : 0) || 0;
    if (myRating > 0) ratedCount++;

    const parseIntOpt = (idx: number) => {
      if (idx < 0) return undefined;
      const n = parseInt(r[idx], 10);
      return Number.isFinite(n) && n > 0 ? n : undefined;
    };

    items.push({
      bookId: (idxId >= 0 ? r[idxId] : "") || `${i}`,
      title,
      cleanTitle: cleanBookTitle(title),
      author: (idxAuthor >= 0 ? r[idxAuthor] : "")?.trim() || "Unknown Author",
      additionalAuthors: idxAddAuthors >= 0 ? r[idxAddAuthors]?.trim() || undefined : undefined,
      isbn: cleanIsbnValue(idxIsbn >= 0 ? r[idxIsbn] : undefined),
      isbn13: cleanIsbnValue(idxIsbn13 >= 0 ? r[idxIsbn13] : undefined),
      myRating,
      tier: mapGoodreadsRatingToTier(myRating),
      publisher: idxPublisher >= 0 ? r[idxPublisher]?.trim() || undefined : undefined,
      binding: idxBinding >= 0 ? r[idxBinding]?.trim() || undefined : undefined,
      pageCount: parseIntOpt(idxPages),
      yearPublished: parseIntOpt(idxYear),
      originalPublicationYear: parseIntOpt(idxOrigYear),
      dateRead: idxDateRead >= 0 ? r[idxDateRead]?.trim().replace(/\//g, "-") || undefined : undefined,
      dateAdded: idxDateAdded >= 0 ? r[idxDateAdded]?.trim().replace(/\//g, "-") || undefined : undefined,
      exclusiveShelf: shelf,
      status,
      bookshelves:
        idxShelves >= 0 && r[idxShelves]
          ? r[idxShelves].split(",").map((s) => s.trim()).filter(Boolean)
          : [],
      review: idxReview >= 0 ? r[idxReview]?.trim() || undefined : undefined,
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
