import { computeListDetailedStats } from "../src/lib/listStats.ts";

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

// Empty list
const empty = computeListDetailedStats([]);
eq(empty.completion.total, 0, "empty total");
eq(empty.avgRating, null, "empty avgRating");
eq(empty.totalMinutes, 0, "empty totalMinutes");

// Mixed list
const sample = [
  {
    media_type: "movie",
    year: 1999,
    director: "Lana Wachowski, Lilly Wachowski",
    genres: ["Action", "Sci-Fi"],
    cast_members: ["Keanu Reeves", "Carrie-Anne Moss"],
    rating: 8.2,
    runtime: 136,
    track_status: "completed",
    tier: "favorite",
    file_count: 1,
  },
  {
    media_type: "movie",
    year: 2024,
    director: "Denis Villeneuve",
    genres: ["Sci-Fi", "Adventure"],
    cast_members: ["Timothée Chalamet", "Keanu Reeves"],
    rating: 8.4,
    runtime: 166,
    track_status: "planned",
    tier: null,
    file_count: 0,
  },
  {
    media_type: "tv",
    year: 2022,
    director: null,
    genres: ["Sci-Fi", "Drama"],
    cast_members: ["Adam Scott"],
    rating: 8.7,
    runtime: 50,
    track_status: "completed",
    tier: "loved",
    file_count: 2,
  },
];

const stats = computeListDetailedStats(sample);
eq(stats.completion.total, 3, "total=3");
eq(stats.completion.completed, 2, "completed=2");
eq(stats.completion.planned, 1, "planned=1");
eq(stats.completion.percent, 67, "percent=67");
eq(stats.totalMinutes, 352, "totalMinutes=352");
eq(stats.remainingMinutes, 166, "remainingMinutes=166");
eq(stats.moviesCount, 2, "moviesCount=2");
eq(stats.showsCount, 1, "showsCount=1");
eq(stats.onDiskCount, 2, "onDiskCount=2");
eq(stats.avgRating, 8.4, "avgRating=8.4");
eq(stats.tierCounts, { favorite: 1, loved: 1, liked: 0, mixed: 0, disliked: 0, unrated: 1 }, "tierCounts");
eq(stats.ratedTierPercent, 67, "ratedTierPercent=67");
eq(stats.topGenres[0].name, "Sci-Fi", "top genre is Sci-Fi");
eq(stats.topGenres[0].count, 3, "top genre count=3");
eq(stats.topGenres[0].percent, 100, "top genre percent=100");
eq(stats.earliestYear, 1999, "earliestYear");
eq(stats.latestYear, 2024, "latestYear");
eq(stats.decades.map((d) => [d.decade, d.count]), [["2020s", 2], ["1990s", 1]], "decades");
eq(stats.topCast[0].name, "Keanu Reeves", "top cast name");
eq(stats.topCast[0].count, 2, "top cast count=2");

console.log(`check-list-stats - ${passed} assertions passed`);
