import { hasUsableEmbeddedText } from "./ocrEngine.ts";

/**
 * One visual line extracted from a PDF page with just enough geometry to
 * classify it (heading, list, quote, footnote, body) without guessing from
 * plain text alone. All coordinates are in PDF points; `top`/`bottom` are
 * measured from the top edge of the page.
 */
export interface PdfTextLine {
  text: string;
  fontSize: number;
  bold: boolean;
  x: number;
  right: number;
  top: number;
  bottom: number;
}

export interface PdfPageTextLayout {
  lines: PdfTextLine[];
  pageWidth: number;
  pageHeight: number;
  /** Left edge of the text column beside graphic bullets, when any exist. */
  listColumnX?: number;
}

export type ReaderBlockKind =
  | "heading"
  | "paragraph"
  | "quote"
  | "list-item"
  | "footnote";

export interface ReaderBlock {
  kind: ReaderBlockKind;
  text: string;
  /** Headings only: 1 = large title, 2 = section heading. */
  level?: 1 | 2;
  /** List items only: the bullet or number marker as printed. */
  marker?: string;
  /** Paragraphs only: continues a list item from the previous page. */
  continuation?: boolean;
  /** Quotes only: attribution line printed directly under the quotation. */
  attribution?: string;
}

/** Page indexes to sample when deciding whether a PDF has selectable text. */
export function samplePageIndexes(pageCount: number, maxSamples = 8): number[] {
  if (pageCount <= 0) return [];
  if (pageCount <= maxSamples) {
    return Array.from({ length: pageCount }, (_, i) => i);
  }
  const out = new Set<number>();
  for (let i = 0; i < maxSamples; i++) {
    out.add(Math.round((i * (pageCount - 1)) / (maxSamples - 1)));
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * Decide whether a PDF is a scanned/image book. Samples pages spread across
 * the book and checks their embedded text; a book is treated as scanned when
 * no sampled page has usable text. An unreadable page counts as no text.
 */
export async function detectScannedPdf(
  pageCount: number,
  extractText: (pageIndex: number) => Promise<string>,
): Promise<boolean> {
  const samples = samplePageIndexes(pageCount);
  if (samples.length === 0) return false;
  let readable = 0;
  for (const idx of samples) {
    try {
      const raw = await extractText(idx);
      if (hasUsableEmbeddedText(raw)) readable++;
    } catch {
      // An unreadable page is treated as having no usable text.
    }
  }
  return readable / samples.length < 0.5;
}

function normalizeText(raw: string): string {
  let t = raw || "";
  try {
    t = t.normalize("NFKC");
  } catch {
    // keep raw text when NFKC is unavailable
  }
  // Symbol/Wingdings bullets are stored as private-use glyphs in many PDFs;
  // map the common ones to a real bullet so list markers render.
  t = t.replace(/[\uF06E\uF076\uF09F\uF0A7\uF0A8\uF0B0\uF0B7\uF0D7\uF0D8\uF0E0\uF0FC]/g, "•");
  // Drop stray PDF control codes that are not whitespace.
  t = t.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
  return t.replace(/\s+/g, " ").trim();
}

function charWeight(text: string): number {
  return text.replace(/\s+/g, "").length;
}

/** Most common font size on the page, weighted by how much text uses it. */
function bodyFontSize(lines: PdfTextLine[]): number {
  const longLines = lines.filter((l) => charWeight(l.text) >= 12);
  const source = longLines.length > 0 ? longLines : lines;
  if (source.length === 0) return 12;
  const pairs = source
    .map((l) => ({ size: l.fontSize, weight: charWeight(l.text) }))
    .sort((a, b) => a.size - b.size);
  const total = pairs.reduce((sum, p) => sum + p.weight, 0);
  if (total === 0) return pairs[0].size;
  let acc = 0;
  for (const p of pairs) {
    acc += p.weight;
    if (acc >= total / 2) return p.size;
  }
  return pairs[pairs.length - 1].size;
}

// Symbol bullets do not always have a space after them; dash/number markers
// do, so ordinary words and decimals are not mistaken for list items.
const SYMBOL_BULLET_RE = /^([•·◦▪▫‣⁃∙●○■□▸▹►▻➤➢✓✔])\s*/u;
const DASH_BULLET_RE = /^([-–—*])\s+/u;
const NUMBERED_RE = /^(\(?\d{1,3}[.)\]]|\(\d{1,3}\)|[٠-٩]{1,3}[.)\]]|\([٠-٩]{1,3}\)|[a-zA-Z][.)])\s+/u;
const QUOTE_OPEN_RE = /^[«"“„]/;
const QUOTE_CLOSE_RE = /[»"”“]/;

function listMarkerOf(text: string): { marker: string; rest: string } | null {
  const symbol = text.match(SYMBOL_BULLET_RE);
  if (symbol) {
    const rest = text.slice(symbol[0].length).trim();
    if (!rest) return null;
    // Render every symbol bullet as one clean bullet; the glyph printed in the
    // PDF (squares, diamonds, Wingdings) is not guaranteed to exist in the
    // reader font and can show as a missing-glyph box.
    return { marker: "•", rest };
  }
  const dash = text.match(DASH_BULLET_RE);
  if (dash) {
    const rest = text.slice(dash[0].length).trim();
    if (!rest) return null;
    return { marker: dash[1], rest };
  }
  const numbered = text.match(NUMBERED_RE);
  if (numbered) {
    const rest = text.slice(numbered[0].length).trim();
    if (!rest) return null;
    return { marker: numbered[0].trim(), rest };
  }
  return null;
}

function startsQuote(text: string): boolean {
  return QUOTE_OPEN_RE.test(text) && text.length > 1;
}

/** Whether a quote opened earlier on this page closes within this line. */
function quoteClosesOnLine(text: string): boolean {
  const withoutOpen = text.replace(QUOTE_OPEN_RE, "");
  return QUOTE_CLOSE_RE.test(withoutOpen);
}

function isHeadingLine(line: PdfTextLine, bodySize: number): boolean {
  const text = line.text;
  if (!text || text.length > 140) return false;
  if (line.fontSize >= bodySize * 1.16) return true;
  if (line.bold && line.fontSize >= bodySize * 1.02 && text.length <= 90) {
    // A bold full sentence ending in punctuation is emphasized body text.
    return text.length <= 60 || !/[.!?؟。]\s*$/.test(text);
  }
  return false;
}

function joinLineText(existing: string, next: string): string {
  if (!existing) return next;
  if (existing.endsWith("-") && !existing.endsWith(" -")) {
    return existing.slice(0, -1) + next;
  }
  return `${existing} ${next}`;
}

type LineClass = "heading" | "paragraph" | "quote" | "list" | "footnote";

interface ClassifiedLine extends PdfTextLine {
  cls: LineClass;
  marker?: string;
  continuation?: boolean;
}

/**
 * Turn geometric PDF lines into styled reader blocks: headings (large or
 * bold short lines), bullet/numbered list items, quotations (leading quote
 * marks or indented blocks), footnotes (clearly smaller text) and body
 * paragraphs (wrapped lines joined, hyphenation repaired). Works for any
 * script because it relies on geometry and universal list/quote punctuation.
 */
export function buildReaderBlocks(layout: PdfPageTextLayout): ReaderBlock[] {
  const pageHeight = layout.pageHeight || 792;
  const lines: PdfTextLine[] = [];
  for (const raw of layout.lines) {
    const text = normalizeText(raw.text);
    if (!text) continue;
    const isPageNumber =
      /^[0-9٠-٩]{1,4}$/.test(text) &&
      (raw.top < pageHeight * 0.08 || raw.bottom > pageHeight * 0.92);
    if (isPageNumber) continue;
    lines.push({ ...raw, text });
  }
  if (lines.length === 0) return [];

  // A dash attribution marker sometimes extracts as its own tiny line beside
  // the author name (e.g. "Buckminster Fuller" + "—"); fold it back into one
  // attribution line before geometry-based classification.
  const dashOnly = /^[—–―-]$/;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!dashOnly.test(line.text)) continue;
    const overlapsBaseline = (n: PdfTextLine | undefined) => {
      if (!n || dashOnly.test(n.text)) return false;
      const overlap = Math.min(line.bottom, n.bottom) - Math.max(line.top, n.top);
      const minHeight = Math.max(0.5, Math.min(line.bottom - line.top, n.bottom - n.top));
      const gapX = Math.max(line.x, n.x) - Math.min(line.right, n.right);
      return overlap / minHeight >= 0.2 && gapX <= n.fontSize * 2.5;
    };
    const neighborBefore = overlapsBaseline(lines[i - 1]) ? lines[i - 1] : undefined;
    const neighborAfter = !neighborBefore && overlapsBaseline(lines[i + 1]) ? lines[i + 1] : undefined;
    const neighbor = neighborBefore ?? neighborAfter;
    if (!neighbor) continue;
    const merged: PdfTextLine = {
      ...neighbor,
      text: `${line.text} ${neighbor.text}`,
      x: Math.min(line.x, neighbor.x),
      right: Math.max(line.right, neighbor.right),
      top: Math.min(line.top, neighbor.top),
      bottom: Math.max(line.bottom, neighbor.bottom),
    };
    lines.splice(i, 1);
    const at = neighborBefore ? i - 1 : i;
    lines[at] = merged;
    i = Math.max(-1, at - 1);
  }

  // A bullet glyph that sits slightly off the first text line can be extracted
  // as a line of its own; fold it into the following line of text.
  const markerOnly = /^[•·◦▪▫‣⁃∙●○■□▸▹►▻➤➢✓✔]$/u;
  const merged: PdfTextLine[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const next = lines[i + 1];
    if (
      next &&
      markerOnly.test(line.text) &&
      !markerOnly.test(next.text) &&
      next.top - line.bottom <= Math.max(line.fontSize, next.fontSize, 12) * 2.5
    ) {
      merged.push({
        ...next,
        text: `${line.text} ${next.text}`,
        top: Math.min(line.top, next.top),
        right: Math.max(line.right, next.right),
      });
      i++;
      continue;
    }
    merged.push(line);
  }
  lines.length = 0;
  lines.push(...merged);

  const bodySize = bodyFontSize(lines);
  const bodyLines = lines.filter(
    (l) => Math.abs(l.fontSize - bodySize) <= bodySize * 0.12 && charWeight(l.text) >= 12,
  );
  const marginSource = bodyLines.length > 0 ? bodyLines : lines;
  const bodyLeft = Math.min(...marginSource.map((l) => l.x));
  const bodyRight = Math.max(...marginSource.map((l) => l.right));

  // First pass: classify everything that does not depend on surrounding
  // lines (headings, footnotes, list markers, and list continuations).
  type BaseClass = "heading" | "footnote" | "list" | "list-cont" | "paragraph";
  const base: BaseClass[] = new Array(lines.length);
  const bulletColumnX = layout.listColumnX;
  // Quote columns sit a few points left of the list column, so this tolerance
  // must stay tight (list lines vary by well under a point in practice).
  const sameColumn = (a: number, b: number) =>
    Math.abs(a - b) <= Math.max(bodySize * 0.12, 1.5);
  let listIndent: number | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const similarToBody = Math.abs(line.fontSize - bodySize) <= bodySize * 0.15;

    if (isHeadingLine(line, bodySize)) {
      base[i] = "heading";
      listIndent = null;
      continue;
    }
    if (line.fontSize <= bodySize * 0.86 && line.fontSize > 0) {
      base[i] = "footnote";
      listIndent = null;
      continue;
    }
    const marker = listMarkerOf(line.text);
    if (marker) {
      base[i] = "list";
      listIndent = line.x;
      continue;
    }
    // Wrapped lines of a numbered or bulleted item hang to the right of the
    // marker, so allow the item's text column to sit up to a marker's width
    // to the right of the line that carries the marker.
    const onListColumn =
      similarToBody &&
      ((listIndent !== null &&
        line.x >= listIndent - Math.max(bodySize * 0.1, 1.5) &&
        line.x <= listIndent + bodySize * 1.6) ||
        (bulletColumnX !== undefined && sameColumn(line.x, bulletColumnX)));
    if (onListColumn) {
      base[i] = "list-cont";
      continue;
    }
    if (Math.abs(line.x - bodyLeft) <= bodySize * 0.35) listIndent = null;
    base[i] = "paragraph";
  }

  // Small-print attribution lines under a quotation sit indented from the
  // text column and, unlike real page-bottom footnotes, follow the quote
  // immediately. They belong to the quote, not to the footnote group.
  const isAttributionLine = (line: PdfTextLine) =>
    line.fontSize <= bodySize * 0.86 &&
    line.fontSize > 0 &&
    line.x - bodyLeft >= bodySize * 1.2;

  // A page that opens inside a list item continues at the list's text column
  // (about 1.5em in), not at the body margin. The rest of the reader has no
  // memory of the previous page, so recognise this from the opening geometry:
  // either the line matches the graphic/marker list column, the opening run
  // reaches the right margin, or it starts mid-sentence in lowercase.
  const continuation = new Array<boolean>(lines.length).fill(false);
  const listLikeInset = bodySize * 1.42;
  const isListIndented = (line: PdfTextLine) => line.x - bodyLeft >= listLikeInset;
  const markerColumns: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (base[i] === "list" && lines[i].x - bodyLeft >= bodySize * 0.9) {
      markerColumns.push(lines[i].x);
    }
  }
  const atKnownListColumn = (x: number) =>
    (bulletColumnX !== undefined && sameColumn(x, bulletColumnX)) ||
    markerColumns.some((mx) => Math.abs(x - mx) <= Math.max(bodySize * 0.12, 1.5));
  const firstBase = base[0];
  const openingAtListColumn =
    lines.length > 0 && atKnownListColumn(lines[0].x);
  if (
    lines.length > 0 &&
    (firstBase === "paragraph" || firstBase === "list-cont") &&
    (openingAtListColumn || isListIndented(lines[0]))
  ) {
    const openingX = lines[0].x;
    const openingRun: number[] = [0];
    let j = 1;
    while (
      j < lines.length &&
      (base[j] === "paragraph" || base[j] === "list-cont") &&
      (openingAtListColumn || isListIndented(lines[j])) &&
      Math.abs(lines[j].x - openingX) <= bodySize * 0.5 &&
      lines[j].top - lines[j - 1].bottom <= bodySize * 0.85
    ) {
      openingRun.push(j);
      j++;
    }
    const reachesRight = openingRun.some(
      (k) => bodyRight - lines[k].right <= bodySize * 0.5,
    );
    const startsLowercase = /^[a-zà-ÿ]/.test(lines[0].text);
    if (openingAtListColumn || reachesRight || startsLowercase) {
      for (const k of openingRun) {
        continuation[k] = true;
        base[k] = "list-cont";
      }
    }
  }

  // Second pass: block quotes are detected as blocks, never as single lines.
  // A quotation is a contiguous region of body lines that stays clear of the
  // RIGHT body margin on every line (the extra right inset is what separates
  // a quote from an indented list continuation or a first-line-indent
  // paragraph, whose full lines still reach the right margin) and whose lines
  // are all inset from the LEFT margin. Left edges may vary inside a quote
  // (dialogue speakers, poem stanzas), but every line is right-inset.
  const isQuote = new Array<boolean>(lines.length).fill(false);
  const minLeftInset = Math.max(bodySize * 0.9, 6);
  const minRightInset = Math.max(bodySize * 0.75, 5);
  const isInsetLine = (line: PdfTextLine) =>
    line.x - bodyLeft >= minLeftInset && bodyRight - line.right >= minRightInset;
  let scan = 0;
  while (scan < lines.length) {
    if (base[scan] !== "paragraph" || !isInsetLine(lines[scan])) {
      scan++;
      continue;
    }
    const run: number[] = [scan];
    let j = scan + 1;
    while (
      j < lines.length &&
      base[j] === "paragraph" &&
      isInsetLine(lines[j]) &&
      lines[j].top - lines[j - 1].bottom <= bodySize * 0.9
    ) {
      run.push(j);
      j++;
    }

    // A page can open mid-sentence inside indented or story text. A lowercase
    // fragment on the very first line continues the previous page, not a quote.
    const midSentenceOpening =
      run[0] === 0 && /^[a-zà-ÿ]/.test(lines[run[0]].text);
    let quote = run.length >= 2 && !midSentenceOpening;
    if (!quote && !midSentenceOpening) {
      const line = lines[run[0]];
      const prev = run[0] > 0 ? lines[run[0] - 1] : null;
      // A single-line epigraph is still isolated when the next thing under it
      // is its attribution line.
      let nextIdx = run[run.length - 1] + 1;
      while (nextIdx < lines.length && isAttributionLine(lines[nextIdx])) {
        nextIdx++;
      }
      const next = nextIdx < lines.length ? lines[nextIdx] : null;
      const gapBefore = prev ? line.top - prev.bottom : Infinity;
      const gapAfter = next ? next.top - line.bottom : Infinity;
      const isolated = gapBefore >= bodySize && gapAfter >= bodySize * 0.9;
      const marked = startsQuote(line.text) && quoteClosesOnLine(line.text);
      quote = isolated || marked;
    }
    if (quote) {
      for (const k of run) isQuote[k] = true;
    }
    scan = j;
  }

  const classified: ClassifiedLine[] = lines.map((line, i) => {
    const kind = base[i];
    if (kind === "list") {
      const marker = listMarkerOf(line.text)!;
      return { ...line, cls: "list", marker: marker.marker, text: marker.rest };
    }
    if (isQuote[i]) return { ...line, cls: "quote" };
    if (kind === "list-cont") {
      return { ...line, cls: "paragraph", continuation: continuation[i] };
    }
    return { ...line, cls: kind };
  });

  const blocks: ReaderBlock[] = [];
  interface OpenBlock {
    kind: ReaderBlockKind;
    text: string;
    level?: 1 | 2;
    marker?: string;
    attribution?: string;
    continuation?: boolean;
    fontSize: number;
    lastBottom: number;
    indentX: number;
  }
  let cur: OpenBlock | null = null;

  const flush = () => {
    if (!cur || !cur.text.trim()) {
      cur = null;
      return;
    }
    const block: ReaderBlock = { kind: cur.kind, text: cur.text.trim() };
    if (cur.kind === "heading") block.level = cur.level ?? 2;
    if (cur.kind === "list-item" && cur.marker) block.marker = cur.marker;
    if (cur.kind === "quote" && cur.attribution?.trim()) {
      block.attribution = cur.attribution.trim();
    }
    if (cur.kind === "paragraph" && cur.continuation) block.continuation = true;
    blocks.push(block);
    cur = null;
  };

  for (const line of classified) {
    const startBlock = (
      kind: ReaderBlockKind,
      extra: Partial<OpenBlock> = {},
    ): OpenBlock => ({
      kind,
      text: line.text,
      fontSize: line.fontSize,
      lastBottom: line.bottom,
      indentX: line.x,
      ...extra,
    });

    if (line.cls === "heading") {
      const level: 1 | 2 = line.fontSize >= bodySize * 1.45 ? 1 : 2;
      if (
        cur &&
        cur.kind === "heading" &&
        cur.level === level &&
        Math.abs(cur.fontSize - line.fontSize) <= bodySize * 0.1
      ) {
        cur.text = joinLineText(cur.text, line.text);
        cur.lastBottom = line.bottom;
      } else {
        flush();
        cur = startBlock("heading", { level });
      }
      continue;
    }

    if (line.cls === "footnote") {
      if (
        cur &&
        cur.kind === "quote" &&
        isAttributionLine(line) &&
        line.top - cur.lastBottom <= bodySize * 1.25
      ) {
        cur.attribution = cur.attribution
          ? joinLineText(cur.attribution, line.text)
          : line.text;
        cur.lastBottom = line.bottom;
        continue;
      }
      if (cur && cur.kind === "footnote") {
        cur.text = joinLineText(cur.text, line.text);
        cur.lastBottom = line.bottom;
      } else {
        flush();
        cur = startBlock("footnote");
      }
      continue;
    }

    if (line.cls === "list") {
      flush();
      cur = startBlock("list-item", { marker: line.marker });
      continue;
    }

    if (line.cls === "quote") {
      const quoteGap = cur ? line.top - cur.lastBottom : 0;
      if (cur && cur.kind === "quote" && quoteGap <= Math.max(bodySize, 12)) {
        cur.text = joinLineText(cur.text, line.text);
        cur.lastBottom = line.bottom;
      } else {
        flush();
        cur = startBlock("quote");
      }
      continue;
    }

    // A wrapped line directly under a list item stays part of that item.
    if (
      cur &&
      cur.kind === "list-item" &&
      line.x >= cur.indentX - bodySize * 0.25 &&
      line.top - cur.lastBottom <= Math.max(line.fontSize, bodySize) * 1.4
    ) {
      cur.text = joinLineText(cur.text, line.text);
      cur.lastBottom = line.bottom;
      continue;
    }

    const gap = cur ? line.top - cur.lastBottom : 0;
    const sameParagraph =
      cur !== null &&
      cur.kind === "paragraph" &&
      Boolean(cur.continuation) === Boolean(line.continuation) &&
      Math.abs(cur.fontSize - line.fontSize) <= bodySize * 0.12 &&
      gap <= Math.max(cur.fontSize, bodySize) * 0.85;
    if (sameParagraph && cur) {
      cur.text = joinLineText(cur.text, line.text);
      cur.lastBottom = line.bottom;
    } else {
      flush();
      cur = startBlock(
        "paragraph",
        line.continuation ? { continuation: true } : {},
      );
    }
  }
  flush();

  // On a page that holds nothing but an epigraph and its attribution there
  // is no body-margin line to measure, so block-quote geometry cannot fire.
  // A paragraph immediately followed by a dash attribution is that epigraph.
  const finalized: ReaderBlock[] = [];
  for (const block of blocks) {
    const prev = finalized[finalized.length - 1];
    if (
      block.kind === "footnote" &&
      /^[—–―-]\s*\S/.test(block.text) &&
      prev?.kind === "paragraph"
    ) {
      prev.kind = "quote";
      prev.attribution = block.text;
      continue;
    }
    finalized.push(block);
  }
  return finalized;
}

/**
 * Whether a single page's embedded text can be shown in the reader: rejects
 * empty pages, Arabic presentation forms, and reversed/glued Arabic, while
 * still accepting short title or heading-only pages.
 */
export function isReadableEmbeddedText(raw: string): boolean {
  const text = (raw || "").replace(/\s+/g, " ").trim();
  if (!text) return false;
  if (/[\uFB50-\uFDFF\uFE70-\uFEFF]/.test(text)) return false;
  if (text.replace(/\s+/g, "").length > 20) return hasUsableEmbeddedText(text);
  return true;
}

/** Plain-text fallback used when a page has no usable geometric lines. */
export function textToParagraphBlocks(raw: string): ReaderBlock[] {
  let text = (raw || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  try {
    text = text.normalize("NFKC");
  } catch {
    // keep raw text
  }
  text = text.trim();
  if (!text) return [];
  return text
    .split(/\n{2,}/)
    .map((part) => part.replace(/[ \t]*\n[ \t]*/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .map((part) => ({ kind: "paragraph" as const, text: part }));
}
