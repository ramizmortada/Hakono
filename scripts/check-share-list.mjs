import {
  getListGridDimensions,
  groupListByTier,
  paginateListItems,
  paginateTierGroups,
  shareListFromDetail,
} from "../src/lib/shareImage.ts";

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

const makeItems = (n, tiers = []) =>
  Array.from({ length: n }, (_, i) => ({
    mediaItemId: i + 1,
    title: `Movie ${i + 1}`,
    year: 2020 + (i % 5),
    mediaType: "movie",
    tier: tiers[i] ?? null,
    posterLocalPath: null,
    rank: i + 1,
  }));

// Grid dimensions
eq(getListGridDimensions("square", "large"), { cols: 3, rows: 3, perSlide: 9 }, "square large");
eq(getListGridDimensions("portrait", "balanced"), { cols: 4, rows: 4, perSlide: 16 }, "portrait balanced");
eq(getListGridDimensions("story", "compact"), { cols: 5, rows: 5, perSlide: 25 }, "story compact");

// Pagination (multi-page vs single-page overflow)
const items20 = makeItems(20);
const multi = paginateListItems(items20, 16, false);
eq(multi.pages.length, 2, "20 items @ 16/slide = 2 pages");
eq(multi.pages[0].length, 16, "page 1 has 16");
eq(multi.pages[1].length, 4, "page 2 has 4");
eq(multi.overflowCount, 0, "multi-page has 0 overflow");

const single = paginateListItems(items20, 16, true);
eq(single.pages.length, 1, "single-page caps at 1 slide");
eq(single.pages[0].length, 15, "single-page keeps 15 items");
eq(single.overflowCount, 5, "single-page overflowCount is 5");

// Tier grouping
const tiered = makeItems(5, ["liked", "favorite", null, "favorite", "disliked"]);
const withoutUnrated = groupListByTier(tiered, false);
eq(
  withoutUnrated.map((g) => [g.tier, g.items.map((i) => i.mediaItemId)]),
  [
    ["favorite", [2, 4]],
    ["liked", [1]],
    ["disliked", [5]],
  ],
  "groupListByTier excludes unrated by default",
);

const withUnrated = groupListByTier(tiered, true);
eq(
  withUnrated.map((g) => [g.tier, g.items.map((i) => i.mediaItemId)]),
  [
    ["favorite", [2, 4]],
    ["liked", [1]],
    ["disliked", [5]],
    [null, [3]],
  ],
  "groupListByTier includes unrated when enabled",
);

// Tier pagination
const bigGroups = [
  { tier: "favorite", label: "Favorite", items: makeItems(12) },
  { tier: "loved", label: "Loved", items: makeItems(6) },
];
const tierSlides = paginateTierGroups(bigGroups, 5, 3);
eq(tierSlides.length, 2, "tier pagination splits large tier across 2 slides");
eq(tierSlides[0][0].items.length, 12, "slide 1 fits 3 rows (12 items)");

// shareListFromDetail
const listData = shareListFromDetail({
  list: {
    id: 42,
    name: "Best of 2026",
    description: "Top picks",
    list_mode: "ranked",
    item_kind: "media",
    tags: [],
    created_at: "",
    updated_at: "",
  },
  items: [
    {
      list_item_id: 1,
      position: 0,
      added_at: "",
      media: {
        id: 101,
        title: "First",
        year: 2026,
        media_type: "movie",
        tier: "favorite",
        poster_local_path: "/p.jpg",
      },
    },
  ],
});
eq(listData.kind, "list", "shareListFromDetail sets kind=list");
eq(listData.items[0].rank, 1, "shareListFromDetail sets 1-based rank");

console.log(`check-share-list - ${passed} assertions passed`);
