// Stream quality exclusion classifier/filter check (no test runner needed). Usage: npm run check:stream-filters
import {
  DEFAULT_STREAM_EXCLUSIONS,
  classifyStream,
  filterStreamOptions,
  hasActiveStreamExclusions,
  matchedExclusions,
  normalizeStreamExclusions,
} from "../src/lib/streamFilters.ts";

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

// ----- CAM / TS -----
for (const title of [
  "Movie 2024 HDCAM x264",
  "Movie.2024.CAMRip",
  "Movie 2024 TS",
  "Movie 2024 HDTS 1080p",
  "Movie.2024.TELESYNC",
  "Movie 2024 HQCAM",
]) {
  eq(classifyStream({ title }).cam_ts, true, `cam_ts detects: ${title}`);
}
for (const title of [
  "Movie 2024 1080p WEB-DL DTS 5.1",
  "Movie.2024.2160p.BluRay.TrueHD",
  "Movie 2024 H.264 AAC",
  "Camera Obscura 2024 1080p",
  "Movie 2024 DDP5.1",
]) {
  eq(classifyStream({ title }).cam_ts, false, `cam_ts ignores: ${title}`);
}
eq(classifyStream({ title: "Movie", quality: "CAM" }).cam_ts, true, "cam_ts reads quality");

// ----- 3D -----
for (const title of ["Movie 2024 3D HSBS", "Movie.3D.1080p", "Movie 2024 HOU", "Movie H-SBS"]) {
  eq(classifyStream({ title }).three_d, true, `three_d detects: ${title}`);
}
eq(classifyStream({ title: "Movie 2024 1080p WEB-DL" }).three_d, false, "three_d ignores normal");

// ----- Dolby Vision -----
for (const title of ["Movie 2024 2160p Dolby Vision", "Movie.2024.DoVi.2160p", "Movie 2024 DV HDR10"]) {
  eq(classifyStream({ title }).dolby_vision, true, `dv detects: ${title}`);
}
for (const title of ["Movie 2024 DVDRip x264", "Movie 2024 DVDR", "Movie 2024 1080p"]) {
  eq(classifyStream({ title }).dolby_vision, false, `dv ignores: ${title}`);
}

// ----- normalization -----
eq(normalizeStreamExclusions(undefined), DEFAULT_STREAM_EXCLUSIONS, "normalize undefined = defaults");
eq(
  normalizeStreamExclusions({ cam_ts: true }),
  { cam_ts: true, three_d: false, dolby_vision: false },
  "normalize partial",
);
eq(hasActiveStreamExclusions(DEFAULT_STREAM_EXCLUSIONS), false, "defaults inactive");
eq(hasActiveStreamExclusions({ ...DEFAULT_STREAM_EXCLUSIONS, three_d: true }), true, "one active");

// ----- filtering -----
const streams = [
  { title: "Movie 2024 1080p WEB-DL", quality: "1080p" },
  { title: "Movie 2024 HDCAM", quality: "1080p" },
  { title: "Movie 2024 3D HSBS 1080p", quality: "1080p" },
  { title: "Movie 2024 2160p Dolby Vision", quality: "2160p" },
  { title: "Movie 2024 2160p BluRay", quality: "2160p" },
];

eq(filterStreamOptions(streams, DEFAULT_STREAM_EXCLUSIONS).visible.length, 5, "no exclusions keeps all");
eq(filterStreamOptions(streams, DEFAULT_STREAM_EXCLUSIONS).hiddenCount, 0, "no exclusions hides none");

const camOnly = filterStreamOptions(streams, { ...DEFAULT_STREAM_EXCLUSIONS, cam_ts: true });
eq(camOnly.visible.map((s) => s.title), [
  "Movie 2024 1080p WEB-DL",
  "Movie 2024 3D HSBS 1080p",
  "Movie 2024 2160p Dolby Vision",
  "Movie 2024 2160p BluRay",
], "cam filter removes only the CAM stream");
eq(camOnly.hiddenCount, 1, "cam filter hidden count");
eq(camOnly.hiddenReasons, ["CAM/TS"], "cam filter reasons");

const all = filterStreamOptions(streams, { cam_ts: true, three_d: true, dolby_vision: true });
eq(all.visible.map((s) => s.title), [
  "Movie 2024 1080p WEB-DL",
  "Movie 2024 2160p BluRay",
], "all exclusions");
eq(all.hiddenCount, 3, "all exclusions hidden count");
eq(all.hiddenReasons, ["CAM/TS", "3D", "Dolby Vision"], "all exclusion reasons in order");

const shown = filterStreamOptions(streams, { cam_ts: true, three_d: true, dolby_vision: true }, true);
eq(shown.visible.length, 5, "showAll reveals every stream");
eq(shown.hiddenCount, 3, "showAll still reports hidden count");

eq(
  matchedExclusions({ title: "Movie HDCAM 3D DV" }, { cam_ts: true, three_d: false, dolby_vision: true }),
  ["cam_ts", "dolby_vision"],
  "matchedExclusions respects enabled keys",
);

console.log(`stream filters: ${passed} checks passed`);
