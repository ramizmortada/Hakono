// DOM text map used by read-aloud highlighting (TXT/EPUB/PDF reflow).
// Text nodes are collected in document order with a newline inserted at block
// boundaries. The same walker builds the plain text TTS sentences come from,
// so sentence offsets translate directly into DOM Ranges.

export const BLOCK_TAGS: ReadonlySet<string> = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DD",
  "DIV",
  "DL",
  "DT",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "TABLE",
  "TR",
  "UL",
]);

const SKIP_TAGS: ReadonlySet<string> = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG"]);

export interface DomTextSegment {
  node: Text;
  /** Offset of the text node's first character in `DomTextMap.text`. */
  start: number;
  /** Exclusive end offset. */
  end: number;
}

export interface DomTextMap {
  text: string;
  segments: DomTextSegment[];
}

export const TTS_SENTENCE_HIGHLIGHT = "wf-tts-sentence";
export const TTS_WORD_HIGHLIGHT = "wf-tts-word";

/** Walk a rendered (or parsed) DOM subtree and build its text + offset map. */
export function extractDomText(root: Node): DomTextMap {
  const parts: string[] = [];
  let length = 0;
  const segments: DomTextSegment[] = [];
  let pendingBreak = false;

  const appendNewlineIfPending = () => {
    if (!pendingBreak) return;
    pendingBreak = false;
    if (length === 0) return;
    if (parts.length > 0 && parts[parts.length - 1].endsWith("\n")) return;
    parts.push("\n");
    length += 1;
  };

  const visit = (node: Node) => {
    if (node.nodeType === 3) {
      const textNode = node as Text;
      const data = textNode.data;
      if (!data) return;
      appendNewlineIfPending();
      const start = length;
      parts.push(data);
      length += data.length;
      segments.push({ node: textNode, start, end: length });
      return;
    }
    if (node.nodeType === 1) {
      const el = node as Element;
      const tag = (el.tagName || "").toUpperCase();
      if (SKIP_TAGS.has(tag)) return;
      if (tag === "BR") {
        parts.push("\n");
        length += 1;
        pendingBreak = false;
        return;
      }
      const isBlock = BLOCK_TAGS.has(tag);
      if (isBlock) appendNewlineIfPending();
      const children = el.childNodes;
      for (let i = 0; i < children.length; i += 1) visit(children[i]);
      if (isBlock) pendingBreak = true;
      return;
    }
    if (node.nodeType === 9 || node.nodeType === 11) {
      const children = node.childNodes;
      for (let i = 0; i < children.length; i += 1) visit(children[i]);
    }
  };

  visit(root);
  return { text: parts.join(""), segments };
}

/** Build a DOM Range covering `[start, end)` in the mapped text, or null. */
export function rangeForOffsets(
  map: DomTextMap,
  start: number,
  end: number,
  ownerDoc?: Document,
): Range | null {
  if (!(end > start)) return null;
  let first: DomTextSegment | null = null;
  let last: DomTextSegment | null = null;
  for (const seg of map.segments) {
    if (seg.end <= start || seg.start >= end) continue;
    if (!first) first = seg;
    last = seg;
  }
  if (!first || !last) return null;
  const doc = ownerDoc ?? first.node.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  if (!doc) return null;
  const range = doc.createRange();
  const firstOffset = Math.max(0, Math.min(first.node.data.length, start - first.start));
  const lastOffset = Math.max(0, Math.min(last.node.data.length, end - last.start));
  range.setStart(first.node, firstOffset);
  range.setEnd(last.node, lastOffset);
  return range;
}

type HighlightRegistry = {
  set(name: string, highlight: unknown): void;
  delete(name: string): void;
};
type HighlightCtor = new (...ranges: Range[]) => unknown;

function highlightRegistry(): HighlightRegistry | null {
  const css = (globalThis as unknown as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  return css && css.highlights ? css.highlights : null;
}

/**
 * Replace the named CSS Custom Highlight with the given ranges. Degrades to
 * a no-op when the CSS Custom Highlight API is unavailable.
 */
export function setHighlightRanges(name: string, ranges: Range[]): void {
  const registry = highlightRegistry();
  if (!registry) return;
  try {
    const ctor = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
    if (!ctor) return;
    registry.set(name, new ctor(...ranges));
  } catch {
    // API partially available; skip decoration.
  }
}

export function clearHighlight(name: string): void {
  const registry = highlightRegistry();
  if (!registry) return;
  try {
    registry.delete(name);
  } catch {
    // ignore
  }
}
