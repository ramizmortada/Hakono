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

// ----- reader UI: single bold toggle + exact PDF page jumps -----------------

ok(!view.includes("ReaderFontWeight"), "font weight is a boolean bold toggle");
ok(view.includes("bold={format === \"PDF\" && viewMode === \"reader\" ? bold : undefined}"), "toolbar receives bold toggle");
const toolbar = read("src/components/reader/ReaderToolbar.tsx");
ok(toolbar.includes("onBoldChange?.(!bold)"), "toolbar has one bold toggle button");
ok(!toolbar.includes("onFontWeightChange"), "three-state weight control removed");
ok(toolbar.includes("grid-cols-[1fr_auto_1fr]"), "footer uses centered three-column grid");
ok(toolbar.includes("pointer-events-none invisible"), "mode-specific controls keep their space as placeholders");

const pdfReader = read("src/components/reader/PdfReader.tsx");
ok(!pdfReader.includes("scrollIntoView"), "PDF jump no longer uses scrollIntoView");
ok(pdfReader.includes("batched.call(doc, true)"), "jump waits for priority page-size probe");
ok(pdfReader.includes("typeof batched === \"function\""), "page sizes fall back to getPageSize for stale doc instances");
ok(pdfReader.includes("useLayoutEffect"), "jump runs in layout effect before paint");
ok(pdfReader.includes("jumpingRef"), "programmatic jumps suppress scroll-driven page changes");
ok(pdfReader.includes("size={pageSizes?.[idx] ?? null}"), "page containers size from real PDF page sizes");
ok(pdfReader.includes("priority={pageNumber === initialPageRef.current}"), "target page renders first");
const engineTs = read("src/lib/reader/pdfiumEngine.ts");
ok(engineTs.includes("getPageSizes("), "pdfium engine exposes getPageSizes");
ok(engineTs.includes("jobQueue.unshift"), "PDFium queue supports priority jobs");

// ----- reader themes: light + dark from app tokens ---------------------------

const css = read("src/index.css");
ok(css.includes('[data-reader-theme="light"]'), "light reader theme tokens exist");
ok(css.includes('[data-reader-theme="dark"]'), "dark reader theme tokens exist");
ok(toolbar.includes('export type ReaderTheme = "dark" | "light"'), "only dark and light themes are supported");
ok(!toolbar.includes("sepia"), "sepia theme control removed");
ok(!/zinc-|#0b0b0c|#141416|white\//.test(toolbar), "toolbar uses theme tokens, not hardcoded colors");
ok(view.includes("data-reader-theme={theme}"), "reader root exposes the active theme");
ok(view.includes("theme={theme}\n        onThemeChange={handleThemeChange}"), "theme control works in PDF and reader modes");
ok(read("src/components/reader/PdfReader.tsx").includes("bg-[hsl(var(--muted))]"), "PDF view backdrop follows the theme");
ok(!read("src/components/reader/PdfReflowReader.tsx").includes("sepia"), "reflow uses only light and dark themes");

// ----- shared font picker (subtitles + reader) ------------------------------

const fontPicker = read("src/components/ui/font-picker.tsx");
ok(fontPicker.includes("listSystemFonts"), "shared font picker loads installed system fonts");
ok(fontPicker.includes("rankTextOptions"), "shared font picker has search ranking");
ok(fontPicker.includes("data-reader-theme={theme}") || read("src/components/ui/popover.tsx").includes("data-reader-theme={theme}"), "font popover portal follows reader theme");
const subtitleControls = read("src/components/SubtitleStyleControls.tsx");
ok(subtitleControls.includes('from "@/components/ui/font-picker"'), "subtitle controls reuse shared font picker");
ok(!subtitleControls.includes("function FontPicker"), "subtitle controls no longer own the font picker");
ok(toolbar.includes('from "@/components/ui/font-picker"'), "reader toolbar reuses shared font picker");
ok(read("src/components/reader/PdfReflowReader.tsx").includes("readerFontFamily(fontFamily)"), "reader applies the chosen system font family");

// ----- reader tabs use the shared SegmentedTabs component -------------------

ok(toolbar.includes('from "@/components/ui/segmented-tabs"'), "reader toolbar imports SegmentedTabs");
ok(toolbar.includes('ariaLabel="View mode"'), "PDF/Reader switch uses SegmentedTabs");
ok(toolbar.includes('ariaLabel="OCR language"'), "OCR language switch uses SegmentedTabs");
ok(toolbar.includes('ariaLabel="Reader theme"'), "theme switch uses SegmentedTabs");
ok(!toolbar.includes("Saving…"), "saving indicator removed from footer");
ok(!toolbar.includes("transition-all"), "no catch-all transitions on reader chrome");
ok(view.includes("theme-switching"), "theme swaps disable transitions for one frame");
ok(view.includes("onThemeChange={handleThemeChange}"), "reader uses the guarded theme handler");
ok(read("src/components/ui/segmented-tabs.tsx").includes("tooltips?: boolean"), "SegmentedTabs can suppress tooltips");
ok(toolbar.includes("tooltips={false}"), "reader theme tabs have no tooltips");
ok(!toolbar.includes('title="'), "reader buttons have no native title tooltips");
ok(view.includes("EDGE_ZONE"), "fullscreen chrome is edge-triggered");
ok(view.includes("setHeaderVisible(y <= EDGE_ZONE)"), "fullscreen header reveals only at top edge");
ok(view.includes("setFooterVisible(y >= window.innerHeight - EDGE_ZONE)"), "fullscreen footer reveals only at bottom edge");
ok(!view.includes("chromeVisible"), "fullscreen bars no longer show on interior cursor movement");
ok(!toolbar.includes('onClick={() => onViewModeChange("pdf")}'), "hand-rolled view mode tabs removed");

// ----- reader typography controls --------------------------------------------

ok(toolbar.includes('ariaLabel="Line height"'), "line height control uses SegmentedTabs");
ok(toolbar.includes('ariaLabel="Column width"'), "column width control uses SegmentedTabs");
const reflowTs = read("src/components/reader/PdfReflowReader.tsx");
ok(reflowTs.includes("LINE_HEIGHT_VALUES") && reflowTs.includes("LINE_HEIGHT_VALUES[lineHeight]"), "reflow applies the chosen line height");
ok(reflowTs.includes("COLUMN_WIDTH_CLASSES[columnWidth]"), "reflow applies the chosen column width");
ok(!reflowTs.includes("leading-[1.85]"), "reflow line height is no longer hardcoded");
ok(view.includes("lineHeight: ReaderLineHeight") && view.includes("columnWidth: ReaderColumnWidth"), "line height and column width persist in reader prefs");

// ----- reader keyboard shortcuts, page input & search (Phase 4) -------------

ok(toolbar.includes("function PageNumberInput"), "page number input buffers its draft before committing");
ok(toolbar.includes('aria-label="Page number"') && toolbar.includes('inputMode="numeric"'), "page input is a numeric text field with hidden spinners");
ok(!toolbar.includes("max={totalPages ?? undefined}"), "page input no longer uses the old clamping number input");
ok(toolbar.includes("editingRef") && toolbar.includes('e.key === "Escape"'), "page input commits on Enter/blur and reverts on Escape");
ok(toolbar.includes("onOpenSearch") && toolbar.includes('"Search in book"'), "header exposes a search button");

const pdfReaderPhase4 = read("src/components/reader/PdfReader.tsx");
ok(!pdfReaderPhase4.includes("ArrowRight"), "duplicate arrow-key navigation removed from PdfReader");
ok(view.includes('e.key === "f" || e.key === "F"'), "Ctrl/Cmd+F opens in-book search");
ok(view.includes('e.key === "ArrowRight" || e.key === "PageDown"') && view.includes('e.key === "ArrowLeft" || e.key === "PageUp"'), "arrow and PageUp/PageDown keys navigate pages");
ok(view.includes('e.key === "b" || e.key === "B"') && view.includes("setBold((b) => !b)"), "B toggles bold in reader mode");
ok(view.includes('e.key === "+" || e.key === "="') && view.includes('e.key === "-" || e.key === "_"'), "+/- changes font size in reflow");
ok(view.includes("isContentEditable"), "single-key shortcuts are ignored while typing");
ok(view.includes("extractPageText(p - 1)") && view.includes("ocrCacheRef.current.get(p)"), "search scans embedded text then falls back to OCR");
ok(view.includes("MAX_HITS = 120"), "search results are capped");
ok(view.includes("const searchIdRef = useRef(0)"), "search effects are cancellable");

const searchPanel = read("src/components/reader/ReaderSearchSidebar.tsx");
ok(searchPanel.includes("<aside") && searchPanel.includes('aria-label="Search in book"'), "search is a docked sidebar that does not overlay the page");
ok(searchPanel.includes("border-l") && !searchPanel.includes("border-r border-[hsl(var(--border))] bg-[hsl(var(--background))] text-[hsl(var(--foreground))]\""), "search sidebar docks on the right, leaving the left for chapters");
ok(view.indexOf("<PdfReflowReader") < view.indexOf("<ReaderSearchSidebar") && view.indexOf(") : bytes ? (") < view.indexOf("<ReaderSearchSidebar"), "search sidebar renders after the reading pane");
ok(view.includes("const toggleSearch = useCallback") && view.includes("onOpenSearch={format === \"PDF\" && pdfDoc ? toggleSearch : undefined}"), "header search button toggles the sidebar");
ok(toolbar.includes('aria-pressed={searchActive}'), "header search button reflects the toggle state");
ok(searchPanel.includes('aria-label="Previous match"') && searchPanel.includes('aria-label="Next match"'), "search sidebar has previous/next match buttons");
ok(searchPanel.includes("e.shiftKey") && searchPanel.includes("onNext()"), "Enter steps to next match, Shift+Enter to previous");
ok(searchPanel.includes('e.key === "Escape"'), "Escape closes search");
ok(view.includes("const openSearch = useCallback") && view.includes("if (searchOpen) setSearchFocusSignal"), "Ctrl+F and the header button share one search opener");
ok(view.includes("ReaderSearchSidebar") && !view.includes("ReaderSearchPanel"), "reader renders the search sidebar");
ok(view.includes("stepSearchHit") && view.includes("(searchActiveIndex + delta + len) % len"), "search result navigation wraps through all hits");
ok(reflowTs.includes("function highlightText") && reflowTs.includes("highlightQuery"), "reflow highlights search matches");

const booksRs = read("src-tauri/src/commands/books.rs");
ok(booksRs.includes("SetAreBrowserAcceleratorKeysEnabled(false)"), "reader window disables WebView2's native Ctrl+F find bar");
ok(read("src-tauri/Cargo.toml").includes('webview2-com = "0.39"'), "webview2-com dependency present for the reader accelerator fix");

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
