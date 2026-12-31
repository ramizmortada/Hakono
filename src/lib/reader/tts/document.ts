// TTS document model: sections (pages/chapters) of sentences built with the
// shared sentence model so the queue, highlighting and resume anchor agree.

import { segmentSentences, splitWords } from "./sentences.ts";
import { splitTxtPages } from "../txtPages.ts";
import { htmlToPlainText } from "../epubText.ts";
import type { ReaderBlock } from "../pageStructure.ts";
import { pageSentenceUnits } from "../reflowText.ts";

export type TtsSectionKind = "chapter" | "page";

export interface TtsSentence {
  id: string;
  sectionIndex: number;
  indexInSection: number;
  globalIndex: number;
  text: string;
  wordCount: number;
  /** PDF reflow only: block position used to find the rendered sentence span. */
  blockIndex?: number;
  blockTextIndex?: number;
  /** Offset of the sentence in the section plain text (TXT/EPUB highlighting). */
  sectionStart: number;
  sectionEnd: number;
}

export interface TtsSection {
  index: number;
  kind: TtsSectionKind;
  title: string;
  /** Plain section text for offset-based highlighting (empty for PDF pages). */
  text: string;
  sentences: TtsSentence[];
}

export interface TtsDocument {
  sections: TtsSection[];
  sentences: TtsSentence[];
}

export interface RawTtsSection {
  kind: TtsSectionKind;
  title: string;
  /** Plain text form (TXT/EPUB); segmented with segmentSentences. */
  text?: string;
  /** Pre-segmented sentences in visual order (PDF reflow via pageSentenceUnits). */
  units?: { text: string; blockIndex?: number; blockTextIndex?: number }[];
}

/**
 * Build a document from raw sections. Every section keeps its index even when
 * it has no usable text (so page numbers map 1:1); empty sections simply
 * contribute no sentences and are skipped by the queue.
 */
export function buildTtsDocumentFromSections(
  rawSections: RawTtsSection[],
  lang = "en",
): TtsDocument {
  let globalIndex = 0;
  const sections: TtsSection[] = [];
  const sentences: TtsSentence[] = [];

  rawSections.forEach((raw, sectionIndex) => {
    const sectionSentences: TtsSentence[] = [];
    if (raw.units) {
      for (const unit of raw.units) {
        const text = unit.text;
        if (!text || !text.trim()) continue;
        const sentence: TtsSentence = {
          id: `s${globalIndex}`,
          sectionIndex,
          indexInSection: sectionSentences.length,
          globalIndex,
          text,
          wordCount: splitWords(text).length,
          blockIndex: unit.blockIndex,
          blockTextIndex: unit.blockTextIndex,
          sectionStart: 0,
          sectionEnd: 0,
        };
        globalIndex += 1;
        sectionSentences.push(sentence);
        sentences.push(sentence);
      }
      sections.push({
        index: sectionIndex,
        kind: raw.kind,
        title: raw.title,
        text: "",
        sentences: sectionSentences,
      });
      return;
    }
    const text = raw.text ?? "";
    const segments = segmentSentences(text, lang);
    for (const seg of segments) {
      const sentence: TtsSentence = {
        id: `s${globalIndex}`,
        sectionIndex,
        indexInSection: sectionSentences.length,
        globalIndex,
        text: seg.text,
        wordCount: splitWords(seg.text).length,
        sectionStart: seg.start,
        sectionEnd: seg.end,
      };
      globalIndex += 1;
      sectionSentences.push(sentence);
      sentences.push(sentence);
    }
    sections.push({
      index: sectionIndex,
      kind: raw.kind,
      title: raw.title,
      text,
      sentences: sectionSentences,
    });
  });

  return { sections, sentences };
}

/** TXT: sections are the shared 2600-char reader pages. */
export function buildTtsDocumentFromTxt(text: string, lang = "en"): TtsDocument {
  const pages = splitTxtPages(text);
  return buildTtsDocumentFromSections(
    pages.map((pageText, i) => ({
      kind: "page" as const,
      title: `Page ${i + 1}`,
      text: pageText,
    })),
    lang,
  );
}

/** EPUB: sections are the loaded spine chapters (cleaned HTML). */
export function buildTtsDocumentFromEpub(chaptersHtml: string[], lang = "en"): TtsDocument {
  return buildTtsDocumentFromSections(
    chaptersHtml.map((html, i) => ({
      kind: "chapter" as const,
      title: `Chapter ${i + 1}`,
      text: htmlToPlainText(html),
    })),
    lang,
  );
}

/** PDF reflow: one raw section for a page from its extracted blocks. */
export function buildTtsSectionFromBlocks(
  pageNumber: number,
  blocks: ReaderBlock[],
  lang = "en",
): RawTtsSection {
  return {
    kind: "page",
    title: `Page ${pageNumber}`,
    units: pageSentenceUnits(blocks, lang).map((unit) => ({
      text: unit.text,
      blockIndex: unit.pageBlockIndex,
      blockTextIndex: unit.blockTextIndex,
    })),
  };
}

/**
 * Sentence index within a section for a click at `offset` in the rendered DOM
 * text (TXT/EPUB click-to-read). Each sentence is located in order inside the
 * DOM text; when the offset falls between sentences the nearest one wins.
 * Returns -1 when no sentence can be found in the rendered text.
 */
export function sentenceIndexAtDomOffset(
  sentences: TtsSentence[],
  domText: string,
  offset: number,
): number {
  if (sentences.length === 0 || !domText) return -1;
  let cursor = 0;
  let best = -1;
  let bestDist = Infinity;
  for (let i = 0; i < sentences.length; i += 1) {
    const text = sentences[i].text;
    if (!text) continue;
    let at = domText.indexOf(text, cursor);
    if (at < 0) at = domText.indexOf(text);
    if (at < 0) continue;
    const end = at + text.length;
    cursor = end;
    if (offset >= at && offset < end) return i;
    const dist = offset < at ? at - offset : offset - end;
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  }
  return best;
}

/** Number of sections (including empty ones) in a document. */
export function ttsDocumentHasText(doc: TtsDocument): boolean {
  return doc.sentences.length > 0;
}
