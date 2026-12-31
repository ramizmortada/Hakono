import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PdfiumDocument } from "@/lib/reader/pdfiumEngine";
import { decodeTxtBytes } from "@/lib/reader/txtPages";
import {
  buildTtsDocumentFromEpub,
  buildTtsDocumentFromSections,
  buildTtsDocumentFromTxt,
  buildTtsSectionFromBlocks,
  type RawTtsSection,
  type TtsDocument,
} from "@/lib/reader/tts/document";
import { extractPageBlocks } from "@/lib/reader/reflowText";

export interface UseTtsDocumentOptions {
  /** Path of the bytes/pdfDoc currently loaded in the reader (null if none). */
  loadedPath: string | null;
  /** Path of the document the reader is showing, null in Listen mode. */
  activePath: string | null;
  format: "PDF" | "EPUB" | "TXT";
  bytes: Uint8Array | null;
  pdfDoc: PdfiumDocument | null;
  pdfKind: "text" | "scanned" | null;
  /** Loaded EPUB chapter HTML (null until the reader has parsed them). */
  epubChapters: string[] | null;
  lang?: string;
}

export interface TtsDocumentState {
  /**
   * Read-aloud document for the open reader document, or null while content
   * is loading / not loaded yet.
   */
  document: TtsDocument | null;
  /**
   * Extract one PDF page into the document (serialized per page, guarded
   * against document switches). Undefined for TXT/EPUB and scanned PDFs.
   */
  prepareSection?: (sectionIndex: number) => Promise<TtsDocument | null>;
}

interface PdfExtraction {
  doc: PdfiumDocument;
  lang: string;
  sections: Array<RawTtsSection | undefined>;
  inFlight: Map<number, Promise<TtsDocument | null>>;
  value: TtsDocument;
}

function emptyPageSection(index: number): RawTtsSection {
  return { kind: "page", title: `Page ${index + 1}`, text: "" };
}

function pdfDocumentFromSections(
  sections: Array<RawTtsSection | undefined>,
  lang: string,
): TtsDocument {
  return buildTtsDocumentFromSections(
    sections.map((raw, index) => raw ?? emptyPageSection(index)),
    lang,
  );
}

/**
 * Builds the TTS sentence model for the open document. TXT and EPUB are built
 * synchronously from the loaded content; PDF pages are extracted lazily one
 * page at a time so opening a large book stays fast. The returned document
 * only reflects content loaded for `activePath` (never the outgoing doc).
 */
export function useTtsDocument({
  loadedPath,
  activePath,
  format,
  bytes,
  pdfDoc,
  pdfKind,
  epubChapters,
  lang = "en",
}: UseTtsDocumentOptions): TtsDocumentState {
  const matched = loadedPath != null && loadedPath === activePath;

  const txtDoc = useMemo(() => {
    if (!matched || format !== "TXT" || !bytes) return null;
    return buildTtsDocumentFromTxt(decodeTxtBytes(bytes), lang);
  }, [matched, format, bytes, lang]);

  const epubDoc = useMemo(() => {
    if (!matched || format !== "EPUB" || !epubChapters) return null;
    return buildTtsDocumentFromEpub(epubChapters, lang);
  }, [matched, format, epubChapters, lang]);

  const pdfSource =
    matched && format === "PDF" && pdfDoc != null && pdfKind != null ? pdfDoc : null;
  const pdfRef = useRef<PdfExtraction | null>(null);
  const [pdfValue, setPdfValue] = useState<{ doc: PdfiumDocument; value: TtsDocument } | null>(
    null,
  );

  useEffect(() => {
    if (!pdfSource) {
      pdfRef.current = null;
      setPdfValue(null);
      return;
    }
    const sections: Array<RawTtsSection | undefined> = Array.from(
      { length: pdfSource.pageCount },
      () => undefined,
    );
    const value = pdfDocumentFromSections(sections, lang);
    const entry: PdfExtraction = { doc: pdfSource, lang, sections, inFlight: new Map(), value };
    pdfRef.current = entry;
    setPdfValue({ doc: pdfSource, value });
    return () => {
      // Invalidate in-flight page extraction for the outgoing document.
      if (pdfRef.current === entry) pdfRef.current = null;
    };
  }, [pdfSource, lang]);

  const preparePdfSection = useCallback(
    (sectionIndex: number): Promise<TtsDocument | null> => {
      const entry = pdfRef.current;
      if (!entry) return Promise.resolve(null);
      if (sectionIndex < 0 || sectionIndex >= entry.sections.length) {
        return Promise.resolve(null);
      }
      if (entry.sections[sectionIndex]) return Promise.resolve(entry.value);
      const running = entry.inFlight.get(sectionIndex);
      if (running) return running;
      const task = (async (): Promise<TtsDocument | null> => {
        try {
          const result = await extractPageBlocks(entry.doc, sectionIndex);
          if (pdfRef.current !== entry) return null;
          entry.sections[sectionIndex] = buildTtsSectionFromBlocks(
            sectionIndex + 1,
            result.blocks,
            entry.lang,
          );
          const value = pdfDocumentFromSections(entry.sections, entry.lang);
          entry.value = value;
          setPdfValue({ doc: entry.doc, value });
          return value;
        } catch {
          return null;
        } finally {
          entry.inFlight.delete(sectionIndex);
        }
      })();
      entry.inFlight.set(sectionIndex, task);
      return task;
    },
    [],
  );

  let document: TtsDocument | null = null;
  if (txtDoc) document = txtDoc;
  else if (epubDoc) document = epubDoc;
  else if (pdfSource && pdfValue && pdfValue.doc === pdfSource) document = pdfValue.value;

  // Scanned PDFs have no embedded text: no lazy extraction, the empty document
  // surfaces the "No readable text found in this document." error.
  const prepareSection =
    pdfSource && pdfKind === "text" ? preparePdfSection : undefined;

  return { document, prepareSection };
}
