import type { Page, Worker } from "tesseract.js";

/**
 * Tesseract language code ("ara", "eng", "rus", ...) or a combined pair
 * ("eng+ara"). OCR picks the primary language from the detected script and
 * labels cached rows from the scripts actually present in the text.
 */
export type OcrLang = string;

export function isOcrLang(value: unknown): value is OcrLang {
  return (
    typeof value === "string" &&
    value !== "auto" &&
    /^[a-z_]{3,8}(\+[a-z_]{3,8})*$/.test(value)
  );
}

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
  // Combined or other languages: most letters should come from the scripts
  // their Tesseract language codes write in. Unknown codes are accepted.
  const kinds = new Set(
    String(lang)
      .split("+")
      .map((code) => scriptKindOfLang(code))
      .filter((k): k is ScriptKind => k !== null),
  );
  if (kinds.size === 0) return true;
  const counts = countScripts(t);
  const matched = [...kinds].reduce((sum, k) => sum + counts[k], 0);
  return matched / letters.length >= 0.5;
}

/** Normalize text for display/storage: presentation forms -> base letters. */
export function normalizeEmbeddedText(raw: string): string {
  try {
    return raw.normalize("NFKC");
  } catch {
    return raw;
  }
}

type ScriptKind =
  | "arabic"
  | "latin"
  | "cyrillic"
  | "greek"
  | "hebrew"
  | "devanagari"
  | "thai"
  | "hangul"
  | "cjk";

const SCRIPT_PATTERNS: Array<[ScriptKind, RegExp]> = [
  ["arabic", /[\u0621-\u064A\u0660-\u0669\uFB50-\uFDFF\uFE70-\uFEFF]/g],
  ["latin", /[A-Za-z\u00C0-\u024F]/g],
  ["cyrillic", /[\u0400-\u04FF]/g],
  ["greek", /[\u0370-\u03FF]/g],
  ["hebrew", /[\u0590-\u05FF]/g],
  ["devanagari", /[\u0900-\u097F]/g],
  ["thai", /[\u0E00-\u0E7F]/g],
  ["hangul", /[\uAC00-\uD7AF\u1100-\u11FF]/g],
  ["cjk", /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF]/g],
];

/** Default Tesseract language for each script (used when labelling text). */
const SCRIPT_DEFAULT_LANG: Record<ScriptKind, string> = {
  arabic: "ara",
  latin: "eng",
  cyrillic: "rus",
  greek: "ell",
  hebrew: "heb",
  devanagari: "hin",
  thai: "tha",
  hangul: "kor",
  cjk: "chi_sim",
};

/** Map a Tesseract language code to the script it writes in. */
function scriptKindOfLang(code: string): ScriptKind | null {
  if (/^(ara|urd|fas|pus|snd)$/.test(code)) return "arabic";
  if (/^(eng|fra|deu|spa|ita|por|nld|tur|pol|ces|swe|nor|dan|fin|hun|ron|cat|ind|msa|vie|lat)$/.test(code)) return "latin";
  if (/^(rus|ukr|bul|srp|bel|kaz|mkd|tgk)$/.test(code)) return "cyrillic";
  if (code === "ell") return "greek";
  if (/^(heb|yid)$/.test(code)) return "hebrew";
  if (/^(hin|mar|nep|san)$/.test(code)) return "devanagari";
  if (code === "tha") return "thai";
  if (code === "kor") return "hangul";
  if (/^(jpn|chi_sim|chi_tra)$/.test(code)) return "cjk";
  return null;
}

function countScripts(text: string): Record<ScriptKind, number> {
  const counts: Record<ScriptKind, number> = {
    arabic: 0,
    latin: 0,
    cyrillic: 0,
    greek: 0,
    hebrew: 0,
    devanagari: 0,
    thai: 0,
    hangul: 0,
    cjk: 0,
  };
  for (const [kind, pattern] of SCRIPT_PATTERNS) {
    counts[kind] = (text.match(pattern) ?? []).length;
  }
  return counts;
}

/**
 * Label recognized OCR text by the scripts actually present. A mostly-Arabic
 * page with an English footnote (or any other meaningful secondary script)
 * gets a combined label; a pure page keeps its single script's language.
 */
export function classifyOcrLang(text: string): OcrLang {
  const t = normalizeEmbeddedText(text || "");
  if (!t.trim()) return "eng+ara";
  const counts = countScripts(t);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (total === 0) return "eng+ara";
  const full = SCRIPT_PATTERNS.filter(([kind]) => counts[kind] > 0)
    .map(([kind]) => ({ kind, count: counts[kind] }))
    .sort((a, b) => b.count - a.count);
  const primary = full[0];
  const primaryLang = SCRIPT_DEFAULT_LANG[primary.kind];
  const secondary = full.find(
    (s) =>
      s.kind !== primary.kind &&
      s.count >= 12 &&
      s.count / total >= 0.02,
  );
  if (secondary) {
    const secondaryLang = SCRIPT_DEFAULT_LANG[secondary.kind];
    // Keep the historical "eng+ara" label for the Arabic/English pair.
    if (
      (primaryLang === "ara" && secondaryLang === "eng") ||
      (primaryLang === "eng" && secondaryLang === "ara")
    ) {
      return "eng+ara";
    }
    return [primaryLang, secondaryLang].sort().join("+");
  }
  // A small amount of another script below the threshold still means it is
  // not a pure single-language page; fall back to the bilingual pair label.
  if (primary.count / total < 0.85) return "eng+ara";
  return primaryLang;
}

const LANG_NAMES: Record<string, string> = {
  ara: "Arabic",
  eng: "English",
  rus: "Russian",
  ell: "Greek",
  heb: "Hebrew",
  hin: "Hindi",
  tha: "Thai",
  kor: "Korean",
  jpn: "Japanese",
  chi_sim: "Chinese",
  chi_tra: "Chinese",
  urd: "Urdu",
  fas: "Persian",
  fra: "French",
  deu: "German",
  spa: "Spanish",
  ita: "Italian",
  por: "Portuguese",
  nld: "Dutch",
  tur: "Turkish",
  pol: "Polish",
  ukr: "Ukrainian",
};

const LANG_SHORT: Record<string, string> = {
  eng: "EN",
  ara: "AR",
  rus: "RU",
  ell: "EL",
  heb: "HE",
  hin: "HI",
  tha: "TH",
  kor: "KO",
  jpn: "JA",
  chi_sim: "ZH",
  chi_tra: "ZH",
  urd: "UR",
  fas: "FA",
  fra: "FR",
  deu: "DE",
  spa: "ES",
  ita: "IT",
  por: "PT",
  nld: "NL",
  tur: "TR",
};

/** Short human-readable label for a resolved OCR language. */
export function ocrLangLabel(lang: OcrLang): string {
  const parts = String(lang).split("+").filter(Boolean);
  if (parts.length === 1) {
    return LANG_NAMES[parts[0]] ?? parts[0].toUpperCase();
  }
  const sorted = [...parts].sort();
  if (sorted.length === 2 && sorted[0] === "ara" && sorted[1] === "eng") return "EN + AR";
  return parts.map((p) => LANG_SHORT[p] ?? p.toUpperCase()).join(" + ");
}

export interface OcrRecognitionResult {
  text: string;
  /** Language the page was actually OCR'd with (resolved from Auto). */
  lang: OcrLang;
}

/** Cached OCR result for one page, with optional AI cleanup metadata. */
export interface OcrPageCacheEntry {
  /** Original OCR text (cleaned_text or raw_text). */
  text: string;
  lang: OcrLang;
  aiText?: string | null;
  aiModel?: string | null;
}

/**
 * Text displayed/searched for an OCR page. AI-cleaned text takes precedence
 * over the original OCR text; the original stays available for Restore.
 */
export function displayOcrText(entry: OcrPageCacheEntry | undefined): string {
  if (!entry) return "";
  const ai = entry.aiText?.trim();
  return ai ? entry.aiText ?? "" : entry.text;
}

const OSD_MAX_DIMENSION = 1200;

/** Downscale a preprocessed page for faster script detection. */
function downscaleCanvasForOsd(source: HTMLCanvasElement): HTMLCanvasElement {
  const maxSide = Math.max(source.width, source.height);
  if (maxSide <= OSD_MAX_DIMENSION) return source;
  const scale = OSD_MAX_DIMENSION / maxSide;
  const target = document.createElement("canvas");
  target.width = Math.max(1, Math.round(source.width * scale));
  target.height = Math.max(1, Math.round(source.height * scale));
  const ctx = target.getContext("2d");
  if (!ctx) return source;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, target.width, target.height);
  return target;
}

/**
 * Minimum Tesseract OSD script confidence before trusting the detected script.
 * OSD reports (best / runner-up - 1) / 0.3 (0..2).
 */
export const OSD_MIN_SCRIPT_CONFIDENCE = 1;

/**
 * Map a Tesseract OSD script name to the primary OCR language. Only the
 * dominant script picks the primary model; the other common script is merged
 * per line by confidence, so mixed pages keep both scripts without forcing
 * both models onto every line.
 */
export function primaryLangFromScript(
  script: string | null | undefined,
  confidence: number | null | undefined,
): OcrLang {
  const score = typeof confidence === "number" && Number.isFinite(confidence) ? confidence : 0;
  if (score <= OSD_MIN_SCRIPT_CONFIDENCE) return "eng";
  const name = (script ?? "").trim().toLowerCase();
  if (name.includes("arabic")) return "ara";
  if (name.includes("hebrew")) return "heb";
  if (name.includes("cyrillic")) return "rus";
  if (name.includes("greek")) return "ell";
  if (name.includes("devanagari")) return "hin";
  if (name.includes("thai")) return "tha";
  if (name.includes("hangul") || name.includes("korean")) return "kor";
  if (name.includes("japanese")) return "jpn";
  if (name.includes("han") || name.includes("chinese")) return "chi_sim";
  if (name.includes("latin")) return "eng";
  return "eng";
}

/**
 * Languages to recognize for a page: the dominant script's model plus the
 * other common script used in mixed books (English footnotes/quotes on an
 * Arabic or other-language page, or Arabic text on an English page).
 */
export function recognitionLanguagesFor(primary: OcrLang): [OcrLang, OcrLang] {
  return primary === "eng" ? ["eng", "ara"] : [primary, "eng"];
}

interface OcrPassLine {
  text: string;
  confidence: number;
  x0: number;
  y0: number;
  y1: number;
}

function collectPassLines(page: Page): OcrPassLine[] {
  const out: OcrPassLine[] = [];
  for (const block of page.blocks ?? []) {
    for (const para of block.paragraphs ?? []) {
      for (const line of para.lines ?? []) {
        const text = (line.text ?? "").trim();
        if (!text) continue;
        const bbox = line.bbox;
        out.push({
          text,
          confidence: line.confidence ?? 0,
          x0: bbox?.x0 ?? 0,
          y0: bbox?.y0 ?? 0,
          y1: bbox?.y1 ?? 0,
        });
      }
    }
  }
  return out;
}

function verticalOverlap(a: OcrPassLine, b: OcrPassLine): number {
  const overlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  const minHeight = Math.max(1, Math.min(a.y1 - a.y0, b.y1 - b.y0));
  return overlap / minHeight;
}

/**
 * Merge two single-language OCR passes line by line: keep the primary pass
 * unless the secondary pass is clearly more confident about the same visual
 * line. This keeps a pure Arabic page free of invented English words while
 * still recovering an English footnote that the Arabic model turned into
 * gibberish (and vice versa).
 */
export function mergeOcrPasses(primary: OcrPassLine[], secondary: OcrPassLine[]): string {
  const chosen: OcrPassLine[] = [];
  const usedSecondary = new Set<number>();
  for (const line of primary) {
    const matches = secondary
      .map((other, idx) => ({ other, idx, ov: verticalOverlap(line, other) }))
      .filter((m) => m.ov >= 0.5)
      .sort((a, b) => a.other.x0 - b.other.x0 || a.other.y0 - b.other.y0);
    if (matches.length === 0) {
      chosen.push(line);
      continue;
    }
    const confidence =
      matches.reduce((sum, m) => sum + m.other.confidence, 0) / matches.length;
    if (confidence > line.confidence + 8) {
      // The same secondary line can span several primary lines; emit it once.
      if (matches.every((m) => usedSecondary.has(m.idx))) continue;
      matches.forEach((m) => usedSecondary.add(m.idx));
      chosen.push({
        ...line,
        text: matches.map((m) => m.other.text).join(" "),
        confidence,
      });
    } else {
      chosen.push(line);
    }
  }
  // Secondary lines with no overlap at all (e.g. a line the primary pass missed).
  secondary.forEach((other, idx) => {
    if (usedSecondary.has(idx)) return;
    const overlaps = primary.some((line) => verticalOverlap(line, other) >= 0.5);
    if (!overlaps) chosen.push(other);
  });
  chosen.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  return cleanOcrText(chosen.map((line) => line.text).join("\n"));
}

/**
 * Manages reusable Tesseract.js workers: one per language used on this book
 * (so a mixed book can alternate without re-initializing) plus a lazy,
 * optional OSD worker that detects the page's dominant script. All worker
 * creation is serialized.
 */
export class OcrWorkerManager {
  private workers = new Map<OcrLang, Worker>();
  private osdWorker: Worker | null = null;
  private osdUnavailable = false;
  private osdCreating: Promise<Worker | null> | null = null;
  private initChain: Promise<unknown> = Promise.resolve();
  private disposed = false;

  /** Queue a worker operation behind any in-flight worker creation. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.initChain.then(fn, fn);
    this.initChain = task.catch(() => {});
    return task;
  }

  private async loadWorker(lang: OcrLang): Promise<Worker> {
    if (this.disposed) {
      throw new Error("OCR worker has been disposed.");
    }
    const existing = this.workers.get(lang);
    if (existing) return existing;
    const { createWorker } = await import("tesseract.js");
    const worker = await createWorker(lang);
    if (this.disposed) {
      await worker.terminate().catch(() => {});
      throw new Error("OCR worker disposed during init.");
    }
    this.workers.set(lang, worker);
    return worker;
  }

  private async ensureWorker(lang: OcrLang): Promise<Worker> {
    if (this.disposed) {
      throw new Error("OCR worker has been disposed.");
    }
    const existing = this.workers.get(lang);
    if (existing) return existing;
    return this.enqueue(async () => this.workers.get(lang) ?? (await this.loadWorker(lang)));
  }

  private async loadOsdWorker(): Promise<Worker | null> {
    if (this.disposed || this.osdUnavailable) return null;
    if (this.osdWorker) return this.osdWorker;
    try {
      const { createWorker, OEM } = await import("tesseract.js");
      // OSD (orientation & script detection) needs the legacy core and
      // non-LSTM "osd" traineddata; the default LSTM-only download lacks it.
      const worker = await createWorker("osd", OEM.DEFAULT, {
        legacyCore: true,
        legacyLang: true,
      });
      if (this.disposed) {
        await worker.terminate().catch(() => {});
        return null;
      }
      this.osdWorker = worker;
      return worker;
    } catch (err) {
      // Do not retry a failing OSD download on every page; English + Arabic
      // still recognizes pure pages because the passes are merged by confidence.
      console.warn("OCR script detection unavailable; merging English + Arabic passes.", err);
      this.osdUnavailable = true;
      return null;
    }
  }

  private async ensureOsdWorker(): Promise<Worker | null> {
    if (this.disposed || this.osdUnavailable) return null;
    if (this.osdWorker) return this.osdWorker;
    if (this.osdCreating) return this.osdCreating;
    const pending = this.enqueue(() => this.loadOsdWorker());
    this.osdCreating = pending;
    try {
      return await pending;
    } finally {
      if (this.osdCreating === pending) this.osdCreating = null;
    }
  }

  private async detectPrimaryLanguageFromCanvas(canvas: HTMLCanvasElement): Promise<OcrLang> {
    const worker = await this.ensureOsdWorker();
    if (!worker) return "eng";
    try {
      // Script detection needs script_confidence, which the worker returns
      // from detect() with no extra output options.
      const result = await worker.detect(downscaleCanvasForOsd(canvas));
      const data = result.data as {
        script?: string | null;
        script_confidence?: number | null;
      };
      return primaryLangFromScript(data.script, data.script_confidence);
    } catch (err) {
      console.warn("OCR script detection failed; merging English + Arabic passes.", err);
      this.osdUnavailable = true;
      if (this.osdWorker === worker) this.osdWorker = null;
      await worker.terminate().catch(() => {});
      return "eng";
    }
  }

  /** Detect the dominant script of a rendered page. */
  async detectLanguage(imageData: ImageData): Promise<OcrLang> {
    const canvas = preprocessImageDataForOcr(imageData);
    return this.detectPrimaryLanguageFromCanvas(canvas);
  }

  private async recognizePass(canvas: HTMLCanvasElement, lang: OcrLang): Promise<OcrPassLine[]> {
    const worker = await this.ensureWorker(lang);
    const result = await worker.recognize(canvas, {}, { blocks: true, text: true });
    const lines = collectPassLines(result.data);
    if (lines.length > 0) return lines;
    const fallback = (result.data.text || "").trim();
    return fallback
      ? [{ text: fallback, confidence: 0, x0: 0, y0: 0, y1: 0 }]
      : [];
  }

  /**
   * Recognize a page with the dominant language plus the other common script,
   * then merge the two passes line by line by confidence. A pure page stays
   * clean (the wrong-language pass has lower confidence and is discarded on
   * every line) while mixed pages keep footnotes/quotes in the other script.
   */
  async recognizeImageData(imageData: ImageData): Promise<OcrRecognitionResult> {
    const canvas = preprocessImageDataForOcr(imageData);
    const primaryLang = await this.detectPrimaryLanguageFromCanvas(canvas);
    const [primary, secondary] = recognitionLanguagesFor(primaryLang);
    const primaryLines = await this.recognizePass(canvas, primary);
    const secondaryLines = await this.recognizePass(canvas, secondary);
    const text = mergeOcrPasses(primaryLines, secondaryLines);
    return { text, lang: classifyOcrLang(text) };
  }

  /** Terminate all workers but keep the manager usable for later OCR. */
  async releaseWorker(): Promise<void> {
    await this.enqueue(async () => {
      const workers = [...this.workers.values()];
      this.workers.clear();
      const osd = this.osdWorker;
      this.osdWorker = null;
      for (const w of workers) {
        await w.terminate().catch(() => {});
      }
      if (osd) await osd.terminate().catch(() => {});
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const workers = [...this.workers.values()];
    this.workers.clear();
    const osd = this.osdWorker;
    this.osdWorker = null;
    for (const w of workers) {
      await w.terminate().catch(() => {});
    }
    if (osd) await osd.terminate().catch(() => {});
  }
}
