export interface OpenLibraryDoc {
  key: string; // e.g. "/works/OL45883W"
  title: string;
  author_name?: string[];
  author_key?: string[];
  first_publish_year?: number;
  cover_i?: number;
  isbn?: string[];
  subject?: string[];
  number_of_pages_median?: number;
  ratings_average?: number;
  ratings_count?: number;
  edition_count?: number;
  language?: string[];
  publisher?: string[];
  first_sentence?: string[] | { value: string };
}

export interface OpenLibraryWorkDetails {
  key: string;
  title: string;
  description?: string | { type: string; value: string };
  covers?: number[];
  subjects?: string[];
  first_publish_date?: string;
  authors?: Array<{ author: { key: string }; type?: { key: string } }>;
}

export interface BookAuthor {
  id: string; // e.g. "OL21594A"
  name: string;
  alternateNames?: string[];
  birthDate?: string;
  deathDate?: string;
  bio?: string;
  photoUrl?: string | null;
}

export interface BookItem {
  id: string; // e.g. "OL45883W"
  title: string;
  authors: string[];
  authorIds?: string[];
  authorDetails?: BookAuthor[];
  author?: string;
  firstPublishYear: number | null;
  releaseDate?: string | null;
  coverImage: string | null;
  rating: number; // 0-10 scale
  ratingsCount: number;
  editionCount?: number;
  pageCount: number | null;
  genres: string[];
  themes: string[];
  overview: string;
  mediaType: "book";
}

export interface BookDetails extends BookItem {
  description: string;
  descriptionRaw: string;
  publishers: string[];
  publishDate: string | null;
  isbn: string | null;
  subjects: string[];
  covers: string[];
}

export interface BookEditionItem {
  editionId: string; // e.g. "OL7353617M"
  workId: string; // e.g. "OL45883W"
  title: string;
  isbn10?: string | null;
  isbn13?: string | null;
  publishers?: string[];
  publishDate?: string | null;
  pageCount?: number | null;
  isPageCountEstimated?: boolean;
  coverImage?: string | null;
  format?: string | null; // "Paperback" | "Hardcover" | "E-Book" | "Audiobook"
  language?: string | null;
}
