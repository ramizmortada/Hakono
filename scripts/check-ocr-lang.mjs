// OCR language-switch + Arabic embedded-text check (no test runner needed).
// Usage: npm run check:ocr-lang
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  cleanOcrText,
  hasUsableEmbeddedText,
  isOcrTextPlausibleForLang,
  normalizeEmbeddedText,
} from "../src/lib/reader/ocrEngine.ts";

let passed = 0;
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    console.error(`FAIL ${label}\n  expected ${e}\n  actual   ${a}`);
    process.exit(1);
  }
  passed += 1;
}
function ok(cond, label) {
  if (!cond) {
    console.error(`FAIL ${label}`);
    process.exit(1);
  }
  passed += 1;
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");

// ----- embedded text quality ----------------------------------------------

eq(hasUsableEmbeddedText("", "ara"), false, "empty page is not usable");
eq(hasUsableEmbeddedText("Page 1", "eng"), false, "tiny text is not usable");
eq(
  hasUsableEmbeddedText(
    "This is a normal scanned-book page with plenty of clean embedded English text.",
    "eng",
  ),
  true,
  "clean English embedded text is usable",
);
eq(
  hasUsableEmbeddedText(
    "السلام عليكم ورحمة الله وبركاته هذا نص عربي سليم للاختبار والقراءة",
    "ara",
  ),
  true,
  "clean logical-order Arabic is usable",
);
eq(
  hasUsableEmbeddedText(
    "ﺍﻟﺴﻼﻡ ﻋﻠﻴﻜﻢ ﻭﺭﺣﻤﺔ ﺍﻟﻠﻪ ﻭﺑﺮﻛﺎﺗﻪ ﻫﺬﺍ ﻧﺺ ﻋﺮﺑﻲ",
    "ara",
  ),
  false,
  "Arabic presentation forms are flagged as garbled",
);
eq(
  hasUsableEmbeddedText(
    "ملاسلا مكيلع ةمحرو هللا هتاكربو اذه صن يبرع ميلس رابتخلال",
    "ara",
  ),
  false,
  "reversed visual-order Arabic is flagged as garbled",
);
eq(
  hasUsableEmbeddedText(
    "السلامعليكمورحمةاللهوبركاتهذا السلامعليكمورحمةاللهوبركاتهذا السلامعليكمورحمةاللهوبركاتهذا",
    "ara",
  ),
  false,
  "glued disconnected Arabic words are flagged as garbled",
);
eq(
  hasUsableEmbeddedText(
    "ملاسلا مكيلع ةمحرو هللا هتاكربو اذه صن يبرع ميلس رابتخلال",
    "eng",
  ),
  false,
  "garbled Arabic is unusable even when OCR language is English",
);
eq(normalizeEmbeddedText("ﺍﻟﺴﻼﻡ"), "السلام", "NFKC restores base Arabic letters");
eq(
  cleanOcrText("ﺍﻟﺴﻼﻡ ﻋﻠﻴﻜﻢ\n\nﻭﺭﺣﻤﺔ ﺍﻟﻠﻪ"),
  "السلام عليكم\n\nورحمة الله",
  "cleanOcrText normalizes presentation forms to base Arabic",
);

// ----- cached OCR text plausibility ---------------------------------------

eq(isOcrTextPlausibleForLang("", "ara"), true, "blank cached page stays valid");
eq(
  isOcrTextPlausibleForLang("السلام عليكم ورحمة الله وبركاته", "ara"),
  true,
  "Arabic text is plausible for ara",
);
eq(
  isOcrTextPlausibleForLang("this is clearly english ocr output", "ara"),
  false,
  "English gibberish saved as ara is rejected",
);
eq(
  isOcrTextPlausibleForLang("This is clearly clean English OCR output.", "eng"),
  true,
  "English text is plausible for eng",
);
eq(
  isOcrTextPlausibleForLang("السلام عليكم ورحمة الله وبركاته هذا نص عربي", "eng"),
  false,
  "Arabic text saved as eng is rejected",
);
eq(
  isOcrTextPlausibleForLang("Hello مرحبا this is a mixed page text", "eng+ara"),
  true,
  "mixed text is plausible for eng+ara",
);
eq(
  isOcrTextPlausibleForLang("ﺍﻟﺴﻼﻡ ﻋﻠﻴﻜﻢ ﻭﺭﺣﻤﺔ ﺍﻟﻠﻪ", "ara"),
  true,
  "presentation-form Arabic counts as Arabic for ara",
);

// ----- source invariants: BookReaderView.tsx ------------------------------

const view = read("src/components/reader/BookReaderView.tsx");
ok(view.includes("handleOcrLangChange"), "language change handler exists");
ok(!view.includes("ocrBusyRef"), "busy flag replaced by loop promise");
ok(
  !view.includes("lang: ocrLang"),
  "OCR loop saves using captured lang, not stale closure state",
);
const runIdChecks = view.match(/ocrRunIdRef\.current !== runId/g) ?? [];
ok(runIdChecks.length >= 5, "run-id checks guard every await in OCR loop");
ok(
  view.includes("releaseWorker") || view.includes("oldWorker.dispose()") || view.includes("oldWorker?.dispose()"),
  "old-language worker is torn down on language change",
);
ok(
  /useEffect\(\(\) => \{[\s\S]*?startOcrBook\(\);\s*\}[\s\S]*?\[format, viewMode, pdfDoc, startOcrBook\]\)/.test(view),
  "auto-start effect is keyed on mode/book, not language",
);
ok(
  view.includes("hasUsableEmbeddedText(existing, lang)"),
  "pump uses embedded-text quality helper",
);
ok(
  view.includes("onOcrLangChange={format === \"PDF\" ? handleOcrLangChange : undefined}"),
  "toolbar is wired to handleOcrLangChange",
);
ok(
  /if \(ocrLoopPromiseRef\.current\) \{[\s\S]*?ocrPumpRequestedRef\.current = true/.test(view),
  "pump requests a re-run instead of dropping work when busy",
);

// ----- source invariants: PdfReflowReader.tsx -----------------------------

const reflow = read("src/components/reader/PdfReflowReader.tsx");
ok(reflow.includes("hasUsableEmbeddedText("), "reflow checks embedded text quality");
ok(reflow.includes("embeddedUsable"), "reflow prefers OCR over garbled embedded text");
ok(reflow.includes("normalizeEmbeddedText("), "reflow normalizes presentation forms");
ok(reflow.includes('dir="auto" className="m-0 text-start"'), "RTL applied per paragraph");

// ----- source invariants: ocrEngine.ts ------------------------------------

const engine = read("src/lib/reader/ocrEngine.ts");
ok(engine.includes("releaseWorker"), "worker manager exposes releaseWorker");
ok(engine.includes("initChain"), "worker init is serialized");
ok(engine.includes("disposed during init"), "worker init respects disposal");

// ----- cache versioning + implausible row cleanup -------------------------

ok(
  view.includes("isOcrTextPlausibleForLang(text, ocrLang)"),
  "cache load filters implausible rows for the selected language",
);
ok(
  view.includes("api\n            .deleteOcrPages(") ||
    view.includes(".deleteOcrPages(target.filePath, ocrLang, implausiblePages)"),
  "implausible cached pages are deleted for re-OCR",
);
ok(
  view.includes("api.clearOcrCache(target.filePath, ocrLang)"),
  "clear OCR cache is scoped to the current language",
);

const migrations = read("src-tauri/src/db/migrations.rs");
ok(migrations.includes("cache_version"), "page_ocr_cache has a cache_version column");
const dbBooks = read("src-tauri/src/db/books.rs");
ok(
  /OCR_CACHE_VERSION: i64 = \d+/.test(dbBooks),
  "OCR cache version constant exists",
);
ok(
  dbBooks.includes("AND cache_version = ?3"),
  "get_ocr_pages ignores rows from older OCR pipeline versions",
);
ok(
  dbBooks.includes("cache_version = excluded.cache_version"),
  "save_ocr_page stamps rows with the current cache version",
);
ok(dbBooks.includes("pub fn delete_ocr_pages"), "delete_ocr_pages exists in the DB layer");
const api = read("src/lib/api.ts");
ok(api.includes("deleteOcrPages"), "frontend API exposes deleteOcrPages");

console.log(`check-ocr-lang: ${passed} checks passed`);
