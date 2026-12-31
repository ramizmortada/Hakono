// Shared PDF reflow extraction and sentence units. Used by PdfReflowReader
// and the read-aloud document builder so sentence indices agree exactly.

import type { PdfiumDocument } from "./pdfiumEngine.ts";
import {
  buildReaderBlocks,
  isReadableEmbeddedText,
  textToParagraphBlocks,
  type PdfPageTextLayout,
  type ReaderBlock,
} from "./pageStructure.ts";
import { segmentSentences } from "./tts/sentences.ts";

export interface ReflowPageResult {
  blocks: ReaderBlock[];
  usable: boolean;
}

/** Extract typed blocks for one 0-based PDF page (geometric, then plain-text fallback). */
export async function extractPageBlocks(
  doc: PdfiumDocument,
  pageIndex: number,
): Promise<ReflowPageResult> {
  try {
    const layout: PdfPageTextLayout = await doc.extractPageLines(pageIndex);
    const joined = layout.lines.map((l) => l.text).join("\n");
    const readable = isReadableEmbeddedText(joined);
    const blocks = readable ? buildReaderBlocks(layout) : [];
    if (readable && blocks.length > 0) {
      return { blocks, usable: true };
    }
    const raw = await doc.extractPageText(pageIndex);
    if (isReadableEmbeddedText(raw)) {
      const fallback = textToParagraphBlocks(raw);
      return { blocks: fallback, usable: fallback.length > 0 };
    }
    return { blocks: [], usable: false };
  } catch {
    return { blocks: [], usable: false };
  }
}

export interface ReflowSentenceUnit {
  /** Index into the page's blocks array. */
  pageBlockIndex: number;
  /** 0 = block text, 1 = quote attribution line. */
  blockTextIndex: number;
  /** Sentence index within the rendered text unit. */
  indexInBlock: number;
  /** Sentence index within the page (matches TTS `indexInSection` for PDF pages). */
  indexInPage: number;
  text: string;
  /** Offsets within the unit text (block.text or attribution). */
  start: number;
  end: number;
}

/**
 * Sentence units for one reflow page, in the exact order PdfReflowReader
 * renders them: each block's text, then a quote's attribution line.
 */
export function pageSentenceUnits(blocks: ReaderBlock[], lang = "en"): ReflowSentenceUnit[] {
  const units: ReflowSentenceUnit[] = [];
  let pageIndex = 0;
  blocks.forEach((block, blockIndex) => {
    const unitTexts: string[] = [block.text || ""];
    if (block.kind === "quote" && block.attribution) unitTexts.push(block.attribution);
    unitTexts.forEach((text, blockTextIndex) => {
      const segments = segmentSentences(text, lang);
      segments.forEach((seg, indexInBlock) => {
        units.push({
          pageBlockIndex: blockIndex,
          blockTextIndex,
          indexInBlock,
          indexInPage: pageIndex,
          text: seg.text,
          start: seg.start,
          end: seg.end,
        });
        pageIndex += 1;
      });
    });
  });
  return units;
}
