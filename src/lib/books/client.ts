import type {
  BookAuthor,
  BookDetails,
  BookEditionItem,
  BookItem,
  OpenLibraryDoc,
  OpenLibraryWorkDetails,
} from "./types";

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

  if (options?.language && options.language !== "all") {
    const olLang = ISO1_TO_OL_LANG[options.language.toLowerCase()] ?? options.language.toLowerCase();
    parts.push(`language:${olLang}`);
  }

  const finalQ = parts.length > 0 ? parts.join(" ") : "has_fulltext:true";
  const offset = (page - 1) * limit;

  let olSort = "";
  if (!q) {
    if (options?.sortBy === "vote_average.desc") olSort = "&sort=rating";
    else if (options?.sortBy === "primary_release_date.desc") olSort = "&sort=new";
    else if (options?.sortBy === "vote_count.desc") olSort = "&sort=editions";
    else olSort = "&sort=readinglog";
  }

  const url = `${OPEN_LIBRARY_BASE}/search.json?q=${encodeURIComponent(finalQ)}&limit=${limit}&offset=${offset}${olSort}&fields=key,title,author_name,author_key,first_publish_year,cover_i,isbn,subject,number_of_pages_median,ratings_average,ratings_count,first_sentence`;

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Open Library search failed (${res.status})`);
  const data = await res.json();

  const docs = (data.docs || []) as OpenLibraryDoc[];
  const items = docs.filter((d) => d.key && d.title).map(normalizeDoc);
  return { items, totalResults: Number(data.numFound || items.length) };
}

/**
 * Search Open Library by title and author using the structured title/author
 * query fields. Used by the Goodreads importer to resolve canonical work IDs.
 */
export async function searchBooksByTitleAuthor(
  title: string,
  author: string,
  limit = 3,
): Promise<BookItem[]> {
  const parts: string[] = [];
  if (title.trim()) parts.push(`title=${encodeURIComponent(title.trim())}`);
  if (author.trim()) parts.push(`author=${encodeURIComponent(author.trim())}`);
  if (parts.length === 0) return [];

  const fields =
    "key,title,author_name,author_key,first_publish_year,cover_i,isbn,subject,number_of_pages_median,ratings_average,ratings_count,first_sentence";
  const url = `${OPEN_LIBRARY_BASE}/search.json?${parts.join("&")}&limit=${limit}&fields=${fields}`;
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
  const bio =
    typeof data.bio === "string"
      ? data.bio
      : typeof data.bio?.value === "string"
        ? data.bio.value
        : undefined;

  return {
    id,
    name: data.name || "Unknown Author",
    birthDate: data.birth_date || undefined,
    deathDate: data.death_date || undefined,
    bio,
    photoUrl: photos.length > 0 ? getAuthorPhotoUrl(photos[0], "M") : null,
  };
}

export async function searchAuthors(
  query: string,
): Promise<Array<{ id: string; name: string; topWork?: string; workCount?: number }>> {
  const q = query.trim();
  if (!q) return [];
  const res = await fetch(
    `${OPEN_LIBRARY_BASE}/search/authors.json?q=${encodeURIComponent(q)}&limit=12`,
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
  const matches = await searchAuthors(trimmed).catch(() => []);
  if (matches.length === 0) return null;
  const lower = trimmed.toLowerCase();
  const exact = matches.find((m) => m.name.toLowerCase() === lower) ?? matches[0];
  return getAuthorDetails(exact.id);
}

const COMMON_FOREIGN_WORDS = [
  /\b(sutil\s+arte|todo\s+est[aá]\s+j[o*]dido|que\s+te\s+importe|un\s+caraj\w*|para\s+vivir|buena\s+vida|de\s+saber\s+dizer|se\s+f[o*]da|arte\s+subtil|h[aá]bitos\s+at[oó]micos|nawyki|alişlanliklar|edici[oó]n|en\s+español|diario|libro)\b/i,
  /\b(sottile\s+arte|fare\s+quello\s+che|di\s+questo\s+passo|siamo\s+fottuti|liberarsi\s+da|rotture\s+di\s+ogni\s+giorno|il\s+metodo|vivere\s+felici)\b/i,
  /\b(modellen|het\s+leven|een\s+nieuwe|gids\s+voor)\b/i,
  /\b(das\s+leben|der\s+weg|die\s+kunst|für\s+ein|nicht\s+zu|erfolgsjournal|methode|erfolgs|gewohnheiten|anleitung)\b/i,
  /\b(l['']art\s+subtil|tout\s+est|pour\s+vivre|une\s+approche)\b/i,
  /[\u0400-\u04FF\uAC00-\uD7AF\u0600-\u06FF\u4E00-\u9FFF\u3040-\u30FF\u0590-\u05FF]/,
];

function isDerivativeOrBundle(title: string): boolean {
  const clean = title.trim();
  if (/^untitled$/i.test(clean)) return true;
  if (
    /collection set|box set|\b\d+\s+books\b|and other stories|bundle|^summary\s+of\b|\bstudy\s+guide\b|\s\/\s.+\s\/\s/i.test(
      clean,
    )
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

function isLikelyTranslationOrForeign(
  title: string,
  docLanguages?: string[],
  primaryLang = "eng",
  canonicalKeywords: string[] = [],
): boolean {
  if (Array.isArray(docLanguages) && docLanguages.length > 0) {
    if (primaryLang && !docLanguages.includes(primaryLang)) {
      return true;
    }
  }
  if (primaryLang === "eng") {
    for (const pat of COMMON_FOREIGN_WORDS) {
      if (pat.test(title)) return true;
    }
    if (/[áéíóúñãõçàèìòùäëïöü]/i.test(title)) {
      return true;
    }
  }
  const lowerTitle = title.toLowerCase();
  for (const kw of canonicalKeywords) {
    if (kw.length >= 4 && lowerTitle.includes(kw)) {
      if (
        primaryLang === "eng" &&
        /\b(diario|journal|dizer|passo|arte)\b/i.test(lowerTitle)
      ) {
        return true;
      }
    }
  }
  return false;
}

export async function getAuthorWorks(
  rawAuthorId: string,
  authorName?: string,
  limit = 50,
): Promise<BookItem[]> {
  const id = cleanAuthorId(rawAuthorId);
  if (!id) return [];

  const fetchLimit = Math.max(limit * 2, 60);
  const fields =
    "key,title,first_publish_year,cover_i,ratings_average,ratings_count,number_of_pages_median,subject,author_name,author_key,edition_count,language,first_sentence";
  const res = await fetch(
    `${OPEN_LIBRARY_BASE}/search.json?author_key=${encodeURIComponent(id)}&sort=editions&limit=${fetchLimit}&fields=${fields}`,
  );
  if (!res.ok) return [];
  const data = await res.json();
  const docs = (data.docs || []) as OpenLibraryDoc[];

  const primaryLang = detectAuthorPrimaryLanguage(docs);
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

  const normalizeTitleKey = (t: string) => {
    let base = t.split(/[:\-\(\[\/\.]/)[0].trim();
    base = base.replace(/\btodo\s+est.*/i, "");
    base = base.replace(
      /^(the|a|an|el|la|los|las|o|os|as|um|uma|un|una|der|die|das)\s+/i,
      "",
    );
    base = base.replace(
      /\b(journal|workbook|diary|summary|gift edition|collection set)\b/gi,
      "",
    );
    base = base.replace(/f\*+ck/gi, "fck");
    base = base.replace(/fuck/gi, "fck");
    return base.replace(/[^a-z0-9]/gi, "").toLowerCase();
  };

  const scoreBook = (title: string, hasCover: boolean, editions: number) => {
    let s = 0;
    if (hasCover) s += 1000;
    s += Math.min(editions, 100) * 10;
    if (
      /collection set|box set|\b\d+\s+books\b|and other stories|bundle/i.test(
        title,
      )
    ) {
      s -= 500;
    }
    if (/\b(journal|workbook|diary|summary|gift edition)\b/i.test(title)) {
      s -= 300;
    }
    if (!title.includes(":") && !title.includes(".")) {
      s += 50;
    }
    s -= Math.min(title.length, 100);
    return s;
  };

  const deduplicatedMap = new Map<string, { book: BookItem; score: number }>();

  for (const doc of docs) {
    const rawTitle = (doc.title || "").trim();
    if (!doc.key || !rawTitle) continue;
    if (isDerivativeOrBundle(rawTitle)) continue;
    if (
      isLikelyTranslationOrForeign(
        rawTitle,
        doc.language,
        primaryLang,
        canonicalKeywords,
      )
    ) {
      continue;
    }

    const normKey = normalizeTitleKey(rawTitle);
    if (!normKey) continue;

    const bookItem = normalizeDoc(doc);
    if (bookItem.authors.length === 0 && authorName) {
      bookItem.authors = [authorName];
      bookItem.author = authorName;
    }

    const itemScore = scoreBook(
      rawTitle,
      Boolean(bookItem.coverImage),
      doc.edition_count || 1,
    );

    const existing = deduplicatedMap.get(normKey);
    if (!existing || itemScore > existing.score) {
      deduplicatedMap.set(normKey, { book: bookItem, score: itemScore });
    }
  }

  return Array.from(deduplicatedMap.values())
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.book)
    .slice(0, limit);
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
