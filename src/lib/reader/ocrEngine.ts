import type { Worker } from "tesseract.js";

export type OcrLang = "eng" | "ara" | "eng+ara";

export const OCR_LANG_LABELS: Record<OcrLang, string> = {
  eng: "English",
  ara: "Arabic",
  "eng+ara": "English + Arabic",
};

/**
 * Preprocess a rendered PDF page ImageData for cleaner OCR:
 * - Convert to luminance grayscale
 * - Stretch contrast between dark ink and yellowed/gray paper background
 * - Soft-threshold faint bleed-through and shadows to pure white
 */
export function preprocessImageDataForOcr(source: ImageData): HTMLCanvasElement {
  const { width, height, data } = source;
  const out = new Uint8ClampedArray(data.length);

  // First pass: estimate 5th/95th percentile luminance via lightweight histogram
  const hist = new Uint32Array(256);
  const totalPixels = width * height;
  const step = totalPixels > 800_000 ? 4 : 1;
  let sampled = 0;
  for (let i = 0; i < data.length; i += 4 * step) {
    const lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    hist[lum]++;
    sampled++;
  }

  let low = 0;
  let acc = 0;
  const lowTarget = sampled * 0.02;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= lowTarget) {
      low = v;
      break;
    }
  }
  let high = 255;
  acc = 0;
  const highTarget = sampled * 0.12;
  for (let v = 255; v >= 0; v--) {
    acc += hist[v];
    if (acc >= highTarget) {
      high = v;
      break;
    }
  }
  const span = Math.max(40, high - low);

  for (let i = 0; i < data.length; i += 4) {
    const lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    let norm = ((lum - low) * 255) / span;
    if (norm < 0) norm = 0;
    else if (norm > 255) norm = 255;
    // Push very light paper/bleed-through to pure white, keep dark ink crisp
    const val = norm > 215 ? 255 : norm < 85 ? Math.max(0, norm * 0.7) : norm;
    out[i] = val;
    out[i + 1] = val;
    out[i + 2] = val;
    out[i + 3] = 255;
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.putImageData(new ImageData(out, width, height), 0, 0);
  }
  return canvas;
}

/**
 * Clean common OCR scan artifacts without altering real prose:
 * - Drop lines that are only scan noise (isolated |, _, ~, -, stray dots)
 * - De-hyphenate wrapped words ("calcu-\nlated" -> "calculated")
 * - Collapse excessive whitespace while keeping paragraph breaks
 */
export function cleanOcrText(raw: string): string {
  // NFKC first: Tesseract can emit Arabic presentation forms (disconnected
  // glyphs). Normalizing here keeps stored/cached Arabic as base letters.
  const normalized = normalizeEmbeddedText(raw)
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  const rawBlocks = normalized.split(/\n{2,}/);
  const cleanedBlocks: string[] = [];

  for (const block of rawBlocks) {
    const lines = block
      .split("\n")
      .map((line) => line.replace(/[ \t]+/g, " ").trim())
      .filter((line) => {
        if (!line) return false;
        // Drop pure punctuation / scan-speck lines (no letters or digits at all)
        if (!/[\p{L}\p{N}]/u.test(line)) return false;
        // Drop 1-char stray noise symbols other than digits (page numbers can stay or be filtered)
        if (line.length === 1 && !/\d/.test(line)) return false;
        return true;
      });
    if (lines.length === 0) continue;

    let joined = "";
    for (const line of lines) {
      if (!joined) {
        joined = line;
      } else if (joined.endsWith("-") && !joined.endsWith(" -")) {
        joined = joined.slice(0, -1) + line;
      } else {
        joined += " " + line;
      }
    }
    const tidy = joined
      .replace(/\s+([,.;:!?،؛؟])/g, "$1")
      .replace(/\s{2,}/g, " ")
      .trim();
    if (tidy) cleanedBlocks.push(tidy);
  }

  return cleanedBlocks.join("\n\n");
}

/**
 * Decide whether embedded PDF text is good enough to skip OCR for.
 * Scanned pages have no text at all, and many Arabic PDFs embed glyphs as
 * presentation forms (U+FB50-FDFF / U+FE70-FEFF) or in reversed visual order,
 * which PDFium returns verbatim. Those pages must still go through OCR.
 */
export function hasUsableEmbeddedText(raw: string, _lang?: OcrLang): boolean {
  const text = (raw || "").replace(/\s+/g, " ").trim();
  const compact = text.replace(/\s+/g, "");
  if (compact.length <= 20) return false;

  // Arabic presentation forms = disconnected glyphs, not real searchable text.
  if (/[\uFB50-\uFDFF\uFE70-\uFEFF]/.test(text)) return false;

  const arabicLetters = text.match(/[\u0621-\u064A]/g) ?? [];
  // Apply Arabic heuristics regardless of the selected language: reversed or
  // glued embedded Arabic is unusable even when OCR runs in English.
  if (arabicLetters.length >= 8) {
    const words = text.split(/[\s]+/).filter((w) => /[\u0621-\u064A]/.test(w));
    if (words.length >= 3) {
      const avgLen = words.join("").length / words.length;
      // Reversed visual order: the definite article "ال" gets flipped to "لا"
      // at the end of each word instead of starting words normally.
      const endsWithAl = words.filter((w) => /[\u0621-\u064A]لا$/.test(w)).length;
      const startsWithAl = words.filter((w) => /^ال[\u0621-\u064A]/.test(w)).length;
      if (endsWithAl >= 2 && endsWithAl > startsWithAl * 2) return false;
      // Disconnected letters glued into huge "words".
      if (avgLen > 18) return false;
    }
  }
  return true;
}

/**
 * Rough sanity check that cached OCR text matches the language it was saved
 * under. Catches mislabeled rows (e.g. English gibberish saved as Arabic).
 * Blank entries and digit/punctuation-only pages are accepted as-is.
 */
export function isOcrTextPlausibleForLang(text: string, lang: OcrLang): boolean {
  const raw = (text || "").trim();
  if (!raw) return true;
  const t = normalizeEmbeddedText(raw);
  const letters = t.match(/\p{L}/gu) ?? [];
  if (letters.length === 0) return true;
  const arabic = (t.match(/[\u0621-\u064A]/g) ?? []).length;
  const latin = (t.match(/[A-Za-z]/g) ?? []).length;
  const arabicRatio = arabic / letters.length;
  const latinRatio = latin / letters.length;
  if (lang === "ara") return arabicRatio >= 0.3;
  if (lang === "eng") return latinRatio >= 0.5 && arabicRatio < 0.5;
  // eng+ara: most letters should come from the expected scripts.
  return arabicRatio + latinRatio >= 0.5;
}

/** Normalize text for display/storage: presentation forms -> base letters. */
export function normalizeEmbeddedText(raw: string): string {
  try {
    return raw.normalize("NFKC");
  } catch {
    return raw;
  }
}

/** Manages a single reusable Tesseract.js worker for one OCR language setting. */
export class OcrWorkerManager {
  private worker: Worker | null = null;
  private currentLang: OcrLang | null = null;
  private initChain: Promise<unknown> = Promise.resolve();
  private disposed = false;

  /** Queue a worker operation behind any in-flight language switch. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.initChain.then(fn, fn);
    this.initChain = task.catch(() => {});
    return task;
  }

  private async loadWorker(lang: OcrLang): Promise<Worker> {
    if (this.disposed) {
      throw new Error("OCR worker has been disposed.");
    }
    if (this.worker && this.currentLang === lang) {
      return this.worker;
    }
    if (this.worker) {
      const old = this.worker;
      this.worker = null;
      this.currentLang = null;
      await old.terminate().catch(() => {});
    }
    this.currentLang = lang;
    const { createWorker } = await import("tesseract.js");
    const worker = await createWorker(lang);
    if (this.disposed) {
      await worker.terminate().catch(() => {});
      throw new Error("OCR worker disposed during init.");
    }
    if (this.currentLang !== lang) {
      // A newer language request superseded this init.
      await worker.terminate().catch(() => {});
      throw new Error("OCR language changed during worker init.");
    }
    this.worker = worker;
    return worker;
  }

  private async ensureWorker(lang: OcrLang): Promise<Worker> {
    if (this.disposed) {
      throw new Error("OCR worker has been disposed.");
    }
    if (this.worker && this.currentLang === lang) {
      return this.worker;
    }
    return this.enqueue(() => this.loadWorker(lang));
  }

  async recognizeImageData(imageData: ImageData, lang: OcrLang): Promise<string> {
    const worker = await this.ensureWorker(lang);
    const canvas = preprocessImageDataForOcr(imageData);
    const result = await worker.recognize(canvas);
    return cleanOcrText(result.data.text || "");
  }

  /** Terminate the current worker but keep the manager usable for the next language. */
  async releaseWorker(): Promise<void> {
    await this.enqueue(async () => {
      const w = this.worker;
      this.worker = null;
      this.currentLang = null;
      if (w) {
        await w.terminate().catch(() => {});
      }
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const w = this.worker;
    this.worker = null;
    this.currentLang = null;
    if (w) {
      await w.terminate().catch(() => {});
    }
  }
}
