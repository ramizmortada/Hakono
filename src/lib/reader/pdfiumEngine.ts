import { init, type WrappedPdfiumModule } from "@embedpdf/pdfium";
import type { PdfPageTextLayout, PdfTextLine } from "./pageStructure";
import type { OutlineEntry } from "./bookChapters";

// PDFium render flags (from fpdfview.h)
const FPDF_ANNOT = 0x01;
const FPDF_LCD_TEXT = 0x02;
const FPDF_REVERSE_BYTE_ORDER = 0x10;
const FPDF_BITMAP_BGRA = 4; // 4 bytes per pixel; with FPDF_REVERSE_BYTE_ORDER => RGBA

let modulePromise: Promise<WrappedPdfiumModule> | null = null;

type PdfiumWithHeap = WrappedPdfiumModule["pdfium"] & { HEAPU8: Uint8Array };

function getHeapU8(mod: WrappedPdfiumModule): Uint8Array {
  return (mod.pdfium as PdfiumWithHeap).HEAPU8;
}

interface PdfiumJob {
  run: () => unknown;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

const jobQueue: PdfiumJob[] = [];
let pumping = false;
let pumpScheduled = false;

function pumpJobs(): void {
  pumpScheduled = false;
  if (pumping) return;
  pumping = true;
  void (async () => {
    try {
      while (jobQueue.length > 0) {
        const job = jobQueue.shift()!;
        try {
          job.resolve(await job.run());
        } catch (err) {
          job.reject(err);
        }
      }
    } finally {
      pumping = false;
      if (jobQueue.length > 0 && !pumpScheduled) {
        pumpScheduled = true;
        queueMicrotask(pumpJobs);
      }
    }
  })();
}

/**
 * Serialize all PDFium WASM calls (PDFium is single-threaded per module).
 * Priority jobs (the page being navigated to) jump ahead of queued work.
 * The pump starts in a microtask so synchronous callers, e.g. child render
 * effects during one commit, can enqueue with priority before the first job runs.
 */
function enqueue<T>(fn: () => T | Promise<T>, priority = false): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const job: PdfiumJob = {
      run: fn,
      resolve: resolve as (value: unknown) => void,
      reject,
    };
    if (priority) jobQueue.unshift(job);
    else jobQueue.push(job);
    if (!pumping && !pumpScheduled) {
      pumpScheduled = true;
      queueMicrotask(pumpJobs);
    }
  });
}

export function getPdfiumModule(): Promise<WrappedPdfiumModule> {
  if (!modulePromise) {
    modulePromise = (async () => {
      const response = await fetch("/pdfium/pdfium.wasm");
      if (!response.ok) {
        throw new Error(`Failed to load pdfium.wasm (HTTP ${response.status})`);
      }
      const wasmBinary = await response.arrayBuffer();
      const mod = await init({ wasmBinary });
      mod.PDFiumExt_Init();
      return mod;
    })().catch((err) => {
      modulePromise = null;
      throw err;
    });
  }
  return modulePromise;
}

export interface PdfiumPageSize {
  width: number;
  height: number;
}

export class PdfiumDocument {
  readonly pageCount: number;
  private mod: WrappedPdfiumModule;
  private filePtr: number;
  private docPtr: number;
  private closed = false;

  private constructor(
    mod: WrappedPdfiumModule,
    filePtr: number,
    docPtr: number,
    pageCount: number,
  ) {
    this.mod = mod;
    this.filePtr = filePtr;
    this.docPtr = docPtr;
    this.pageCount = pageCount;
  }

  static open(bytes: Uint8Array, password = ""): Promise<PdfiumDocument> {
    return enqueue(async () => {
      const mod = await getPdfiumModule();
      const { wasmExports } = mod.pdfium;
      const filePtr = wasmExports.malloc(bytes.length);
      if (!filePtr) {
        throw new Error("PDFium failed to allocate memory for PDF buffer.");
      }
      getHeapU8(mod).set(bytes, filePtr);
      const docPtr = mod.FPDF_LoadMemDocument(filePtr, bytes.length, password);
      if (!docPtr) {
        wasmExports.free(filePtr);
        throw new Error("Could not open PDF document (corrupt or password-protected).");
      }
      const pageCount = mod.FPDF_GetPageCount(docPtr);
      return new PdfiumDocument(mod, filePtr, docPtr, pageCount);
    });
  }

  getPageSize(pageIndex: number): Promise<PdfiumPageSize> {
    return enqueue(() => {
      if (this.closed || pageIndex < 0 || pageIndex >= this.pageCount) {
        return { width: 612, height: 792 };
      }
      const pagePtr = this.mod.FPDF_LoadPage(this.docPtr, pageIndex);
      if (!pagePtr) return { width: 612, height: 792 };
      try {
        const width = this.mod.FPDF_GetPageWidthF(pagePtr) || 612;
        const height = this.mod.FPDF_GetPageHeightF(pagePtr) || 792;
        return { width, height };
      } finally {
        this.mod.FPDF_ClosePage(pagePtr);
      }
    });
  }

  /**
   * Render a 0-indexed page into a canvas at `pixelWidth × pixelHeight`.
   * Uses `FPDF_REVERSE_BYTE_ORDER` so PDFium writes RGBA bytes directly.
   */
  renderPageToCanvas(
    pageIndex: number,
    scale: number,
    dpr: number,
    priority = false,
  ): Promise<{ imageData: ImageData; cssWidth: number; cssHeight: number }> {
    return enqueue(() => {
      if (this.closed) {
        throw new Error("PDF document is closed.");
      }
      const mod = this.mod;
      const pagePtr = mod.FPDF_LoadPage(this.docPtr, pageIndex);
      if (!pagePtr) {
        throw new Error(`Could not load page ${pageIndex + 1}.`);
      }
      try {
        const pageW = mod.FPDF_GetPageWidthF(pagePtr) || 612;
        const pageH = mod.FPDF_GetPageHeightF(pagePtr) || 792;
        const cssWidth = Math.max(1, Math.round(pageW * scale));
        const cssHeight = Math.max(1, Math.round(pageH * scale));
        const pxWidth = Math.max(1, Math.round(cssWidth * dpr));
        const pxHeight = Math.max(1, Math.round(cssHeight * dpr));

        // Allocate explicit RGBA pixel buffer in WASM heap (4 bytes/px, tightly packed)
        const stride = pxWidth * 4;
        const byteLen = stride * pxHeight;
        const bufPtr = mod.pdfium.wasmExports.malloc(byteLen);
        if (!bufPtr) {
          throw new Error("PDFium failed to allocate bitmap buffer.");
        }
        let bitmapPtr = 0;
        try {
          bitmapPtr = mod.FPDFBitmap_CreateEx(
            pxWidth,
            pxHeight,
            FPDF_BITMAP_BGRA,
            bufPtr,
            stride,
          );
          if (!bitmapPtr) {
            throw new Error("PDFium failed to create bitmap.");
          }
          mod.FPDFBitmap_FillRect(bitmapPtr, 0, 0, pxWidth, pxHeight, 0xffffffff);
          mod.FPDF_RenderPageBitmap(
            bitmapPtr,
            pagePtr,
            0,
            0,
            pxWidth,
            pxHeight,
            0,
            FPDF_ANNOT | FPDF_LCD_TEXT | FPDF_REVERSE_BYTE_ORDER,
          );
          // Copy out of WASM memory before freeing (read HEAPU8 fresh in case memory grew)
          const heap = getHeapU8(mod);
          const view = new Uint8ClampedArray(heap.buffer, bufPtr, byteLen);
          const pixels = new Uint8ClampedArray(byteLen);
          pixels.set(view);
          return {
            imageData: new ImageData(pixels, pxWidth, pxHeight),
            cssWidth,
            cssHeight,
          };
        } finally {
          if (bitmapPtr) mod.FPDFBitmap_Destroy(bitmapPtr);
          mod.pdfium.wasmExports.free(bufPtr);
        }
      } finally {
        mod.FPDF_ClosePage(pagePtr);
      }
    }, priority);
  }

  private pageSizesCache: PdfiumPageSize[] | null = null;
  private outlineCache: OutlineEntry[] | null = null;

  /**
   * Real page sizes (in points) for every page, cached after the first call.
   * Used for placeholder layout so page containers match rendered canvases
   * exactly and scroll jumps never land off-target.
   */
  getPageSizes(priority = false): Promise<PdfiumPageSize[]> {
    return enqueue(() => {
      if (this.pageSizesCache) return this.pageSizesCache;
      const sizes: PdfiumPageSize[] = [];
      if (this.closed) return sizes;
      for (let i = 0; i < this.pageCount; i++) {
        const pagePtr = this.mod.FPDF_LoadPage(this.docPtr, i);
        if (!pagePtr) {
          sizes.push({ width: 612, height: 792 });
          continue;
        }
        try {
          sizes.push({
            width: this.mod.FPDF_GetPageWidthF(pagePtr) || 612,
            height: this.mod.FPDF_GetPageHeightF(pagePtr) || 792,
          });
        } finally {
          this.mod.FPDF_ClosePage(pagePtr);
        }
      }
      this.pageSizesCache = sizes;
      return sizes;
    }, priority);
  }

  /** Extract embedded text/OCR for a 0-indexed page as UTF-16LE string. */
  extractPageText(pageIndex: number): Promise<string> {
    return enqueue(() => {
      if (this.closed || pageIndex < 0 || pageIndex >= this.pageCount) {
        return "";
      }
      const mod = this.mod;
      const pagePtr = mod.FPDF_LoadPage(this.docPtr, pageIndex);
      if (!pagePtr) return "";
      const textPagePtr = mod.FPDFText_LoadPage(pagePtr);
      if (!textPagePtr) {
        mod.FPDF_ClosePage(pagePtr);
        return "";
      }
      try {
        const charCount = mod.FPDFText_CountChars(textPagePtr);
        if (charCount <= 0) return "";
        const byteLen = (charCount + 1) * 2;
        const bufPtr = mod.pdfium.wasmExports.malloc(byteLen);
        if (!bufPtr) return "";
        try {
          const written = mod.FPDFText_GetText(textPagePtr, 0, charCount, bufPtr);
          if (written <= 1) return "";
          const raw = getHeapU8(mod).subarray(bufPtr, bufPtr + (written - 1) * 2);
          return new TextDecoder("utf-16le").decode(raw);
        } finally {
          mod.pdfium.wasmExports.free(bufPtr);
        }
      } finally {
        mod.FPDFText_ClosePage(textPagePtr);
        mod.FPDF_ClosePage(pagePtr);
      }
    });
  }

  /**
   * Extract geometric text lines for a 0-indexed page: each line's text plus
   * font size, bold flag, and bounding box (points, top/bottom measured from
   * the top edge). Used to detect headings, lists, quotes and footnotes in the
   * reader view. Coordinates use PDFium's bottom-left origin internally and are
   * converted here.
   */
  extractPageLines(pageIndex: number): Promise<PdfPageTextLayout> {
    return enqueue(() => {
      const empty = (width = 612, height = 792): PdfPageTextLayout => ({
        lines: [],
        pageWidth: width,
        pageHeight: height,
      });
      if (this.closed || pageIndex < 0 || pageIndex >= this.pageCount) return empty();
      const mod = this.mod;
      const pagePtr = mod.FPDF_LoadPage(this.docPtr, pageIndex);
      if (!pagePtr) return empty();
      const pageW = mod.FPDF_GetPageWidthF(pagePtr) || 612;
      const pageH = mod.FPDF_GetPageHeightF(pagePtr) || 792;
      const textPagePtr = mod.FPDFText_LoadPage(pagePtr);
      if (!textPagePtr) {
        mod.FPDF_ClosePage(pagePtr);
        return empty(pageW, pageH);
      }
      const { wasmExports } = mod.pdfium;
      const boxPtr = wasmExports.malloc(32);
      const loosePtr = wasmExports.malloc(16);
      try {
        const charCount = mod.FPDFText_CountChars(textPagePtr);
        if (charCount <= 0 || !boxPtr) return empty(pageW, pageH);

        interface RawChar {
          ch: string;
          left: number;
          right: number;
          top: number;
          bottom: number;
          size: number;
          bold: boolean;
        }

        const rawLines: RawChar[][] = [];
        let cur: RawChar[] = [];
        // Loose (font-height) vertical band of the open line. Tight glyph
        // boxes differ wildly between letters and punctuation, which used to
        // split a single visual row whenever the font changed mid-line.
        let curLooseTop = 0;
        let curLooseBottom = 0;
        let curRight = 0;
        const flushLine = () => {
          if (cur.length > 0) rawLines.push(cur);
          cur = [];
          curRight = 0;
        };

        for (let i = 0; i < charCount; i++) {
          const unicode = mod.FPDFText_GetUnicode(textPagePtr, i);
          if (!unicode) continue;
          // PDFium inserts synthetic line breaks between separate text runs
          // even when they continue on the same visual line, so rows are
          // separated purely by geometry below.
          if (unicode === 10 || unicode === 13) continue;
          if (
            !mod.FPDFText_GetCharBox(
              textPagePtr,
              i,
              boxPtr,
              boxPtr + 8,
              boxPtr + 16,
              boxPtr + 24,
            )
          ) {
            continue;
          }
          const view = new DataView(getHeapU8(mod).buffer);
          const left = view.getFloat64(boxPtr, true);
          const right = view.getFloat64(boxPtr + 8, true);
          const bottomRaw = view.getFloat64(boxPtr + 16, true);
          const topRaw = view.getFloat64(boxPtr + 24, true);
          if (!(right > left) || !(topRaw > bottomRaw)) continue;
          // PDF user space has its origin bottom-left; flip so top is the
          // distance from the top edge of the page.
          const top = pageH - topRaw;
          const bottom = pageH - bottomRaw;
          const size = mod.FPDFText_GetFontSize(textPagePtr, i) || 0;
          const weight = mod.FPDFText_GetFontWeight(textPagePtr, i) || 0;
          const ch = String.fromCodePoint(unicode);
          if (!ch.trim()) {
            // Keep whitespace only inside an open line so words stay apart.
            if (cur.length > 0) {
              cur.push({ ch, left, right, top, bottom, size, bold: false });
            }
            continue;
          }
          let looseTop = top;
          let looseBottom = bottom;
          if (loosePtr && mod.FPDFText_GetLooseCharBox) {
            if (mod.FPDFText_GetLooseCharBox(textPagePtr, i, loosePtr)) {
              const lview = new DataView(getHeapU8(mod).buffer);
              const lTopRaw = lview.getFloat32(loosePtr + 4, true);
              const lBottomRaw = lview.getFloat32(loosePtr + 12, true);
              if (lTopRaw > lBottomRaw) {
                looseTop = pageH - lTopRaw;
                looseBottom = pageH - lBottomRaw;
              }
            }
          }
          if (cur.length > 0) {
            const overlap =
              Math.min(looseBottom, curLooseBottom) - Math.max(looseTop, curLooseTop);
            const minHeight = Math.max(
              0.5,
              Math.min(looseBottom - looseTop, curLooseBottom - curLooseTop),
            );
            const tooFarRight = left - curRight > Math.max(size, 12) * 3;
            if (overlap / minHeight < 0.5 || tooFarRight) flushLine();
          }
          if (cur.length === 0) {
            curLooseTop = looseTop;
            curLooseBottom = looseBottom;
          } else {
            curLooseTop = Math.min(curLooseTop, looseTop);
            curLooseBottom = Math.max(curLooseBottom, looseBottom);
          }
          curRight = Math.max(curRight, right);
          cur.push({ ch, left, right, top, bottom, size, bold: weight >= 600 });
        }
        flushLine();

        const lines: PdfTextLine[] = [];
        for (const chars of rawLines) {
          const text = chars
            .map((c) => c.ch)
            .join("")
            .replace(/\s+/g, " ")
            .trim();
          if (!text) continue;
          const visible = chars.filter((c) => c.ch.trim());
          if (visible.length === 0) continue;
          const sizeWeight = visible.reduce((sum, c) => sum + c.ch.length, 0) || visible.length;
          const fontSize =
            visible.reduce((sum, c) => sum + c.size * c.ch.length, 0) / sizeWeight;
          const boldCount = visible.filter((c) => c.bold).length;
          lines.push({
            text,
            fontSize: Math.round(fontSize * 100) / 100,
            bold: boldCount / visible.length >= 0.5,
            x: Math.min(...visible.map((c) => c.left)),
            right: Math.max(...visible.map((c) => c.right)),
            top: Math.min(...visible.map((c) => c.top)),
            bottom: Math.max(...visible.map((c) => c.bottom)),
          });
        }
        // Bullet dots are often vector shapes, not characters, so they never
        // appear in the text layer. Find small square-ish filled paths and
        // attach a bullet marker to the text line they sit beside.
        const bulletRects: { left: number; right: number; top: number; bottom: number }[] = [];
        try {
          const objCount = mod.FPDFPage_CountObjects(pagePtr);
          const boundsPtr = wasmExports.malloc(32);
          if (boundsPtr) {
            try {
              const dv = new DataView(getHeapU8(mod).buffer);
              for (let i = 0; i < objCount; i++) {
                const obj = mod.FPDFPage_GetObject(pagePtr, i);
                if (!obj || mod.FPDFPageObj_GetType(obj) !== 2) continue;
                if (
                  !mod.FPDFPageObj_GetBounds(
                    obj,
                    boundsPtr,
                    boundsPtr + 8,
                    boundsPtr + 16,
                    boundsPtr + 24,
                  )
                ) {
                  continue;
                }
                const left = dv.getFloat32(boundsPtr, true);
                const bottomRaw = dv.getFloat32(boundsPtr + 8, true);
                const right = dv.getFloat32(boundsPtr + 16, true);
                const topRaw = dv.getFloat32(boundsPtr + 24, true);
                const w = right - left;
                const h = topRaw - bottomRaw;
                if (w < 1.5 || h < 1.5 || w > 16 || h > 16) continue;
                const ratio = w / h;
                if (ratio < 0.5 || ratio > 2) continue;
                bulletRects.push({
                  left,
                  right,
                  top: pageH - topRaw,
                  bottom: pageH - bottomRaw,
                });
              }
            } finally {
              wasmExports.free(boundsPtr);
            }
          }
        } catch {
          // Page-object enumeration is optional; skip graphic bullet detection.
        }

        let listColumnX: number | undefined;
        if (bulletRects.length > 0) {
          const used = new Set<number>();
          for (const line of lines) {
            for (let b = 0; b < bulletRects.length; b++) {
              if (used.has(b)) continue;
              const rect = bulletRects[b];
              const centerY = (rect.top + rect.bottom) / 2;
              if (centerY < line.top - 4 || centerY > line.bottom + 4) continue;
              if (rect.right > line.x + 4) continue;
              if (line.x - rect.right > Math.max(line.fontSize * 3.5, 36)) continue;
              used.add(b);
              line.text = `• ${line.text}`;
              listColumnX =
                listColumnX === undefined ? line.x : Math.min(listColumnX, line.x);
              break;
            }
          }
        }

        const layout: PdfPageTextLayout = { lines, pageWidth: pageW, pageHeight: pageH };
        if (listColumnX !== undefined) layout.listColumnX = listColumnX;
        return layout;
      } finally {
        if (boxPtr) wasmExports.free(boxPtr);
        if (loosePtr) wasmExports.free(loosePtr);
        mod.FPDFText_ClosePage(textPagePtr);
        mod.FPDF_ClosePage(pagePtr);
      }
    });
  }

  /**
   * Extract the PDF's embedded outline (bookmarks) as a flat, depth-tagged
   * list with 1-based page targets. Entries without a resolvable page are
   * skipped but their children are still visited. Cached per document.
   */
  extractOutline(): Promise<OutlineEntry[]> {
    return enqueue(() => {
      if (this.closed) return [];
      if (this.outlineCache !== null) return this.outlineCache;
      type BookmarkMod = WrappedPdfiumModule & {
        FPDFBookmark_GetFirstChild(doc: number, parent: number): number;
        FPDFBookmark_GetNextSibling(doc: number, bookmark: number): number;
        FPDFBookmark_GetTitle(bookmark: number, buffer: number, length: number): number;
        FPDFBookmark_GetDest(doc: number, bookmark: number): number;
        FPDFBookmark_GetAction(bookmark: number): number;
        FPDFAction_GetType(action: number): number;
        FPDFAction_GetDest(doc: number, action: number): number;
        FPDFDest_GetDestPageIndex(doc: number, dest: number): number;
      };
      const mod = this.mod as unknown as BookmarkMod;
      const docPtr = this.docPtr;

      const readTitle = (bookmark: number): string => {
        const size = mod.FPDFBookmark_GetTitle(bookmark, 0, 0);
        if (!size || size > 65536) return "";
        const ptr = mod.pdfium.wasmExports.malloc(size);
        if (!ptr) return "";
        try {
          const written = mod.FPDFBookmark_GetTitle(bookmark, ptr, size);
          const byteLen = written || size;
          const bytes = getHeapU8(mod).subarray(ptr, ptr + byteLen);
          return new TextDecoder("utf-16le")
            .decode(bytes)
            .replace(/\0+$/g, "")
            .trim();
        } finally {
          mod.pdfium.wasmExports.free(ptr);
        }
      };

      const resolvePage = (bookmark: number): number => {
        let dest = mod.FPDFBookmark_GetDest(docPtr, bookmark);
        if (!dest) {
          const action = mod.FPDFBookmark_GetAction(bookmark);
          // FPDF_ACTION_GOTO = 1
          if (action && mod.FPDFAction_GetType(action) === 1) {
            dest = mod.FPDFAction_GetDest(docPtr, action);
          }
        }
        if (!dest) return 0;
        const pageIndex = mod.FPDFDest_GetDestPageIndex(docPtr, dest);
        if (pageIndex < 0 || pageIndex >= this.pageCount) return 0;
        return pageIndex + 1;
      };

      const out: OutlineEntry[] = [];
      const visited = new Set<number>();
      const walk = (parent: number, depth: number): void => {
        if (depth > 32 || out.length >= 500) return;
        let current = mod.FPDFBookmark_GetFirstChild(docPtr, parent);
        while (current && out.length < 500) {
          if (visited.has(current)) break;
          visited.add(current);
          const title = readTitle(current);
          const page = resolvePage(current);
          if (title && page > 0) out.push({ title, page, depth });
          walk(current, depth + 1);
          current = mod.FPDFBookmark_GetNextSibling(docPtr, current);
        }
      };
      walk(0, 0);
      this.outlineCache = out;
      return out;
    });
  }

  close(): Promise<void> {
    return enqueue(() => {
      if (this.closed) return;
      this.closed = true;
      this.mod.FPDF_CloseDocument(this.docPtr);
      this.mod.pdfium.wasmExports.free(this.filePtr);
    });
  }
}
