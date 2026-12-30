import type { ReaderBlock } from "./pageStructure.ts";

/** One entry read from the PDF's embedded outline (bookmarks). */
export interface OutlineEntry {
  title: string;
  /** 1-based page number the entry jumps to. */
  page: number;
  /** 0-based nesting depth (0 = top-level chapter). */
  depth: number;
}

/** A user-created page bookmark stored per book in SQLite. */
export interface CustomBookmark {
  id: number;
  media_item_id: number;
  file_path: string;
  page: number;
  title: string;
  created_at: string;
  updated_at: string;
}

/** Row in the unified chapters list: embedded outline or custom bookmark. */
export interface ChapterRow {
  key: string;
  kind: "outline" | "bookmark";
  title: string;
  page: number;
  /** Indentation depth; outline entries keep their nesting, bookmarks sit at 0. */
  depth: number;
  bookmark?: CustomBookmark;
}

export const MAX_BOOKMARK_TITLE_LENGTH = 120;
export const MAX_OUTLINE_ENTRIES = 500;

function cleanTitle(raw: string): string {
  return (raw || "").replace(/\s+/g, " ").trim();
}

/** Trim/clean a bookmark title; falls back to "Page N" when empty. */
export function sanitizeBookmarkTitle(raw: string, page: number): string {
  const cleaned = cleanTitle(raw).slice(0, MAX_BOOKMARK_TITLE_LENGTH).trim();
  return cleaned || `Page ${Math.max(1, Math.floor(page))}`;
}

/** Default title for a new bookmark: the page heading, else "Page N". */
export function suggestBookmarkTitle(
  page: number,
  pageHeading?: string | null,
): string {
  return sanitizeBookmarkTitle(pageHeading ?? "", page);
}

/** Parse a manual page entry; returns null when invalid or outside 1..totalPages. */
export function parseBookmarkPage(
  raw: string,
  totalPages?: number | null,
): number | null {
  const trimmed = String(raw ?? "").trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(n) || n < 1) return null;
  const max = totalPages && totalPages > 0 ? Math.floor(totalPages) : Infinity;
  if (n > max) return null;
  return n;
}

/**
 * Drop invalid outline entries (missing/blank titles, pages outside the book)
 * and normalise depth to a non-negative integer, preserving traversal order.
 */
export function normalizeOutline(
  entries: OutlineEntry[],
  pageCount?: number | null,
): OutlineEntry[] {
  const maxPage = pageCount && pageCount > 0 ? Math.floor(pageCount) : undefined;
  const out: OutlineEntry[] = [];
  for (const entry of entries || []) {
    const title = cleanTitle(entry.title).slice(0, MAX_BOOKMARK_TITLE_LENGTH);
    const page = Math.floor(Number(entry.page));
    if (!title || !Number.isFinite(page) || page < 1) continue;
    if (maxPage !== undefined && page > maxPage) continue;
    const depth = Number.isFinite(entry.depth) ? Math.max(0, Math.floor(entry.depth)) : 0;
    out.push({ title, page, depth });
    if (out.length >= MAX_OUTLINE_ENTRIES) break;
  }
  return out;
}

/**
 * Build the unified chapter list: outline entries and custom bookmarks sorted
 * by page. On the same page outline entries come first (in their original
 * order), then bookmarks by creation/id order.
 */
export function mergeChapterRows(
  outline: OutlineEntry[],
  bookmarks: CustomBookmark[],
): ChapterRow[] {
  const rows: Array<ChapterRow & { order: number }> = [];
  let order = 0;
  for (const entry of outline) {
    rows.push({
      key: `outline-${order}`,
      kind: "outline",
      title: entry.title,
      page: entry.page,
      depth: entry.depth,
      order: order++,
    });
  }
  for (const bookmark of bookmarks) {
    rows.push({
      key: `bookmark-${bookmark.id}`,
      kind: "bookmark",
      title: bookmark.title,
      page: bookmark.page,
      depth: 0,
      bookmark,
      order: order++,
    });
  }
  rows.sort((a, b) => {
    if (a.page !== b.page) return a.page - b.page;
    if (a.kind !== b.kind) return a.kind === "outline" ? -1 : 1;
    return a.order - b.order;
  });
  return rows.map(({ order: _order, ...row }) => row);
}

/**
 * Index of the row that represents `currentPage`: the latest entry at or
 * before the page. At a shared page an outline entry wins over a bookmark,
 * and the shallowest/earliest outline entry wins among nested headings.
 * Returns -1 when no entry is at or before the page.
 */
export function activeChapterIndex(rows: ChapterRow[], currentPage: number): number {
  let best = -1;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.page > currentPage) continue;
    if (best === -1) {
      best = i;
      continue;
    }
    const cur = rows[best];
    if (row.page > cur.page) {
      best = i;
    } else if (row.page === cur.page) {
      if (cur.kind === "bookmark" && row.kind === "outline") {
        best = i;
      } else if (row.kind === cur.kind && row.kind === "outline") {
        if (row.depth < cur.depth) best = i;
      }
    }
  }
  return best;
}

/**
 * Fallback outline for PDFs without embedded bookmarks: collect headings
 * detected by the page classifier. Level-1 headings become top-level entries
 * and level-2 headings nest one level under them. Skips duplicate entries on
 * the same page and caps the total.
 */
export function buildHeadingOutline(
  pages: Array<{ page: number; blocks: Array<Pick<ReaderBlock, "kind" | "text" | "level">> }>,
): OutlineEntry[] {
  const out: OutlineEntry[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    const pageNumber = Math.floor(page.page);
    if (!Number.isFinite(pageNumber) || pageNumber < 1) continue;
    for (const block of page.blocks || []) {
      if (block.kind !== "heading") continue;
      const title = cleanTitle(block.text).slice(0, MAX_BOOKMARK_TITLE_LENGTH);
      if (!title) continue;
      const dedupe = `${pageNumber}:${title}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      out.push({ title, page: pageNumber, depth: block.level === 1 ? 0 : 1 });
      if (out.length >= MAX_OUTLINE_ENTRIES) return out;
    }
  }
  return out;
}
