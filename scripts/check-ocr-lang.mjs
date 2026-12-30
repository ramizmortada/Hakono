// OCR language-switch + Arabic embedded-text check (no test runner needed).
// Usage: npm run check:ocr-lang
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  classifyOcrLang,
  cleanOcrText,
  displayOcrText,
  hasUsableEmbeddedText,
  isOcrLang,
  isOcrTextPlausibleForLang,
  mergeOcrPasses,
  normalizeEmbeddedText,
  ocrLangLabel,
  primaryLangFromScript,
  recognitionLanguagesFor,
} from "../src/lib/reader/ocrEngine.ts";
import {
  buildReaderBlocks,
  detectScannedPdf,
  isReadableEmbeddedText,
  samplePageIndexes,
  textToParagraphBlocks,
} from "../src/lib/reader/pageStructure.ts";
import {
  activeChapterIndex,
  buildHeadingOutline,
  MAX_BOOKMARK_TITLE_LENGTH,
  mergeChapterRows,
  normalizeOutline,
  parseBookmarkPage,
  sanitizeBookmarkTitle,
  suggestBookmarkTitle,
} from "../src/lib/reader/bookChapters.ts";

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

// ----- OCR language preference + Auto detection (Phase 5.1) ---------------

eq(isOcrLang("auto"), false, "auto is never saved as a resolved OCR language");
eq(isOcrLang("ara"), true, "ara is a resolved OCR language");
eq(isOcrLang("eng+ara"), true, "eng+ara is a resolved OCR language");
eq(isOcrLang("fra"), true, "other Tesseract languages are accepted");
eq(isOcrLang("rus+eng"), true, "combined language pairs are accepted");
eq(isOcrLang(""), false, "empty language is rejected");
// ----- bilingual OCR label (always recognized as English + Arabic) ----------
const arabicBody =
  "حياة له، ويكافح لحماية ذلك البعد العميق للحياة. كلها أشياء يعلمنا إياها فتغنشتاين، فلسفته من صلب الحياة ومعاناتها، وتنطلق من أسئلة الإنسان العادي الذي يعيش في مجرى الحياة ويمارسها.";
eq(classifyOcrLang(arabicBody), "ara", "pure Arabic page is labelled Arabic");
eq(
  classifyOcrLang("This is a plain English page with enough letters to count as English text."),
  "eng",
  "pure English page is labelled English",
);
eq(
  classifyOcrLang(
    `${arabicBody}\n(1) Wittgenstein, Philosophical Investigations. p.123.`,
  ),
  "eng+ara",
  "Arabic page with an English footnote is labelled EN + AR",
);
eq(
  classifyOcrLang(
    `This is a mostly English page with a short Arabic quotation: ${arabicBody}`,
  ),
  "eng+ara",
  "English page with an Arabic quotation is labelled EN + AR",
);
eq(classifyOcrLang(""), "eng+ara", "blank page keeps the bilingual fallback label");
eq(classifyOcrLang("123 456"), "eng+ara", "digit-only text keeps the bilingual fallback label");
eq(
  classifyOcrLang("Это русская страница с достаточно длинным текстом для проверки языка."),
  "rus",
  "pure Cyrillic page is labelled Russian",
);
eq(
  classifyOcrLang("Η ελληνική σελίδα έχει αρκετό κείμενο για να αναγνωριστεί σωστά."),
  "ell",
  "pure Greek page is labelled Greek",
);
eq(
  classifyOcrLang(
    "هذه صفحة عربية تحتوي على نص طويل بما يكفي للاختبار مع مرجع إنجليزي: Wittgenstein, Philosophical Investigations. p.123.",
  ),
  "eng+ara",
  "Arabic page with English footnote keeps the canonical EN + AR label",
);
eq(
  classifyOcrLang(
    `${arabicBody} \n(1) G. H. von Wright, The Philosophical Review 64 (1955).`,
  ),
  "eng+ara",
  "Arabic page with a longer English citation is labelled EN + AR",
);
eq(
  ocrLangLabel("rus"),
  "Russian",
  "Russian badge label",
);
eq(
  ocrLangLabel("eng+rus"),
  "EN + RU",
  "English + Russian badge label",
);
eq(
  isOcrTextPlausibleForLang("Это русская страница с достаточно длинным текстом.", "rus"),
  true,
  "Cyrillic text is plausible for rus",
);
eq(
  isOcrTextPlausibleForLang(arabicBody, "rus"),
  false,
  "Arabic text saved as rus is rejected",
);
eq(
  isOcrTextPlausibleForLang(`${arabicBody} Wittgenstein, p.123.`, "ara+eng"),
  true,
  "mixed Arabic + English is plausible for a combined pair",
);

// ----- primary language + per-line confidence merge -------------------------
eq(primaryLangFromScript("Arabic", 1.8), "ara", "confident Arabic script picks ara");
eq(primaryLangFromScript("Latin", 1.8), "eng", "confident Latin script picks eng");
eq(primaryLangFromScript("Cyrillic", 1.8), "rus", "Cyrillic script picks rus");
eq(primaryLangFromScript("Greek", 1.8), "ell", "Greek script picks ell");
eq(primaryLangFromScript("Hebrew", 1.8), "heb", "Hebrew script picks heb");
eq(primaryLangFromScript("Arabic", 0.5), "eng", "low-confidence script detection falls back to eng");
eq(primaryLangFromScript(null, 1.9), "eng", "missing script falls back to eng");
eq(recognitionLanguagesFor("ara"), ["ara", "eng"], "Arabic pages also run an English pass");
eq(recognitionLanguagesFor("eng"), ["eng", "ara"], "English pages also run an Arabic pass");
eq(recognitionLanguagesFor("rus"), ["rus", "eng"], "other scripts also run an English pass");

const line = (text, confidence, y0, y1, x0 = 0) => ({
  text,
  confidence,
  x0,
  y0,
  y1,
});
const pureArabicPrimary = [
  line("حياة له، ويكافح لحماية ذلك البعد العميق للحياة.", 92, 0, 20),
  line("كلها أشياء يعلمنا إياها فتغنشتاين، فلسفته من صلب الحياة.", 90, 24, 44),
];
const pureArabicSecondaryNoise = [
  line("o i ll d li J", 41, 0, 20),
  line("L y g ll g g", 38, 24, 44),
];
eq(
  mergeOcrPasses(pureArabicPrimary, pureArabicSecondaryNoise),
  "حياة له، ويكافح لحماية ذلك البعد العميق للحياة. كلها أشياء يعلمنا إياها فتغنشتاين، فلسفته من صلب الحياة.",
  "pure Arabic page keeps Arabic lines and drops low-confidence English junk",
);
const mixedPrimary = [
  line("هذه صفحة عربية فيها نص أصلي طويل.", 91, 0, 20),
  line("قالها لزوجة طبيبه إدوارد بيفان وهو راقد في سريره.", 90, 24, 44),
  line("ه ذا ال س ر ي ر", 42, 60, 78),
];
const mixedSecondary = [
  line("L y g ll g g l", 39, 0, 20),
  line("L y g ll g g l", 37, 24, 44),
  line("Wittgenstein, Philosophical Investigations. p.123.", 93, 60, 78),
];
eq(
  mergeOcrPasses(mixedPrimary, mixedSecondary),
  "هذه صفحة عربية فيها نص أصلي طويل. قالها لزوجة طبيبه إدوارد بيفان وهو راقد في سريره. Wittgenstein, Philosophical Investigations. p.123.",
  "mixed page keeps Arabic body and recovers the English footnote",
);
const spanningPrimary = [
  line("ق ال ه ا ل زوج ة", 41, 60, 70),
  line("ط بي ب ه إ د و ا ر د", 43, 76, 88),
];
const spanningSecondary = [
  line("Wittgenstein, Philosophical Investigations. p.123.", 94, 60, 88),
];
eq(
  mergeOcrPasses(spanningPrimary, spanningSecondary),
  "Wittgenstein, Philosophical Investigations. p.123.",
  "a secondary line spanning several primary lines is emitted once",
);
ok(
  isOcrTextPlausibleForLang(
    `${arabicBody} Wittgenstein, Philosophical Investigations. p.123.`,
    "eng+ara",
  ),
  "mixed Arabic + English output is plausible under eng+ara",
);

// ----- OCR language badge (Phase 5.2, confidence removed) ------------------

eq(ocrLangLabel("ara"), "Arabic", "Arabic language badge label");
eq(ocrLangLabel("eng"), "English", "English language badge label");
eq(ocrLangLabel("eng+ara"), "EN + AR", "bilingual language badge label");

// ----- reader structure detection (pageStructure.ts) ----------------------

eq(samplePageIndexes(0), [], "no pages yields no samples");
eq(samplePageIndexes(3), [0, 1, 2], "small books sample every page");
eq(
  samplePageIndexes(100, 8),
  [0, 14, 28, 42, 57, 71, 85, 99],
  "large books sample pages spread evenly across the book",
);

const cleanPage = "This is a normal scanned-book page with plenty of clean embedded English text.";
eq(await detectScannedPdf(4, async () => cleanPage), false, "a PDF with usable embedded text is not scanned");
eq(await detectScannedPdf(4, async () => ""), true, "a PDF with no embedded text is scanned");
eq(
  await detectScannedPdf(4, async (i) => (i === 0 ? cleanPage : "Page 1")),
  true,
  "a book whose sampled pages mostly lack readable text is scanned",
);
eq(
  await detectScannedPdf(4, async () => {
    throw new Error("boom");
  }),
  true,
  "unreadable pages count as no text when detecting scanned PDFs",
);

eq(isReadableEmbeddedText(""), false, "empty page has no readable embedded text");
eq(isReadableEmbeddedText("Chapter 1"), true, "short title or heading pages stay readable");
eq(isReadableEmbeddedText("ﺍﻟﺴﻼﻡ ﻋﻠﻴﻜﻢ"), false, "Arabic presentation forms are unreadable");
eq(
  isReadableEmbeddedText("ملاسلا مكيلع ةمحرو هللا هتاكربو اذه صن يبرع ميلس رابتخلال"),
  false,
  "reversed visual-order Arabic is unreadable",
);
eq(isReadableEmbeddedText(cleanPage), true, "clean English embedded text is readable");
eq(
  isReadableEmbeddedText("السلام عليكم ورحمة الله وبركاته هذا نص عربي سليم للاختبار والقراءة"),
  true,
  "clean logical-order Arabic is readable",
);

eq(
  textToParagraphBlocks("First line\nwrapped line\n\nSecond paragraph"),
  [
    { kind: "paragraph", text: "First line wrapped line" },
    { kind: "paragraph", text: "Second paragraph" },
  ],
  "plain-text fallback joins wrapped lines and splits blank-line paragraphs",
);
eq(textToParagraphBlocks("   "), [], "blank fallback text yields no blocks");

const mkLine = (text, o = {}) => ({
  text,
  fontSize: o.size ?? 12,
  bold: o.bold ?? false,
  x: o.x ?? 72,
  right: o.right ?? 540,
  top: o.top ?? 100,
  bottom: o.bottom ?? 114,
});
const layout = (lines) => ({ pageWidth: 612, pageHeight: 792, lines });

const headingPage = buildReaderBlocks(
  layout([
    mkLine("THE GREAT TITLE", { size: 22, bold: true, top: 60, bottom: 86 }),
    mkLine("A smaller section heading", { size: 15, bold: true, top: 100, bottom: 118 }),
    mkLine("This is the body paragraph text that sets the body font size.", { top: 140, bottom: 154 }),
    mkLine("and continues on the next line of the same paragraph.", { top: 156, bottom: 170 }),
  ]),
);
eq(
  headingPage.map((b) => [b.kind, b.level ?? null]),
  [["heading", 1], ["heading", 2], ["paragraph", null]],
  "large headings become level 1 and 2 blocks and wrapped body lines join",
);

const boldHeading = buildReaderBlocks(
  layout([
    mkLine("Bold Section", { size: 13, bold: true, top: 80, bottom: 95 }),
    mkLine("Body text that is long enough to establish twelve point type.", { top: 120, bottom: 134 }),
  ]),
);
eq(
  boldHeading.map((b) => [b.kind, b.level ?? null]),
  [["heading", 2], ["paragraph", null]],
  "a short bold line at near-body size becomes a section heading",
);

const boldSentence = buildReaderBlocks(
  layout([
    mkLine("This whole bold sentence is emphasized body copy, not a heading.", {
      size: 12.5,
      bold: true,
      top: 80,
      bottom: 94,
    }),
    mkLine("Followed by regular body text that sets the default size.", { top: 120, bottom: 134 }),
  ]),
);
eq(
  boldSentence.map((b) => [b.kind]),
  [["paragraph"], ["paragraph"]],
  "a long bold sentence stays body text",
);

const listPage = buildReaderBlocks(
  layout([
    mkLine("Body paragraph that sets the body font size for this page.", { top: 80, bottom: 94 }),
    mkLine("• First bullet item", { top: 110, bottom: 124 }),
    mkLine("continued on the next line", { x: 90, top: 126, bottom: 140 }),
    mkLine("2. Second numbered item", { top: 156, bottom: 170 }),
    mkLine("- Third dash item", { top: 186, bottom: 200 }),
  ]),
);
eq(
  listPage.map((b) => [b.kind, b.marker ?? null, b.text]),
  [
    ["paragraph", null, "Body paragraph that sets the body font size for this page."],
    ["list-item", "•", "First bullet item continued on the next line"],
    ["list-item", "2.", "Second numbered item"],
    ["list-item", "-", "Third dash item"],
  ],
  "bullets and numbered items become list items and wrapped lines stay in the item",
);

const symbolBulletPage = buildReaderBlocks(
  layout([
    mkLine("Body paragraph that sets the body font size for this page.", { top: 80, bottom: 94 }),
    mkLine("\uF0B7Wingdings bullet without a space", { top: 110, bottom: 124 }),
    mkLine("●Solid circle bullet item", { top: 140, bottom: 154 }),
  ]),
);
eq(
  symbolBulletPage.map((b) => [b.kind, b.marker ?? null, b.text]),
  [
    ["paragraph", null, "Body paragraph that sets the body font size for this page."],
    ["list-item", "•", "Wingdings bullet without a space"],
    ["list-item", "•", "Solid circle bullet item"],
  ],
  "private-use symbol bullets and bullets without a space still render as list items",
);

const splitBulletPage = buildReaderBlocks(
  layout([
    mkLine("Body paragraph that sets the body font size for this page.", { top: 80, bottom: 94 }),
    mkLine("▪", { x: 60, right: 66, top: 111, bottom: 116 }),
    mkLine("A bullet whose marker was extracted as its own line.", { x: 90, top: 110, bottom: 124 }),
    mkLine("▪", { x: 60, right: 66, top: 140, bottom: 145 }),
    mkLine("Another bullet item follows here with more text.", { x: 90, top: 140, bottom: 154 }),
  ]),
);
eq(
  splitBulletPage.map((b) => [b.kind, b.marker ?? null, b.text]),
  [
    ["paragraph", null, "Body paragraph that sets the body font size for this page."],
    ["list-item", "•", "A bullet whose marker was extracted as its own line."],
    ["list-item", "•", "Another bullet item follows here with more text."],
  ],
  "bullet glyphs extracted on their own line merge into the following text line",
);

const footnotePage = buildReaderBlocks(
  layout([
    mkLine("Main body text that establishes the body font size here on this page.", { top: 80, bottom: 94 }),
    mkLine("The body paragraph continues for another full line of prose.", { top: 96, bottom: 110 }),
    mkLine("1. A footnote in smaller print at the bottom.", { size: 9.5, top: 700, bottom: 712 }),
    mkLine("More footnote text continues here.", { size: 9.5, top: 714, bottom: 726 }),
  ]),
);
eq(
  footnotePage.map((b) => b.kind),
  ["paragraph", "footnote"],
  "clearly smaller text is grouped into a footnote block",
);
eq(
  footnotePage[1].text,
  "1. A footnote in smaller print at the bottom. More footnote text continues here.",
  "wrapped footnote lines are joined",
);

const quotePage = buildReaderBlocks(
  layout([
    mkLine("This body text establishes the default font size for the page.", { top: 80, bottom: 94 }),
    mkLine("«This is a quotation that starts with a guillemet", { x: 100, right: 500, top: 120, bottom: 134 }),
    mkLine("and continues on the next line before closing.»", { x: 100, right: 500, top: 136, bottom: 150 }),
    mkLine("“A single-line quoted sentence.”", { x: 100, right: 500, top: 176, bottom: 190 }),
  ]),
);
eq(
  quotePage.map((b) => [b.kind, b.text]),
  [
    ["paragraph", "This body text establishes the default font size for the page."],
    ["quote", "«This is a quotation that starts with a guillemet and continues on the next line before closing.»"],
    ["quote", "“A single-line quoted sentence.”"],
  ],
  "indented quoted passages spanning lines become one quote block",
);

const inlineQuotePage = buildReaderBlocks(
  layout([
    mkLine("This body paragraph has an inline quotation that begins at the margin:", { top: 80, bottom: 94 }),
    mkLine("\u201cWow! This is not at all what I thought it would be," , { top: 96, bottom: 110 }),
    mkLine("but it is more astounding than I ever imagined!\u201d", { top: 112, bottom: 126 }),
    mkLine("And the paragraph continues normally after the quotation ends.", { top: 128, bottom: 142 }),
  ]),
);
eq(
  inlineQuotePage.map((b) => b.kind),
  ["paragraph"],
  "inline quotations that wrap onto the next line stay body text, not quotes",
);

const listColumnPage = buildReaderBlocks({
  pageWidth: 612,
  pageHeight: 792,
  listColumnX: 122,
  lines: [
    mkLine("Body paragraph at the main text margin sets the body size.", { top: 80, bottom: 94 }),
    mkLine("Continuation of a bullet item from the previous page sits here.", { x: 122, right: 448, top: 120, bottom: 134 }),
    mkLine("• Another bullet item on this page has a marker.", { x: 122, right: 470, top: 146, bottom: 160 }),
    mkLine("wrapped continuation line of that same bullet item.", { x: 122, right: 460, top: 162, bottom: 176 }),
  ],
});
eq(
  listColumnPage.map((b) => [b.kind, b.marker ?? null]),
  [["paragraph", null], ["paragraph", null], ["list-item", "•"]],
  "lines at the graphic bullet column are never mistaken for block quotes",
);
eq(
  listColumnPage[2].text,
  "Another bullet item on this page has a marker. wrapped continuation line of that same bullet item.",
  "same-indent wrapped lines join the list item",
);

const indentedParagraphPage = buildReaderBlocks(
  layout([
    mkLine("Body text that sets the body font size for this page here.", { top: 80, bottom: 94 }),
    mkLine("A list continuation or note wraps on several lines and starts in an", {
      x: 100,
      right: 536,
      top: 120,
      bottom: 134,
    }),
    mkLine("indented column but runs out to the right body margin before ending", {
      x: 100,
      right: 536,
      top: 136,
      bottom: 150,
    }),
    mkLine("with a short final line in the same indent.",
      { x: 100, right: 300, top: 152, bottom: 166 }),
  ]),
);
eq(
  indentedParagraphPage.map((b) => b.kind),
  ["paragraph", "paragraph"],
  "an indented paragraph that reaches the right margin is not mistaken for a quote",
);

const firstLineIndentPage = buildReaderBlocks(
  layout([
    mkLine("Body text that sets the body font size for this page here.", { top: 80, bottom: 94 }),
    mkLine("A normal paragraph whose first line is indented by the usual amount,",
      { x: 84, right: 540, top: 120, bottom: 134 }),
    mkLine("and whose continuation lines return to the main body margin as usual.", {
      top: 136,
      bottom: 150,
    }),
  ]),
);
eq(
  firstLineIndentPage.map((b) => b.kind),
  ["paragraph", "paragraph"],
  "a first-line-indented paragraph stays body text, not a quote",
);

const hangingListPage = buildReaderBlocks(
  layout([
    mkLine("Body paragraph that sets the body font size for this page.", { top: 80, bottom: 94 }),
    mkLine("1. A numbered instruction begins at the marker column and wraps", {
      x: 87,
      right: 489,
      top: 120,
      bottom: 134,
    }),
    mkLine("onto hanging-indent lines that stop short of the right margin",
      { x: 102, right: 496, top: 136, bottom: 150 }),
    mkLine("and continue here as part of the same numbered item.",
      { x: 102, right: 300, top: 152, bottom: 166 }),
  ]),
);
eq(
  hangingListPage.map((b) => [b.kind, b.marker ?? null]),
  [["paragraph", null], ["list-item", "1."]],
  "numbered list items with hanging-indent wrapped lines stay list items",
);
eq(
  hangingListPage[1].text,
  "A numbered instruction begins at the marker column and wraps onto hanging-indent lines that stop short of the right margin and continue here as part of the same numbered item.",
  "hanging-indent wrapped lines join their numbered list item",
);

const stanzaQuotePage = buildReaderBlocks(
  layout([
    mkLine("Body text that sets the body font size for this page here.", { top: 80, bottom: 94 }),
    mkLine("First stanza line starts at the quote indent and sets the scene",
      { x: 100, right: 500, top: 120, bottom: 134 }),
    mkLine("with a second line that reaches the quote right edge.",
      { x: 100, right: 500, top: 136, bottom: 150 }),
    mkLine("A speaker or stanza line sits slightly further in,",
      { x: 114, right: 500, top: 152, bottom: 166 }),
    mkLine("and the closing line returns to the quote indent.",
      { x: 100, right: 500, top: 168, bottom: 182 }),
  ]),
);
eq(
  stanzaQuotePage.map((b) => b.kind),
  ["paragraph", "quote"],
  "varying left indents inside a right-inset quote stay one quote block",
);

const pageContinuationPage = buildReaderBlocks(
  layout([
    mkLine("need to evaluate or manage thoughts during meditation and just let",
      { x: 102, right: 500, top: 73, bottom: 87 }),
    mkLine("them flow naturally without interference.", { x: 102, right: 300, top: 91, bottom: 105 }),
    mkLine("A new paragraph back at the main body margin starts here now.",
      { top: 130, bottom: 144 }),
  ]),
);
eq(
  pageContinuationPage.map((b) => b.kind),
  ["paragraph", "paragraph"],
  "a lowercase indented line continuing from the previous page is not a quote",
);
eq(
  pageContinuationPage[0].continuation,
  true,
  "a page-opening list continuation is marked so it can align with the list text",
);
eq(
  pageContinuationPage[1].continuation ?? false,
  false,
  "a body-margin paragraph after a continuation is not marked as a continuation",
);

const continuationListColumnPage = buildReaderBlocks({
  pageWidth: 612,
  pageHeight: 792,
  listColumnX: 122,
  lines: [
    mkLine("These are all normal thoughts; everyone has them and they", {
      x: 122,
      right: 540,
      top: 73,
      bottom: 88,
    }),
    mkLine("do not mean you cannot meditate or rest your attention.", {
      x: 122,
      right: 450,
      top: 91,
      bottom: 106,
    }),
    mkLine("• Another bullet item starts after the continuation.", {
      x: 122,
      right: 500,
      top: 140,
      bottom: 154,
    }),
  ],
});
eq(
  continuationListColumnPage.map((b) => [b.kind, b.continuation ?? false]),
  [["paragraph", true], ["list-item", false]],
  "an uppercase page-opening continuation on an all-list page is marked as a continuation",
);

const quoteBesideListPage = buildReaderBlocks({
  pageWidth: 612,
  pageHeight: 792,
  listColumnX: 122,
  lines: [
    mkLine("Body paragraph at the main text margin sets the body size.", { top: 80, bottom: 94 }),
    mkLine("Toto, I've a feeling we're not in Kansas anymore.", {
      x: 118,
      right: 440,
      top: 120,
      bottom: 134,
    }),
    mkLine("— Dorothy", { size: 9.5, x: 134, right: 190, top: 148, bottom: 158 }),
    mkLine("Another paragraph back at the main body margin continues here.", { top: 180, bottom: 194 }),
    mkLine("• A bullet at the graphic list column.", { x: 122, right: 500, top: 220, bottom: 234 }),
  ],
});
eq(
  quoteBesideListPage.map((b) => [b.kind, b.attribution ?? null]),
  [["paragraph", null], ["quote", "— Dorothy"], ["paragraph", null], ["list-item", null]],
  "a quote column just left of the bullet column stays a quote and folds its attribution",
);

const splitAttributionPage = buildReaderBlocks(
  layout([
    mkLine("Body paragraph that sets the body font size for this page.", { top: 80, bottom: 94 }),
    mkLine("We are powerfully imprisoned in these Dark Ages simply by", { x: 100, right: 500, top: 120, bottom: 134 }),
    mkLine("the terms in which we have been conditioned to think.", { x: 100, right: 500, top: 136, bottom: 150 }),
    mkLine("Buckminster Fuller", { size: 9.5, x: 130, right: 220, top: 164, bottom: 172 }),
    mkLine("—", { size: 9.5, x: 112, right: 120, top: 167, bottom: 168 }),
    mkLine("Following paragraph returns to the main body text column here.", { top: 200, bottom: 214 }),
  ]),
);
eq(
  splitAttributionPage.map((b) => [b.kind, b.attribution ?? null]),
  [["paragraph", null], ["quote", "— Buckminster Fuller"], ["paragraph", null]],
  "a dash extracted as its own line merges back into the attribution under a quote",
);

const quoteOnlyPage = buildReaderBlocks(
  layout([
    mkLine("To study the Buddha Way is to study the self and forget it.", { x: 100, right: 500, top: 96, bottom: 110 }),
    mkLine("To forget the self is to be actualized by myriad things.", { x: 100, right: 500, top: 112, bottom: 126 }),
    mkLine("— Dogen", { size: 9.5, x: 128, right: 190, top: 144, bottom: 154 }),
  ]),
);
eq(
  quoteOnlyPage.map((b) => [b.kind, b.attribution ?? null]),
  [["quote", "— Dogen"]],
  "a page holding only an epigraph and its attribution still becomes a quote",
);

const continuingStoryPage = buildReaderBlocks(
  layout([
    mkLine("matter? Have we made a mistake in transcribing these copies", {
      x: 100,
      right: 500,
      top: 73,
      bottom: 88,
    }),
    mkLine("over the years?” Through red, teary eyes the abbot answers.", {
      x: 100,
      right: 500,
      top: 91,
      bottom: 106,
    }),
    mkLine("Following text back at the main body column sets the margins here.", {
      top: 150,
      bottom: 164,
    }),
  ]),
);
eq(
  continuingStoryPage.map((b) => b.kind),
  ["paragraph", "paragraph"],
  "a lowercase page-opening story fragment in the indented column stays body text",
);

const indentedQuotePage = buildReaderBlocks(
  layout([
    mkLine("Body text that sets the body font size for this page here.", { top: 80, bottom: 94 }),
    mkLine("An indented passage set off from the surrounding body text.", {
      x: 100,
      right: 500,
      top: 120,
      bottom: 134,
    }),
  ]),
);
eq(
  indentedQuotePage.map((b) => b.kind),
  ["paragraph", "quote"],
  "a block indented on both sides becomes a quote",
);

const hyphenPage = buildReaderBlocks(
  layout([
    mkLine("This line breaks a word with a hyphen-", { top: 80, bottom: 94 }),
    mkLine("ation across the line break and continues.", { top: 96, bottom: 110 }),
  ]),
);
eq(
  hyphenPage.map((b) => [b.kind, b.text]),
  [["paragraph", "This line breaks a word with a hyphenation across the line break and continues."]],
  "hyphenated line breaks are repaired when joining paragraphs",
);

const gapPage = buildReaderBlocks(
  layout([
    mkLine("First paragraph ends here on this line.", { top: 80, bottom: 94 }),
    mkLine("Second paragraph starts after a large vertical gap.", { top: 130, bottom: 144 }),
  ]),
);
eq(
  gapPage.map((b) => b.text),
  ["First paragraph ends here on this line.", "Second paragraph starts after a large vertical gap."],
  "a large vertical gap starts a new paragraph",
);

const pageNumberPage = buildReaderBlocks(
  layout([
    mkLine("12", { top: 30, bottom: 42 }),
    mkLine("Body text in the middle of the page becomes a paragraph.", { top: 200, bottom: 214 }),
    mkLine("37", { top: 750, bottom: 762 }),
  ]),
);
eq(
  pageNumberPage.map((b) => [b.kind, b.text]),
  [["paragraph", "Body text in the middle of the page becomes a paragraph."]],
  "bare page numbers near the top and bottom margins are dropped",
);

const arabicPage = buildReaderBlocks(
  layout([
    mkLine("عنوان كبير للفصل الأول", { size: 20, bold: true, top: 60, bottom: 84 }),
    mkLine("هذه فقرة نص عربي عادي تحدد حجم الخط الأساسي للصفحة.", { top: 110, bottom: 124 }),
    mkLine("وتستمر الفقرة على السطر التالي بنفس النص العربي.", { top: 126, bottom: 140 }),
    mkLine("• نقطة أولى في القائمة", { top: 160, bottom: 174 }),
    mkLine("٢. نقطة ثانية مرقمة", { top: 190, bottom: 204 }),
  ]),
);
eq(
  arabicPage.map((b) => [b.kind, b.marker ?? null]),
  [["heading", null], ["paragraph", null], ["list-item", "•"], ["list-item", "٢."]],
  "structure detection works for Arabic headings, paragraphs and lists",
);
eq(
  arabicPage[1].text,
  "هذه فقرة نص عربي عادي تحدد حجم الخط الأساسي للصفحة. وتستمر الفقرة على السطر التالي بنفس النص العربي.",
  "Arabic wrapped lines join into one paragraph",
);

// ----- source invariants: BookReaderView.tsx (text-PDF reader only) -------

const view = read("src/components/reader/BookReaderView.tsx");
ok(!view.includes("handleOcrLangChange") && !view.includes("langPref"), "manual OCR language switching removed");
ok(!view.includes("ocrLang"), "reader prefs and state no longer store an OCR language");
ok(
  !view.includes("OcrWorkerManager") &&
    !view.includes("OcrPageCacheEntry") &&
    !view.includes("ocrCache") &&
    !view.includes("ocrRunIdRef") &&
    !view.includes("handleReOcrPage") &&
    !view.includes("void ocrWorkerRef.current?.dispose()") &&
    !view.includes("startOcrBook"),
  "reader no longer runs, pumps or caches OCR pages",
);
ok(
  !view.includes("AI_CLEANUP_CONSENT_KEY") &&
    !view.includes("aiConsentPage") &&
    !view.includes("aiCleaningPage") &&
    !view.includes("hasGeminiKey") &&
    !view.includes("cleanupOcrPage") &&
    !view.includes("pageImage"),
  "reader no longer wires AI cleanup, consent dialog or Gemini key checks",
);
ok(
  view.includes("const scanned = await detectScannedPdf(doc.pageCount") &&
    view.includes("doc.extractPageText(idx)") &&
    view.includes('setPdfKind(scanned ? "scanned" : "text")') &&
    view.includes('if (scanned) setViewMode("pdf")'),
  "opening a PDF samples embedded text and forces scanned books into PDF view",
);
ok(
  view.includes('if (mode === "reader" && pdfKind === "scanned") return;') &&
    view.includes("readerDisabled={format === \"PDF\" && pdfKind === \"scanned\"}") &&
    view.includes('format === "PDF" && pdfKind !== "scanned"'),
  "Reader tab and V shortcut are disabled for scanned PDFs",
);
ok(
  !view.includes("onOcrLangChange") &&
    !view.includes("onReOcrPage") &&
    !view.includes("onCleanWithAiPage"),
  "reader passes no OCR or AI callbacks into the reflow view",
);
ok(
  view.includes("extractPageText(p - 1)") &&
    view.includes("hasUsableEmbeddedText(normalized)") &&
    !view.includes("displayOcrText(ocrCacheRef"),
  "search scans only selectable (embedded) PDF text",
);

// ----- source invariants: PdfReflowReader.tsx (structure reflow) -----------

const reflow = read("src/components/reader/PdfReflowReader.tsx");
ok(
  reflow.includes("extractPageLines(pageNumber - 1)") &&
    reflow.includes("buildReaderBlocks(layout)") &&
    reflow.includes("textToParagraphBlocks(raw)"),
  "reflow extracts geometric lines and classifies blocks per page",
);
ok(
  reflow.includes("isReadableEmbeddedText(") &&
    reflow.includes("No selectable text on this page (scanned image).") &&
    reflow.includes("View original PDF page"),
  "pages without readable embedded text show a view-original fallback",
);
ok(
  reflow.includes('block.kind === "heading"') &&
    reflow.includes("<blockquote") &&
    reflow.includes('block.kind === "list-item"') &&
    reflow.includes("space-y-[0.35em] border-t border-[hsl(var(--border))] pt-[0.8em] text-[0.82em] leading-[1.65]"),
  "reflow renders headings, quotes, list items and footnotes",
);
ok(
  reflow.includes('dir="auto"') &&
    reflow.includes("text-start") &&
    reflow.includes("m-0 mt-[0.85em] text-start text-[hsl(var(--foreground)/0.74)] first:mt-0") &&
    reflow.includes("data-sentence-page={pageNumber}"),
  "RTL is applied per block and sentence spans keep page hover targets",
);
ok(
  reflow.includes("block.attribution") &&
    reflow.includes("not-italic") &&
    reflow.includes('block.continuation ? " ps-[1.7em]" : ""') &&
    reflow.indexOf("renderSentences(block.text, pageNumber, highlightQuery)") <
      reflow.indexOf("renderSentences(block.attribution, pageNumber, highlightQuery)"),
  "quote attributions render inside the quote below its text and continuations align with list text",
);
ok(
  reflow.includes("(?<=[.!?؟]") && !reflow.includes("const matches = paragraph.match("),
  "sentence splitting keeps text ending in closing quotes or URLs",
);
ok(
  !reflow.includes("Clean with AI") &&
    !reflow.includes("Re-OCR page") &&
    !reflow.includes("ocrLangLabel") &&
    !reflow.includes("onCleanWithAiPage") &&
    !reflow.includes("hasGeminiKey"),
  "reflow contains no OCR or AI cleanup UI",
);

// ----- source invariants: ocrEngine.ts ------------------------------------

const engine = read("src/lib/reader/ocrEngine.ts");
ok(engine.includes("releaseWorker"), "worker manager exposes releaseWorker");
ok(engine.includes("initChain"), "worker init is serialized");
ok(engine.includes("disposed during init"), "worker init respects disposal");
ok(
  engine.includes("createWorker(lang)") &&
    engine.includes("this.workers.set(lang, worker)") &&
    engine.includes("this.workers.get(lang)") &&
    !engine.includes('createWorker("eng+ara")'),
  "OCR pools single-language workers instead of forcing one bilingual pass",
);
ok(
  engine.includes('createWorker("osd", OEM.DEFAULT') &&
    engine.includes("legacyCore: true") &&
    engine.includes("legacyLang: true") &&
    engine.includes("primaryLangFromScript("),
  "OSD script detection picks the primary OCR language",
);
ok(
  engine.includes("recognitionLanguagesFor(primaryLang)") &&
    engine.includes("mergeOcrPasses(primaryLines, secondaryLines)") &&
    engine.includes("verticalOverlap(") &&
    engine.includes("{ blocks: true, text: true }") &&
    engine.includes("return { text, lang: classifyOcrLang(text) }"),
  "the secondary-script pass is merged line by line by confidence",
);
ok(
  !engine.includes("pickOcrLangFromOsd") &&
    !engine.includes("if (!worker) return \"eng+ara\""),
  "forced bilingual whole-page recognition is gone",
);

// ----- cache versioning (backend kept; reader no longer uses OCR cache) ----

ok(
  !view.includes("isOcrTextPlausibleForLang") &&
    !view.includes("ocrCacheLoadRef") &&
    !view.includes("deleteOcrPages") &&
    !view.includes("clearOcrCache") &&
    !view.includes("getAllOcrPages"),
  "reader no longer loads, validates, deletes or clears the OCR cache",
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
ok(
  toolbar.includes("readerDisabled?: boolean") &&
    toolbar.includes("disabled: readerDisabled") &&
    toolbar.includes("Scanned PDF: Reader mode is available for PDFs with selectable text only."),
  "Reader tab is disabled for scanned PDFs with an explanatory notice",
);
ok(!toolbar.includes('ariaLabel="OCR language"'), "OCR language switch is removed (OCR is auto-only)");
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
ok(view.includes('const isFindKey = e.code === "KeyF"'), "Ctrl/Cmd+F opens in-book search");
ok(view.includes('e.key === "ArrowRight" || e.key === "PageDown"') && view.includes('e.key === "ArrowLeft" || e.key === "PageUp"'), "arrow and PageUp/PageDown keys navigate pages");
ok(view.includes('e.code === "KeyB"') && view.includes("setBold((b) => !b)"), "B toggles bold in reader mode");
ok(view.includes('e.code === "Equal"') && view.includes('e.code === "Minus"'), "+/- changes font size in reflow");
ok(view.includes("isContentEditable"), "single-key shortcuts are ignored while typing");
ok(view.includes("extractPageText(p - 1)") && !view.includes("ocrCacheRef.current.get(p)"), "search reads selectable text only");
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
ok(booksRs.includes(".browser_accelerator_keys(false)"), "reader window disables WebView2's native Ctrl+F find bar at creation");
ok(view.includes('e.code === "KeyF"'), "Ctrl+F matches the physical F key across keyboard layouts");

ok(!toolbar.includes("ocrLang") && !toolbar.includes("OCR_LANG"), "OCR language tabs and props are removed from the toolbar");
ok(!toolbar.includes('ariaLabel="OCR language"'), "no OCR language selector remains");
ok(!toolbar.includes("OCR") && !toolbar.includes("Re-OCR"), "toolbar has no OCR controls");
const reflowAutoOnly = read("src/components/reader/PdfReflowReader.tsx");
ok(
  !reflowAutoOnly.includes("OcrLangPref") &&
    !reflowAutoOnly.includes("ocrLang:") &&
    !reflowAutoOnly.includes("ocrLang={"),
  "reflow no longer accepts an OCR language override",
);
const dbBooks = read("src-tauri/src/db/books.rs");
const modelsRs = read("src-tauri/src/models.rs");
const api = read("src/lib/api.ts");
const pageImageTs = read("src/lib/reader/pageImage.ts");
ok(
  api.includes("getAllOcrPages: (filePath: string)") &&
    api.includes('invoke<OcrPageRecord[]>("get_all_ocr_pages", { filePath })'),
  "frontend API exposes getAllOcrPages",
);
ok(
  dbBooks.includes("pub fn get_all_ocr_pages") &&
    dbBooks.includes("ORDER BY page_number ASC, updated_at DESC") &&
    dbBooks.includes("WHERE file_path = ?1 AND cache_version = ?2"),
  "get_all_ocr_pages returns current cached rows across languages, newest first per page",
);
const commandsBooks = read("src-tauri/src/commands/books.rs");
ok(
  commandsBooks.includes("pub(crate) fn get_all_ocr_pages(") &&
    commandsBooks.includes("state.db.get_all_ocr_pages(&file_path)"),
  "get_all_ocr_pages command delegates to the DB layer",
);
const libRs = read("src-tauri/src/lib.rs");
ok(libRs.includes("commands::books::get_all_ocr_pages"), "get_all_ocr_pages is registered in the invoke handler");

const migrations = read("src-tauri/src/db/migrations.rs");
ok(migrations.includes("cache_version"), "page_ocr_cache has a cache_version column");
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
ok(api.includes("deleteOcrPages"), "frontend API exposes deleteOcrPages");

// ----- language badge + per-page Re-OCR (Phase 5.2) ------------------------

ok(
  !engine.includes("computeOcrConfidence") &&
    !engine.includes("isLowConfidenceOcr") &&
    !engine.includes("low_confidence_ratio") &&
    !view.includes("confiden"),
  "confidence scoring/badges stay removed from the reader (line confidence is only used internally to merge OCR passes)",
);
ok(
  !view.includes("Map<number, OcrPageCacheEntry>") &&
    !view.includes("result.confidence") &&
    !view.includes("low_confidence_ratio") &&
    !view.includes("Re-OCR") &&
    !view.includes("{ text: cleaned, lang: result.lang }"),
  "reader no longer caches OCR pages or exposes per-page Re-OCR",
);
// ----- per-page AI cleanup (Phase 5.3) ------------------------------------

eq(displayOcrText(undefined), "", "displayOcrText handles a missing entry");
eq(
  displayOcrText({ text: "raw ocr", lang: "eng" }),
  "raw ocr",
  "displayOcrText falls back to original OCR text",
);
eq(
  displayOcrText({ text: "raw ocr", lang: "eng", aiText: "   " }),
  "raw ocr",
  "blank AI cleanup falls back to original OCR text",
);
eq(
  displayOcrText({ text: "raw ocr", lang: "ara", aiText: "cleaned", aiModel: "gemini" }),
  "cleaned",
  "AI-cleaned text takes precedence over original OCR text",
);

ok(
  migrations.includes('ADD COLUMN ai_text TEXT') &&
    migrations.includes('ADD COLUMN ai_model TEXT') &&
    migrations.includes('ADD COLUMN ai_updated_at TEXT'),
  "page_ocr_cache gains idempotent AI cleanup columns",
);
ok(
  /OCR_CACHE_VERSION: i64 = 4/.test(dbBooks),
  "OCR pipeline changes bump the cache version so old rows are re-OCR'd",
);
ok(
  read("src-tauri/src/gemini.rs").includes("for line in source.lines()") &&
    read("src-tauri/src/gemini.rs").includes("if !line.chars().any(|c| c.is_ascii_alphabetic())") &&
    read("src-tauri/src/gemini.rs").includes("let allowed = (len / 4).max(1);"),
  "cleanup guardrail protects numbers only on Latin lines and tolerates OCR fixes",
);
ok(
  modelsRs.includes("pub ai_text: Option<String>") &&
    modelsRs.includes("pub ai_model: Option<String>") &&
    modelsRs.includes("pub ai_updated_at: Option<String>"),
  "OcrPageRecord carries optional AI cleanup metadata",
);
ok(
  dbBooks.includes("pub fn get_ocr_page") &&
    dbBooks.includes("pub fn save_ocr_ai_cleanup") &&
    dbBooks.includes("pub fn clear_ocr_ai_cleanup"),
  "DB layer exposes get/save/clear AI cleanup helpers",
);
ok(
  dbBooks.includes("ai_text = NULL") &&
    dbBooks.includes("ai_model = NULL") &&
    dbBooks.includes("ai_updated_at = NULL") &&
    dbBooks.includes('"Cached OCR page not found for AI cleanup."'),
  "save_ocr_page clears stale AI cleanup and save_ocr_ai_cleanup requires a cached row",
);
ok(
  dbBooks.includes("WHERE file_path = ?1 AND page_number = ?2") &&
    dbBooks.includes("SET ai_text = NULL, ai_model = NULL, ai_updated_at = NULL"),
  "Restore clears AI cleanup across all languages for the page",
);

const geminiRs = read("src-tauri/src/gemini.rs");
const aiCommands = read("src-tauri/src/commands/ai.rs");
ok(
  geminiRs.includes("pub async fn cleanup_ocr_text") &&
    geminiRs.includes("struct CleanedOcrPage") &&
    geminiRs.includes("fn strip_code_fence") &&
    geminiRs.includes("call_gemini_json_with_model") &&
    geminiRs.includes("Gemini API key is not configured. Add it in Settings first."),
  "gemini cleanup reuses the backend key/model fallback and returns the model used",
);
ok(
  aiCommands.includes("pub(crate) async fn cleanup_ocr_page(") &&
    aiCommands.includes("state.ai_cleanup_cancel.notified()") &&
    aiCommands.includes('Err("Cancelled".to_string())') &&
    aiCommands.includes("save_ocr_ai_cleanup(") &&
    aiCommands.includes("pub(crate) fn cancel_ai_cleanup(") &&
    aiCommands.includes("pub(crate) fn clear_ocr_ai_cleanup("),
  "cleanup_ocr_page cancels without writing and exposes cancel + restore commands",
);
ok(
  libRs.includes("ai_cleanup_cancel: Arc<tokio::sync::Notify>") &&
    libRs.includes("ai_cleanup_cancel: Arc::new(tokio::sync::Notify::new())") &&
    libRs.includes("commands::ai::cleanup_ocr_page") &&
    libRs.includes("commands::ai::cancel_ai_cleanup") &&
    libRs.includes("commands::ai::clear_ocr_ai_cleanup"),
  "AI cleanup state and commands are registered",
);
ok(
  api.includes("cleanupOcrPage: (") &&
    api.includes("imageBase64: string,") &&
    api.includes('invoke<OcrPageRecord>("cleanup_ocr_page", {') &&
    api.includes("imageBase64,") &&
    api.includes('invoke<void>("cancel_ai_cleanup")') &&
    api.includes('invoke<void>("clear_ocr_ai_cleanup", { filePath, pageNumber })'),
  "frontend API exposes image-based AI cleanup, cancel and restore",
);

// Scanned-only vision cleanup backend (kept dormant; reader UI no longer
// wires it) plus assertions that the reader wiring stays removed.
ok(
  pageImageTs.includes("export function imageDataToJpegBase64(") &&
    pageImageTs.includes('canvas.toDataURL("image/jpeg", quality)') &&
    pageImageTs.includes("maxSide = 1600"),
  "dormant page image helper still encodes a downscaled JPEG locally",
);
ok(
  !view.includes('from "@/lib/reader/pageImage"') &&
    !view.includes("imageDataToJpegBase64") &&
    !view.includes("cleanupOcrPage") &&
    !view.includes("AI_CLEANUP_CONSENT_KEY") &&
    !view.includes("aiConsentPage") &&
    !view.includes("hasGeminiKey") &&
    !view.includes("clearOcrAiCleanup") &&
    !view.includes("aiCleaningPage") &&
    !view.includes("aiErrors"),
  "reader no longer sends page images or wires AI cleanup, consent or Gemini key checks",
);
ok(
  !reflow.includes("Clean with AI") &&
    !reflow.includes("Restore") &&
    !reflow.includes("onRestoreAiText") &&
    !reflow.includes("onCancelAiCleanup") &&
    !reflow.includes("onCleanWithAiPage") &&
    !reflow.includes("hasGeminiKey") &&
    !reflow.includes("aiError") &&
    !reflow.includes('title="'),
  "reflow has no AI cleanup actions or tooltips",
);
ok(
  geminiRs.includes("pub fn validate_cleanup_output") &&
    geminiRs.includes("validate_cleanup_output(source, &cleaned)?") &&
    geminiRs.includes("word_covered(") &&
    geminiRs.includes("standalone_ascii_numbers(") &&
    geminiRs.includes("The image is the only source of truth") &&
    geminiRs.includes("inlineData") &&
    geminiRs.includes('"mimeType": "image/jpeg"') &&
    geminiRs.includes("OCR HINT (may contain errors and omissions)") &&
    geminiRs.includes("do not normalize them") &&
    geminiRs.includes("copy them exactly as printed"),
  "Gemini cleanup transcribes from the page image with a strict prompt and an output guardrail",
);
ok(
  geminiRs.includes("mod tests") &&
    geminiRs.includes("fn cleanup_guardrail_rejects_replaced_citation") &&
    geminiRs.includes("fn cleanup_guardrail_allows_typo_fixes_and_arabic") &&
    geminiRs.includes("MAX_PAGE_IMAGE_BASE64_BYTES"),
  "cleanup guardrail has unit tests and an image size cap",
);
ok(
  aiCommands.includes("image_base64: String,") &&
    aiCommands.includes("AI cleanup needs the rendered page image.") &&
    aiCommands.includes("gemini::cleanup_ocr_text(&state.db, &source, Some(&image))") &&
    aiCommands.includes('rsplit_once("base64,")'),
  "cleanup_ocr_page requires the rendered page image and passes it to Gemini",
);

// --- Chapters sidebar helpers ---
eq(
  sanitizeBookmarkTitle("  My   chapter  ", 12),
  "My chapter",
  "bookmark titles collapse whitespace",
);
eq(
  sanitizeBookmarkTitle("   ", 7),
  "Page 7",
  "blank bookmark titles fall back to Page N",
);
eq(
  sanitizeBookmarkTitle("x".repeat(200), 1).length,
  MAX_BOOKMARK_TITLE_LENGTH,
  "bookmark titles are capped at the shared length",
);
eq(
  suggestBookmarkTitle(4, "  A heading "),
  "A heading",
  "title suggestion uses the page heading",
);
eq(
  suggestBookmarkTitle(4, null),
  "Page 4",
  "title suggestion falls back to Page N",
);
eq(parseBookmarkPage("12", 100), 12, "manual page entry accepts an in-range page");
eq(parseBookmarkPage("0", 100), null, "manual page entry rejects zero");
eq(parseBookmarkPage("101", 100), null, "manual page entry rejects pages past the book");
eq(parseBookmarkPage("abc", 100), null, "manual page entry rejects non-numbers");
eq(parseBookmarkPage("5", null), 5, "manual page entry accepts any positive page without a total");

eq(
  normalizeOutline(
    [
      { title: "  Chapter 1 ", page: 3, depth: 0 },
      { title: "   ", page: 4, depth: 0 },
      { title: "Chapter 2", page: 999, depth: -2 },
      { title: "Section 1.1", page: 5, depth: 1.8 },
    ],
    100,
  ),
  [
    { title: "Chapter 1", page: 3, depth: 0 },
    { title: "Section 1.1", page: 5, depth: 1 },
  ],
  "outline normalization drops blanks/out-of-range pages and floors depth",
);

const mkBookmark = (id, page, title) => ({
  id,
  media_item_id: 1,
  file_path: "/book.pdf",
  page,
  title,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
});
const chapterRows = mergeChapterRows(
  [
    { title: "Chapter 2", page: 10, depth: 0 },
    { title: "Chapter 1", page: 2, depth: 0 },
    { title: "Section 1.1", page: 2, depth: 1 },
  ],
  [mkBookmark(2, 10, "Favorite part"), mkBookmark(1, 2, "Note on ch1")],
);
eq(
  chapterRows.map((row) => [row.kind, row.page, row.title, row.depth]),
  [
    ["outline", 2, "Chapter 1", 0],
    ["outline", 2, "Section 1.1", 1],
    ["bookmark", 2, "Note on ch1", 0],
    ["outline", 10, "Chapter 2", 0],
    ["bookmark", 10, "Favorite part", 0],
  ],
  "mergeChapterRows sorts by page with outline entries before bookmarks on ties",
);
eq(chapterRows[2].bookmark?.id, 1, "merged bookmark rows keep their bookmark record");
eq(activeChapterIndex(chapterRows, 1), -1, "no chapter is active before the first entry");
eq(
  activeChapterIndex(chapterRows, 2),
  0,
  "current page picks the top-level outline entry over nested/bookmark rows",
);
eq(
  activeChapterIndex(chapterRows, 4),
  0,
  "pages between entries keep the previous entry active",
);
eq(activeChapterIndex(chapterRows, 10), 3, "a new chapter page becomes active");
eq(
  activeChapterIndex(mergeChapterRows([], [mkBookmark(5, 6, "Only bookmark")]), 6),
  0,
  "a bookmark is active when the PDF has no outline",
);

eq(
  buildHeadingOutline([
    {
      page: 1,
      blocks: [
        { kind: "heading", text: " PART ONE ", level: 1 },
        { kind: "paragraph", text: "Body text." },
        { kind: "heading", text: "A Section", level: 2 },
        { kind: "heading", text: "A Section", level: 2 },
      ],
    },
    { page: 3, blocks: [{ kind: "heading", text: "", level: 1 }] },
  ]),
  [
    { title: "PART ONE", page: 1, depth: 0 },
    { title: "A Section", page: 1, depth: 1 },
  ],
  "heading fallback builds nested outline entries and skips duplicates/blanks",
);

console.log(`check-ocr-lang: ${passed} checks passed`);
