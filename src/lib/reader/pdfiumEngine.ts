import { init, type WrappedPdfiumModule } from "@embedpdf/pdfium";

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

  close(): Promise<void> {
    return enqueue(() => {
      if (this.closed) return;
      this.closed = true;
      this.mod.FPDF_CloseDocument(this.docPtr);
      this.mod.pdfium.wasmExports.free(this.filePtr);
    });
  }
}
