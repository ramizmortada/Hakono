import { useEffect, useState } from "react";

export interface BookLanguageOption {
  code: string; // Open Library 3-letter code
  label: string;
}

export const BOOK_LANGUAGE_PREF_OPTIONS: BookLanguageOption[] = [
  { code: "eng", label: "English" },
  { code: "ara", label: "Arabic" },
  { code: "fre", label: "French" },
  { code: "spa", label: "Spanish" },
  { code: "ger", label: "German" },
  { code: "por", label: "Portuguese" },
  { code: "ita", label: "Italian" },
  { code: "rus", label: "Russian" },
  { code: "jpn", label: "Japanese" },
  { code: "chi", label: "Chinese" },
  { code: "kor", label: "Korean" },
  { code: "tur", label: "Turkish" },
  { code: "dut", label: "Dutch" },
  { code: "pol", label: "Polish" },
  { code: "swe", label: "Swedish" },
];

export interface BookLanguagePrefs {
  primaryLanguage: string; // OL 3-letter code (default "eng")
  secondaryLanguage: string; // OL 3-letter code or "none" (default "ara")
}

const STORAGE_KEY = "watchflow_book_language_prefs";
const EVENT_NAME = "watchflow-book-language-prefs-changed";

export const DEFAULT_BOOK_LANGUAGE_PREFS: BookLanguagePrefs = {
  primaryLanguage: "eng",
  secondaryLanguage: "ara",
};

export function getBookLanguagePrefs(): BookLanguagePrefs {
  if (typeof window === "undefined") return DEFAULT_BOOK_LANGUAGE_PREFS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_BOOK_LANGUAGE_PREFS;
    const parsed = JSON.parse(raw) as Partial<BookLanguagePrefs>;
    return {
      primaryLanguage:
        typeof parsed.primaryLanguage === "string" && parsed.primaryLanguage.trim()
          ? parsed.primaryLanguage.trim().toLowerCase()
          : DEFAULT_BOOK_LANGUAGE_PREFS.primaryLanguage,
      secondaryLanguage:
        typeof parsed.secondaryLanguage === "string" && parsed.secondaryLanguage.trim()
          ? parsed.secondaryLanguage.trim().toLowerCase()
          : DEFAULT_BOOK_LANGUAGE_PREFS.secondaryLanguage,
    };
  } catch {
    return DEFAULT_BOOK_LANGUAGE_PREFS;
  }
}

export function setBookLanguagePrefs(next: BookLanguagePrefs): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: next }));
  } catch {
    // ignore storage errors
  }
}

export function getAllowedBookLanguages(
  prefs: BookLanguagePrefs = getBookLanguagePrefs(),
): string[] {
  const langs: string[] = [];
  if (prefs.primaryLanguage && prefs.primaryLanguage !== "none") {
    langs.push(prefs.primaryLanguage);
  }
  if (
    prefs.secondaryLanguage &&
    prefs.secondaryLanguage !== "none" &&
    !langs.includes(prefs.secondaryLanguage)
  ) {
    langs.push(prefs.secondaryLanguage);
  }
  return langs.length > 0 ? langs : ["eng"];
}

export function useBookLanguagePrefs(): [
  BookLanguagePrefs,
  (next: BookLanguagePrefs) => void,
] {
  const [prefs, setPrefs] = useState<BookLanguagePrefs>(() => getBookLanguagePrefs());

  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<BookLanguagePrefs>).detail;
      if (detail) setPrefs(detail);
      else setPrefs(getBookLanguagePrefs());
    };
    window.addEventListener(EVENT_NAME, onChange);
    return () => window.removeEventListener(EVENT_NAME, onChange);
  }, []);

  const update = (next: BookLanguagePrefs) => {
    setPrefs(next);
    setBookLanguagePrefs(next);
  };

  return [prefs, update];
}
