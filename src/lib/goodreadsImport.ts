import type {
  DatePrecision,
  PlannedPriority,
  SaveEntryInput,
  TrackBookInput,
} from "@/types";
import { api } from "@/lib/api";
import {
  getBookDetails,
  normalizeBookFormat,
  resolveBookByIsbn,
  searchAuthors,
  searchBooks,
  searchBooksByAuthorAndYear,
  searchBooksByTitle,
  searchBooksByTitleAuthor,
  type BookDetails,
  type BookItem,
} from "@/lib/books/client";
import type { ParsedGoodreadsBook } from "@/lib/goodreads";

export type GoodreadsMatchSource = "openlibrary" | "goodreads" | "custom";

/**
 * 0 = custom, 1 = ISBN, 2 = Open Library title+author,
 * 3 = Open Library original-title bridge, 4 = Goodreads page match.
 */
export type GoodreadsMatchTier = 0 | 1 | 2 | 3 | 4;

/** Metadata parsed from a Goodreads edition page (camelCase matches Rust). */
export interface GoodreadsBookMetadata {
  bookId: string;
  workId: string | null;
  title: string;
  titleComplete: string | null;
  authors: string[];
  translators: string[];
  originalTitle: string | null;
  coverUrl: string | null;
  description: string | null;
  pageCount: number | null;
  publisher: string | null;
  publishedAt: string | null;
  isbn: string | null;
  isbn13: string | null;
  format: string | null;
  language: string | null;
  rating: number | null;
  genres: string[];
}

export interface GoodreadsBookMatch {
  source: GoodreadsMatchSource;
  tier: GoodreadsMatchTier;
  workId: string;
  title: string;
  authors: string[];
  authorIds?: string[];
  year: number | null;
  overview: string;
  genres: string[];
  themes: string[];
  coverUrl: string | null;
  editionId: string | null;
  isbn: string | null;
  bookFormat: string | null;
  editionTitle: string | null;
  pageCount: number | null;
  publishers: string[];
  publishDate: string | null;
  rating: number | null;
}

const NON_LATIN_RE =
  /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0400-\u04FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/;

export function isNonLatinText(value: string): boolean {
  return NON_LATIN_RE.test(value);
}

/** Normalize a person's name for loose comparison (case, accents, punctuation). */
export function normalizeNameForCompare(name: string): string {
  return name
    .replace(/\s*\([^)]*\)/g, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f\u064B-\u065F\u0670]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function nameTokens(normalized: string): string[] {
  return normalized.split(" ").filter(Boolean);
}

/**
 * True when a CSV author name plausibly refers to a candidate author name.
 * Matches full names, or last names when both names have at least two tokens.
 */
export function authorNameMatches(csvAuthor: string, candidate: string): boolean {
  const a = normalizeNameForCompare(csvAuthor);
  const b = normalizeNameForCompare(candidate);
  if (!a || !b) return false;
  if (a === b) return true;

  const aTokens = nameTokens(a);
  const bTokens = nameTokens(b);
  if (aTokens.length >= 2 && bTokens.length >= 2) {
    if (aTokens[aTokens.length - 1] === bTokens[bTokens.length - 1]) return true;
  }
  const shorter = aTokens.length <= bTokens.length ? aTokens : bTokens;
  const longer = aTokens.length <= bTokens.length ? bTokens : aTokens;
  const shorterText = shorter.join(" ");
  const longerText = longer.join(" ");
  if (shorterText.length >= 3) {
    if (` ${longerText} `.includes(` ${shorterText} `)) return true;
  }
  return false;
}

function csvAuthorNames(book: ParsedGoodreadsBook): string[] {
  const names: string[] = [];
  if (book.author && book.author !== "Unknown Author") names.push(book.author);
  if (book.additionalAuthors) {
    for (const part of book.additionalAuthors.split(",")) {
      const clean = part.trim();
      if (clean) names.push(clean);
    }
  }
  return names;
}

function csvPrimaryAuthor(book: ParsedGoodreadsBook): string | null {
  const primary = book.author?.replace(/\s+/g, " ").trim();
  return primary && primary !== "Unknown Author" ? primary : null;
}

type ScriptFamily = "arabic" | "cyrillic" | "cjk" | "latin" | "other";

function scriptFamily(value: string): ScriptFamily {
  if (/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(value)) return "arabic";
  if (/[\u0400-\u04FF]/.test(value)) return "cyrillic";
  if (/[\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/.test(value)) return "cjk";
  if (/[A-Za-z]/.test(value)) return "latin";
  return "other";
}

/** Normalize a person's name across scripts for duplicate detection. */
function normalizeAuthorKey(name: string): string {
  return name
    .replace(/\s*\([^)]*\)/g, " ")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f\u064B-\u065F\u0670\u06D6-\u06ED]/g, "")
    .replace(/\u0640/g, "")
    .toLowerCase()
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const curr = [i];
    for (let j = 1; j <= b.length; j++) {
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    prev = curr;
  }
  return prev[b.length];
}

function tokensLookAlike(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length >= 4 && b.length >= 4) {
    if (a.startsWith(b) || b.startsWith(a)) return true;
    const max = a.length >= 7 || b.length >= 7 ? 2 : 1;
    if (editDistance(a, b) <= max) return true;
  }
  return false;
}

/** True when two names in the same script likely identify the same person. */
function namesAreSamePerson(a: string, b: string): boolean {
  const ka = normalizeAuthorKey(a);
  const kb = normalizeAuthorKey(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  if (scriptFamily(a) !== scriptFamily(b)) return false;
  const ta = ka.split(" ");
  const tb = kb.split(" ");
  const lastA = ta[ta.length - 1];
  const lastB = tb[tb.length - 1];
  if (lastA && lastB && tokensLookAlike(lastA, lastB)) return true;
  const shorter = ta.length <= tb.length ? ta : tb;
  const longer = ta.length <= tb.length ? tb : ta;
  return (
    shorter.length > 0 &&
    shorter.every((token) => longer.some((other) => tokensLookAlike(token, other)))
  );
}

/**
 * Strip malformed editor / multi-author CSV suffixes for querying Open Library.
 * E.g. "K. (editor) Osho; Prabhu" -> "Osho", "Dan    Brown" -> "Dan Brown".
 */
function cleanQueryAuthor(raw: string): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (!collapsed || collapsed === "Unknown Author") return "";
  if (collapsed.includes(";")) {
    const parts = collapsed
      .split(";")
      .map((p) => p.replace(/\s*\([^)]*\)/g, " ").replace(/\s+/g, " ").trim())
      .filter(Boolean);
    // Prefer the longest non-initial token chunk (e.g. "Osho" over "K.").
    const ranked = parts
      .flatMap((p) => p.split(/\s+/))
      .filter((tok) => tok.replace(/\./g, "").length >= 3);
    if (ranked.length > 0) return ranked[0];
  }
  return collapsed.replace(/\s*\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
}

function stripMiddleInitials(name: string): string {
  return name
    .replace(/\b[A-Za-z]\.\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isMalformedCsvAuthor(raw: string): boolean {
  return /\([^)]*edit/i.test(raw) || raw.includes(";");
}

interface AuthorAliases {
  keys: Set<string>;
  names: string[];
}

const authorAliasCache = new Map<string, AuthorAliases>();

async function resolveAuthorAliases(rawAuthor: string): Promise<AuthorAliases> {
  const query = cleanQueryAuthor(rawAuthor);
  const cacheKey = normalizeAuthorKey(query);
  if (!cacheKey || isNonLatinText(query)) {
    return { keys: new Set(), names: query ? [query] : [] };
  }
  const cached = authorAliasCache.get(cacheKey);
  if (cached) return cached;

  const keys = new Set<string>();
  const names: string[] = [query];
  const stripped = stripMiddleInitials(query);
  if (stripped && stripped !== query) names.push(stripped);

  try {
    const params = new URLSearchParams({ q: stripped || query, limit: "10" });
    const res = await fetch(`https://openlibrary.org/search/authors.json?${params}`);
    if (res.ok) {
      const data = (await res.json()) as {
        docs?: Array<{
          key?: string;
          name?: string;
          work_count?: number;
          alternate_names?: string[];
        }>;
      };
      const docs = data.docs || [];
      for (const doc of docs) {
        const name = doc.name || "";
        const alts = Array.isArray(doc.alternate_names) ? doc.alternate_names : [];
        const matchesName =
          authorNameMatches(query, name) ||
          (stripped ? authorNameMatches(stripped, name) : false) ||
          namesAreSamePerson(query, name) ||
          alts.some(
            (alt) =>
              authorNameMatches(query, alt) ||
              (stripped ? authorNameMatches(stripped, alt) : false) ||
              namesAreSamePerson(query, alt)
          );
        if (!matchesName) continue;
        // Include matching author keys (handles duplicate OL records like Osho + Bhagwan Rajneesh)
        if ((doc.work_count ?? 0) >= 1 || docs.length <= 2) {
          if (doc.key) {
            keys.add(doc.key.replace(/^\/?authors\//, "").trim());
          }
          if (name && !names.includes(name)) names.push(name);
          for (const alt of alts.slice(0, 8)) {
            if (alt && !names.includes(alt)) names.push(alt);
          }
        }
      }
    }
  } catch {
    // Fallback gracefully to direct name comparison
  }

  // Ensure searchAuthors export stays utilized cleanly if needed for fallback
  if (keys.size === 0 && stripped) {
    try {
      const fallback = await searchAuthors(stripped, 6);
      for (const doc of fallback) {
        if (authorNameMatches(stripped, doc.name)) {
          keys.add(doc.id);
          if (!names.includes(doc.name)) names.push(doc.name);
        }
      }
    } catch {
      // ignore
    }
  }

  const result: AuthorAliases = { keys, names };
  authorAliasCache.set(cacheKey, result);
  return result;
}

/**
 * True when a candidate book matches the CSV book's author via Latin name
 * comparison, Open Library author_key, or Open Library alternate_names
 * (handles Cyrillic Dostoevsky, Osho / Bhagwan Rajneesh, middle initials, etc.).
 */
function candidateMatchesAuthor(
  book: ParsedGoodreadsBook,
  candidateAuthors: string[],
  candidateAuthorIds: string[] = [],
  aliases?: AuthorAliases
): boolean {
  if (aliases && aliases.keys.size > 0 && candidateAuthorIds.length > 0) {
    if (candidateAuthorIds.some((id) => aliases.keys.has(id.replace(/^\/?authors\//, "").trim()))) {
      return true;
    }
  }
  if (candidateAuthors.length > 0 && authorsMatchBook(book, candidateAuthors)) {
    return true;
  }
  if (aliases && candidateAuthors.length > 0) {
    if (
      aliases.names.some((alias) =>
        candidateAuthors.some((cand) => authorNameMatches(alias, cand))
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Build the final author list for a row.
 * - The CSV primary author is always first and is never replaced — EXCEPT when
 *   it is a malformed editor/multi-author string (e.g. "K. (editor) Osho; Prabhu")
 *   and the verified match has a clean canonical author name ("Osho").
 * - Candidate authors (e.g. role "Author" contributors from the book's
 *   Goodreads edition) are only added when they are a different person in the
 *   same script. Localized duplicates in another script are dropped.
 * - Translators are never listed as authors.
 */
function resolveAuthors(
  book: ParsedGoodreadsBook,
  candidates: string[],
  translators: string[] = []
): string[] {
  const translatorNames = translators.filter((name) => normalizeAuthorKey(name));
  const isTranslator = (name: string) =>
    translatorNames.some((translator) => namesAreSamePerson(translator, name));
  let primary = csvPrimaryAuthor(book);
  if (primary && isMalformedCsvAuthor(primary)) {
    const cleanCsv = cleanQueryAuthor(primary);
    const canonicalMatch = candidates.find(
      (c) =>
        c.trim().length > 0 &&
        !isMalformedCsvAuthor(c) &&
        scriptFamily(c) === "latin" &&
        (namesAreSamePerson(c, primary!) || (cleanCsv && namesAreSamePerson(c, cleanCsv)))
    );
    primary = canonicalMatch ?? (cleanCsv || primary);
  }
  const kept: string[] = [];

  const add = (raw: string) => {
    const name = raw.replace(/\s+/g, " ").trim();
    if (!name || isTranslator(name)) return;
    if (kept.some((existing) => namesAreSamePerson(existing, name))) return;
    if (kept.length > 0) {
      const keptScript = scriptFamily(kept[0]);
      const nameScript = scriptFamily(name);
      if (keptScript !== "other" && nameScript !== "other" && keptScript !== nameScript) {
        return;
      }
    }
    kept.push(name);
  };

  if (primary) add(primary);
  for (const candidate of candidates) add(candidate);
  return kept;
}

function resolveMatchAuthors(
  book: ParsedGoodreadsBook,
  metaAuthors?: string[],
  translators?: string[],
  fallbackAuthors: string[] = []
): string[] {
  const fromMeta = resolveAuthors(book, metaAuthors ?? [], translators ?? []);
  if (fromMeta.length > 0) return fromMeta;
  return resolveAuthors(book, fallbackAuthors, translators ?? []);
}

export function authorsMatchBook(book: ParsedGoodreadsBook, candidates: string[]): boolean {
  const authors = csvAuthorNames(book);
  if (authors.length === 0 || candidates.length === 0) return false;
  return authors.some((author) =>
    candidates.some((candidate) => authorNameMatches(author, candidate))
  );
}

function scoreCandidateWork(
  candidate: BookItem,
  book: ParsedGoodreadsBook,
  queryTokens: string[] = []
): number {
  let score = Math.min(candidate.editionCount ?? 0, 150) * 10;
  if (candidate.coverImage) score += 200;
  if (candidate.pageCount && candidate.pageCount > 0) score += 40;

  const lower = candidate.title.toLowerCase();
  if (
    /\b(graphic novel|study guide|summary|analysis of|workbook|reading guide|box(?:ed)? set|collection set|bundle|omnibus|discovery deck|tarot|oracle)\b/.test(
      lower
    ) ||
    /\s\/\s/.test(candidate.title)
  ) {
    score -= 2500;
  }

  const targetYear = book.originalPublicationYear ?? book.yearPublished;
  if (targetYear && candidate.firstPublishYear) {
    const diff = Math.abs(candidate.firstPublishYear - targetYear);
    if (diff === 0) score += 500;
    else if (diff <= 2) score += 250;
    else if (diff <= 5) score += 80;
  }

  if (queryTokens.length > 0) {
    const candTokens = normalizeTitleForCompare(candidate.title);
    const exactMatches = queryTokens.filter((t) =>
      candTokens.some((ct) => ct === t || (t.length >= 4 && ct.startsWith(t.slice(0, 4))))
    ).length;
    if (candTokens.join(" ") === queryTokens.join(" ")) score += 800;
    else if (exactMatches === queryTokens.length) score += 450;
    else score += exactMatches * 120;
  }
  return score;
}

/**
 * Generic/abstract words that must never qualify by themselves as title overlap
 * (prevents e.g. "ABC of Enlightenment: Spiritual Dictionary" matching
 * "Autobiography of a Spiritually Incorrect Mystic").
 */
const GENERIC_TITLE_WORDS = new Set([
  "the", "and", "for", "from", "with", "into", "over", "under", "about", "that", "this",
  "your", "our", "their", "all", "new", "more", "most", "very", "just", "only", "also",
  "spirit", "spiritual", "spiritually", "psychology", "psychological", "philosophy",
  "philosophical", "life", "lives", "living", "love", "book", "books", "note", "notes",
  "man", "men", "woman", "women", "world", "self", "art", "guide", "time", "times",
  "people", "person", "human", "death", "mind", "story", "stories", "tale", "tales",
  "history", "essay", "essays", "dictionary", "selected", "complete", "works", "work",
  "volume", "vol", "part", "edition", "novel", "memoir", "memoirs", "letters", "diary",
  "journal", "talks", "discourses", "lessons", "secrets", "ways", "way", "path",
  "how", "what", "why", "who", "when", "where", "here", "now", "ever", "never",
  "soul", "souls", "search", "searching", "depth", "depths", "inner", "outer",
]);

function significantTitleTokens(tokens: string[]): string[] {
  return tokens.filter((t) => t.length >= 4 && !GENERIC_TITLE_WORDS.has(t));
}

function hasSignificantTitleOverlap(
  queryTokens: string[],
  candidateTokens: string[]
): boolean {
  const sig = significantTitleTokens(queryTokens);
  if (sig.length === 0) return titleTokensMatch(queryTokens, candidateTokens);
  return sig.some((t) =>
    candidateTokens.some((ct) => ct === t || (t.length >= 5 && ct.startsWith(t.slice(0, 5))))
  );
}

function pickVerifiedBook(
  candidates: BookItem[],
  book: ParsedGoodreadsBook,
  queryTokens: string[] = [],
  aliases?: AuthorAliases,
  requireTitleOverlap = false
): BookItem | null {
  const verified = candidates.filter((c) => {
    const authorOk = candidateMatchesAuthor(book, c.authors, c.authorIds ?? [], aliases);
    if (!authorOk) return false;
    if (!requireTitleOverlap || queryTokens.length === 0) return true;
    const candTokens = normalizeTitleForCompare(c.title);
    return (
      titleTokensMatch(queryTokens, candTokens) ||
      hasSignificantTitleOverlap(queryTokens, candTokens)
    );
  });
  if (verified.length === 0) return null;
  return verified.sort(
    (a, b) => scoreCandidateWork(b, book, queryTokens) - scoreCandidateWork(a, book, queryTokens)
  )[0];
}

function collapseSpaces(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Leading articles in the languages Open Library commonly indexes. */
const LEADING_ARTICLES = new Set([
  "the", "a", "an",
  "le", "la", "les", "un", "une", "des", "du", "de",
  "der", "die", "das", "ein", "eine", "einen", "dem", "den",
  "el", "los", "las",
  "o", "os", "as", "um", "uma",
  "il", "lo", "gli", "i",
  "het", "een",
]);

/**
 * Normalize a title for loose comparison: case, accents, Arabic diacritics,
 * punctuation, and a leading article are ignored.
 */
export function normalizeTitleForCompare(raw: string): string[] {
  const tokens = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f\u064B-\u065F\u0670\u06D6-\u06ED]/g, "")
    .replace(/\u0640/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length > 1 && LEADING_ARTICLES.has(tokens[0])) {
    return tokens.slice(1);
  }
  return tokens;
}

/**
 * True when two title token lists describe the same work. Allows a leading
 * article to differ, spacing/hyphen differences ("super-consciousness" vs
 * "superconsciousness"), or one title to be the other plus a few extra words
 * (subtitle, edition note).
 */
export function titleTokensMatch(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  if (a.join(" ") === b.join(" ")) return true;
  if (a.join("") === b.join("")) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  if (
    longer.length - shorter.length <= 4 &&
    shorter.every((token, index) => longer[index] === token)
  ) {
    return true;
  }
  return false;
}

/** Strip bracketed edition notes and trim stray punctuation. */
function stripTitleNoise(value: string): string {
  return collapseSpaces(
    value.replace(/\s*[\(\[][^()\[\]]*[\)\]]/g, " ")
  )
    .replace(/^[\s"'“”‘’.,;:!?\-–—]+/, "")
    .replace(/[\s"'“”‘’.,;:!?\-–—]+$/, "");
}

/**
 * Candidate titles for Open Library searches from a Goodreads original title.
 * Handles edition notes ("What Is Man? (De Vinne Press)"), slash-joined
 * original titles ("Белые ночи / Петербургская летопись") and subtitles
 * ("Screenplay: The Foundations of Screenwriting").
 */
export function titleSearchVariants(rawTitle: string): string[] {
  const variants: string[] = [];
  const add = (value: string) => {
    const clean = stripTitleNoise(value);
    if (clean && !variants.includes(clean)) variants.push(clean);
  };
  const base = collapseSpaces(rawTitle);
  if (!base) return variants;

  add(base);
  const noParens = collapseSpaces(
    base.replace(/\s*[\(\[][^()\[\]]*[\)\]]/g, " ")
  );
  add(noParens);
  for (const part of noParens.split(/\s*\/\s*/)) add(part);
  for (const source of [base, noParens]) {
    const colonParts = source.split(/\s*:\s*/);
    if (colonParts.length > 1) {
      for (const part of colonParts) add(part);
    }
    const dashParts = source.split(/\s+[-–—]\s+/);
    if (dashParts.length > 1 && dashParts[0].trim().length >= 3) {
      add(dashParts[0]);
    }
  }
  return variants.slice(0, 8);
}

/**
 * Pick a search result for an authoritative original title. Prefers a title
 * match whose author also matches; otherwise accepts a strict title match
 * (useful for pen names and transliterated authors).
 */
function isDerivativeBookTitle(title: string): boolean {
  return (
    /\b(graphic novel|study guide|summary|analysis of|workbook|reading guide|box(?:ed)? set|collection set|bundle|omnibus|discovery deck|tarot|oracle)\b/i.test(
      title
    ) || /\s\/\s/.test(title)
  );
}

/** Prefer exact, non-derivative canonical editions (highest editionCount on ties). */
function sortByTitleCloseness(items: BookItem[], queryTokens: string[]): BookItem[] {
  return [...items].sort((a, b) => {
    const aDeriv = isDerivativeBookTitle(a.title) ? 1 : 0;
    const bDeriv = isDerivativeBookTitle(b.title) ? 1 : 0;
    if (aDeriv !== bDeriv) return aDeriv - bDeriv;

    const da = Math.abs(normalizeTitleForCompare(a.title).length - queryTokens.length);
    const db = Math.abs(normalizeTitleForCompare(b.title).length - queryTokens.length);
    if (da !== db) return da - db;

    return (b.editionCount ?? 0) - (a.editionCount ?? 0);
  });
}

function pickOriginalTitleBook(
  candidates: BookItem[],
  queryTokens: string[],
  book: ParsedGoodreadsBook,
  requireAuthor: boolean,
  aliases?: AuthorAliases
): BookItem | null {
  const titleMatches = sortByTitleCloseness(
    candidates.filter((candidate) =>
      titleTokensMatch(queryTokens, normalizeTitleForCompare(candidate.title))
    ),
    queryTokens
  );
  for (const candidate of titleMatches) {
    if (candidateMatchesAuthor(book, candidate.authors, candidate.authorIds ?? [], aliases)) {
      return candidate;
    }
  }
  if (requireAuthor) return null;
  // Never accept an unverified derivative/translation match without author verification.
  const firstClean = titleMatches.find((c) => !isDerivativeBookTitle(c.title));
  if (!firstClean) return null;
  // If we have a CSV author, only allow unverified fallback when the candidate has no author list.
  if (csvPrimaryAuthor(book) && firstClean.authors.length > 0) return null;
  return firstClean;
}

function isPlausibleIsbnMatch(
  book: ParsedGoodreadsBook,
  candidateTitle: string,
  candidateAuthors: string[],
  candidateAuthorIds: string[] = [],
  aliases?: AuthorAliases
): boolean {
  if (candidateAuthors.length === 0 && candidateAuthorIds.length === 0) return true;
  if (candidateMatchesAuthor(book, candidateAuthors, candidateAuthorIds, aliases)) return true;
  const bookTitle = book.cleanTitle || book.title;
  return titleTokensMatch(
    normalizeTitleForCompare(bookTitle),
    normalizeTitleForCompare(candidateTitle)
  );
}

function bookItemToMatch(
  book: BookItem,
  tier: GoodreadsMatchTier,
  extra?: {
    source?: GoodreadsMatchSource;
    overview?: string;
    pageCount?: number | null;
    publishers?: string[];
    publishDate?: string | null;
    bookFormat?: string | null;
    coverUrl?: string | null;
  }
): GoodreadsBookMatch {
  return {
    source: extra?.source ?? "openlibrary",
    tier,
    workId: book.id,
    title: book.title,
    authors: book.authors,
    authorIds: book.authorIds,
    year: book.firstPublishYear,
    // Open Library search docs only expose the first sentence, not a synopsis.
    overview: extra?.overview ?? "",
    genres: book.genres.length > 0 ? book.genres : ["Fiction"],
    themes: book.themes,
    coverUrl: extra?.coverUrl ?? book.coverImage,
    editionId: null,
    isbn: null,
    bookFormat: extra?.bookFormat ?? null,
    editionTitle: null,
    pageCount: extra?.pageCount ?? book.pageCount,
    publishers: extra?.publishers ?? [],
    publishDate: extra?.publishDate ?? null,
    rating: book.rating > 0 ? book.rating : null,
  };
}

/** Build a match from an Open Library search result (manual override / tier 2). */
export function bookItemToGoodreadsMatch(
  book: BookItem,
  tier: GoodreadsMatchTier = 2
): GoodreadsBookMatch {
  return bookItemToMatch(book, tier);
}

export function customWorkIdForBook(book: ParsedGoodreadsBook, index = 0): string {
  const raw = book.bookId?.trim() || `${book.cleanTitle || book.title}-${book.author}-${book.yearPublished ?? ""}-${index}`;
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return `custom:goodreads:${slug || `book-${index}`}`;
}

export function customMatchForBook(
  book: ParsedGoodreadsBook,
  index = 0
): GoodreadsBookMatch {
  const author =
    book.author && book.author !== "Unknown Author" ? [book.author] : [];
  return {
    source: "custom",
    tier: 0,
    workId: customWorkIdForBook(book, index),
    title: book.cleanTitle || book.title,
    authors: author,
    year: book.yearPublished ?? null,
    overview: "",
    genres: ["Fiction"],
    themes: [],
    coverUrl: null,
    editionId: null,
    isbn: book.isbn13 ?? book.isbn ?? null,
    bookFormat: normalizeBookFormat(book.binding),
    editionTitle: book.title,
    pageCount: book.pageCount ?? null,
    publishers: book.publisher ? [book.publisher] : [],
    publishDate: book.yearPublished ? String(book.yearPublished) : null,
    rating: null,
  };
}

async function matchByIsbn(
  book: ParsedGoodreadsBook,
  aliases?: AuthorAliases
): Promise<GoodreadsBookMatch | null> {
  const isbn = book.isbn13 ?? book.isbn;
  if (!isbn) return null;

  let resolved: Awaited<ReturnType<typeof resolveBookByIsbn>> = null;
  try {
    resolved = await resolveBookByIsbn(isbn);
  } catch {
    resolved = null;
  }
  if (!resolved?.workId) return null;

  let details: BookDetails | null = null;
  try {
    details = await getBookDetails(resolved.workId);
  } catch {
    details = null;
  }

  const authors =
    details && details.authors.length > 0 ? details.authors : resolved.authors;
  const authorIds =
    details?.authorDetails?.map((a) => a.id).filter(Boolean) ?? [];
  const candidateTitle = details?.title || resolved.title || "";
  // ISBN lookups occasionally resolve to an unrelated work (bad OL mappings).
  if (!isPlausibleIsbnMatch(book, candidateTitle, authors, authorIds, aliases)) return null;
  return {
    source: "openlibrary",
    tier: 1,
    workId: resolved.workId,
    title: candidateTitle || book.title,
    authors,
    authorIds,
    year: details?.firstPublishYear ?? book.yearPublished ?? null,
    overview: details?.overview ?? "",
    genres: details?.genres?.length ? details.genres : ["Fiction"],
    themes: details?.themes ?? [],
    coverUrl: details?.coverImage || resolved.coverImage || null,
    editionId: resolved.editionId ?? null,
    isbn,
    bookFormat: resolved.bookFormat ?? null,
    editionTitle: null,
    pageCount: details?.pageCount ?? resolved.pageCount ?? null,
    publishers: details?.publishers ?? [],
    publishDate: details?.publishDate ?? null,
    rating: details && details.rating > 0 ? details.rating : null,
  };
}

async function matchByTitleAuthor(
  book: ParsedGoodreadsBook,
  aliases?: AuthorAliases
): Promise<GoodreadsBookMatch | null> {
  const title = book.cleanTitle || book.title;
  const authorQueries = Array.from(
    new Set(
      [cleanQueryAuthor(book.author), stripMiddleInitials(cleanQueryAuthor(book.author))].filter(
        Boolean
      )
    )
  );
  const titleVariants = titleSearchVariants(title);

  for (const variant of titleVariants.slice(0, 3)) {
    const queryTokens = normalizeTitleForCompare(variant);
    if (queryTokens.length === 0) continue;

    for (const aq of authorQueries) {
      try {
        const candidates = await searchBooksByTitleAuthor(variant, aq, 8);
        const picked = pickVerifiedBook(candidates, book, queryTokens, aliases, true);
        if (picked) return bookItemToMatch(picked, 2);
      } catch {
        // try next author variant
      }
    }
  }

  const queryTokens = normalizeTitleForCompare(title);
  const aq = authorQueries[0] || book.author;
  try {
    const res = await searchBooks(`${titleVariants[0] || title} ${aq}`.trim(), 1, 8, {
      language: "any",
    });
    const picked = pickVerifiedBook(res.items, book, queryTokens, aliases, true);
    if (picked) return bookItemToMatch(picked, 2);
  } catch {
    // unmatched
  }
  return null;
}

/**
 * Search Open Library using an authoritative or bridged English/original title.
 * Title variants handle subtitles, slash-joined titles, trailing volume notes
 * and edition notes.
 */
async function matchByOriginalTitle(
  originalTitle: string,
  book: ParsedGoodreadsBook,
  aliases?: AuthorAliases
): Promise<GoodreadsBookMatch | null> {
  const variants = titleSearchVariants(originalTitle);
  if (variants.length === 0) return null;
  const authorQuery = cleanQueryAuthor(book.author);
  const authorQueries = Array.from(
    new Set([authorQuery, stripMiddleInitials(authorQuery)].filter(Boolean))
  );
  const hasAuthor = authorQueries.length > 0;

  for (const variant of variants) {
    const queryTokens = normalizeTitleForCompare(variant);
    if (queryTokens.length === 0) continue;

    for (const aq of authorQueries) {
      try {
        const items = await searchBooksByTitleAuthor(variant, aq, 8);
        const picked = pickOriginalTitleBook(items, queryTokens, book, true, aliases);
        if (picked) return bookItemToMatch(picked, 3);
      } catch {
        // try next variant
      }
    }
    try {
      const items = await searchBooksByTitle(variant, 8);
      const picked = pickOriginalTitleBook(items, queryTokens, book, hasAuthor, aliases);
      if (picked) return bookItemToMatch(picked, 3);
    } catch {
      // try the next variant
    }
  }

  // Free-text fallback for titles Open Library indexes loosely (e.g. Osho books
  // or cross-script works like Dostoevsky). Requires strict author + non-generic
  // title overlap.
  for (const variant of variants.slice(0, 2)) {
    const queryTokens = normalizeTitleForCompare(variant);
    if (queryTokens.length === 0) continue;
    try {
      const query = `${variant} ${hasAuthor ? authorQueries[0] : ""}`.trim();
      const res = await searchBooks(query, 1, 8, { language: "any" });
      const picked =
        pickOriginalTitleBook(res.items, queryTokens, book, hasAuthor, aliases) ??
        pickVerifiedBook(res.items, book, queryTokens, aliases, true);
      if (picked) return bookItemToMatch(picked, 3);
    } catch {
      // unmatched
    }
  }
  return null;
}

/**
 * Light throttle + cache for Arabic Wikipedia API calls so importing large
 * Goodreads CSVs never triggers Wikimedia HTTP 429 rate limits.
 */
const arWikiCache = new Map<string, string | null>();
let lastArWikiCallAt = 0;
let arWikiQueue: Promise<unknown> = Promise.resolve();

async function fetchArWikiJson(url: string): Promise<unknown> {
  const run = async (): Promise<unknown> => {
    const gap = 350 - (Date.now() - lastArWikiCallAt);
    if (gap > 0) await new Promise((r) => setTimeout(r, gap));
    lastArWikiCallAt = Date.now();
    try {
      const res = await fetch(url);
      if (res.status === 429) {
        await new Promise((r) => setTimeout(r, 1200));
        lastArWikiCallAt = Date.now();
        const retry = await fetch(url);
        return retry.ok ? await retry.json() : null;
      }
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  };
  const next = arWikiQueue.then(run, run);
  arWikiQueue = next.catch(() => { });
  return next;
}

/**
 * Use Arabic Wikipedia interwiki langlinks (`ar` -> `en`) to recover the
 * canonical English title of translated books (e.g. "كائن لا تُحتمل خفته" ->
 * "The Unbearable Lightness of Being", "بريدا" -> "Brida"). Uses public
 * Wikimedia API with CORS (`origin=*`). Rejects articles matching the author.
 */
async function lookupArabicWikipediaEnglishTitle(
  rawTitle: string,
  book: ParsedGoodreadsBook,
  aliases?: AuthorAliases
): Promise<string | null> {
  const baseTitle = titleSearchVariants(rawTitle)[0] || rawTitle.trim();
  if (!baseTitle) return null;
  const cacheKey = `${normalizeTitleForCompare(baseTitle).join(" ")}::${normalizeAuthorKey(book.author)}`;
  if (arWikiCache.has(cacheKey)) return arWikiCache.get(cacheKey) ?? null;

  const isAuthorArticle = (enTitle: string) =>
    candidateMatchesAuthor(book, [enTitle], [], aliases);

  const cleanWikiTitle = (t: string) =>
    t.replace(/\s*\([^)]*(novel|book|novella|essay|play|story|memoir|poem|film)\)\s*$/i, "")
      .replace(/\s*\([^)]*\)\s*$/, "")
      .trim();

  // 1. Exact article title
  const exactUrl = `https://ar.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(baseTitle)}&prop=langlinks&lllang=en&redirects=1&format=json&origin=*`;
  const exactData = (await fetchArWikiJson(exactUrl)) as {
    query?: { pages?: Record<string, { langlinks?: Array<{ "*": string }> }> };
  } | null;
  const exactPages = Object.values(exactData?.query?.pages || {});
  const exactEn = exactPages.find((p) => p.langlinks?.[0]?.["*"])?.langlinks?.[0]?.["*"];
  if (exactEn && !isAuthorArticle(exactEn)) {
    const cleaned = cleanWikiTitle(exactEn);
    if (cleaned) {
      arWikiCache.set(cacheKey, cleaned);
      return cleaned;
    }
  }

  // 2. Single-round-trip generator=search + langlinks (book/novel disambiguation)
  const qTokens = normalizeTitleForCompare(baseTitle);
  for (const suffix of ["رواية", "كتاب"]) {
    const genUrl = `https://ar.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(`${baseTitle} ${suffix}`)}&gsrlimit=4&prop=langlinks&lllang=en&redirects=1&format=json&origin=*`;
    const genData = (await fetchArWikiJson(genUrl)) as {
      query?: {
        pages?: Record<string, { index?: number; title?: string; langlinks?: Array<{ "*": string }> }>;
      };
    } | null;
    const pages = Object.values(genData?.query?.pages || {}).sort(
      (a, b) => (a.index ?? 99) - (b.index ?? 99)
    );
    if (pages.length === 0) continue;
    for (const p of pages) {
      const hTitle = p.title || "";
      const hTokens = normalizeTitleForCompare(hTitle);
      if (qTokens.length === 0 || hTokens.length === 0) continue;
      // Prefer articles whose Arabic title shares significant words with the
      // query (handles synonym leads like "كائن لا تُحتمل خفته" vs Wikipedia's
      // "وجود لا تحتمل خفته").
      const shared = qTokens.filter((qt) => hTokens.includes(qt)).length;
      const minShared = Math.min(2, qTokens.length);
      if (shared < minShared || shared / qTokens.length < 0.5) continue;
      const en = p.langlinks?.[0]?.["*"];
      if (en && !isAuthorArticle(en)) {
        const cleaned = cleanWikiTitle(en);
        if (cleaned) {
          arWikiCache.set(cacheKey, cleaned);
          return cleaned;
        }
      }
    }
  }

  arWikiCache.set(cacheKey, null);
  return null;
}

/**
 * Fallback lookup by verified author + original publication year (with optional
 * ±2 year tolerance for translation publication lag like Tarkovsky's
 * "Sculpting in Time": CSV 1984 vs OL 1986).
 */
async function matchByAuthorAndYear(
  book: ParsedGoodreadsBook,
  aliases: AuthorAliases | undefined,
  hintTitles: string[],
  allowTolerance: boolean
): Promise<GoodreadsBookMatch | null> {
  const origYear = book.originalPublicationYear;
  const authorQuery = cleanQueryAuthor(book.author);
  if (!authorQuery || !origYear || origYear <= 1000) return null;
  const stripped = stripMiddleInitials(authorQuery);
  const authorQueries = Array.from(new Set([stripped || authorQuery, authorQuery]));
  const yearOffsets = allowTolerance ? [0, -1, 1, -2, 2] : [0];
  const hintTokenLists = hintTitles
    .map((t) => normalizeTitleForCompare(t))
    .filter((tl) => tl.length > 0);

  for (const offset of yearOffsets) {
    const year = origYear + offset;
    let hits: BookItem[] = [];
    for (const aq of authorQueries) {
      hits = await searchBooksByAuthorAndYear(aq, year, 12);
      if (hits.length > 0) break;
    }
    const verified = hits.filter(
      (c) =>
        candidateMatchesAuthor(book, c.authors, c.authorIds ?? [], aliases) &&
        !isDerivativeBookTitle(c.title)
    );
    if (verified.length === 0) continue;

    // 1. Prefer meaningful non-generic title overlap with Wikipedia/translated title
    if (hintTokenLists.length > 0) {
      const overlapping = verified
        .filter((c) => {
          const ct = normalizeTitleForCompare(c.title);
          return hintTokenLists.some(
            (ht) => titleTokensMatch(ht, ct) || hasSignificantTitleOverlap(ht, ct)
          );
        })
        .sort((a, b) => (b.editionCount ?? 0) - (a.editionCount ?? 0));
      if (overlapping.length > 0) {
        return bookItemToMatch(overlapping[0], 3);
      }
    }

    // 2. Unambiguous single non-derivative work by that author in that year
    if (verified.length === 1) {
      return bookItemToMatch(verified[0], 3);
    }

    // 3. Overwhelmingly dominant canonical work (only on exact original year)
    // e.g. Fernando Pessoa 1982: Livro do Desassossego (ed:85 vs next ed:3)
    if (offset === 0) {
      const sorted = [...verified].sort(
        (a, b) => (b.editionCount ?? 0) - (a.editionCount ?? 0)
      );
      const top = sorted[0];
      const second = sorted[1];
      const topEd = top?.editionCount ?? 0;
      const secondEd = second?.editionCount ?? 0;
      if (top && topEd >= 20 && topEd >= Math.max(1, secondEd) * 5) {
        return bookItemToMatch(top, 3);
      }
    }
  }
  return null;
}

const goodreadsMetadataCache = new Map<string, GoodreadsBookMetadata | null>();

async function defaultLookupMetadata(
  bookId: string
): Promise<GoodreadsBookMetadata | null> {
  const id = bookId.trim();
  if (!/^\d+$/.test(id)) return null;
  if (goodreadsMetadataCache.has(id)) {
    return goodreadsMetadataCache.get(id) ?? null;
  }
  let result: GoodreadsBookMetadata | null = null;
  try {
    result = await api.fetchGoodreadsBookMetadata(id);
  } catch {
    result = null;
  }
  const clean = result && result.title ? result : null;
  goodreadsMetadataCache.set(id, clean);
  return clean;
}

/** Clear cached Goodreads page metadata, author aliases, and wiki lookups (tests / probe runs). */
export function clearGoodreadsMetadataCache() {
  goodreadsMetadataCache.clear();
  authorAliasCache.clear();
  arWikiCache.clear();
}

/** True when an Open Library match already has the fields Goodreads adds. */
function matchHasGoodreadsFields(match: GoodreadsBookMatch): boolean {
  return Boolean(
    match.coverUrl &&
    match.overview &&
    match.pageCount &&
    match.publishers.length > 0
  );
}

/** Fill fields Open Library lacked with the row's exact Goodreads edition. */
function enrichMatchWithMetadata(
  match: GoodreadsBookMatch,
  meta: GoodreadsBookMetadata,
  book: ParsedGoodreadsBook
): GoodreadsBookMatch {
  const hasRealGenres =
    match.genres.length > 1 ||
    (match.genres.length === 1 && match.genres[0] !== "Fiction");
  return {
    ...match,
    authors: resolveMatchAuthors(book, meta.authors, meta.translators, match.authors),
    overview: match.overview || meta.description || "",
    coverUrl: match.coverUrl || meta.coverUrl,
    pageCount: match.pageCount ?? meta.pageCount ?? null,
    publishers:
      match.publishers.length > 0
        ? match.publishers
        : meta.publisher
          ? [meta.publisher]
          : [],
    publishDate: match.publishDate ?? meta.publishedAt ?? null,
    rating: match.rating ?? meta.rating ?? null,
    isbn: match.isbn ?? meta.isbn13 ?? meta.isbn ?? null,
    bookFormat: match.bookFormat ?? normalizeBookFormat(meta.format),
    genres:
      hasRealGenres || meta.genres.length === 0 ? match.genres : meta.genres,
  };
}

/** Build a match directly from the row's Goodreads edition page. */
function goodreadsMetadataToMatch(
  meta: GoodreadsBookMetadata,
  book: ParsedGoodreadsBook
): GoodreadsBookMatch {
  const authors = resolveMatchAuthors(book, meta.authors, meta.translators);
  const yearMatch = meta.publishedAt?.match(/^(\d{4})/);
  const workId = meta.workId
    ? `goodreads-work:${meta.workId}`
    : `goodreads-book:${meta.bookId}`;
  return {
    source: "goodreads",
    tier: 4,
    workId,
    title: meta.titleComplete?.trim() || meta.title,
    authors,
    year: yearMatch ? Number(yearMatch[1]) : book.yearPublished ?? null,
    overview: meta.description ?? "",
    genres: meta.genres.length > 0 ? meta.genres : ["Fiction"],
    themes: [],
    coverUrl: meta.coverUrl,
    editionId: `goodreads:${meta.bookId}`,
    isbn: meta.isbn13 ?? meta.isbn ?? book.isbn13 ?? book.isbn ?? null,
    bookFormat:
      normalizeBookFormat(meta.format) ?? normalizeBookFormat(book.binding),
    editionTitle: book.title || meta.title,
    pageCount: meta.pageCount ?? book.pageCount ?? null,
    publishers: meta.publisher
      ? [meta.publisher]
      : book.publisher
        ? [book.publisher]
        : [],
    publishDate:
      meta.publishedAt ??
      (book.yearPublished ? String(book.yearPublished) : null),
    rating: meta.rating,
  };
}

/** Apply CSV-first author rules to a match that wasn't enriched. */
function withResolvedAuthors(
  match: GoodreadsBookMatch,
  book: ParsedGoodreadsBook
): GoodreadsBookMatch {
  return {
    ...match,
    authors: resolveMatchAuthors(book, undefined, undefined, match.authors),
  };
}

export interface GoodreadsMatchOptions {
  /** Override the Goodreads page metadata lookup (tests / custom hosts). */
  lookupMetadata?: (bookId: string) => Promise<GoodreadsBookMetadata | null>;
}

/**
 * Resolve one Goodreads row.
 * 1. ISBN -> Open Library (validated).
 * 2. Open Library title + author search (Latin rows first).
 * 3. Goodreads work original title -> Open Library.
 * 4. The row's own Goodreads edition page (full metadata, works for any
 *    language even when Open Library has no record).
 * Open Library matches missing cover/overview/pages/publisher are enriched
 * from the Goodreads edition page.
 */
export async function matchGoodreadsBook(
  book: ParsedGoodreadsBook,
  options?: GoodreadsMatchOptions
): Promise<GoodreadsBookMatch | null> {
  const lookupMetadata = options?.lookupMetadata ?? defaultLookupMetadata;
  let metadataLoaded = false;
  let metadata: GoodreadsBookMetadata | null = null;
  const loadMetadata = async (): Promise<GoodreadsBookMetadata | null> => {
    if (metadataLoaded) return metadata;
    metadataLoaded = true;
    try {
      metadata = await lookupMetadata(book.bookId);
    } catch {
      metadata = null;
    }
    return metadata;
  };

  const aliases = await resolveAuthorAliases(book.author);

  // 1. ISBN (validated so bad OL mappings are rejected).
  try {
    const byIsbn = await matchByIsbn(book, aliases);
    if (byIsbn) {
      if (matchHasGoodreadsFields(byIsbn)) return withResolvedAuthors(byIsbn, book);
      const meta = await loadMetadata();
      return meta
        ? enrichMatchWithMetadata(byIsbn, meta, book)
        : withResolvedAuthors(byIsbn, book);
    }
  } catch {
    // continue to next tier
  }

  const nonLatin = isNonLatinText(book.title) || isNonLatinText(book.author);

  // 2. Open Library title + author search for Latin-script rows (plus unique
  // author + originalPublicationYear fallback for translated works like
  // "The Last Messiah" -> "Den sidste Messias").
  if (!nonLatin) {
    const byTitleAuthor = await matchByTitleAuthor(book, aliases);
    if (byTitleAuthor) {
      if (matchHasGoodreadsFields(byTitleAuthor)) {
        return withResolvedAuthors(byTitleAuthor, book);
      }
      const meta = await loadMetadata();
      return meta
        ? enrichMatchWithMetadata(byTitleAuthor, meta, book)
        : withResolvedAuthors(byTitleAuthor, book);
    }

    try {
      const byYear = await matchByAuthorAndYear(
        book,
        aliases,
        [book.cleanTitle || book.title],
        false
      );
      if (byYear) {
        return withResolvedAuthors(byYear, book);
      }
    } catch {
      // continue to next tier
    }
  }

  // 3. Goodreads original title -> Open Library (bridges translated editions).
  const meta = await loadMetadata();
  if (meta?.originalTitle) {
    try {
      const byOriginalTitle = await matchByOriginalTitle(meta.originalTitle, book, aliases);
      if (byOriginalTitle) {
        return enrichMatchWithMetadata(byOriginalTitle, meta, book);
      }
    } catch {
      // continue to next tier
    }
  }

  // 3b. Non-Latin / Arabic bridge:
  // (a) Arabic Wikipedia interwiki en-title -> Open Library (canonical!)
  // (b) Machine translation -> Open Library with strict author/alias verification
  // (c) Verified author + originalPublicationYear (±2 tolerance)
  if (nonLatin) {
    const rawTitle = (book.cleanTitle || book.title).trim();
    const hintTitles: string[] = [];

    if (/[\u0600-\u06FF]/.test(rawTitle)) {
      try {
        const wikiEnTitle = await lookupArabicWikipediaEnglishTitle(rawTitle, book, aliases);
        if (wikiEnTitle) {
          hintTitles.push(wikiEnTitle);
          const byWiki = await matchByOriginalTitle(wikiEnTitle, book, aliases);
          if (byWiki) {
            return meta
              ? enrichMatchWithMetadata(byWiki, meta, book)
              : withResolvedAuthors(byWiki, book);
          }
        }
      } catch {
        // continue to machine translation
      }
    }

    try {
      if (rawTitle) {
        const trRes = await fetch(
          `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=en&dt=t&q=${encodeURIComponent(rawTitle)}`,
        ).catch(() => null);
        if (trRes && trRes.ok) {
          const trJson = (await trRes.json()) as unknown;
          const translated = Array.isArray(trJson) && Array.isArray(trJson[0])
            ? (trJson[0] as Array<unknown[]>)
              .map((seg) => (typeof seg?.[0] === "string" ? seg[0] : ""))
              .join("")
              .trim()
            : "";
          if (translated && translated.toLowerCase() !== rawTitle.toLowerCase()) {
            hintTitles.push(translated);
            const byTranslated = await matchByOriginalTitle(translated, book, aliases);
            if (byTranslated) {
              return meta
                ? enrichMatchWithMetadata(byTranslated, meta, book)
                : withResolvedAuthors(byTranslated, book);
            }
          }
        }
      }
    } catch {
      // continue to author+year fallback
    }

    try {
      const byYear = await matchByAuthorAndYear(book, aliases, hintTitles, true);
      if (byYear) {
        return meta
          ? enrichMatchWithMetadata(byYear, meta, book)
          : withResolvedAuthors(byYear, book);
      }
    } catch {
      // continue to next tier
    }

    try {
      const byTitleAuthor = await matchByTitleAuthor(book, aliases);
      if (byTitleAuthor) {
        return meta
          ? enrichMatchWithMetadata(byTitleAuthor, meta, book)
          : withResolvedAuthors(byTitleAuthor, book);
      }
    } catch {
      // continue to next tier
    }
  }

  // 4. Direct match from the row's Goodreads edition page.
  if (meta) return goodreadsMetadataToMatch(meta, book);
  return null;
}

/** Convert a match + CSV row into the track_book payload; CSV edition data wins. */
export function toTrackBookInput(
  book: ParsedGoodreadsBook,
  match: GoodreadsBookMatch
): TrackBookInput {
  const authors = resolveAuthors(book, match.authors, []);
  const publisher = book.publisher?.trim();
  const pageCount = book.pageCount ?? match.pageCount ?? null;
  const bookFormat =
    normalizeBookFormat(book.binding) ?? match.bookFormat ?? null;
  const isbn = book.isbn13 ?? book.isbn ?? match.isbn ?? null;
  const publishDate = book.yearPublished
    ? String(book.yearPublished)
    : match.publishDate ?? null;
  const plannedPriority: PlannedPriority | null =
    book.status === "planned" ? book.plannedPriority ?? null : null;
  // Read books with a known page count should show as finished in the reader.
  const currentPage =
    book.status === "completed" && pageCount && pageCount > 0 ? pageCount : null;

  return {
    work_id: match.workId,
    title: match.title || book.cleanTitle || book.title,
    authors,
    author_ids: match.authorIds?.length ? match.authorIds : null,
    year: book.yearPublished ?? match.year ?? null,
    overview: match.overview || null,
    genres: match.genres.length > 0 ? match.genres : ["Fiction"],
    themes: match.themes,
    rating: match.rating,
    cover_url: match.coverUrl,
    edition_id: match.editionId,
    isbn,
    book_format: bookFormat,
    edition_title: book.title || match.editionTitle || null,
    page_count: pageCount,
    publishers: publisher ? [publisher] : match.publishers,
    publish_date: publishDate,
    status: book.status,
    want_to_watch: book.status === "planned",
    planned_priority: plannedPriority,
    tier: book.tier ?? null,
    current_page: currentPage,
  };
}

export function hasDiaryEntry(book: ParsedGoodreadsBook): boolean {
  return Boolean(book.dateRead || book.review?.trim());
}

function datePrecisionFor(date: string | undefined): DatePrecision | null {
  if (!date) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return "day";
  if (/^\d{4}-\d{2}$/.test(date)) return "month";
  if (/^\d{4}$/.test(date)) return "year";
  return null;
}

/** Build a diary entry for a Goodreads row with a date read and/or review. */
export function toSaveEntryInput(
  mediaItemId: number,
  book: ParsedGoodreadsBook
): SaveEntryInput | null {
  if (!hasDiaryEntry(book)) return null;
  const review = book.review?.trim() || null;
  return {
    media_item_id: mediaItemId,
    status: book.status,
    logged_date: book.dateRead ?? null,
    date_precision: datePrecisionFor(book.dateRead),
    tier: book.tier ?? null,
    body: review,
    is_review: Boolean(review),
    has_spoilers: false,
  };
}

/** Book cover image URL suitable for preview <img> tags (Open Library fallback). */
export function matchCoverUrl(match: GoodreadsBookMatch): string | null {
  return match.coverUrl;
}

export const GOODREADS_IMPORT_CONCURRENCY = 4;

export async function ensureListForShelf(
  shelfName: string,
  existingLists: Array<{ id: number; name: string; list_type: string }>
): Promise<number> {
  const normalized = shelfName.trim();
  if (!normalized) throw new Error("Shelf name is empty");
  const found = existingLists.find(
    (list) =>
      list.list_type === "media" &&
      list.name.trim().toLowerCase() === normalized.toLowerCase()
  );
  if (found) return found.id;
  const created = await api.createCustomList({
    name: normalized,
    listMode: "standard",
    listType: "media",
  });
  existingLists.push({
    id: created.id,
    name: created.name,
    list_type: created.list_type,
  });
  return created.id;
}

export async function addBookToShelfList(listId: number, mediaItemId: number) {
  await api.addItemsToList(listId, [{ media_item_id: mediaItemId }]);
}
