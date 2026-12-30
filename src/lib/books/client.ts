import type {
  BookAuthor,
  BookDetails,
  BookEditionItem,
  BookItem,
  OpenLibraryDoc,
  OpenLibraryWorkDetails,
} from "./types";
import { getAllowedBookLanguages } from "./preferences";

export type { BookAuthor, BookDetails, BookEditionItem, BookItem };

const OPEN_LIBRARY_BASE = "https://openlibrary.org";
const COVERS_BASE = "https://covers.openlibrary.org/b/id";
const AUTHORS_PHOTO_BASE = "https://covers.openlibrary.org/a/id";

export function getBookCoverUrl(
  coverId?: number | null,
  size: "S" | "M" | "L" = "L",
): string | null {
  if (!coverId || coverId <= 0) return null;
  return `${COVERS_BASE}/${coverId}-${size}.jpg`;
}

export function getAuthorPhotoUrl(
  photoId?: number | null,
  size: "S" | "M" | "L" = "M",
): string | null {
  if (!photoId || photoId <= 0) return null;
  return `${AUTHORS_PHOTO_BASE}/${photoId}-${size}.jpg`;
}

export function cleanWorkId(rawId: string): string {
  return rawId.replace(/^\/?works\//, "").trim();
}

export function cleanEditionId(rawId: string): string {
  return rawId.replace(/^\/?books\//, "").trim();
}

export function cleanAuthorId(rawId: string): string {
  return rawId.replace(/^\/?authors\//, "").trim();
}

export function partitionSubjects(subjects: string[] = []): {
  genres: string[];
  themes: string[];
} {
  const genres: string[] = [];
  const themes: string[] = [];
  const ignoredPhrases = [
    "accessible book",
    "protected daisy",
    "in library",
    "lending library",
    "overdrive",
    "large type books",
    "open_library_work",
    "internet archive",
    "translations into",
    "reading level",
    "fast (facet",
    "facets",
  ];

  const canonicalGenreRules: Array<{ genre: string; patterns: string[] }> = [
    { genre: "Art", patterns: ["art", "painting", "sculpture", "architecture", "photography"] },
    { genre: "Biography", patterns: ["biography", "autobiography"] },
    { genre: "Business", patterns: ["business", "economics", "finance", "entrepreneurship", "management"] },
    { genre: "Chick Lit", patterns: ["chick lit"] },
    { genre: "Children's", patterns: ["children's", "juvenile", "picture books"] },
    { genre: "Christian", patterns: ["christian", "christianity"] },
    { genre: "Classics", patterns: ["classics", "classic literature", "mythology"] },
    { genre: "Comics", patterns: ["comic", "comics"] },
    { genre: "Contemporary", patterns: ["contemporary"] },
    { genre: "Cookbooks", patterns: ["cookbook", "cooking", "recipes"] },
    { genre: "Crime", patterns: ["crime", "true crime"] },
    { genre: "Fantasy", patterns: ["fantasy", "magic", "sword and sorcery"] },
    { genre: "Gay and Lesbian", patterns: ["lgbt", "gay", "lesbian", "queer"] },
    { genre: "Graphic Novels", patterns: ["graphic novel"] },
    { genre: "Historical Fiction", patterns: ["historical fiction", "historical novel"] },
    { genre: "History", patterns: ["history", "civilization", "world war", "ancient", "medieval"] },
    { genre: "Horror", patterns: ["horror", "ghost stories", "haunted", "occult"] },
    { genre: "Humor and Comedy", patterns: ["humor", "comedy", "satire"] },
    { genre: "Manga", patterns: ["manga"] },
    { genre: "Memoir", patterns: ["memoir", "diaries", "letters"] },
    { genre: "Music", patterns: ["music", "musicians"] },
    { genre: "Mystery", patterns: ["mystery", "detective", "whodunit"] },
    { genre: "Nonfiction", patterns: ["non-fiction", "nonfiction", "non fiction", "essays"] },
    { genre: "Paranormal", patterns: ["paranormal", "vampires", "supernatural"] },
    { genre: "Philosophy", patterns: ["philosophy", "ethics", "existentialism", "metaphysics"] },
    { genre: "Poetry", patterns: ["poetry", "poems"] },
    { genre: "Psychology", patterns: ["psychology", "mindfulness", "mental health", "behavioral"] },
    { genre: "Religion", patterns: ["religion", "theology", "islam", "buddhism", "judaism"] },
    { genre: "Romance", patterns: ["romance", "love stories", "romantic"] },
    { genre: "Science", patterns: ["science", "physics", "biology", "astronomy", "mathematics"] },
    {
      genre: "Science Fiction",
      patterns: ["science fiction", "sci-fi", "space opera", "cyberpunk", "dystopian", "time travel"],
    },
    { genre: "Self Help", patterns: ["self-help", "self help", "personal growth", "personal development", "productivity"] },
    { genre: "Spirituality", patterns: ["spirituality", "spiritual"] },
    { genre: "Sports", patterns: ["sports", "athletics"] },
    { genre: "Suspense", patterns: ["suspense"] },
    { genre: "Thriller", patterns: ["thriller", "espionage"] },
    { genre: "Travel", patterns: ["travel", "voyages"] },
    { genre: "Young Adult", patterns: ["young adult", "teen"] },
    { genre: "Fiction", patterns: ["literature", "novels", "short stories"] },
  ];

  for (const s of subjects) {
    if (!s || s.length < 2 || s.length > 40) continue;
    const lower = s.toLowerCase();
    if (ignoredPhrases.some((noise) => lower.includes(noise))) continue;

    let matchedCanonical = false;
    for (const rule of canonicalGenreRules) {
      const matched =
        rule.patterns.some((p) => lower.includes(p)) ||
        (rule.genre === "Fiction" &&
          /\bfiction\b/.test(lower) &&
          !/non[-\s]?fiction/.test(lower));
      if (matched) {
        if (!genres.includes(rule.genre)) genres.push(rule.genre);
        matchedCanonical = true;
        break;
      }
    }

    if (!matchedCanonical) {
      const cleanTheme = s
        .replace(/^[,\s-]+|[,\s-]+$/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (
        cleanTheme.length >= 3 &&
        cleanTheme.length <= 32 &&
        !themes.some((t) => t.toLowerCase() === cleanTheme.toLowerCase())
      ) {
        themes.push(cleanTheme.charAt(0).toUpperCase() + cleanTheme.slice(1));
      }
    }
  }

  const finalGenres = genres.slice(0, 3);
  if (finalGenres.length === 0) finalGenres.push("Fiction");
  return { genres: finalGenres, themes: themes.slice(0, 10) };
}

function normalizeDoc(doc: OpenLibraryDoc): BookItem {
  const id = cleanWorkId(doc.key);
  const title = doc.title || "Untitled";
  const authors = doc.author_name || [];
  const authorIds = (doc.author_key || []).map(cleanAuthorId).filter(Boolean);
  const coverUrl = getBookCoverUrl(doc.cover_i, "L");
  const firstPublishYear = doc.first_publish_year || null;
  const rawAvg = doc.ratings_average || 0;
  const rating = rawAvg > 0 ? Math.round(rawAvg * 2 * 10) / 10 : 0;
  const { genres, themes } = partitionSubjects(doc.subject || []);

  let overview = "";
  if (doc.first_sentence) {
    overview =
      typeof doc.first_sentence === "string"
        ? doc.first_sentence
        : Array.isArray(doc.first_sentence)
          ? doc.first_sentence[0] || ""
          : doc.first_sentence?.value || "";
  }

  return {
    id,
    title,
    authors,
    authorIds,
    author: authors[0],
    firstPublishYear,
    releaseDate: firstPublishYear ? `${firstPublishYear}-01-01` : null,
    coverImage: coverUrl,
    rating,
    ratingsCount: doc.ratings_count || 0,
    editionCount: doc.edition_count || 0,
    pageCount: doc.number_of_pages_median || null,
    genres,
    themes,
    overview,
    mediaType: "book",
  };
}

/** Convert a raw Open Library search doc into the app's BookItem shape. */
export function openLibraryDocToBook(doc: OpenLibraryDoc): BookItem {
  return normalizeDoc(doc);
}

export function normalizeBookFormat(raw?: string | null): string | null {
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower.includes("audio")) return "Audiobook";
  if (
    lower.includes("ebook") ||
    lower.includes("e-book") ||
    lower.includes("kindle") ||
    lower.includes("epub") ||
    lower.includes("pdf") ||
    lower.includes("electronic")
  ) {
    return "E-Book";
  }
  if (lower.includes("hardcover") || lower.includes("hardback")) return "Hardcover";
  if (lower.includes("paperback") || lower.includes("softcover") || lower.includes("mass market")) {
    return "Paperback";
  }
  return raw.trim() || null;
}

function mapLanguageCode(raw?: string | null): string | null {
  if (!raw) return null;
  const code = raw.replace(/^\/languages\//, "").toLowerCase().trim();
  const map: Record<string, string> = {
    eng: "English",
    en: "English",
    ara: "Arabic",
    ar: "Arabic",
    fre: "French",
    fra: "French",
    fr: "French",
    spa: "Spanish",
    es: "Spanish",
    ger: "German",
    deu: "German",
    de: "German",
    ita: "Italian",
    it: "Italian",
    jpn: "Japanese",
    ja: "Japanese",
    rus: "Russian",
    ru: "Russian",
    por: "Portuguese",
    pt: "Portuguese",
    chi: "Chinese",
    zho: "Chinese",
    zh: "Chinese",
  };
  return map[code] || code.toUpperCase();
}

export function getOpenLibraryGenreQuery(genre: string): string {
  const map: Record<string, string> = {
    Art: "subject:art",
    Biography: "subject:biography",
    Business: "subject:business",
    "Chick Lit": "subject:chick_lit",
    "Children's": "subject:children",
    Christian: "subject:christian_fiction",
    Classics: "subject:classics",
    Comics: "subject:comics",
    Contemporary: "subject:contemporary",
    Cookbooks: "subject:cookbooks",
    Crime: "subject:crime",
    Ebooks: "has_fulltext:true",
    Fantasy: "subject:fantasy",
    Fiction: "subject:fiction",
    "Gay and Lesbian": "subject:lgbt",
    "Graphic Novels": "subject:graphic_novels",
    "Historical Fiction": "subject:historical_fiction",
    History: "subject:history",
    Horror: "subject:horror",
    "Humor and Comedy": "subject:humor",
    Manga: "subject:manga",
    Memoir: "subject:memoir",
    Music: "subject:music",
    Mystery: "subject:mystery",
    Nonfiction: "subject:nonfiction",
    Paranormal: "subject:paranormal",
    Philosophy: "subject:philosophy",
    Poetry: "subject:poetry",
    Psychology: "subject:psychology",
    Religion: "subject:religion",
    Romance: "subject:romance",
    Science: "subject:science",
    "Science Fiction": "subject:science_fiction",
    "Self Help": "subject:self-help",
    Spirituality: "subject:spirituality",
    Sports: "subject:sports",
    Suspense: "subject:suspense",
    Thriller: "subject:thriller",
    Travel: "subject:travel",
    "Young Adult": "subject:young_adult",
  };
  return (
    map[genre] ??
    `subject:${genre.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`
  );
}

const ISO1_TO_OL_LANG: Record<string, string> = {
  en: "eng",
  ar: "ara",
  fr: "fre",
  es: "spa",
  de: "ger",
  it: "ita",
  ja: "jpn",
  ru: "rus",
  pt: "por",
  zh: "chi",
  ko: "kor",
  nl: "dut",
  pl: "pol",
  tr: "tur",
  sv: "swe",
};

export async function getTrendingBooks(
  page = 1,
  limit = 24,
): Promise<{ items: BookItem[]; totalResults: number }> {
  const res = await fetch(`${OPEN_LIBRARY_BASE}/trending/weekly.json?limit=60`);
  if (!res.ok) throw new Error(`Open Library trending failed (${res.status})`);
  const data = await res.json();
  const rawWorks = ((data.works || []) as OpenLibraryDoc[]).filter(
    (w) => w.key && w.title && w.cover_i,
  );
  const offset = (page - 1) * limit;
  const pageDocs = rawWorks.slice(offset, offset + limit);

  // Enrich subjects in a single batch query so trending books show real Goodreads genres
  const keys = pageDocs.map((d) => d.key).filter(Boolean);
  if (keys.length > 0) {
    try {
      const batchQ = keys.map((k) => `key:${k}`).join(" OR ");
      const subRes = await fetch(
        `${OPEN_LIBRARY_BASE}/search.json?q=${encodeURIComponent(batchQ)}&limit=${keys.length}&fields=key,subject,ratings_average,ratings_count,number_of_pages_median`,
      );
      if (subRes.ok) {
        const subJson = await subRes.json();
        const byKey = new Map<string, OpenLibraryDoc>();
        for (const doc of (subJson.docs || []) as OpenLibraryDoc[]) {
          if (doc.key) byKey.set(doc.key, doc);
        }
        for (const doc of pageDocs) {
          const enriched = byKey.get(doc.key);
          if (enriched) {
            if (!doc.subject?.length && enriched.subject?.length) doc.subject = enriched.subject;
            if (!doc.ratings_average && enriched.ratings_average) doc.ratings_average = enriched.ratings_average;
            if (!doc.ratings_count && enriched.ratings_count) doc.ratings_count = enriched.ratings_count;
            if (!doc.number_of_pages_median && enriched.number_of_pages_median) {
              doc.number_of_pages_median = enriched.number_of_pages_median;
            }
          }
        }
      }
    } catch {
      // keep trending items even if subject batch enrichment fails
    }
  }

  return {
    items: pageDocs.map(normalizeDoc),
    totalResults: rawWorks.length,
  };
}

export async function searchBooks(
  query: string,
  page = 1,
  limit = 20,
  options?: {
    genres?: string[];
    year?: string;
    sortBy?: string;
    language?: string;
  },
): Promise<{ items: BookItem[]; totalResults: number }> {
  const parts: string[] = [];
  const q = query.trim();
  if (q) parts.push(q);

  if (options?.genres && options.genres.length > 0) {
    for (const g of options.genres) {
      parts.push(getOpenLibraryGenreQuery(g));
    }
  }

  if (options?.year && options.year !== "all") {
    if (/^\d{4}s$/.test(options.year)) {
      const start = Number(options.year.slice(0, 4));
      parts.push(`first_publish_year:[${start} TO ${start + 9}]`);
    } else if (/^\d{4}$/.test(options.year)) {
      parts.push(`first_publish_year:${options.year}`);
    }
  }

  const offset = (page - 1) * limit;
  const isArabicQuery = /[\u0600-\u06FF]/.test(q);
  const effectiveLang =
    options?.language === "all"
      ? isArabicQuery
        ? "ara"
        : "eng"
      : options?.language === "any"
        ? undefined
        : options?.language
          ? (ISO1_TO_OL_LANG[options.language.toLowerCase()] ?? options.language.toLowerCase())
          : isArabicQuery
            ? "ara"
            : "eng";

  if (effectiveLang) {
    parts.push(`language:${effectiveLang}`);
  }

  const finalQ = parts.length > 0 ? parts.join(" ") : "has_fulltext:true";
  const fetchLimit = Math.min(limit * 2, 60);

  let olSort = "";
  if (!q) {
    if (options?.sortBy === "vote_average.desc") olSort = "&sort=rating";
    else if (options?.sortBy === "primary_release_date.desc") olSort = "&sort=new";
    else if (options?.sortBy === "vote_count.desc") olSort = "&sort=editions";
    else olSort = "&sort=readinglog";
  }

  const url = `${OPEN_LIBRARY_BASE}/search.json?q=${encodeURIComponent(finalQ)}&limit=${fetchLimit}&offset=${offset}${olSort}&fields=key,title,author_name,author_key,first_publish_year,cover_i,isbn,subject,number_of_pages_median,ratings_average,ratings_count,edition_count,language,first_sentence`;

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Open Library search failed (${res.status})`);
  const data = await res.json();

  const docs = (data.docs || []) as OpenLibraryDoc[];
  const items = deduplicateBookDocs(docs, {
    primaryLang: effectiveLang,
    limit,
  });
  return { items, totalResults: Number(data.numFound || items.length) };
}

/**
 * Search Open Library by title and author using the structured title/author
 * query fields. Used by the Goodreads importer to resolve canonical work IDs.
 */
export async function searchBooksByTitle(
  title: string,
  limit = 5,
): Promise<BookItem[]> {
  if (!title.trim()) return [];
  return searchOpenLibraryByFields({ title: title.trim() }, limit);
}

export async function searchBooksByTitleAuthor(
  title: string,
  author: string,
  limit = 3,
): Promise<BookItem[]> {
  const fields: Record<string, string> = {};
  if (title.trim()) fields.title = title.trim();
  if (author.trim()) fields.author = author.trim();
  if (Object.keys(fields).length === 0) return [];
  return searchOpenLibraryByFields(fields, limit);
}

async function searchOpenLibraryByFields(
  fields: Record<string, string>,
  limit: number,
): Promise<BookItem[]> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) {
    if (value.trim()) params.set(key, value.trim());
  }
  if ([...params.keys()].length === 0) return [];
  params.set("limit", String(limit));
  params.set("sort", "editions");
  params.set(
    "fields",
    "key,title,author_name,author_key,first_publish_year,cover_i,isbn,subject,number_of_pages_median,ratings_average,ratings_count,edition_count,first_sentence",
  );
  const url = `${OPEN_LIBRARY_BASE}/search.json?${params.toString()}`;
  try {
    const res = await fetch(url);
    if (!res.ok) return [];
    const data = await res.json();
    const docs = (data.docs || []) as OpenLibraryDoc[];
    return docs.filter((d) => d.key && d.title).map(normalizeDoc);
  } catch {
    return [];
  }
}

export async function searchBooksByAuthorAndYear(
  author: string,
  year: number,
  limit = 8,
): Promise<BookItem[]> {
  if (!author.trim() || !Number.isFinite(year)) return [];
  const params = new URLSearchParams({
    author: author.trim(),
    first_publish_year: String(year),
    sort: "editions",
    limit: String(limit),
    fields:
      "key,title,author_name,author_key,first_publish_year,cover_i,isbn,subject,number_of_pages_median,ratings_average,ratings_count,edition_count,first_sentence",
  });
  try {
    const res = await fetch(`${OPEN_LIBRARY_BASE}/search.json?${params.toString()}`);
    if (!res.ok) return [];
    const data = await res.json();
    const docs = (data.docs || []) as OpenLibraryDoc[];
    return docs.filter((d) => d.key && d.title).map(normalizeDoc);
  } catch {
    return [];
  }
}

export async function getBookDetails(rawWorkId: string): Promise<BookDetails | null> {
  const workId = cleanWorkId(rawWorkId);
  if (!workId) return null;

  const [workRes, ratingsRes, editionsRes] = await Promise.all([
    fetch(`${OPEN_LIBRARY_BASE}/works/${workId}.json`),
    fetch(`${OPEN_LIBRARY_BASE}/works/${workId}/ratings.json`).catch(() => null),
    fetch(`${OPEN_LIBRARY_BASE}/works/${workId}/editions.json?limit=12`).catch(() => null),
  ]);

  if (!workRes.ok) return null;
  const work: OpenLibraryWorkDetails = await workRes.json();

  let rating = 0;
  let ratingsCount = 0;
  if (ratingsRes && ratingsRes.ok) {
    const rJson = await ratingsRes.json();
    const avg = Number(rJson?.summary?.average || 0);
    if (avg > 0) rating = Math.round(avg * 2 * 10) / 10;
    ratingsCount = Number(rJson?.summary?.count || 0);
  }

  const authorKeys = (work.authors || [])
    .map((a) => cleanAuthorId(a.author?.key || ""))
    .filter(Boolean)
    .slice(0, 4);

  const authorDetails = (
    await Promise.all(authorKeys.map((aid) => getAuthorDetails(aid)))
  ).filter((a): a is BookAuthor => a !== null);

  let pageCount: number | null = null;
  let isbn: string | null = null;
  let publishers: string[] = [];
  let publishDate: string | null = work.first_publish_date || null;

  if (editionsRes && editionsRes.ok) {
    const edJson = await editionsRes.json();
    const entries = (edJson.entries || []) as Array<Record<string, unknown>>;
    for (const ed of entries) {
      if (!pageCount && typeof ed.number_of_pages === "number" && ed.number_of_pages > 0) {
        pageCount = ed.number_of_pages;
      }
      if (!isbn) {
        const i13 = Array.isArray(ed.isbn_13) ? ed.isbn_13[0] : null;
        const i10 = Array.isArray(ed.isbn_10) ? ed.isbn_10[0] : null;
        if (typeof i13 === "string") isbn = i13;
        else if (typeof i10 === "string") isbn = i10;
      }
      if (publishers.length === 0 && Array.isArray(ed.publishers)) {
        publishers = ed.publishers.filter((p): p is string => typeof p === "string").slice(0, 3);
      }
      if (!publishDate && typeof ed.publish_date === "string") {
        publishDate = ed.publish_date;
      }
    }
  }

  const descRaw =
    typeof work.description === "string"
      ? work.description
      : work.description?.value || "";
  const description = descRaw.replace(/\s*\(\[source\]\[.*?\]\)/gi, "").trim();

  const covers = (work.covers || [])
    .filter((id) => id > 0)
    .map((id) => getBookCoverUrl(id, "L"))
    .filter((u): u is string => u !== null);

  const { genres, themes } = partitionSubjects(work.subjects || []);
  const yearMatch = publishDate?.match(/\b(1\d{3}|20\d{2})\b/);
  const firstPublishYear = yearMatch ? Number(yearMatch[1]) : null;

  return {
    id: workId,
    title: work.title || "Untitled",
    authors: authorDetails.map((a) => a.name),
    authorDetails,
    author: authorDetails[0]?.name,
    firstPublishYear,
    releaseDate: firstPublishYear ? `${firstPublishYear}-01-01` : null,
    coverImage: covers[0] || null,
    rating,
    ratingsCount,
    pageCount,
    genres,
    themes,
    overview: description,
    description,
    descriptionRaw: descRaw,
    publishers,
    publishDate,
    isbn,
    subjects: work.subjects || [],
    covers,
    mediaType: "book",
  };
}

export async function getBookEditions(
  rawWorkId: string,
  limit = 100,
): Promise<BookEditionItem[]> {
  const workId = cleanWorkId(rawWorkId);
  if (!workId) return [];

  const res = await fetch(
    `${OPEN_LIBRARY_BASE}/works/${workId}/editions.json?limit=${Math.min(limit, 200)}`,
  );
  if (!res.ok) return [];
  const data = await res.json();
  const entries = (data.entries || []) as Array<Record<string, unknown>>;

  const validPages = entries
    .map((e) => (typeof e.number_of_pages === "number" ? e.number_of_pages : 0))
    .filter((p) => p >= 20 && p <= 4000)
    .sort((a, b) => a - b);
  const medianPages =
    validPages.length > 0 ? validPages[Math.floor(validPages.length / 2)] : null;

  const editions: BookEditionItem[] = [];
  for (const ed of entries) {
    const key = typeof ed.key === "string" ? cleanEditionId(ed.key) : "";
    const title = typeof ed.title === "string" ? ed.title.trim() : "";
    if (!key || !title) continue;

    const lower = title.toLowerCase();
    if (lower.includes("study guide") || lower.includes("summary of")) continue;

    const coverIds = Array.isArray(ed.covers)
      ? ed.covers.filter((c): c is number => typeof c === "number" && c > 0)
      : [];
    const coverImage = coverIds.length > 0 ? getBookCoverUrl(coverIds[0], "L") : null;
    const rawPages = typeof ed.number_of_pages === "number" && ed.number_of_pages > 0
      ? ed.number_of_pages
      : null;
    const format = normalizeBookFormat(
      typeof ed.physical_format === "string" ? ed.physical_format : null,
    );
    const isAudio = format === "Audiobook";
    const pageCount = rawPages ?? (!isAudio ? medianPages : null);
    const isPageCountEstimated = rawPages === null && pageCount !== null;

    const langs = Array.isArray(ed.languages)
      ? (ed.languages as Array<{ key?: string }>)
          .map((l) => mapLanguageCode(l.key))
          .filter((l): l is string => Boolean(l))
      : [];

    editions.push({
      editionId: key,
      workId,
      title,
      isbn10: Array.isArray(ed.isbn_10) && typeof ed.isbn_10[0] === "string" ? ed.isbn_10[0] : null,
      isbn13: Array.isArray(ed.isbn_13) && typeof ed.isbn_13[0] === "string" ? ed.isbn_13[0] : null,
      publishers: Array.isArray(ed.publishers)
        ? ed.publishers.filter((p): p is string => typeof p === "string")
        : [],
      publishDate: typeof ed.publish_date === "string" ? ed.publish_date : null,
      pageCount,
      isPageCountEstimated,
      coverImage,
      format,
      language: langs[0] || null,
    });
  }

  return editions.sort((a, b) => {
    const score = (e: BookEditionItem) =>
      (e.coverImage ? 140 : 0) +
      (e.pageCount && !e.isPageCountEstimated ? 80 : 0) +
      (e.isbn13 || e.isbn10 ? 40 : 0) +
      (e.format && e.format !== "Audiobook" ? 20 : 0);
    return score(b) - score(a);
  });
}

export async function getAuthorDetails(rawAuthorId: string): Promise<BookAuthor | null> {
  const id = cleanAuthorId(rawAuthorId);
  if (!id) return null;
  const res = await fetch(`${OPEN_LIBRARY_BASE}/authors/${id}.json`);
  if (!res.ok) return null;
  const data = await res.json();
  const photos = Array.isArray(data.photos)
    ? data.photos.filter((p: unknown): p is number => typeof p === "number" && p > 0)
    : [];
  const rawBio =
    typeof data.bio === "string"
      ? data.bio
      : typeof data.bio?.value === "string"
        ? data.bio.value
        : undefined;
  const alternateNames = Array.isArray(data.alternate_names)
    ? data.alternate_names.filter((n: unknown): n is string => typeof n === "string" && n.trim().length > 0)
    : undefined;

  // When Open Library's bio is missing or only bare URLs (e.g. Osho /
  // Bhagwan Rajneesh's Wikipedia + VIAF links), fetch the Wikipedia summary
  // from a wiki URL in `bio`/`links`, or by author name as a fallback.
  let bio = rawBio?.trim();
  const bioIsOnlyUrls =
    Boolean(bio) &&
    bio!
      .split(/\s+/)
      .every((part: string) => /^https?:\/\//i.test(part));
  const bioIsShortStub = Boolean(bio) && bio!.length < 80;
  if (!bio || bioIsOnlyUrls || bioIsShortStub) {
    const linkUrls = Array.isArray(data.links)
      ? data.links
          .map((l: { url?: unknown }) => (typeof l?.url === "string" ? l.url : ""))
          .filter(Boolean)
      : [];
    const wikiSource =
      bio?.match(/https?:\/\/en\.wikipedia\.org\/wiki\/([^\s\)]+)/i)?.[1] ||
      linkUrls
        .map((u: string) => u.match(/https?:\/\/en\.wikipedia\.org\/wiki\/([^\s\)]+)/i)?.[1])
        .find(Boolean) ||
      null;
    const candidateSlugs = [
      wikiSource,
      data.name ? encodeURIComponent(String(data.name).trim().replace(/\s+/g, "_")) : null,
    ].filter((s): s is string => Boolean(s));

    for (const slug of candidateSlugs) {
      try {
        const wRes = await fetch(
          `https://en.wikipedia.org/api/rest_v1/page/summary/${slug}`,
        );
        if (!wRes.ok) continue;
        const wJson = (await wRes.json()) as { type?: string; extract?: string };
        if (
          wJson.type !== "disambiguation" &&
          typeof wJson.extract === "string" &&
          wJson.extract.trim().length > (bio?.length ?? 20)
        ) {
          bio = wJson.extract.trim();
          break;
        }
      } catch {
        // try next fallback
      }
    }
    if (bioIsOnlyUrls && bio === rawBio?.trim()) {
      bio = undefined;
    }
  }

  return {
    id,
    name: data.name || "Unknown Author",
    alternateNames,
    birthDate: data.birth_date || undefined,
    deathDate: data.death_date || undefined,
    bio,
    photoUrl: photos.length > 0 ? getAuthorPhotoUrl(photos[0], "M") : null,
  };
}

export async function searchAuthors(
  query: string,
  limit = 12,
): Promise<Array<{ id: string; name: string; topWork?: string; workCount?: number }>> {
  const q = query.trim();
  if (!q) return [];
  const res = await fetch(
    `${OPEN_LIBRARY_BASE}/search/authors.json?q=${encodeURIComponent(q)}&limit=${limit}`,
  );
  if (!res.ok) return [];
  const data = await res.json();
  const docs = (data.docs || []) as Array<Record<string, unknown>>;
  return docs
    .filter((d) => typeof d.key === "string" && typeof d.name === "string")
    .map((d) => ({
      id: cleanAuthorId(String(d.key)),
      name: String(d.name),
      topWork: typeof d.top_work === "string" ? d.top_work : undefined,
      workCount: typeof d.work_count === "number" ? d.work_count : undefined,
    }));
}

export async function findAuthorByName(name: string): Promise<BookAuthor | null> {
  const trimmed = name.trim();
  if (!trimmed) return null;
  const matches = await searchAuthors(trimmed, 50).catch(() => []);
  if (matches.length === 0) return null;
  const lower = trimmed.toLowerCase();
  // Open Library contains many sparse duplicate author records. Rank the
  // search results by catalog size (work count) so the canonical author page
  // wins over a one-work variant. Keep an exact-name record when it is a
  // substantial catalog (e.g. "Osho"), otherwise prefer the fuller record.
  const byWorks = [...matches].sort((a, b) => {
    const worksDiff = (b.workCount ?? 0) - (a.workCount ?? 0);
    if (worksDiff !== 0) return worksDiff;
    const aExact = a.name.toLowerCase() === lower ? 1 : 0;
    const bExact = b.name.toLowerCase() === lower ? 1 : 0;
    return bExact - aExact;
  });
  const maxWorks = byWorks[0]?.workCount ?? 0;
  const bestExact = byWorks.find((m) => m.name.toLowerCase() === lower);
  const keepExact =
    bestExact && (bestExact.workCount ?? 0) >= Math.max(1, maxWorks * 0.25);
  const best = keepExact ? bestExact : byWorks[0];
  return getAuthorDetails(best.id);
}

function authorNameTokens(name: string): string[] {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u02B0-\u02FF]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function authorTokenMatches(query: string, candidate: string): boolean {
  if (query === candidate) return true;
  if (query.length === 1) return candidate.startsWith(query);
  if (query.length >= 4 && candidate.length >= 4) {
    if (candidate.startsWith(query) || query.startsWith(candidate)) return true;
    const max = query.length >= 7 || candidate.length >= 7 ? 2 : 1;
    if (authorTokenDistance(query, candidate) <= max) return true;
  }
  return false;
}

function authorTokenDistance(a: string, b: string): number {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const curr = [i];
    for (let j = 1; j <= b.length; j++) {
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = curr;
  }
  return prev[b.length];
}

/** True when a catalog author name plausibly denotes the same person as the
 * queried display name (handles initials, middle names and transliteration
 * typos, but rejects partial matches like "Osho International Foundation"). */
function authorNamesPlausiblyMatch(queryName: string, candidateName: string): boolean {
  const qRaw = authorNameTokens(queryName);
  const c = authorNameTokens(candidateName);
  if (qRaw.length === 0 || c.length === 0) return false;
  if (qRaw.length === 1) return c.length === 1 && authorTokenMatches(qRaw[0], c[0]);
  // Drop single-letter middle initials when comparing full names
  // (e.g. "Emil M. Cioran" matches "Emil Cioran" and "Emil Michel Cioran").
  const q = qRaw.length >= 3 ? qRaw.filter((t, i) => !(i > 0 && i < qRaw.length - 1 && t.length === 1)) : qRaw;
  return q.every((token) => c.some((other) => authorTokenMatches(token, other)));
}

/** Lightweight lookup of the Open Library author ids credited on a work. */
export async function getWorkAuthorIds(rawWorkId: string): Promise<string[]> {
  const id = cleanWorkId(rawWorkId);
  if (!/^OL\d+W$/i.test(id)) return [];
  const res = await fetch(`${OPEN_LIBRARY_BASE}/works/${id}.json`);
  if (!res.ok) return [];
  const work = await res.json();
  return (work.authors || [])
    .map((a: { author?: { key?: string } }) => cleanAuthorId(a.author?.key || ""))
    .filter(Boolean);
}

/** Resolve the canonical Open Library author for a local author name using
 * the catalog author links of their library works. Returns null when the
 * works do not point at a plausibly matching author. */
export async function findAuthorFromWorks(
  rawWorkIds: string[],
  personName: string,
): Promise<BookAuthor | null> {
  const workIds = Array.from(
    new Set(rawWorkIds.map(cleanWorkId).filter((id) => /^OL\d+W$/i.test(id))),
  ).slice(0, 8);
  if (workIds.length === 0) return null;
  const workAuthors = await Promise.all(
    workIds.map((id) => getWorkAuthorIds(id).catch(() => [] as string[])),
  );
  const votes = new Map<string, number>();
  for (const ids of workAuthors) {
    for (const id of ids) {
      votes.set(id, (votes.get(id) ?? 0) + 1);
    }
  }
  const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const details = (
    await Promise.all(ranked.map(([id]) => getAuthorDetails(id).catch(() => null)))
  ).filter((a): a is BookAuthor => a !== null);
  const compatible = details
    .filter(
      (a) =>
        authorNamesPlausiblyMatch(personName, a.name) ||
        (a.alternateNames ?? []).some((alt) => authorNamesPlausiblyMatch(personName, alt)),
    )
    .sort((a, b) => (votes.get(b.id) ?? 0) - (votes.get(a.id) ?? 0));
  return compatible[0] ?? null;
}

const COMMON_FOREIGN_WORDS = [
  /\b(sutil\s+arte|todo\s+est[aá]\s+j[o*]dido|que\s+te\s+importe|un\s+caraj\w*|para\s+vivir|buena\s+vida|de\s+saber\s+dizer|se\s+f[o*]da|arte\s+subtil|h[aá]bitos\s+at[oó]micos|nawyki|alişlanliklar|edici[oó]n|en\s+español|diario|libro)\b/i,
  /\b(sottile\s+arte|fare\s+quello\s+che|di\s+questo\s+passo|siamo\s+fottuti|liberarsi\s+da|rotture\s+di\s+ogni\s+giorno|il\s+metodo|vivere\s+felici)\b/i,
  /\b(modellen|het\s+leven|een\s+nieuwe|gids\s+voor)\b/i,
  /\b(das\s+leben|der\s+weg|die\s+kunst|für\s+ein|nicht\s+zu|erfolgsjournal|methode|erfolgs|gewohnheiten|anleitung)\b/i,
  /\b(l['']art\s+subtil|tout\s+est|pour\s+vivre|une\s+approche)\b/i,
  /\b(alquimista|alkemisti|bruxa|peregrino|compostela|once\s+minutos|onze\s+minutos|decide\s+morir|decide\s+morrer|guerreiro\s+da\s+luz|di[aá]rio\s+de\s+um|o\s+di[aá]rio|la\s+quinta\s+monta[nñ]a|las\s+confesiones|el\s+zahir|o\s+aleph|pyhiinvaellus|manual\s+do|a\s+quinta)\b/i,
  /^(el|la|los|las|o|os|as|um|uma|des|les|der|die|das|il|lo|un|une)\s+/i,
  /[\u0400-\u04FF\uAC00-\uD7AF\u4E00-\u9FFF\u3040-\u30FF\u0590-\u05FF]/,
];

function isDerivativeOrBundle(title: string): boolean {
  const clean = title.trim();
  if (/^untitled$/i.test(clean)) return true;
  if (
    /collection set|box(?:ed)? set|\b\d+\s+books\b|and other stories|bundle|omnibus|^summary\s+(?:and\s+analysis\s+)?of\b|\bstudy\s+guide\b|\breading\s+guide\b|\bgraphic\s+novel\b|\b(lp|cd|mp3|audiobook|audio\s+cd|large\s+print)\s*$/i.test(
      clean,
    ) ||
    /\s\/\s.+\s\/\s/.test(clean)
  ) {
    return true;
  }
  return false;
}

function detectAuthorPrimaryLanguage(docs: OpenLibraryDoc[]): string {
  const langCounts: Record<string, number> = {};
  for (const doc of docs.slice(0, 15)) {
    const weight = Math.min(doc.edition_count || 1, 30);
    if (Array.isArray(doc.language)) {
      for (const lang of doc.language) {
        langCounts[lang] = (langCounts[lang] || 0) + weight;
      }
    }
  }
  let bestLang = "eng";
  let maxCount = 0;
  for (const [lang, count] of Object.entries(langCounts)) {
    if (count > maxCount) {
      maxCount = count;
      bestLang = lang;
    }
  }
  return bestLang;
}

function isArabicText(text: string): boolean {
  return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(text);
}

function isLikelyTranslationOrForeign(
  title: string,
  docLanguages?: string[],
  allowedLanguages: string[] = ["eng"],
  canonicalKeywords: string[] = [],
): boolean {
  if (!allowedLanguages.length) return false;
  const allowEng = allowedLanguages.includes("eng");
  const allowAra = allowedLanguages.includes("ara");

  if (Array.isArray(docLanguages) && docLanguages.length > 0) {
    if (!docLanguages.some((l) => allowedLanguages.includes(l))) {
      return true;
    }
  } else if (allowedLanguages.length > 0) {
    // Language-less low-edition OL docs are almost always untranslated orphan
    // duplicates (e.g. "Onze minuts", "Veronika decideix morir", "On Bir Dakika",
    // "Weronika postanawia umrzec", "L'espia"). Require explicit language tag
    // unless caller disabled language filtering.
    return true;
  }

  // Filter out Arabic titles if Arabic is not in the user's allowed languages
  if (isArabicText(title) && !allowAra) {
    return true;
  }

  // If the title itself is non-Arabic and English is allowed, catch common
  // untranslated Spanish/Portuguese/French/German/Finnish/Cyrillic/CJK titles
  // (including OL docs that have `eng` mistakenly tagged or no `language` array).
  if (allowEng && !isArabicText(title)) {
    for (const pat of COMMON_FOREIGN_WORDS) {
      if (pat.test(title)) return true;
    }
    if (/[áéíóúñãõçàèìòùäëïöüřčěšžůý]/i.test(title)) {
      return true;
    }
  }

  const lowerTitle = title.toLowerCase();
  for (const kw of canonicalKeywords) {
    if (kw.length >= 4 && lowerTitle.includes(kw)) {
      if (
        allowEng &&
        /\b(diario|journal|dizer|passo|arte)\b/i.test(lowerTitle)
      ) {
        return true;
      }
    }
  }
  return false;
}

export function normalizeBookTitleKey(t: string): string {
  let base = t.split(/[:\-\(\[\/\.]/)[0].trim();
  base = base.replace(/\btodo\s+est.*/i, "");
  base = base.replace(
    /^(the|a|an|el|la|los|las|o|os|as|um|uma|un|una|der|die|das)\s+/i,
    "",
  );
  base = base.replace(
    /\b(journal|workbook|diary|summary|gift edition|illustrated edition|anniversary edition|collection set)\b/gi,
    "",
  );
  base = base.replace(/f\*+ck/gi, "fck");
  base = base.replace(/fuck/gi, "fck");
  return base
    .normalize("NFKD")
    .replace(/[\u0300-\u036f\u064B-\u065F\u0670\u06D6-\u06ED]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}]/gu, "")
    .toLowerCase();
}

function scoreCanonicalDoc(
  title: string,
  hasCover: boolean,
  editions: number,
  docLanguages?: string[],
  primaryLang?: string,
  allowedLanguages?: string[],
): number {
  let s = 0;
  if (primaryLang && Array.isArray(docLanguages) && docLanguages.includes(primaryLang)) {
    s += 1500;
  } else if (
    allowedLanguages &&
    Array.isArray(docLanguages) &&
    docLanguages.some((l) => allowedLanguages.includes(l))
  ) {
    s += 800;
  }
  if (hasCover) s += 1000;
  s += Math.min(editions, 100) * 10;
  if (
    /collection set|box(?:ed)? set|\b\d+\s+books\b|and other stories|bundle|omnibus/i.test(
      title,
    )
  ) {
    s -= 500;
  }
  if (/\b(journal|workbook|diary|summary|gift edition|study guide)\b/i.test(title)) {
    s -= 300;
  }
  if (!title.includes(":") && !title.includes(".")) {
    s += 50;
  }
  s -= Math.min(title.length, 100);
  return s;
}

export function deduplicateBookDocs(
  docs: OpenLibraryDoc[],
  options?: {
    primaryLang?: string;
    allowedLanguages?: string[];
    authorName?: string;
    limit?: number;
  },
): BookItem[] {
  const allowedLanguages =
    options?.allowedLanguages && options.allowedLanguages.length > 0
      ? options.allowedLanguages
      : options?.primaryLang
        ? [options.primaryLang]
        : undefined;
  const primaryLang = options?.primaryLang ?? allowedLanguages?.[0];

  const canonicalKeywords: string[] = [];
  for (const doc of docs) {
    if ((doc.edition_count || 0) >= 2 && doc.title) {
      const words = doc.title
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, "")
        .split(/\s+/)
        .filter((w) => w.length >= 4);
      canonicalKeywords.push(...words);
    }
  }

  const deduplicatedMap = new Map<string, { book: BookItem; score: number }>();

  for (const doc of docs) {
    const rawTitle = (doc.title || "").trim();
    if (!doc.key || !rawTitle) continue;
    if (isDerivativeOrBundle(rawTitle)) continue;
    if (
      allowedLanguages &&
      isLikelyTranslationOrForeign(
        rawTitle,
        doc.language,
        allowedLanguages,
        canonicalKeywords,
      )
    ) {
      continue;
    }

    const normKey = normalizeBookTitleKey(rawTitle);
    if (!normKey) continue;

    const bookItem = normalizeDoc(doc);
    if (bookItem.authors.length === 0 && options?.authorName) {
      bookItem.authors = [options.authorName];
      bookItem.author = options.authorName;
    }

    const itemScore = scoreCanonicalDoc(
      rawTitle,
      Boolean(bookItem.coverImage),
      doc.edition_count || 1,
      doc.language,
      primaryLang,
      allowedLanguages,
    );

    const existing = deduplicatedMap.get(normKey);
    if (!existing || itemScore > existing.score) {
      deduplicatedMap.set(normKey, { book: bookItem, score: itemScore });
    }
  }

  const sorted = Array.from(deduplicatedMap.values())
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.book);

  return options?.limit ? sorted.slice(0, options.limit) : sorted;
}

export async function getAuthorWorks(
  rawAuthorId: string,
  authorName?: string,
  limit = 50,
  options?: { allowedLanguages?: string[] },
): Promise<BookItem[]> {
  const id = cleanAuthorId(rawAuthorId);
  if (!id) return [];

  const fetchLimit = Math.max(limit * 3, 90);
  const fields =
    "key,title,first_publish_year,cover_i,ratings_average,ratings_count,number_of_pages_median,subject,author_name,author_key,edition_count,language,first_sentence";
  const res = await fetch(
    `${OPEN_LIBRARY_BASE}/search.json?author_key=${encodeURIComponent(id)}&sort=editions&limit=${fetchLimit}&fields=${fields}`,
  );
  if (!res.ok) return [];
  const data = await res.json();
  const docs = (data.docs || []) as OpenLibraryDoc[];
  const allowedLanguages =
    options?.allowedLanguages && options.allowedLanguages.length > 0
      ? options.allowedLanguages
      : getAllowedBookLanguages();

  const filtered = deduplicateBookDocs(docs, {
    primaryLang: allowedLanguages[0],
    allowedLanguages,
    authorName,
    limit,
  });
  // If strict language filtering returns too few works (e.g. indie author whose
  // OL works lack language tags), retry allowing untagged docs.
  if (filtered.length === 0 && docs.length > 0) {
    const primaryLang = detectAuthorPrimaryLanguage(docs);
    const relaxed = deduplicateBookDocs(docs, {
      primaryLang,
      allowedLanguages: [primaryLang],
      authorName,
      limit,
    });
    if (relaxed.length > 0) return relaxed;
    return deduplicateBookDocs(docs, { authorName, limit });
  }
  return filtered;
}

export async function resolveBookByIsbn(rawIsbn: string): Promise<{
  workId: string;
  editionId?: string;
  title: string;
  authors: string[];
  coverImage: string | null;
  pageCount: number | null;
  bookFormat?: string;
  isbn: string;
} | null> {
  const isbn = rawIsbn.replace(/[^0-9Xx]/g, "").toUpperCase();
  if (isbn.length < 10) return null;

  const res = await fetch(`${OPEN_LIBRARY_BASE}/isbn/${isbn}.json`);
  if (res.ok) {
    const ed = await res.json();
    const workKey = Array.isArray(ed.works) ? ed.works[0]?.key : null;
    if (workKey) {
      const workId = cleanWorkId(workKey);
      const coverIds = Array.isArray(ed.covers)
        ? ed.covers.filter((c: unknown): c is number => typeof c === "number" && c > 0)
        : [];
      return {
        workId,
        editionId: typeof ed.key === "string" ? cleanEditionId(ed.key) : undefined,
        title: ed.title || "Untitled",
        authors: [],
        coverImage: coverIds.length > 0 ? getBookCoverUrl(coverIds[0], "L") : null,
        pageCount: typeof ed.number_of_pages === "number" ? ed.number_of_pages : null,
        bookFormat: normalizeBookFormat(ed.physical_format) || undefined,
        isbn,
      };
    }
  }

  // Google Books fallback for ISBN
  const gbRes = await fetch(
    `https://www.googleapis.com/books/v1/volumes?q=isbn:${encodeURIComponent(isbn)}&maxResults=1`,
  ).catch(() => null);
  if (gbRes && gbRes.ok) {
    const gb = await gbRes.json();
    const info = gb.items?.[0]?.volumeInfo;
    if (info?.title) {
      const olSearch = await searchBooks(`${info.title} ${info.authors?.[0] || ""}`, 1, 3);
      if (olSearch.items[0]) {
        return {
          workId: olSearch.items[0].id,
          title: info.title,
          authors: info.authors || olSearch.items[0].authors,
          coverImage:
            info.imageLinks?.thumbnail?.replace("http://", "https://") ||
            olSearch.items[0].coverImage,
          pageCount: info.pageCount || olSearch.items[0].pageCount,
          isbn,
        };
      }
    }
  }
  return null;
}
