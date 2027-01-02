// Skip Intro / Recap / Credits pure logic check. Usage: npm run check:skip-segments
import {
  classifyChapterTitle,
  dedupeSkipKinds,
  initialSkippedIds,
  mergeSkipSegments,
  normalizeSkipSegments,
  pickActiveSegment,
  segmentsFromChapters,
  shouldAutoSkip,
  skipDoneMessage,
  skipLabel,
  skipSegmentId,
  skipSeekTargetMs,
  validateSkipSegments,
} from "../src/lib/player/skipSegments.ts";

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
function seg(kind, startMs, endMs, source = "introdb") {
  return { kind, startMs, endMs, source };
}
function chapter(index, title, timeMs) {
  return { index, title, timeMs };
}

// ----- chapter title classification ----------------------------------------
for (const [title, kind] of [
  ["Intro", "intro"],
  ["Opening", "intro"],
  ["OP", "intro"],
  ["OP1", "intro"],
  ["Skip Intro", "intro"],
  ["Recap", "recap"],
  ["Previously On", "recap"],
  ["Credits", "credits"],
  ["Ending", "credits"],
  ["Outro", "credits"],
  ["ED", "credits"],
  ["ED2", "credits"],
]) {
  eq(classifyChapterTitle(title), kind, `classify: ${title}`);
}
for (const title of ["Chapter 1", "Part A", "Scene 2", "Opening Night", "End of the line", ""]) {
  eq(classifyChapterTitle(title), title === "Opening Night" ? "intro" : null, `classify ignores: ${title}`);
}

// ----- chapter segments -----------------------------------------------------
{
  const duration = 2_400_000; // 40 min
  const chapters = [
    chapter(0, "Previously On", 5_000),
    chapter(1, "Intro", 65_000),
    chapter(2, "Part 1", 125_000),
    chapter(3, "Credits", 2_250_000),
  ];
  const out = segmentsFromChapters(chapters, duration);
  eq(
    out,
    [
      seg("recap", 5_000, 65_000, "chapters"),
      seg("intro", 65_000, 125_000, "chapters"),
      seg("credits", 2_250_000, duration, "chapters"),
    ],
    "chapters: recap/intro/credits built from chapters",
  );

  // Intro chapter starting after 25% is rejected.
  eq(
    segmentsFromChapters([chapter(0, "Intro", 800_000), chapter(1, "Main", 900_000)], duration),
    [],
    "chapters: late intro rejected",
  );
  // Credits chapter starting before 70% is rejected.
  eq(
    segmentsFromChapters([chapter(0, "Ending", 1_400_000), chapter(1, "More", 2_300_000)], duration),
    [],
    "chapters: early credits rejected",
  );
  // A "Credits" chapter near the start of a film is opening credits -> intro.
  eq(
    segmentsFromChapters([chapter(0, "Credits", 10_000), chapter(1, "Main", 90_000)], duration),
    [seg("intro", 10_000, 90_000, "chapters")],
    "chapters: early credits chapter becomes intro",
  );
  eq(
    segmentsFromChapters([chapter(0, "Opening Credits", 10_000), chapter(1, "Main", 90_000)], duration),
    [seg("intro", 10_000, 90_000, "chapters")],
    "chapters: opening credits chapter is intro",
  );
  // Credits end must be within 2 min of EOF.
  eq(
    segmentsFromChapters(
      [chapter(0, "Credits", 2_200_000), chapter(1, "Extra", 2_250_000)],
      duration,
    ),
    [],
    "chapters: credits ending far before EOF rejected",
  );
  eq(segmentsFromChapters(chapters, 0), [], "chapters: zero duration yields nothing");
}

// ----- validation -----------------------------------------------------------
{
  const duration = 600_000;
  eq(
    validateSkipSegments(
      [
        seg("intro", 10_000, 60_000),
        seg("recap", 60_000, 30_000),
        seg("credits", 1_000_000, 1_100_000),
        seg("intro", 1_000, 250_000),
        seg("credits", 590_000, 602_000),
      ],
      duration,
    ),
    [seg("intro", 10_000, 60_000), seg("credits", 590_000, 600_000)],
    "validate: drops bad ranges, clamps end",
  );
  eq(validateSkipSegments([seg("intro", 0, 1000)], 0), [], "validate: zero duration drops all");
  // Movie outro timings often end past EOF; the end is clamped. Early
  // "credits" (opening credits) become "intro".
  eq(
    validateSkipSegments(
      [seg("credits", 8_455_000, 8_888_000), seg("credits", 0, 26_000)],
      8_800_000,
    ),
    [
      seg("intro", 0, 26_000),
      seg("credits", 8_455_000, 8_800_000),
    ],
    "validate: movie credits overshoot clamped and early credits -> intro",
  );
}

// ----- normalization / merge ------------------------------------------------
{
  eq(normalizeSkipSegments(null), [], "normalize: null");
  eq(
    normalizeSkipSegments([
      { kind: "intro", startMs: 1000, endMs: 2000, source: "introdb" },
      { kind: "bogus", startMs: 0, endMs: 10, source: "introdb" },
      { kind: "recap", startMs: "x", endMs: 10, source: "introdb" },
      { kind: "credits", startMs: 3000, endMs: 4000, source: "weird" },
    ]),
    [
      { kind: "intro", startMs: 1000, endMs: 2000, source: "introdb" },
      { kind: "credits", startMs: 3000, endMs: 4000, source: "introdb" },
    ],
    "normalize: keeps valid entries, coerces source",
  );
  eq(
    mergeSkipSegments({
      chapters: [seg("intro", 0, 50_000, "chapters")],
      introdb: [seg("intro", 5000, 55_000), seg("credits", 2_000_000, 2_100_000)],
      aniskip: [seg("recap", 10, 5000, "aniskip"), seg("credits", 1, 2, "aniskip")],
    }),
    [
      seg("intro", 0, 50_000, "chapters"),
      seg("recap", 10, 5000, "aniskip"),
      seg("credits", 2_000_000, 2_100_000),
    ],
    "merge: chapters > introdb > aniskip per kind, sorted",
  );
  eq(
    dedupeSkipKinds([seg("intro", 0, 10), seg("intro", 20, 30), seg("recap", 40, 50)]),
    [seg("intro", 0, 10), seg("recap", 40, 50)],
    "dedupe: first of each kind wins",
  );
}

// ----- active segment / session state --------------------------------------
{
  const segments = [seg("recap", 0, 30_000), seg("intro", 30_000, 90_000), seg("credits", 1_300_000, 1_400_000)];
  eq(skipSegmentId(segments[1]), "intro:30000-90000", "id: kind:start-end");
  eq(pickActiveSegment(segments, 10_000, { skippedIds: new Set() }), segments[0], "pick: recap active");
  eq(pickActiveSegment(segments, 30_000, { skippedIds: new Set() }), segments[1], "pick: intro at start");
  eq(pickActiveSegment(segments, 90_000, { skippedIds: new Set() }), null, "pick: past intro end hides");
  eq(
    pickActiveSegment(segments, 20_000, { skippedIds: new Set(["recap:0-30000"]) }),
    null,
    "pick: skipped segment never returns",
  );
  eq(
    pickActiveSegment(segments, 50_000, { skippedIds: new Set(), dismissedKinds: new Set(["intro"]) }),
    null,
    "pick: dismissed kind never returns",
  );
  eq(
    pickActiveSegment(segments, 34_000, { skippedIds: new Set(), windowMs: 10_000 })?.kind,
    "intro",
    "pick: windowMs shows card shortly before start",
  );
  const skipped = initialSkippedIds(segments, 600_000);
  eq([...skipped], ["recap:0-30000", "intro:30000-90000"], "resume past intro marks it skipped");
  eq(initialSkippedIds(segments, 0).size, 0, "resume at start marks nothing");
}

// ----- auto skip / labels / seek targets -----------------------------------
{
  const intro = seg("intro", 30_000, 90_000);
  const recap = seg("recap", 0, 30_000);
  const credits = seg("credits", 1_300_000, 1_400_000);
  const settings = { autoSkipIntro: true, autoSkipRecap: false, autoSkipCredits: true };
  eq(shouldAutoSkip(intro, settings), true, "auto: intro on");
  eq(shouldAutoSkip(recap, settings), false, "auto: recap off");
  eq(shouldAutoSkip(credits, settings), true, "auto: credits on");
  eq([skipLabel("intro"), skipLabel("recap"), skipLabel("credits")], ["Skip Intro", "Skip Recap", "Skip Credits"], "labels");
  eq(
    [skipDoneMessage("intro"), skipDoneMessage("recap"), skipDoneMessage("credits")],
    ["Intro skipped", "Recap skipped", "Credits skipped"],
    "done OSD messages",
  );
  eq(skipSeekTargetMs(intro, 1_400_000), 90_000, "seek: intro jumps to segment end");
  eq(skipSeekTargetMs(credits, 1_400_000), 1_399_000, "seek: credits lands 1s before EOF");
  eq(skipSeekTargetMs(credits, 0), 1_400_000, "seek: credits without duration uses end");
}

console.log(`skip segments: ${passed} checks passed`);
