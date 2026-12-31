import { useEffect, useRef, type RefObject } from "react";
import type { PdfViewMode } from "../ReaderToolbar";
import type { TtsDocument } from "@/lib/reader/tts/document";
import { splitWords } from "@/lib/reader/tts/sentences";
import {
  TTS_SENTENCE_HIGHLIGHT,
  TTS_WORD_HIGHLIGHT,
  clearHighlight,
  extractDomText,
  rangeForOffsets,
  setHighlightRanges,
  type DomTextMap,
} from "@/lib/reader/tts/domText";
import type { ActiveTtsSentence } from "./useTtsSource";

export interface UseTtsHighlightOptions {
  /** True while TTS is the active audio source. */
  enabled: boolean;
  format: "PDF" | "EPUB" | "TXT";
  pdfViewMode: PdfViewMode;
  /** Current reader page/chapter (1-based). */
  page: number;
  document: TtsDocument | null;
  activeSentence: ActiveTtsSentence | null;
  setPage: (page: number) => void;
  /** Container wrapping the reader pane content (surface lookup root). */
  paneRef: RefObject<HTMLDivElement | null>;
}

const MAX_ATTEMPTS = 160;

function clearAllHighlights(): void {
  clearHighlight(TTS_SENTENCE_HIGHLIGHT);
  clearHighlight(TTS_WORD_HIGHLIGHT);
}

interface AppliedHighlight {
  range: Range;
  root: HTMLElement;
}

function applyDomHighlights(opts: {
  pane: HTMLElement;
  format: "PDF" | "EPUB" | "TXT";
  doc: TtsDocument;
  sectionIndex: number;
  indexInSection: number;
  wordIndex: number;
}): AppliedHighlight | null {
  const { pane, format, doc, sectionIndex, indexInSection, wordIndex } = opts;
  const section = doc.sections[sectionIndex];
  const sentence = section?.sentences[indexInSection];
  if (!sentence) return null;

  let map: DomTextMap;
  let baseStart: number;
  let root: HTMLElement;

  if (format === "PDF") {
    // PDF reflow: the sentence span renders the sentence text (plus search
    // marks when a query is active), so offsets start at the span's text.
    const span = pane.querySelector<HTMLElement>(
      `[data-reflow-page="${sectionIndex + 1}"] [data-tts-sentence="${indexInSection}"]`,
    );
    if (!span) return null;
    map = extractDomText(span);
    let start = 0;
    if (map.text.slice(0, sentence.text.length) !== sentence.text) {
      start = map.text.indexOf(sentence.text);
      if (start < 0) return null;
    }
    baseStart = start;
    root = span;
  } else {
    const selector =
      format === "TXT" ? '[data-reader-surface="txt"]' : '[data-reader-surface="epub"]';
    const surface = pane.querySelector<HTMLElement>(selector);
    if (!surface) return null;
    map = extractDomText(surface);
    baseStart = sentence.sectionStart;
    if (map.text.slice(baseStart, sentence.sectionEnd) !== sentence.text) {
      // Rendered text drifted from the extracted section text; fall back to
      // the exact sentence occurrence in the rendered DOM.
      const fallback = map.text.indexOf(sentence.text);
      if (fallback < 0) return null;
      baseStart = fallback;
    }
    root = surface;
  }

  const baseEnd = baseStart + sentence.text.length;
  const sentenceRange = rangeForOffsets(map, baseStart, baseEnd);
  if (!sentenceRange) return null;
  setHighlightRanges(TTS_SENTENCE_HIGHLIGHT, [sentenceRange]);

  let wordRange: Range | null = null;
  if (wordIndex >= 0) {
    const word = splitWords(sentence.text)[wordIndex];
    if (word) wordRange = rangeForOffsets(map, baseStart + word.start, baseStart + word.end);
  }
  if (wordRange) setHighlightRanges(TTS_WORD_HIGHLIGHT, [wordRange]);
  else clearHighlight(TTS_WORD_HIGHLIGHT);

  return { range: sentenceRange, root };
}

function nearestScrollContainer(
  start: HTMLElement | null,
  pane: HTMLElement,
): HTMLElement | null {
  const stopAfter = pane.parentElement;
  let el: HTMLElement | null = start;
  while (el && el !== stopAfter) {
    const style = window.getComputedStyle(el);
    if (
      (style.overflowY === "auto" || style.overflowY === "scroll") &&
      el.scrollHeight > el.clientHeight + 1
    ) {
      return el;
    }
    el = el.parentElement;
  }
  return null;
}

/** Scroll the highlighted sentence into view when it is outside the viewport. */
function scrollHighlightIntoView(applied: AppliedHighlight, pane: HTMLElement): void {
  const { range, root } = applied;
  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;
  const container = nearestScrollContainer(root.parentElement ?? root, pane);
  if (!container) return;
  const c = container.getBoundingClientRect();
  const margin = 28;
  const above = rect.top < c.top + margin;
  const below = rect.bottom > c.bottom - margin;
  if (!above && !below) return;
  let targetTop: number;
  if (rect.height > c.height * 0.7) {
    targetTop = container.scrollTop + (rect.top - c.top) - margin;
  } else if (above) {
    targetTop = container.scrollTop + (rect.top - c.top) - Math.min(c.height * 0.3, 140);
  } else {
    targetTop =
      container.scrollTop + (rect.bottom - c.top) - c.height + Math.min(c.height * 0.3, 140);
  }
  container.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
}

/**
 * Read-aloud follow-along: turns to the active sentence's page/chapter, applies
 * the sentence + word highlights (CSS Custom Highlight API) and scrolls the
 * sentence into view. PDF canvas view only follows the page.
 */
export function useTtsHighlight({
  enabled,
  format,
  pdfViewMode,
  page,
  document: doc,
  activeSentence,
  setPage,
  paneRef,
}: UseTtsHighlightOptions): void {
  const pageRef = useRef(page);
  pageRef.current = page;
  const lastSentenceKeyRef = useRef("");
  const pendingScrollRef = useRef(false);

  const active = enabled && activeSentence != null;
  const sectionIndex = activeSentence ? activeSentence.sectionIndex : -1;
  const indexInSection = activeSentence ? activeSentence.indexInSection : -1;
  const wordIndex = activeSentence ? activeSentence.wordIndex : -1;
  const sentenceKey = active ? `${sectionIndex}:${indexInSection}` : "";

  // Follow along: when the active sentence advances, turn to its section page.
  // Manual navigation stays free until the next sentence change.
  useEffect(() => {
    if (!enabled || sectionIndex < 0) return;
    const target = sectionIndex + 1;
    if (pageRef.current !== target) setPage(target);
  }, [enabled, sectionIndex, sentenceKey, setPage]);

  // Reset follow state when TTS stops being the active source.
  useEffect(() => {
    if (enabled) return;
    lastSentenceKeyRef.current = "";
    pendingScrollRef.current = false;
    clearAllHighlights();
  }, [enabled]);

  useEffect(() => {
    return () => {
      clearAllHighlights();
    };
  }, []);

  useEffect(() => {
    if (!active || !doc || sectionIndex < 0 || indexInSection < 0) {
      clearAllHighlights();
      return;
    }
    if (sentenceKey !== lastSentenceKeyRef.current) {
      lastSentenceKeyRef.current = sentenceKey;
      pendingScrollRef.current = true;
    }
    if (format === "PDF" && pdfViewMode === "pdf") {
      // PDF canvas view: page-follow only, no text highlight.
      clearAllHighlights();
      pendingScrollRef.current = false;
      return;
    }
    if (page !== sectionIndex + 1) {
      // The active page is not rendered (manual navigation while playing).
      clearAllHighlights();
      return;
    }
    const section = doc.sections[sectionIndex];
    if (!section || !section.sentences[indexInSection]) {
      clearAllHighlights();
      return;
    }

    let cancelled = false;
    let timer = 0;
    let attempts = 0;

    const attempt = () => {
      if (cancelled) return;
      const pane = paneRef.current;
      if (pane) {
        const applied = applyDomHighlights({
          pane,
          format,
          doc,
          sectionIndex,
          indexInSection,
          wordIndex,
        });
        if (applied) {
          if (pendingScrollRef.current) {
            pendingScrollRef.current = false;
            scrollHighlightIntoView(applied, pane);
          }
          return;
        }
      }
      attempts += 1;
      if (attempts >= MAX_ATTEMPTS) return;
      timer = window.setTimeout(attempt, attempts < 6 ? 30 : 80 + Math.min(160, attempts * 4));
    };
    attempt();

    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [
    active,
    format,
    pdfViewMode,
    page,
    sectionIndex,
    indexInSection,
    wordIndex,
    sentenceKey,
    doc,
    paneRef,
  ]);
}
