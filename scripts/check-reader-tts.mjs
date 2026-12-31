// Reader TTS pure-logic checks (no test runner needed).
// Usage: npm run check:reader-tts
import {
  estimateSentenceDurationMs,
  hashTextAnchor,
  normalizeSpeechText,
  segmentSentences,
  splitWords,
} from "../src/lib/reader/tts/sentences.ts";
import { splitTxtPages, TXT_CHARS_PER_PAGE } from "../src/lib/reader/txtPages.ts";
import {
  anchorForSentence,
  buildTtsTimeline,
  estimateSentenceSeconds,
  resolveResumeSentenceIndex,
  seekTargetSentence,
  sentenceEndSecs,
  sentenceStartSecs,
  timelineIndexAtTime,
} from "../src/lib/reader/tts/timeline.ts";
import {
  buildTtsDocumentFromEpub,
  buildTtsDocumentFromSections,
  buildTtsDocumentFromTxt,
  buildTtsSectionFromBlocks,
  sentenceIndexAtDomOffset,
} from "../src/lib/reader/tts/document.ts";
import { pageSentenceUnits } from "../src/lib/reader/reflowText.ts";
import { nextChapterStartSecs, previousChapterStartSecs, findChapterIndexAtTime } from "../src/lib/reader/audio/chapters.ts";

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
function near(actual, expected, eps, label) {
  if (Math.abs(actual - expected) > eps) {
    console.error(`FAIL ${label}\n  expected ~${expected}\n  actual   ${actual}`);
    process.exit(1);
  }
  passed += 1;
}

function assertReconstructs(text, segments, label) {
  for (const seg of segments) {
    eq(text.slice(seg.start, seg.end), seg.text, `${label}: offsets reconstruct`);
    ok(seg.end > seg.start, `${label}: non-empty range`);
    ok(seg.text.trim().length > 0, `${label}: trimmed text`);
  }
  for (let i = 1; i < segments.length; i += 1) {
    ok(segments[i].start >= segments[i - 1].end, `${label}: segments ordered and non-overlapping`);
  }
}

// ----- sentence segmentation -------------------------------------------------

{
  const text = "First sentence. Second one! Third?";
  const segs = segmentSentences(text, "en");
  eq(segs.map((s) => s.text), ["First sentence.", "Second one!", "Third?"], "English prose splits into three sentences");
  assertReconstructs(text, segs, "English prose");
}
{
  const text = 'He said, "Stop here." Then he left.';
  const segs = segmentSentences(text, "en");
  assertReconstructs(text, segs, "quotes/brackets");
  ok(segs.length >= 2, "quotes/brackets: at least two sentences");
  ok(segs[0].text.includes("Stop here"), "quotes/brackets: first sentence holds the quote");
}
{
  const text = "She opened the door (slowly). It creaked.";
  const segs = segmentSentences(text, "en");
  assertReconstructs(text, segs, "parenthesized close");
  ok(segs.length >= 2, "parenthesized close: splits after bracket");
}
{
  const text = "Dr. Smith went home. He slept.";
  const segs = segmentSentences(text, "en");
  // ICU may split after "Dr."; whatever the engine decides, offsets must
  // reconstruct the text and every segment must be a trimmed non-empty range.
  assertReconstructs(text, segs, "abbreviation");
  ok(segs.length >= 2, "abbreviation: text still yields multiple sentences");
  ok(segs.some((s) => s.text.includes("He slept.")), "abbreviation: final sentence is intact");
}
eq(segmentSentences("", "en"), [], "empty text -> no sentences");
eq(segmentSentences("   \n\t  ", "en"), [], "whitespace-only text -> no sentences");
{
  const text = "مرحبا بالعالم. كيف حالك؟";
  const segs = segmentSentences(text, "ar");
  assertReconstructs(text, segs, "RTL smoke");
  ok(segs.length >= 1, "RTL smoke: has sentences");
}
{
  const text = "这是第一句。这是第二句！";
  const segs = segmentSentences(text, "zh");
  assertReconstructs(text, segs, "CJK smoke");
  ok(segs.length >= 1, "CJK smoke: has sentences");
}
{
  const text = "  Padded sentence.   Another one.  ";
  const segs = segmentSentences(text, "en");
  assertReconstructs(text, segs, "padded text");
  eq(segs.map((s) => s.text), ["Padded sentence.", "Another one."], "padded text: trims whitespace");
}

// ----- words -----------------------------------------------------------------

{
  const sentence = "Hello, brave new world!";
  const words = splitWords(sentence);
  eq(words.map((w) => w.text), ["Hello", "brave", "new", "world"], "splitWords strips edge punctuation");
  eq(words.map((w) => w.start), [0, 7, 13, 17], "splitWords offsets into sentence");
  for (const w of words) eq(sentence.slice(w.start, w.end), w.text, "splitWords offset slice");
}
eq(splitWords(" — ... ! "), [], "splitWords drops punctuation-only tokens");
eq(splitWords("don't stop").map((w) => w.text), ["don't", "stop"], "splitWords keeps internal apostrophe");
eq(splitWords("well-known 2026").map((w) => w.text), ["well-known", "2026"], "splitWords keeps hyphens and numbers");
ok(splitWords("(quoted)").every((w) => w.text === "quoted"), "splitWords trims brackets");

// ----- normalization, hash, duration ----------------------------------------

eq(normalizeSpeechText("  Hello\n  world\t!"), "Hello world !", "normalize collapses whitespace");
eq(normalizeSpeechText("cafe\u0301"), "caf\u00e9", "normalize composes NFC");
eq(normalizeSpeechText("   "), "", "normalize blank -> empty");
eq(hashTextAnchor("  Hello\n world "), hashTextAnchor("Hello world"), "hashTextAnchor normalizes first");
ok(/^[0-9a-f]{8}$/.test(hashTextAnchor("Hello world")), "hashTextAnchor is 8 hex chars");
ok(hashTextAnchor("Hello world") !== hashTextAnchor("Hello world!"), "hashTextAnchor distinguishes text");
eq(hashTextAnchor(""), hashTextAnchor(""), "hashTextAnchor stable");
ok(estimateSentenceDurationMs("Hi") >= 300, "duration minimum 300 ms");
ok(estimateSentenceDurationMs("This is a longer sentence.") > estimateSentenceDurationMs("Short."), "duration monotonic with length");
eq(estimateSentenceDurationMs(""), 300, "empty text still has minimum duration");
eq(estimateSentenceDurationMs("12345"), 300, "short text uses 52 ms/char * 5 = 260 -> min 300");
eq(estimateSentenceDurationMs("1234567890"), 520, "ten chars = 520 ms");
near(estimateSentenceSeconds("1234567890"), 0.52, 1e-9, "estimateSentenceSeconds converts to seconds");

// ----- TXT pages -------------------------------------------------------------

{
  const reference = (text) => {
    if (!text.trim()) return [""];
    const chunks = [];
    let cursor = 0;
    while (cursor < text.length) {
      let end = Math.min(text.length, cursor + 2600);
      if (end < text.length) {
        const nl = text.lastIndexOf("\n", end);
        if (nl > cursor + 2600 * 0.6) end = nl + 1;
      }
      chunks.push(text.slice(cursor, end));
      cursor = end;
    }
    return chunks;
  };
  eq(TXT_CHARS_PER_PAGE, 2600, "TXT page size constant");
  eq(splitTxtPages(""), [""], "empty txt -> one empty page");
  eq(splitTxtPages("   \n "), [""], "blank txt -> one empty page");
  eq(splitTxtPages("Short text."), ["Short text."], "short txt stays on one page");
  // Reference behavior on a paragraph-heavy text.
  const line = "This is a line of text that fills some space.\n";
  const long = line.repeat(120) + "The end.";
  const pages = splitTxtPages(long);
  eq(pages, reference(long), "splitTxtPages matches the previous TxtReader chunking");
  eq(pages.join(""), long, "splitTxtPages preserves every character");
  ok(pages.length > 1, "long text spans multiple pages");
  ok(pages.slice(0, -1).every((p) => p.length <= 2600 && p.endsWith("\n")), "pages end on a newline boundary when available");
  // No newline: hard cut at 2600.
  const flat = "a".repeat(5200);
  eq(splitTxtPages(flat).map((p) => p.length), [2600, 2600], "no newline -> hard 2600-char cuts");
}

// ----- document builders -----------------------------------------------------

{
  const doc = buildTtsDocumentFromTxt("One. Two. Three.", "en");
  eq(doc.sections.length, 1, "txt doc: one page section");
  eq(doc.sentences.length, 3, "txt doc: three sentences");
  eq(doc.sentences.map((s) => s.globalIndex), [0, 1, 2], "global indices sequential");
  eq(doc.sentences.map((s) => s.id), ["s0", "s1", "s2"], "sentence ids unique");
  eq(doc.sentences.map((s) => s.indexInSection), [0, 1, 2], "indexInSection sequential");
  ok(doc.sentences.every((s) => s.sectionIndex === 0), "sentence section index");
  const pageText = doc.sections[0].text;
  eq(doc.sentences.map((s) => pageText.slice(s.sectionStart, s.sectionEnd)), ["One.", "Two.", "Three."], "section offsets map to sentence text");
  eq(doc.sentences[0].wordCount, 1, "wordCount from splitWords");
}
{
  // Empty first page must not shift later page indices.
  const emptyFirst = "   \n".repeat(1);
  const raw = [
    { kind: "page", title: "Page 1", text: emptyFirst },
    { kind: "page", title: "Page 2", text: "Real text here." },
    { kind: "page", title: "Page 3", text: "" },
    { kind: "page", title: "Page 4", text: "Last page sentence." },
  ];
  const doc = buildTtsDocumentFromSections(raw, "en");
  eq(doc.sections.length, 4, "empty sections are kept for index alignment");
  eq(doc.sections[0].sentences.length, 0, "blank section has no sentences");
  eq(doc.sentences.map((s) => s.sectionIndex), [1, 3], "later sentences keep their page index");
  eq(doc.sentences.map((s) => s.globalIndex), [0, 1], "global indices skip empty sections");
  eq(doc.sentences[0].indexInSection, 0, "sentence index restarts per section");
}
{
  const epub = buildTtsDocumentFromEpub(["<h1>Title</h1><p>First chapter sentence.</p>", "<p></p>", "<p>Second chapter text.</p>"], "en");
  eq(epub.sections.length, 3, "epub: one section per spine chapter");
  eq(epub.sections[0].kind, "chapter", "epub sections are chapters");
  eq(epub.sections[1].sentences.length, 0, "epub empty chapter skipped by queue");
  eq([...new Set(epub.sentences.map((s) => s.sectionIndex))], [0, 2], "epub chapter indices preserved");
  ok(epub.sentences.every((s) => s.sectionIndex !== 1), "epub empty chapter has no sentences");
  ok(epub.sentences.some((s) => s.text.includes("Title")), "epub html converted to text");
}

// ----- timeline --------------------------------------------------------------

{
  const doc = buildTtsDocumentFromTxt("One. Two. Three.", "en");
  const timeline = buildTtsTimeline(doc);
  eq(timeline.timings.length, 3, "timeline has one timing per sentence");
  eq(timeline.timings[0].startSecs, 0, "first sentence starts at 0");
  for (let i = 1; i < timeline.timings.length; i += 1) {
    eq(timeline.timings[i].startSecs, timeline.timings[i - 1].endSecs, "timings contiguous");
    ok(timeline.timings[i].endSecs > timeline.timings[i].startSecs, "timings positive duration");
  }
  near(timeline.duration, timeline.timings[2].endSecs, 1e-9, "duration equals last end");
  eq(timeline.chapters.length, 1, "one chapter for a single-page doc");
  eq(timeline.chapters[0].title, "Page 1", "chapter title from section title");
  eq(timeline.chapters[0].startSecs, 0, "chapter starts at 0");
  near(timeline.chapters[0].endSecs, timeline.duration, 1e-9, "chapter ends at duration");
  eq(timeline.chapters[0].partIndex, 0, "TTS chapters use partIndex 0");

  // Known durations override the estimate.
  const known = new Map([[0, 2000]]);
  const timed = buildTtsTimeline(doc, known);
  eq(timed.timings[0].startSecs, 0, "known duration: start 0");
  eq(timed.timings[0].endSecs, 2, "known duration: 2000 ms -> 2 s");
  eq(timed.timings[1].startSecs, 2, "known duration shifts following sentences");
  near(timed.duration, 2 + timed.timings[1].endSecs - timed.timings[1].startSecs + timed.timings[2].endSecs - timed.timings[2].startSecs, 1e-9, "known duration total");
}
{
  // Seek mapping at boundaries.
  const doc = buildTtsDocumentFromTxt("One. Two. Three.", "en");
  const tl = buildTtsTimeline(doc);
  const t = tl.timings;
  eq(timelineIndexAtTime(tl, -5), 0, "seek before start -> first sentence");
  eq(timelineIndexAtTime(tl, 0), 0, "seek at 0 -> first sentence");
  eq(timelineIndexAtTime(tl, t[0].endSecs - 0.001), 0, "just before first end stays in first");
  eq(timelineIndexAtTime(tl, t[0].endSecs), 1, "exact boundary belongs to the later sentence");
  eq(timelineIndexAtTime(tl, (t[1].startSecs + t[1].endSecs) / 2), 1, "inside second sentence");
  eq(timelineIndexAtTime(tl, t[1].endSecs), 2, "second boundary -> third sentence");
  eq(timelineIndexAtTime(tl, t[2].endSecs), 2, "exact end -> last sentence");
  eq(timelineIndexAtTime(tl, tl.duration + 100), 2, "past the end -> last sentence");
  eq(timelineIndexAtTime(tl, Number.NaN), 0, "NaN -> first sentence");
  eq(timelineIndexAtTime(buildTtsTimeline(buildTtsDocumentFromSections([])), 5), -1, "empty timeline -> -1");
  const target = seekTargetSentence(tl, t[1].endSecs + 0.01);
  eq(target, { globalIndex: 2, startSecs: t[2].startSecs }, "seekTargetSentence returns sentence start");
  eq(seekTargetSentence(buildTtsTimeline(buildTtsDocumentFromSections([])), 3), null, "seekTargetSentence empty -> null");
  eq(sentenceStartSecs(tl, 1), t[1].startSecs, "sentenceStartSecs lookup");
  eq(sentenceEndSecs(tl, 1), t[1].endSecs, "sentenceEndSecs lookup");
}
{
  // Section chapters with an empty section in the middle.
  const doc = buildTtsDocumentFromSections([
    { kind: "chapter", title: "Chapter 1", text: "Alpha one. Alpha two." },
    { kind: "chapter", title: "Chapter 2", text: "   " },
    { kind: "chapter", title: "Chapter 3", text: "Gamma one." },
  ], "en");
  const tl = buildTtsTimeline(doc);
  eq(tl.timings.length, 3, "empty section contributes no timing");
  eq(tl.chapters.map((c) => c.title), ["Chapter 1", "Chapter 3"], "chapters skip empty sections");
  eq(tl.chapters[0].startSecs, 0, "first chapter starts at 0");
  eq(tl.chapters[1].startSecs, tl.timings[2].startSecs, "second chapter starts at its first sentence");
  near(tl.chapters[0].endSecs, tl.chapters[1].startSecs, 1e-9, "chapters are contiguous");
  near(tl.chapters[1].endSecs, tl.duration, 1e-9, "last chapter ends at duration");

  // Skip chapter using the shared chapter helpers on the TTS chapters.
  const fromStart = nextChapterStartSecs(tl.chapters, 0.01);
  eq(fromStart, tl.chapters[1].startSecs, "skipChapter forward jumps to next section start");
  eq(nextChapterStartSecs(tl.chapters, tl.chapters[1].startSecs + 0.5), null, "skipChapter forward on last section -> null");
  eq(previousChapterStartSecs(tl.chapters, tl.timings[1].startSecs + 0.1), 0, "skipChapter backward from section start goes to previous section");
  eq(findChapterIndexAtTime(tl.chapters, tl.timings[2].startSecs), 1, "current section lookup at boundary");
  const target = seekTargetSentence(tl, tl.chapters[1].startSecs);
  eq(target?.globalIndex, 2, "chapter seek lands on the section's first sentence");
  eq(doc.sentences[target.globalIndex].sectionIndex, 2, "which belongs to the non-empty section index");
}

// ----- anchor validation -----------------------------------------------------

{
  const doc = buildTtsDocumentFromSections([
    { kind: "chapter", title: "Chapter 1", text: "First alpha. First beta." },
    { kind: "chapter", title: "Chapter 2", text: "   " },
    { kind: "chapter", title: "Chapter 3", text: "Third alpha. Third beta." },
  ], "en");
  const targetSentence = doc.sentences[3];
  eq(targetSentence.sectionIndex, 2, "anchor test: target is in section index 2");
  const anchor = anchorForSentence(targetSentence);
  eq(anchor, { page: 3, sentenceIndex: 1, sentenceTextHash: hashTextAnchor("Third beta.") }, "anchorForSentence shape");
  eq(resolveResumeSentenceIndex(doc, anchor), 3, "matching hash resumes at the sentence");
  eq(
    resolveResumeSentenceIndex(doc, { ...anchor, sentenceIndex: 0, sentenceTextHash: hashTextAnchor("Third alpha.") }),
    2,
    "matching hash resumes at section first sentence",
  );
  eq(
    resolveResumeSentenceIndex(doc, { ...anchor, sentenceTextHash: "deadbeef" }),
    2,
    "mismatched hash resets to the section's first sentence",
  );
  eq(
    resolveResumeSentenceIndex(doc, { ...anchor, sentenceTextHash: "" }),
    2,
    "empty hash resets to the section's first sentence",
  );
  eq(
    resolveResumeSentenceIndex(doc, { ...anchor, sentenceIndex: 99 }),
    2,
    "out-of-range sentence index resets to the section's first sentence",
  );
  eq(
    resolveResumeSentenceIndex(doc, { ...anchor, page: 2, sentenceIndex: 0, sentenceTextHash: "x" }),
    2,
    "anchor on an empty page falls forward to the next non-empty section",
  );
  eq(
    resolveResumeSentenceIndex(doc, { page: 99, sentenceIndex: 1, sentenceTextHash: hashTextAnchor("Third beta.") }),
    3,
    "anchor page is clamped into range",
  );
  eq(resolveResumeSentenceIndex(doc, { page: 0, sentenceIndex: 0, sentenceTextHash: "" }), 0, "page below range clamps to first section");
  eq(resolveResumeSentenceIndex(doc, null), 0, "no anchor starts at the first sentence");
  eq(resolveResumeSentenceIndex(buildTtsDocumentFromSections([]), anchor), -1, "empty document -> -1");
}

// ----- PDF reflow units match rendered sentence indices ----------------------

{
  const blocks = [
    { kind: "heading", level: 1, text: "Chapter One" },
    { kind: "paragraph", text: "First sentence. Second sentence!" },
    { kind: "quote", text: "To be or not to be.", attribution: "Shakespeare. Bard." },
    { kind: "list-item", marker: "1.", text: "Item one. Item two." },
    { kind: "list-item", marker: "2.", text: "Another item." },
    { kind: "footnote", text: "A note with two parts. Second part." },
    { kind: "paragraph", text: "Tail sentence.", continuation: true },
  ];
  const units = pageSentenceUnits(blocks, "en");
  eq(units.map((u) => u.indexInPage), units.map((_, i) => i), "pageSentenceUnits indices are sequential from 0");
  eq(units.map((u) => u.text), [
    "Chapter One",
    "First sentence.",
    "Second sentence!",
    "To be or not to be.",
    "Shakespeare.",
    "Bard.",
    "Item one.",
    "Item two.",
    "Another item.",
    "A note with two parts.",
    "Second part.",
    "Tail sentence.",
  ], "pageSentenceUnits order: heading, paragraph, quote, attribution, list items, footnote, continuation paragraph");
  eq(units.map((u) => u.pageBlockIndex), [0, 1, 1, 2, 2, 2, 3, 3, 4, 5, 5, 6], "pageSentenceUnits block mapping");
  ok(units.filter((u) => u.pageBlockIndex === 2 && u.blockTextIndex === 1).length === 2, "quote attribution units use blockTextIndex 1");
  ok(units.every((u) => u.blockTextIndex === 0 || u.blockTextIndex === 1), "blockTextIndex is 0 or 1");

  // The document builder uses the same units, so sentence.indexInSection equals unit.indexInPage.
  const section = buildTtsSectionFromBlocks(4, blocks, "en");
  eq(section.title, "Page 4", "block section title");
  eq(section.kind, "page", "block section kind");
  const doc = buildTtsDocumentFromSections([
    { kind: "page", title: "Page 3", text: "   " },
    section,
  ], "en");
  eq(doc.sentences.map((s) => s.sectionIndex), units.map(() => 1), "pdf page sentences carry their page section index");
  eq(doc.sentences.map((s) => s.indexInSection), units.map((u) => u.indexInPage), "sentence.indexInSection equals the rendered data-tts-sentence index");
  eq(doc.sentences.map((s) => s.text), units.map((u) => u.text), "document sentence text equals rendered unit text");
  eq(doc.sentences.map((s) => s.blockIndex), units.map((u) => u.pageBlockIndex), "document keeps block index");
  // Emulate PdfReflowReader's traversal and confirm the rendered indices line up.
  const rendered = [];
  let i = 0;
  while (i < blocks.length) {
    const block = blocks[i];
    if (block.kind === "list-item") {
      let j = i;
      while (j < blocks.length && blocks[j].kind === "list-item") j += 1;
      for (let k = i; k < j; k += 1) {
        for (const u of units.filter((x) => x.pageBlockIndex === k && x.blockTextIndex === 0)) rendered.push(u.indexInPage);
      }
      i = j;
      continue;
    }
    if (block.kind === "footnote") {
      let j = i;
      while (j < blocks.length && blocks[j].kind === "footnote") j += 1;
      for (let k = i; k < j; k += 1) {
        for (const u of units.filter((x) => x.pageBlockIndex === k && x.blockTextIndex === 0)) rendered.push(u.indexInPage);
      }
      i = j;
      continue;
    }
    for (const u of units.filter((x) => x.pageBlockIndex === i && x.blockTextIndex === 0)) rendered.push(u.indexInPage);
    if (block.kind === "quote") {
      for (const u of units.filter((x) => x.pageBlockIndex === i && x.blockTextIndex === 1)) rendered.push(u.indexInPage);
    }
    i += 1;
  }
  eq(rendered, units.map((u) => u.indexInPage), "rendered sentence order matches pageSentenceUnits indices");
  eq(pageSentenceUnits([], "en"), [], "no blocks -> no units");
  eq(pageSentenceUnits([{ kind: "paragraph", text: "   " }], "en"), [], "whitespace block -> no units");
}

// ----- click-to-read: DOM offset -> sentence index ----------------------------
{
  const doc = buildTtsDocumentFromSections(
    [{ kind: "page", title: "Page 1", text: "One two three. Four five six! Seven?" }],
    "en",
  );
  const sentences = doc.sections[0].sentences;
  // Rendered DOM text has its own block whitespace / line breaks.
  const dom = "One two three.\n\nFour five six!  Seven?";
  const i4 = dom.indexOf("Four");
  const i7 = dom.indexOf("Seven");
  eq(sentenceIndexAtDomOffset(sentences, dom, 0), 0, "offset at start -> first sentence");
  eq(sentenceIndexAtDomOffset(sentences, dom, i4), 1, "offset in second sentence -> second");
  eq(sentenceIndexAtDomOffset(sentences, dom, i7 + 2), 2, "offset in third sentence -> third");
  eq(sentenceIndexAtDomOffset(sentences, dom, dom.indexOf(" three")), 0, "offset mid first sentence -> first");
  eq(sentenceIndexAtDomOffset(sentences, [], dom, 0), -1, "no sentences -> -1");
  eq(sentenceIndexAtDomOffset(sentences, "Unrelated text", 3), -1, "no sentence text in DOM -> -1");
}

console.log(`check-reader-tts: ${passed} checks passed`);
