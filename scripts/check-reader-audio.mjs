// Reader audio pure-logic checks (no test runner needed).
// Usage: npm run check:reader-audio
import {
  AUDIO_RATES,
  clampAudioRate,
  formatAudioRate,
  formatAudioTime,
  formatAudioTimeOrUnknown,
} from "../src/lib/reader/audio/format.ts";
import {
  chaptersFromProbe,
  fileExtension,
  isAudiobookPath,
  isEbookPath,
  sortAudioFiles,
  splitBookFiles,
} from "../src/lib/reader/audio/sources.ts";
import {
  buildTimeline,
  buildTimelineChapters,
  locateGlobalTime,
  partStartGlobalSecs,
  timelineIsComplete,
  timelineTotal,
  toGlobalTime,
} from "../src/lib/reader/audio/playlist.ts";
import {
  currentChapter,
  findChapterIndexAtTime,
  nextChapterStartSecs,
  previousChapterStartSecs,
} from "../src/lib/reader/audio/chapters.ts";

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

// ----- format ---------------------------------------------------------------

eq(formatAudioTime(0), "0:00", "zero formats as 0:00");
eq(formatAudioTime(59.9), "0:59", "fractional seconds floor");
eq(formatAudioTime(60), "1:00", "one minute");
eq(formatAudioTime(3599), "59:59", "last second under an hour");
eq(formatAudioTime(3600), "1:00:00", "one hour switches to h:mm:ss");
eq(formatAudioTime(3725), "1:02:05", "hours with minutes and seconds");
eq(formatAudioTime(null), "0:00", "null time is 0:00");
eq(formatAudioTime(undefined), "0:00", "undefined time is 0:00");
eq(formatAudioTime(Number.NaN), "0:00", "NaN time is 0:00");
eq(formatAudioTime(-12), "0:00", "negative time is 0:00");
eq(formatAudioTimeOrUnknown(null), "--:--", "unknown shows --:--");
eq(formatAudioTimeOrUnknown(Number.NaN), "--:--", "NaN total shows --:--");
eq(formatAudioTimeOrUnknown(125), "2:05", "known total uses formatAudioTime");

eq(formatAudioRate(1), "1x", "whole rate has no decimals");
eq(formatAudioRate(1.25), "1.25x", "fractional rate");
eq(formatAudioRate(9), "3x", "rate display clamps high");
eq(clampAudioRate(Number.NaN), 1, "NaN rate falls back to 1");
eq(clampAudioRate(0.1), 0.5, "low rate clamps to 0.5");
eq(clampAudioRate(10), 3, "high rate clamps to 3");
ok(AUDIO_RATES.includes(1.5) && AUDIO_RATES.includes(0.75), "rate menu includes common speeds");

// ----- sources --------------------------------------------------------------

eq(fileExtension("C:\\Books\\Dune.MP3"), "mp3", "backslash path with uppercase extension");
eq(fileExtension("/books/part.2.m4b"), "m4b", "dots in the name use the last extension");
eq(fileExtension(".mp3"), "", "dotfile has no extension");
eq(fileExtension("noext"), "", "name without dot has no extension");

ok(isAudiobookPath("/books/a.m4b"), "m4b is audio");
ok(isAudiobookPath("/books/a.FLAC"), "uppercase FLAC is audio");
ok(!isAudiobookPath("/books/a.jpg"), "jpg is not audio");
ok(isEbookPath("/books/a.EPUB"), "uppercase EPUB is ebook");
ok(isEbookPath("/books/a.txt"), "txt is ebook");
ok(!isEbookPath("/books/a.mp3"), "mp3 is not an ebook document");

const mixed = splitBookFiles([
  { file_path: "/b/cover.jpg", file_name: "cover.jpg" },
  { file_path: "/b/Dune.epub", file_name: "Dune.epub" },
  { file_path: "/b/Part 10.mp3", file_name: "Part 10.mp3" },
  { file_path: "/b/Part 2.mp3", file_name: "Part 2.mp3" },
  { file_path: "/b/Dune.pdf", file_name: "Dune.pdf" },
  { file_path: "/b/extra.m4b", file_name: "extra.m4b" },
]);
eq(
  mixed.audioFiles.map((f) => f.file_name),
  ["extra.m4b", "Part 2.mp3", "Part 10.mp3"],
  "audio parts natural-sort (Part 2 before Part 10), unknown files dropped",
);
eq(
  mixed.documentFiles.map((f) => f.file_name),
  ["Dune.epub", "Dune.pdf"],
  "document files keep scanner order",
);

const arabic = sortAudioFiles([
  { file_name: "فصل 10.mp3", file_path: "/b/10" },
  { file_name: "فصل 2.mp3", file_path: "/b/2" },
  { file_name: "فصل 1.mp3", file_path: "/b/1" },
]);
eq(
  arabic.map((f) => f.file_name),
  ["فصل 1.mp3", "فصل 2.mp3", "فصل 10.mp3"],
  "Arabic file names with numbers sort naturally",
);

const tie = sortAudioFiles([
  { file_name: "part.mp3", file_path: "/b/z/part.mp3" },
  { file_name: "part.mp3", file_path: "/b/a/part.mp3" },
]);
eq(tie[0].file_path, "/b/a/part.mp3", "identical names tiebreak by path");

eq(
  chaptersFromProbe([
    { title: " Second ", start_ms: 60000, end_ms: 120000 },
    { title: "", start_ms: 0, end_ms: 60000 },
    { title: "Bad", start_ms: 5000, end_ms: 1000 },
    { title: "Negative", start_ms: -10, end_ms: 100 },
  ]),
  [
    { title: "Chapter 2", startSecs: 0, endSecs: 60 },
    { title: "Bad", startSecs: 5, endSecs: 5 },
    { title: "Second", startSecs: 60, endSecs: 120 },
  ],
  "probe chapters convert to seconds, fill blank titles, fix inverted ends, drop negatives",
);
eq(chaptersFromProbe(null), [], "no probe chapters -> empty list");

// ----- playlist timeline ----------------------------------------------------

const parts = [
  { filePath: "/b/1.mp3", fileName: "Part 1.mp3", durationSecs: 100 },
  { filePath: "/b/2.mp3", fileName: "Part 2.mp3", durationSecs: 200 },
  { filePath: "/b/3.mp3", fileName: "Part 3.mp3", durationSecs: 50 },
];
const timeline = buildTimeline(parts);
eq(
  timeline.map((p) => [p.startSecs, p.endSecs]),
  [[0, 100], [100, 300], [300, 350]],
  "three parts get cumulative start/end",
);
eq(timelineTotal(timeline), 350, "timeline total sums part durations");
eq(timelineIsComplete(timeline), true, "all-known durations complete the timeline");
eq(partStartGlobalSecs(timeline, 2), 300, "part start lookup");
eq(partStartGlobalSecs(timeline, 9), 0, "out-of-range part start is 0");

eq(locateGlobalTime(timeline, 0), { index: 0, localSecs: 0 }, "start of timeline");
eq(locateGlobalTime(timeline, 99.5), { index: 0, localSecs: 99.5 }, "inside part 1");
eq(locateGlobalTime(timeline, 100), { index: 1, localSecs: 0 }, "exact part boundary belongs to the next part");
eq(locateGlobalTime(timeline, 250), { index: 1, localSecs: 150 }, "inside part 2");
eq(locateGlobalTime(timeline, 350), { index: 2, localSecs: 50 }, "end of timeline lands at the end of the last part");
eq(locateGlobalTime(timeline, 9999), { index: 2, localSecs: 50 }, "beyond total clamps to the end");
eq(locateGlobalTime(timeline, -10), { index: 0, localSecs: 0 }, "negative clamps to the start");
eq(locateGlobalTime(timeline, Number.NaN), { index: 0, localSecs: 0 }, "NaN starts at the beginning");

const unknownMiddle = buildTimeline([
  { filePath: "/b/1.mp3", fileName: "1.mp3", durationSecs: 100 },
  { filePath: "/b/2.mp3", fileName: "2.mp3", durationSecs: null },
  { filePath: "/b/3.mp3", fileName: "3.mp3", durationSecs: 50 },
]);
eq(
  unknownMiddle.map((p) => [p.startSecs, p.endSecs, p.durationSecs]),
  [[0, 100, 100], [100, 100, null], [100, 150, 50]],
  "unknown duration contributes nothing until known",
);
eq(timelineIsComplete(unknownMiddle), false, "unknown duration makes timeline incomplete");
eq(locateGlobalTime(unknownMiddle, 100), { index: 2, localSecs: 0 }, "zero-length part is skipped when seeking");
eq(locateGlobalTime(unknownMiddle, 120), { index: 2, localSecs: 20 }, "seeking into later part accounts for unknown part as 0");

const unknownOnly = buildTimeline([{ filePath: "/b/1.mp3", fileName: "1.mp3", durationSecs: null }]);
eq(timelineTotal(unknownOnly), 0, "single unknown part has zero timeline total");
eq(locateGlobalTime(unknownOnly, 50), { index: 0, localSecs: 0 }, "single unknown part cannot be located by time");
eq(buildTimeline([]), [], "empty parts -> empty timeline");
eq(locateGlobalTime([], 10), { index: -1, localSecs: 0 }, "empty timeline locate is -1");

eq(toGlobalTime(timeline, 1, 50), 150, "local time maps to global");
eq(toGlobalTime(timeline, 1, 999), 300, "local time clamps to part duration");
eq(toGlobalTime(unknownMiddle, 1, 40), 140, "unknown-duration part adds local time to its start");
eq(toGlobalTime(timeline, 9, 40), 0, "invalid part index maps to 0");
eq(toGlobalTime(timeline, 0, Number.NaN), 0, "NaN local time maps to part start");

// ----- timeline chapters ----------------------------------------------------

const mixedChapters = buildTimelineChapters(timeline, [
  [
    { title: "One", startSecs: 0, endSecs: 60 },
    { title: "Two", startSecs: 60, endSecs: 100 },
  ],
  [],
  [
    { title: "Late", startSecs: 0, endSecs: 999 },
    { title: "", startSecs: 25, endSecs: 25 },
  ],
]);
eq(
  mixedChapters,
  [
    { title: "One", startSecs: 0, endSecs: 60, partIndex: 0 },
    { title: "Two", startSecs: 60, endSecs: 100, partIndex: 0 },
    { title: "Part 2.mp3", startSecs: 100, endSecs: 300, partIndex: 1 },
    { title: "Late", startSecs: 300, endSecs: 350, partIndex: 2 },
    { title: "Chapter 2", startSecs: 325, endSecs: 350, partIndex: 2 },
  ],
  "chapters offset per part; missing part gets file-name chapter; own ends clamp to the part",
);
const remaining = mixedChapters.slice(3);
ok(
  remaining.every((ch, i) => i === 0 || ch.startSecs >= remaining[i - 1].startSecs),
  "timeline chapters stay ordered",
);

const fallbackOnly = buildTimelineChapters(
  [{ filePath: "/b/Chapter 1.mp3", fileName: "Chapter 1.mp3", durationSecs: null, startSecs: 0, endSecs: 0 }],
  [null],
);
eq(
  fallbackOnly,
  [{ title: "Chapter 1.mp3", startSecs: 0, endSecs: 0, partIndex: 0 }],
  "part with unknown duration and no chapters still yields a chapter entry",
);

const blankPart = buildTimelineChapters(
  [{ filePath: "", fileName: "", durationSecs: 10, startSecs: 0, endSecs: 10 }],
  [[]],
);
eq(blankPart[0].title, "Part 1", "blank part name falls back to Part N");

const filledEnd = buildTimelineChapters(
  [{ filePath: "/b/1.mp3", fileName: "1.mp3", durationSecs: 100, startSecs: 0, endSecs: 100 }],
  [[{ title: "A", startSecs: 0, endSecs: 0 }, { title: "B", startSecs: 40, endSecs: 40 }]],
);
eq(
  filledEnd.map((c) => [c.startSecs, c.endSecs]),
  [[0, 40], [40, 100]],
  "zero-length chapter ends are filled from the next chapter and then the part end",
);

// ----- chapter navigation ---------------------------------------------------

const chs = [
  { title: "A", startSecs: 0, endSecs: 60 },
  { title: "B", startSecs: 60, endSecs: 120 },
  { title: "C", startSecs: 120, endSecs: 180 },
];
eq(findChapterIndexAtTime([], 10), -1, "no chapters -> -1");
eq(findChapterIndexAtTime(chs, -1), -1, "before first chapter -> -1");
eq(findChapterIndexAtTime(chs, 0), 0, "at first chapter start");
eq(findChapterIndexAtTime(chs, 59.9), 0, "inside first chapter");
eq(findChapterIndexAtTime(chs, 60), 1, "exact chapter boundary selects the new chapter");
eq(findChapterIndexAtTime(chs, 181), 2, "after last chapter stays on last chapter");
eq(findChapterIndexAtTime(chs, Number.NaN), -1, "NaN time -> -1");
eq(findChapterIndexAtTime([{ title: "X", startSecs: 10, endSecs: 20 }], 5), -1, "before a delayed first chapter -> -1");
eq(currentChapter(chs, 62)?.title, "B", "currentChapter returns the active chapter");
eq(currentChapter(chs, -1), null, "currentChapter returns null before the first chapter");

eq(nextChapterStartSecs(chs, 10), 60, "next chapter from inside A");
eq(nextChapterStartSecs(chs, 60), 120, "next chapter from start of B");
eq(nextChapterStartSecs(chs, 119.5), 120, "advances to the next chapter when not yet at its boundary");
eq(nextChapterStartSecs(chs, 119.9), null, "within 0.25s of the next chapter skips it (already there)");
eq(nextChapterStartSecs(chs, 120), null, "no next chapter in the last chapter");
eq(nextChapterStartSecs(chs, 999), null, "no next chapter past the end");
eq(nextChapterStartSecs([], 10), null, "no chapters -> no next");
eq(nextChapterStartSecs(chs, Number.NaN), null, "NaN time -> no next");

eq(previousChapterStartSecs(chs, 70), 60, "more than 3s into B restarts B");
eq(previousChapterStartSecs(chs, 62), 0, "within 3s of B start goes to previous chapter");
eq(previousChapterStartSecs(chs, 130), 120, "more than 3s into C restarts C");
eq(previousChapterStartSecs(chs, 121), 60, "within 3s of C start goes to B");
eq(previousChapterStartSecs(chs, 1), 0, "in the first chapter stays at its start");
eq(previousChapterStartSecs(chs, -1), 0, "before the first chapter goes to 0");
eq(previousChapterStartSecs(chs, 70, 10), 0, "custom restart threshold is honored");
eq(previousChapterStartSecs([], 10), 0, "no chapters -> previous is 0");

console.log(`check-reader-audio: ${passed} checks passed`);
