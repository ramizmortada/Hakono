use regex::Regex;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedMedia {
    pub title: String,
    pub year: Option<i32>,
    pub season: Option<i32>,
    pub episode: Option<i32>,
    pub resolution: Option<String>,
    pub media_type: String, // "movie" | "tv"
}

fn sxx_exx_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:^|[.\s_\-\[])s(\d{1,2})[.\s_\-]?e(\d{1,3})(?:[.\s_\-\]]|$)").unwrap()
    })
}

fn nxn_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)(?:^|[.\s_\-])(\d{1,2})x(\d{1,3})(?:[.\s_\-]|$)").unwrap())
}

fn ep_only_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:^|[.\s_\-])(?:ep(?:isode)?|e)[.\s_\-]?(\d{1,3})(?:[.\s_\-]|$)")
            .unwrap()
    })
}

fn leading_num_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(\d{1,3})(?:[.\s_\-]+|$)").unwrap())
}

fn year_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:^|[.\s_\-\(\[])((?:19|20)\d{2})(?:[.\s_\-\)\]]|$)").unwrap()
    })
}

fn res_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)(2160p|4k|uhd|1080p|720p|480p)").unwrap())
}

fn junk_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:\b|[-_])(2160p|4k|uhd|1080p|720p|480p|bluray|blu-ray|bdrip|brrip|webrip|web-dl|webdl|hdtv|dvdrip|remux|x264|x265|h264|h265|hevc|av1|aac|ac3|dts|atmos|truehd|10bit|hdr|hdr10|dv|remastered|extended|unrated|directors\.cut|proper|repack|cd\s*\d+|part[\s._-]*\d+|pt[\s._-]*\d+|disc[\s._-]*\d+)(?:\b|$)").unwrap()
    })
}

fn leading_site_prefix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^(?:\[[^\]]+\]\s*[-–—]?\s*|www\.[a-z0-9.-]+\.[a-z]{2,}\s*[-–—]?\s*)+")
            .unwrap()
    })
}

fn tv_folder_junk_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:^|[.\s_-])(?:seasons?[\s._-]*\d{1,2}|s\d{1,2}|complete|mp4|mkv|avi)\b")
            .unwrap()
    })
}

fn season_folder_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^(?:season|s|series|specials|extras|ova)[\s._-]*(\d{1,2})?$").unwrap()
    })
}

pub fn is_video_file(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    matches!(
        ext.to_lowercase().as_str(),
        "mkv" | "mp4" | "avi" | "mov" | "m4v" | "wmv" | "webm"
    )
}

pub fn is_sample_or_trailer(path: &Path, size_bytes: u64) -> bool {
    let name = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    if name == "sample"
        || name.ends_with("-sample")
        || name.ends_with(".sample")
        || name.contains("trailer")
    {
        return true;
    }
    // Only skip tiny clips (< 5 MB) as samples; short TV episodes can be 10-25 MB.
    size_bytes > 0 && size_bytes < 5 * 1024 * 1024
}

pub fn detect_subtitles(video_path: &Path) -> bool {
    let Some(parent) = video_path.parent() else {
        return false;
    };
    let stem = video_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();

    let sub_exts = ["srt", "ass", "ssa", "sub", "vtt"];
    if let Ok(entries) = std::fs::read_dir(parent) {
        for entry in entries.flatten() {
            let p = entry.path();
            if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
                if sub_exts.contains(&ext.to_lowercase().as_str()) {
                    let sub_stem = p
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("")
                        .to_lowercase();
                    if sub_stem.starts_with(&stem) || sub_stem == stem {
                        return true;
                    }
                }
            }
        }
    }
    false
}

pub fn parse_media_path(path: &Path, root_folder: &Path, folder_hint: &str) -> ParsedMedia {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Unknown");

    let resolution = res_re().captures(stem).map(|c| {
        let r = c[1].to_uppercase();
        if r == "4K" || r == "UHD" || r == "2160P" {
            "4K".to_string()
        } else {
            r.to_lowercase()
        }
    });

    // If folder is explicitly marked as movies, never classify as TV
    if folder_hint == "movie" {
        let had_site_prefix = leading_site_prefix_re().is_match(stem);
        let (file_title, file_year) = extract_title_and_year(stem);

        // If the immediate parent folder is a dedicated movie folder (e.g. "Blow-Up (1966)" or
        // "Angel.Dust.1994.DVDRip.XviD-iLS"), prefer it when it contains a year or when the filename
        // has torrent site junk.
        if let Some(parent) = path.parent() {
            if parent != root_folder {
                if let Some(parent_name) = parent.file_name().and_then(|n| n.to_str()) {
                    let (dir_title, dir_year) = extract_title_and_year(parent_name);
                    if dir_year.is_some() || had_site_prefix {
                        return ParsedMedia {
                            title: dir_title,
                            year: dir_year.or(file_year),
                            season: None,
                            episode: None,
                            resolution,
                            media_type: "movie".to_string(),
                        };
                    }
                }
            }
        }

        return ParsedMedia {
            title: file_title,
            year: file_year,
            season: None,
            episode: None,
            resolution,
            media_type: "movie".to_string(),
        };
    }

    // Detect TV episode markers
    let mut season: Option<i32> = None;
    let mut episode: Option<i32> = None;
    let mut cut_index: Option<usize> = None;

    if let Some(caps) = sxx_exx_re().captures(stem) {
        season = caps.get(1).and_then(|m| m.as_str().parse().ok());
        episode = caps.get(2).and_then(|m| m.as_str().parse().ok());
        cut_index = caps.get(0).map(|m| m.start());
    } else if let Some(caps) = nxn_re().captures(stem) {
        season = caps.get(1).and_then(|m| m.as_str().parse().ok());
        episode = caps.get(2).and_then(|m| m.as_str().parse().ok());
        cut_index = caps.get(0).map(|m| m.start());
    } else if let Some(caps) = ep_only_re().captures(stem) {
        episode = caps.get(1).and_then(|m| m.as_str().parse().ok());
        cut_index = caps.get(0).map(|m| m.start());
    } else if folder_hint == "tv" {
        if let Some(caps) = leading_num_re().captures(stem) {
            episode = caps.get(1).and_then(|m| m.as_str().parse().ok());
            cut_index = Some(0);
        }
    }

    // Check parent folder for Season XX if season is still unknown
    if season.is_none() {
        if let Some(parent_name) = path
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
        {
            if let Some(caps) = season_folder_re().captures(parent_name) {
                season = caps.get(1).and_then(|m| m.as_str().parse().ok());
            }
        }
    }

    let is_tv = folder_hint == "tv" || season.is_some() || episode.is_some();
    let media_type = if is_tv { "tv" } else { "movie" }.to_string();

    if media_type == "tv" {
        if season.is_none() && episode.is_some() {
            season = Some(1);
        }

        // Prefer top-level show folder under root_folder, but if the episode filename itself
        // contains a more complete title that starts with/contains the folder name
        // (e.g. folder "Curb" vs file "Curb.Your.Enthusiasm.S01E01.mkv"), use the filename's title!
        let show_from_folder = infer_show_folder_name(path, root_folder);
        let file_prefix = match cut_index {
            Some(idx) if idx > 0 => Some(stem[..idx].to_string()),
            _ => None,
        };

        let raw_show = match (show_from_folder, file_prefix) {
            (Some(folder_title), Some(f_title)) => {
                let (ft, _) = extract_tv_show_title(&f_title);
                let (dt, _) = extract_tv_show_title(&folder_title);
                if !ft.is_empty()
                    && ft.len() > dt.len()
                    && ft.to_lowercase().contains(&dt.to_lowercase())
                {
                    f_title
                } else {
                    folder_title
                }
            }
            (Some(folder_title), None) => folder_title,
            (None, Some(f_title)) => f_title,
            (None, None) => stem.to_string(),
        };

        let (title, year) = extract_tv_show_title(&raw_show);
        return ParsedMedia {
            title,
            year,
            season,
            episode,
            resolution,
            media_type,
        };
    }

    let (title, year) = extract_title_and_year(stem);
    ParsedMedia {
        title,
        year,
        season: None,
        episode: None,
        resolution,
        media_type,
    }
}

fn infer_show_folder_name(file_path: &Path, root_folder: &Path) -> Option<String> {
    // Walk UP from the video file's immediate parent, skipping any "Season XX" / "Specials" folders.
    // This ensures deeply nested category subfolders (e.g. TV/Anime/Show Name/Season 1/ep.mkv)
    // resolve to "Show Name" rather than "Anime".
    let mut current = file_path.parent()?;
    while current != root_folder {
        let name = current.file_name()?.to_str()?;
        if !season_folder_re().is_match(name) {
            return Some(name.to_string());
        }
        current = current.parent()?;
    }
    None
}

fn extract_tv_show_title(raw: &str) -> (String, Option<i32>) {
    let mut working = raw.to_string();
    if let Some(m) = tv_folder_junk_re().find(&working) {
        if m.start() > 0 {
            working = working[..m.start()].to_string();
        }
    }
    extract_title_and_year(&working)
}

fn extract_title_and_year(raw: &str) -> (String, Option<i32>) {
    let mut working = leading_site_prefix_re().replace(raw.trim(), "").to_string();
    let mut year: Option<i32> = None;

    // Pick the last year match so titles starting with/containing a year (e.g. "1917 (2019)",
    // "Blade Runner 2049 (2017)") keep the year in the title and extract the real release year.
    let all_years: Vec<_> = year_re().captures_iter(&working).collect();
    if let Some(caps) = all_years.last() {
        year = caps.get(1).and_then(|m| m.as_str().parse().ok());
        if let Some(m) = caps.get(0) {
            if m.start() > 0 {
                working = working[..m.start()].to_string();
            }
        }
    }

    if let Some(m) = junk_re().find(&working) {
        if m.start() > 0 {
            working = working[..m.start()].to_string();
        }
    }

    let cleaned = clean_title(&working);
    let title = if cleaned.is_empty() {
        clean_title(raw)
    } else {
        cleaned
    };
    (title, year)
}

fn clean_title(raw: &str) -> String {
    let spaced = raw
        .replace('.', " ")
        .replace('_', " ")
        .replace(['[', ']', '(', ')'], " ");
    let trimmed = spaced.trim_matches(|c: char| c == '-' || c.is_whitespace());
    trimmed.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedBook {
    pub title: String,
    pub author: Option<String>,
    pub year: Option<i32>,
    pub isbn: Option<String>,
    pub file_format: String,
    pub is_audio: bool,
    pub part: Option<i32>,
    /// Parent folder key used to group multi-part audiobook files into a single book.
    pub group_key: Option<String>,
}

const EBOOK_EXTS: &[&str] = &["pdf", "epub", "cbz", "cbr", "mobi", "azw3", "docx", "txt"];
const AUDIOBOOK_EXTS: &[&str] = &["m4b", "mp3", "m4a", "opus", "flac"];

const GENERIC_BOOK_FOLDER_NAMES: &[&str] = &[
    "books",
    "book",
    "audiobooks",
    "audiobook",
    "audio books",
    "audio book",
    "audio",
    "library",
    "library books",
    "my books",
    "ebooks",
    "e-books",
    "ebook",
    "downloads",
    "calibre library",
    "calibre",
    "kindle",
    "audible",
    "reading",
    "read",
    "to read",
    "reading list",
    "documents",
    "docs",
    "epub",
    "pdf",
    "m4b",
    "mp3",
    "files",
];

const GENERIC_BOOK_STEM_TOKENS: &[&str] = &[
    "book",
    "books",
    "ebook",
    "ebooks",
    "audiobook",
    "audiobooks",
    "audio",
    "title",
    "titles",
    "untitled",
    "file",
    "files",
    "track",
    "tracks",
    "copy",
    "final",
    "draft",
    "new",
    "chapter",
    "chapters",
    "part",
    "parts",
    "full",
    "complete",
    "the",
    "of",
    "a",
    "an",
    "read",
    "reading",
    "mp3",
    "m4b",
    "m4a",
    "pdf",
    "epub",
];

const TITLE_LIKE_WORDS: &[&str] = &[
    "a", "an", "the", "of", "and", "or", "to", "in", "on", "for", "with", "from",
    "out", "into", "onto", "over", "under", "about", "after", "before", "by", "at",
    "how", "what", "why", "who", "when", "where", "is", "are", "was", "were", "be",
    "not", "no", "your", "my", "our", "their", "his", "her", "its", "this", "that",
    "these", "those", "as", "but", "if", "then", "than", "so", "up", "down", "off",
    "through", "between", "against", "during", "without", "within", "along", "across",
    "behind", "beyond", "toward", "towards", "upon", "among", "around", "will", "can",
    "could", "should", "would", "must", "may", "might", "do", "does", "did", "have",
    "has", "had", "also", "very", "just", "more", "most", "some", "any", "all",
    "every", "each", "other", "another", "such", "only", "own", "same", "too", "again",
    "further", "once", "here", "there", "now", "it", "we", "you", "they", "he", "she",
];

const AUTHOR_KEYWORDS: &[&str] = &[
    "edition",
    "illustrated",
    "unabridged",
    "abridged",
    "complete",
    "novel",
    "series",
    "book",
    "books",
    "volume",
    "vol",
    "part",
    "translated",
    "translation",
    "revised",
    "anniversary",
    "special",
    "collector",
    "collectors",
    "penguin",
    "reader",
    "large print",
    "audiobook",
    "audio",
    "narrated",
    "box set",
    "boxset",
    "omnibus",
    "collection",
    "stories",
    "trilogy",
    "saga",
    "signed",
    "updated",
    "expanded",
    "international",
];

pub fn is_ebook_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| EBOOK_EXTS.contains(&e.to_lowercase().as_str()))
        .unwrap_or(false)
}

pub fn is_audiobook_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| AUDIOBOOK_EXTS.contains(&e.to_lowercase().as_str()))
        .unwrap_or(false)
}

pub fn is_book_file(path: &Path) -> bool {
    is_ebook_file(path) || is_audiobook_file(path)
}

pub fn book_format_label(ext: &str) -> String {
    let lower = ext.trim_start_matches('.').to_lowercase();
    match lower.as_str() {
        "pdf" => "PDF".to_string(),
        "epub" => "EPUB".to_string(),
        "cbz" => "CBZ".to_string(),
        "cbr" => "CBR".to_string(),
        "mobi" => "MOBI".to_string(),
        "azw3" => "AZW3".to_string(),
        "docx" => "DOCX".to_string(),
        "txt" => "TXT".to_string(),
        "m4b" => "M4B".to_string(),
        "mp3" => "MP3".to_string(),
        "m4a" => "M4A".to_string(),
        "opus" => "OPUS".to_string(),
        "flac" => "FLAC".to_string(),
        "" => "UNKNOWN".to_string(),
        other => other.to_uppercase(),
    }
}

fn isbn_candidate_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:\b97[89][\d\s\-]{9,17}\d\b|\b\d[\d\s\-]{7,13}[\dXx]\b)").unwrap()
    })
}

fn bracket_isbn_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)[\[\(]\s*(?:isbn[\s:#-]*)?([\dXx][\d\s\-]{8,16}[\dXx])\s*[\]\)]").unwrap())
}

fn book_year_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)(?:\(\s*((?:19|20)\d{2})(?:\s*[,;–—-][^()]*)?\s*\)|\[\s*((?:19|20)\d{2})\s*\]|(?:^|[\s._\-])((?:19|20)\d{2})\s*$)",
        )
        .unwrap()
    })
}

fn book_part_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)(?:^|[\s._\-\[\(])(?:chapter|chap|ch|part|pt|track|disc|disk|cd|section|sec|episode|ep|file|فصل|الجزء|جزء)[\s._\-]*0*(\d{1,3})(?:[\s._\-\]\)]|$)",
        )
        .unwrap()
    })
}

fn book_leading_num_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^0*(\d{1,3})(?:[\s._\-]+|$)").unwrap())
}

fn book_dash_split_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\s+[-–—]\s+").unwrap())
}

fn trailing_paren_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(.*?)\s*\(([^()]+)\)\s*$").unwrap())
}

fn empty_brackets_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[\[\(]\s*[\]\)]").unwrap())
}

fn book_site_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)[\[\(]\s*(?:pdfdrive(?:\.com)?|z-?lib(?:rary)?(?:\.\w+)?|libgen(?:\.\w+)?|annas-archive(?:\.\w+)?|knowdemia|epub3?|project gutenberg)\s*[\]\)]",
        )
        .unwrap()
    })
}

fn book_site_suffix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)\s*[-–—]\s*(?:libgen(?:\.\w+)?|z-?lib(?:rary)?(?:\.\w+)?|annas-archive(?:\.\w+)?|pdfdrive(?:\.com)?)(?:\.[a-z]{2,})?\s*$",
        )
        .unwrap()
    })
}

fn book_copy_suffix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)\s*(?:\(\s*\d{1,3}\s*\)|\[\s*\d{1,3}\s*\]|[-–—]?\s*copy(?:\s*\d+)?)\s*$",
        )
        .unwrap()
    })
}

fn book_edition_suffix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)(?:\s*[-–—]?\s*\(?\s*(?:unabridged|abridged)\s*\)?\s*$)|(?:\s*\([^()]*\b(?:edition|translation|translated|audiobook|audio|cover|scanned?|retail|original|english|arabic|french|german|spanish|russian|persian|farsi|urdu|hindi|chinese|japanese|korean)\b[^()]*\)\s*$)",
        )
        .unwrap()
    })
}

fn book_publisher_suffix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)\s*[-–—]\s*(?:[a-z0-9&.'’]+(?:-[a-z0-9&.'’]+)*\s+){0,2}(?:books?|press|publishing|publishers?|editions?|media|publications?|university|inc\.?|ltd\.?|llc)\s*$",
        )
        .unwrap()
    })
}

fn book_by_author_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)\s+by\s+").unwrap())
}

fn strip_book_junk(raw: &str) -> String {
    let mut working = book_site_tag_re().replace_all(raw, " ").to_string();
    for _ in 0..3 {
        let before = working.clone();
        working = book_publisher_suffix_re().replace(&working, "").to_string();
        working = book_site_suffix_re().replace(&working, "").to_string();
        working = book_copy_suffix_re().replace(&working, "").to_string();
        working = working.trim().to_string();
        if working == before {
            break;
        }
    }
    working
}

fn isbn13_valid(digits: &str) -> bool {
    if digits.len() != 13 || !digits.chars().all(|c| c.is_ascii_digit()) {
        return false;
    }
    if !(digits.starts_with("978") || digits.starts_with("979")) {
        return false;
    }
    let sum: u32 = digits
        .chars()
        .take(12)
        .enumerate()
        .map(|(i, c)| c.to_digit(10).unwrap() * if i % 2 == 0 { 1 } else { 3 })
        .sum();
    let check = (10 - (sum % 10)) % 10;
    digits.chars().nth(12).and_then(|c| c.to_digit(10)) == Some(check)
}

fn isbn10_valid(code: &str) -> bool {
    if code.len() != 10 {
        return false;
    }
    let chars: Vec<char> = code.chars().collect();
    let mut sum = 0u32;
    for (i, ch) in chars.iter().take(9).enumerate() {
        match ch.to_digit(10) {
            Some(d) => sum += d * (10 - i as u32),
            None => return false,
        }
    }
    let last = if chars[9].eq_ignore_ascii_case(&'x') {
        10
    } else {
        match chars[9].to_digit(10) {
            Some(d) => d,
            None => return false,
        }
    };
    (sum + last) % 11 == 0
}

fn normalize_isbn_candidate(raw: &str) -> Option<String> {
    let mut s: String = raw
        .chars()
        .filter(|c| c.is_ascii_digit() || c.eq_ignore_ascii_case(&'x'))
        .collect();
    s = s.to_uppercase();
    if s.len() == 13 && isbn13_valid(&s) {
        return Some(s);
    }
    if s.len() == 10 && isbn10_valid(&s) {
        return Some(s);
    }
    None
}

/// Finds the first valid ISBN-10/ISBN-13 in a piece of text.
pub fn extract_isbn(text: &str) -> Option<String> {
    // Prefer explicit bracketed ISBNs (e.g. "[9780141036144]").
    if let Some(caps) = bracket_isbn_re().captures(text) {
        if let Some(m) = caps.get(1) {
            if let Some(isbn) = normalize_isbn_candidate(m.as_str()) {
                return Some(isbn);
            }
        }
    }
    for caps in isbn_candidate_re().captures_iter(text) {
        if let Some(m) = caps.get(0) {
            if let Some(isbn) = normalize_isbn_candidate(m.as_str()) {
                return Some(isbn);
            }
        }
    }
    None
}

fn is_generic_folder_name(name: &str) -> bool {
    let cleaned = name
        .trim()
        .trim_matches(|c: char| c.is_whitespace() || matches!(c, '.' | '_' | '-' | '[' | ']' | '(' | ')'))
        .to_lowercase();
    if cleaned.is_empty() {
        return true;
    }
    if GENERIC_BOOK_FOLDER_NAMES.contains(&cleaned.as_str()) {
        return true;
    }
    // "00-Books", "My_Books_2024", etc.: every non-numeric token is a generic word.
    let tokens: Vec<&str> = cleaned
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty() && !t.chars().all(|c| c.is_ascii_digit()))
        .collect();
    if tokens.is_empty() {
        return true;
    }
    const GENERIC_TOKENS: &[&str] = &[
        "book", "books", "audiobook", "audiobooks", "audio", "library", "ebook", "ebooks",
        "e", "downloads", "download", "documents", "docs", "files", "pdf", "epub", "mp3",
        "m4b", "calibre", "kindle", "audible", "reading", "read", "my", "collection",
    ];
    tokens.iter().all(|t| GENERIC_TOKENS.contains(t))
}

fn clean_book_text(raw: &str) -> String {
    let spaced = raw.replace('_', " ").replace('\u{00A0}', " ");
    let collapsed = spaced.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed
        .trim_matches(|c: char| {
            c.is_whitespace() || matches!(c, '-' | '–' | '—' | ',' | ';' | ':' | '|')
        })
        .trim()
        .to_string()
}

fn looks_like_person_name(raw: &str) -> bool {
    let cleaned = clean_book_text(raw);
    if cleaned.is_empty() || cleaned.len() > 60 {
        return false;
    }
    if cleaned.chars().any(|c| c.is_ascii_digit()) {
        return false;
    }
    if !cleaned.chars().any(|c| c.is_alphabetic()) {
        return false;
    }
    let words: Vec<&str> = cleaned.split_whitespace().collect();
    if words.is_empty() || words.len() > 7 {
        return false;
    }
    let lower = cleaned.to_lowercase();
    for kw in AUTHOR_KEYWORDS {
        if lower == *kw
            || lower.contains(&format!(" {} ", kw))
            || lower.starts_with(&format!("{} ", kw))
            || lower.ends_with(&format!(" {}", kw))
        {
            return false;
        }
    }
    // A person's name is not a sentence/title fragment ("Journeys Out of the Body").
    let words_lc: Vec<String> = lower.split_whitespace().map(String::from).collect();
    if words_lc.iter().any(|w| TITLE_LIKE_WORDS.contains(&w.as_str())) {
        return false;
    }
    true
}

fn extract_book_part(stem: &str) -> Option<i32> {
    if let Some(caps) = book_part_re().captures(stem) {
        if let Some(n) = caps.get(1).and_then(|m| m.as_str().parse::<i32>().ok()) {
            return Some(n);
        }
    }
    if let Some(caps) = book_leading_num_re().captures(stem) {
        if let Some(n) = caps.get(1).and_then(|m| m.as_str().parse::<i32>().ok()) {
            return Some(n);
        }
    }
    None
}

pub(crate) fn is_generic_book_stem(stem: &str) -> bool {
    let lower = stem.to_lowercase();
    let mut cleaned = book_part_re().replace_all(&lower, " ").to_string();
    cleaned = book_leading_num_re().replace(&cleaned, " ").to_string();
    let tokens: Vec<&str> = cleaned
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty())
        .filter(|t| !t.chars().all(|c| c.is_ascii_digit()))
        .collect();
    if tokens.is_empty() {
        return true;
    }
    tokens
        .iter()
        .all(|t| GENERIC_BOOK_STEM_TOKENS.contains(t))
}

/// Parses a single book name (filename stem or folder name) into title/author/year/isbn.
/// Handles "Author - Title (Year)", "Title (Author) [ISBN]" and plain titles.
fn parse_book_name(raw: &str) -> (String, Option<String>, Option<i32>, Option<String>) {
    let original = raw.trim().to_string();
    let mut working = leading_site_prefix_re().replace(&original, "").to_string();
    working = working.trim().to_string();
    if working.is_empty() {
        working = original.clone();
    }
    working = strip_book_junk(&working);
    working = book_edition_suffix_re().replace(&working, " ").to_string();
    working = clean_book_text(&working);
    if working.is_empty() {
        working = original.clone();
    }

    let mut isbn: Option<String> = None;
    if let Some(found) = extract_isbn(&working) {
        isbn = Some(found);
        // Remove the matched ISBN span (and any bracket wrapper that became empty).
        if let Some(caps) = bracket_isbn_re().captures(&working) {
            if let Some(m) = caps.get(1) {
                if normalize_isbn_candidate(m.as_str()).is_some() {
                    if let Some(whole) = caps.get(0) {
                        let start = whole.start();
                        let end = whole.end();
                        working = format!("{} {}", &working[..start], &working[end..]);
                    }
                }
            }
        }
        if working.chars().any(|c| c.is_ascii_digit()) {
            let mut stripped = String::with_capacity(working.len());
            let mut last = 0usize;
            for m in isbn_candidate_re().find_iter(&working) {
                if normalize_isbn_candidate(m.as_str()).is_some() {
                    stripped.push_str(&working[last..m.start()]);
                    last = m.end();
                }
            }
            stripped.push_str(&working[last..]);
            working = stripped;
        }
        working = empty_brackets_re().replace_all(&working, " ").to_string();
    }

    working = strip_book_junk(&working);

    // Year: use the last year marker (in parens/brackets or at the end of the name).
    // Parentheses may also carry publisher info, e.g. "(2019, VIKING)".
    let mut year: Option<i32> = None;
    let year_matches: Vec<_> = book_year_re()
        .captures_iter(&working)
        .filter_map(|c| {
            let m = c.get(0)?;
            let y = c
                .get(1)
                .or_else(|| c.get(2))
                .or_else(|| c.get(3))
                .and_then(|g| g.as_str().parse::<i32>().ok())?;
            Some((m.start(), m.end(), y))
        })
        .collect();
    if let Some(&(start, end, y)) = year_matches.last() {
        let candidate = clean_book_text(&format!("{} {}", &working[..start], &working[end..]));
        if !candidate.is_empty() {
            year = Some(y);
            working = candidate;
        }
    }

    working = clean_book_text(&working);
    working = strip_book_junk(&working);
    working = book_edition_suffix_re().replace(&working, " ").to_string();
    working = clean_book_text(&working);

    // All-lowercase hyphen slugs such as "the-art-of-seduction-robert-greene".
    if !working.chars().any(|c| c.is_whitespace())
        && working.contains('-')
        && !working.chars().any(|c| c.is_uppercase())
    {
        working = clean_book_text(&working.replace('-', " "));
    }

    let mut author: Option<String> = None;

    // Pattern: "Title by Author" (e.g. "Atomic Habits by James Clear").
    if author.is_none() {
        let by_matches: Vec<_> = book_by_author_re().find_iter(&working).collect();
        for m in by_matches.into_iter().rev() {
            let left = clean_book_text(&working[..m.start()]);
            let right = clean_book_text(&working[m.end()..]);
            let left_words = left.split_whitespace().count();
            let right_words = right.split_whitespace().count();
            if left_words >= 2
                && (2..=4).contains(&right_words)
                && looks_like_person_name(&right)
            {
                author = Some(right);
                working = left;
                break;
            }
        }
    }

    // Pattern: "Title (Author)"
    if author.is_none() {
        if let Some(caps) = trailing_paren_re().captures(&working) {
            let title_part = clean_book_text(caps.get(1).map(|m| m.as_str()).unwrap_or(""));
            let paren_part = clean_book_text(caps.get(2).map(|m| m.as_str()).unwrap_or(""));
            if !title_part.is_empty() && looks_like_person_name(&paren_part) {
                author = Some(paren_part);
                working = title_part;
            }
        }
    }

    // Pattern: "Author - Title" / "Title - Author".
    if author.is_none() {
        if let Some(m) = book_dash_split_re().find(&working) {
            let left = clean_book_text(&working[..m.start()]);
            let right = clean_book_text(&working[m.end()..]);
            if !left.is_empty() && !right.is_empty() {
                let left_is_person = looks_like_person_name(&left);
                let right_is_person = looks_like_person_name(&right);
                if left_is_person && !right_is_person {
                    author = Some(left);
                    working = right;
                } else if right_is_person && !left_is_person {
                    author = Some(right);
                    working = left;
                } else if left_is_person {
                    author = Some(left);
                    working = right;
                } else if right_is_person {
                    author = Some(right);
                    working = left;
                }
            }
        }
    }

    // Pattern: "Author-Title" with no spaces around the hyphen (e.g. Mark Rosenfelder-The ...).
    if author.is_none() {
        if let Some(idx) = working.find('-') {
            let prev_ws = working[..idx]
                .chars()
                .last()
                .map(|c| c.is_whitespace())
                .unwrap_or(true);
            let next_ws = working[idx + 1..]
                .chars()
                .next()
                .map(|c| c.is_whitespace())
                .unwrap_or(true);
            if idx > 0 && !prev_ws && !next_ws {
                let left = clean_book_text(&working[..idx]);
                let right = clean_book_text(&working[idx + 1..]);
                if left.split_whitespace().count() >= 2 && looks_like_person_name(&left) && !right.is_empty() {
                    author = Some(left);
                    working = right;
                }
            }
        }
    }

    // Strip a trailing site tag revealed after author extraction (e.g. " - libgen.li").
    working = strip_book_junk(&working);
    working = clean_book_text(&working);

    let mut title = clean_book_text(&working);
    if title.is_empty() {
        title = clean_book_text(&original);
    }
    if title.is_empty() {
        title = "Unknown".to_string();
    }
    let author = author.and_then(|a| {
        let cleaned = clean_book_text(&a);
        if cleaned.is_empty() { None } else { Some(cleaned) }
    });

    (title, author, year, isbn)
}

/// Lowercased alphanumeric title tokens; leading articles are dropped so
/// "The Art of Seduction" and "Art of Seduction" compare equal.
pub(crate) fn normalize_book_title_tokens(raw: &str) -> Vec<String> {
    let mut tokens: Vec<String> = raw
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty())
        .map(|t| t.to_lowercase())
        .collect();
    if tokens.len() > 1 && matches!(tokens[0].as_str(), "the" | "a" | "an") {
        tokens.remove(0);
    }
    tokens
}

fn book_key_is_complete(tokens: &[String]) -> bool {
    const TRAILING_STOP: &[&str] = &[
        "of", "and", "or", "the", "a", "an", "to", "in", "on", "for", "with", "from", "by",
    ];
    tokens.len() >= 2
        && tokens
            .last()
            .map(|t| !TRAILING_STOP.contains(&t.as_str()))
            .unwrap_or(false)
}

/// Grouping key for a scanned book file stem. Uses the main title before a
/// subtitle underscore when that prefix is already a complete title, so
/// "Atomic Habits_ An Easy Proven Way..." groups with "Atomic Habits".
pub fn book_main_title_from_stem(raw_stem: &str) -> String {
    let stem = raw_stem.trim();
    let mut chosen = parse_book_name(stem).0;
    if stem.contains('_') {
        let parts: Vec<&str> = stem.split('_').collect();
        let mut acc = String::new();
        for (i, part) in parts.iter().enumerate() {
            if i > 0 {
                acc.push(' ');
            }
            acc.push_str(part);
            let (candidate_title, _, _, _) = parse_book_name(&acc);
            let tokens = normalize_book_title_tokens(&candidate_title);
            if book_key_is_complete(&tokens) {
                chosen = candidate_title;
                break;
            }
        }
    }
    chosen
}

pub fn book_group_key_from_stem(raw_stem: &str) -> String {
    normalize_book_title_tokens(&book_main_title_from_stem(raw_stem)).join(" ")
}

pub(crate) fn book_group_keys_compatible(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    let ta: Vec<&str> = a.split_whitespace().collect();
    let tb: Vec<&str> = b.split_whitespace().collect();
    let (shorter, longer) = if ta.len() <= tb.len() { (&ta, &tb) } else { (&tb, &ta) };
    if shorter.len() >= 2 && longer.starts_with(shorter) {
        let extra = &longer[shorter.len()..];
        // A trailing author name leaked into the filename (e.g. "...-robert-greene").
        if (2..=3).contains(&extra.len()) && looks_like_person_name(&extra.join(" ")) {
            return true;
        }
    }
    false
}

pub fn parse_book_path(path: &Path, root_folder: &Path) -> ParsedBook {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let file_format = book_format_label(&ext);
    let is_audio = AUDIOBOOK_EXTS.contains(&ext.as_str());
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();

    let part = extract_book_part(&stem);
    let generic_stem = is_generic_book_stem(&stem);

    if generic_stem || (is_audio && part.is_some()) {
        if let Some(parent) = path.parent() {
            // Find the nearest non-generic folder at/above the file's parent, stopping before
            // the filesystem root. If the parent is the watched root itself and is named like
            // a book, it is used; otherwise we climb to find the actual book folder.
            let mut title_folder: Option<PathBuf> = Some(parent.to_path_buf());
            loop {
                let Some(cur) = title_folder.clone() else { break };
                let Some(name) = cur.file_name().and_then(|n| n.to_str()) else {
                    title_folder = None;
                    break;
                };
                if is_generic_folder_name(name) {
                    match cur.parent() {
                        Some(p) if p != cur => title_folder = Some(p.to_path_buf()),
                        _ => {
                            title_folder = None;
                            break;
                        }
                    }
                } else {
                    break;
                }
            }

            if let Some(folder) = title_folder {
                let folder_name = folder
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("")
                    .to_string();
                let (title, mut author, mut year, mut isbn) =
                    parse_book_name(&folder_name);

                // "Author/Title/file": use the folder above the title folder as author when
                // it is inside (or is) the watched root and is not a generic/library folder.
                if author.is_none() && folder != root_folder {
                    if let Some(above) = folder.parent() {
                        if let Some(above_name) = above.file_name().and_then(|n| n.to_str()) {
                            if !is_generic_folder_name(above_name) {
                                let parsed_above = parse_book_name(above_name);
                                if parsed_above.1.is_none() && looks_like_person_name(above_name) {
                                    author = Some(clean_book_text(above_name));
                                } else if let Some(a) = parsed_above.1 {
                                    author = Some(a);
                                }
                                if year.is_none() {
                                    year = parsed_above.2;
                                }
                                if isbn.is_none() {
                                    isbn = parsed_above.3;
                                }
                            }
                        }
                    }
                }

                // If the title folder had no usable title, fall back to the file stem.
                let mut final_title = title;
                if final_title == "Unknown" || final_title.is_empty() {
                    let (stem_title, stem_author, stem_year, stem_isbn) = parse_book_name(&stem);
                    final_title = stem_title;
                    if author.is_none() {
                        author = stem_author;
                    }
                    if year.is_none() {
                        year = stem_year;
                    }
                    if isbn.is_none() {
                        isbn = stem_isbn;
                    }
                }

                return ParsedBook {
                    title: final_title,
                    author,
                    year,
                    isbn,
                    file_format,
                    is_audio,
                    part,
                    group_key: if is_audio {
                        Some(folder.to_string_lossy().to_string())
                    } else {
                        None
                    },
                };
            }
        }
    }

    // Standalone ebook or standalone audio file: parse from the filename.
    let (title, mut author, year, isbn) = parse_book_name(&stem);
    if author.is_none() {
        author = infer_book_author_from_path(path, root_folder, &title);
    }
    ParsedBook {
        title,
        author,
        year,
        isbn,
        file_format,
        is_audio,
        part,
        group_key: None,
    }
}

/// For a standalone book file, derives the author from the folder above when the
/// containing folder is named after the book (e.g. "Books/Author/Title/Title.epub")
/// or encodes "Author - Title".
fn infer_book_author_from_path(path: &Path, root_folder: &Path, known_title: &str) -> Option<String> {
    let folder = path.parent()?;
    let name = folder.file_name()?.to_str()?;
    if is_generic_folder_name(name) {
        return None;
    }
    let (folder_title, folder_author, _, _) = parse_book_name(name);
    if let Some(a) = folder_author {
        return Some(a);
    }
    if folder == root_folder {
        return None;
    }
    let title_lower = clean_book_text(known_title).to_lowercase();
    let folder_lower = folder_title.to_lowercase();
    let titles_match = !title_lower.is_empty()
        && !folder_lower.is_empty()
        && (title_lower == folder_lower
            || title_lower.starts_with(&folder_lower)
            || folder_lower.starts_with(&title_lower));
    if !titles_match {
        return None;
    }
    let above = folder.parent()?;
    let above_name = above.file_name()?.to_str()?;
    if is_generic_folder_name(above_name) || !looks_like_person_name(above_name) {
        return None;
    }
    Some(clean_book_text(above_name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn parses_movie_with_year_and_resolution() {
        let root = PathBuf::from(r"D:\Movies");
        let p = PathBuf::from(r"D:\Movies\Inception.2010.1080p.BluRay.x264.mkv");
        let parsed = parse_media_path(&p, &root, "movie");
        assert_eq!(parsed.title, "Inception");
        assert_eq!(parsed.year, Some(2010));
        assert_eq!(parsed.resolution.as_deref(), Some("1080p"));
        assert_eq!(parsed.media_type, "movie");
    }

    #[test]
    fn parses_4k_movie_with_parentheses() {
        let root = PathBuf::from(r"D:\Movies");
        let p = PathBuf::from(r"D:\Movies\Dune Part Two (2024) 2160p WEB-DL.mkv");
        let parsed = parse_media_path(&p, &root, "movie");
        assert_eq!(parsed.title, "Dune Part Two");
        assert_eq!(parsed.year, Some(2024));
        assert_eq!(parsed.resolution.as_deref(), Some("4K"));
        assert_eq!(parsed.media_type, "movie");
    }

    #[test]
    fn parses_tv_episode_sxxexx() {
        let root = PathBuf::from(r"E:\Series");
        let p = PathBuf::from(r"E:\Series\Breaking.Bad.S02E05.720p.HDTV.mkv");
        let parsed = parse_media_path(&p, &root, "tv");
        assert_eq!(parsed.title, "Breaking Bad");
        assert_eq!(parsed.season, Some(2));
        assert_eq!(parsed.episode, Some(5));
        assert_eq!(parsed.resolution.as_deref(), Some("720p"));
        assert_eq!(parsed.media_type, "tv");
    }

    #[test]
    fn parses_nested_tv_episode_without_show_in_filename() {
        let root = PathBuf::from(r"E:\TV Shows");
        let p = PathBuf::from(r"E:\TV Shows\Severance (2022)\Season 01\03 - In Perpetuity.mkv");
        let parsed = parse_media_path(&p, &root, "tv");
        assert_eq!(parsed.title, "Severance");
        assert_eq!(parsed.year, Some(2022));
        assert_eq!(parsed.season, Some(1));
        assert_eq!(parsed.episode, Some(3));
        assert_eq!(parsed.media_type, "tv");
    }

    #[test]
    fn prefers_clean_movie_folder_over_noisy_filename() {
        let root = PathBuf::from(r"F:\00-Movies");
        let p = PathBuf::from(
            r"F:\00-Movies\0-Michelangelo Antonioni\Blow-Up (1966)\[ www.UsaBit.com ] - playnow-Blowup.1966.720p x264-1.mp4",
        );
        let parsed = parse_media_path(&p, &root, "movie");
        assert_eq!(parsed.title, "Blow-Up");
        assert_eq!(parsed.year, Some(1966));
        assert_eq!(parsed.resolution.as_deref(), Some("720p"));
        assert_eq!(parsed.media_type, "movie");
    }

    #[test]
    fn groups_multipart_movie_from_parent_folder() {
        let root = PathBuf::from(r"F:\00-Movies");
        let p1 = PathBuf::from(
            r"F:\00-Movies\00-next\Angel.Dust.1994.DVDRip.XviD-iLS\ils-angeldust-cd1.avi",
        );
        let p2 = PathBuf::from(
            r"F:\00-Movies\00-next\Angel.Dust.1994.DVDRip.XviD-iLS\ils-angeldust-cd2.avi",
        );
        let parsed1 = parse_media_path(&p1, &root, "movie");
        let parsed2 = parse_media_path(&p2, &root, "movie");
        assert_eq!(parsed1.title, "Angel Dust");
        assert_eq!(parsed1.year, Some(1994));
        assert_eq!(parsed1.title, parsed2.title);
        assert_eq!(parsed1.year, parsed2.year);
    }

    #[test]
    fn resolves_deeply_nested_tv_show_folder_not_category_folder() {
        let root = PathBuf::from(r"E:\TV Shows");
        let p = PathBuf::from(
            r"E:\TV Shows\00-Anime\Attack on Titan (2013)\Season 01\01 - To You.mkv",
        );
        let parsed = parse_media_path(&p, &root, "tv");
        assert_eq!(parsed.title, "Attack on Titan");
        assert_eq!(parsed.year, Some(2013));
        assert_eq!(parsed.season, Some(1));
        assert_eq!(parsed.episode, Some(1));
        assert_eq!(parsed.media_type, "tv");
    }

    #[test]
    fn groups_two_part_movie_files_without_year_in_folder() {
        let root = PathBuf::from(r"F:\Movies");
        let p1 = PathBuf::from(r"F:\Movies\The Godfather\The.Godfather-pt1.1080p.mkv");
        let p2 = PathBuf::from(r"F:\Movies\The Godfather\The.Godfather-pt2.1080p.mkv");
        let parsed1 = parse_media_path(&p1, &root, "movie");
        let parsed2 = parse_media_path(&p2, &root, "movie");
        assert_eq!(parsed1.title, "The Godfather");
        assert_eq!(parsed2.title, "The Godfather");
    }

    #[test]
    fn handles_extras_folder_without_season_number_no_panic() {
        let root = PathBuf::from(r"E:\TV Shows");
        let p = PathBuf::from(r"E:\TV Shows\Show Name\Extras\Behind the Scenes.mkv");
        let parsed = parse_media_path(&p, &root, "tv");
        assert_eq!(parsed.title, "Show Name");
        assert_eq!(parsed.season, None);
        assert_eq!(parsed.media_type, "tv");
    }

    #[test]
    fn handles_season_pack_folders_and_abbreviated_show_folder() {
        let root = PathBuf::from(r"F:\00-TV");

        let curb = parse_media_path(
            &PathBuf::from(r"F:\00-TV\0-Watched\Curb\Curb.Your.Enthusiasm.S01E01.720p.mkv"),
            &root,
            "tv",
        );
        assert_eq!(curb.title, "Curb Your Enthusiasm");

        let bm = parse_media_path(
            &PathBuf::from(r"F:\00-TV\0-Watched\Black.Mirror.S07.1080p.WEBRip.10bit.DDP5.1.x265-HODL\Black.Mirror.S07E01.mkv"),
            &root,
            "tv",
        );
        assert_eq!(bm.title, "Black Mirror");

        let sev1 = parse_media_path(
            &PathBuf::from(r"F:\00-TV\0-Watched\Severance.S01.COMPLETE.720p.ATVP.WEBRip.x264-GalaxyTV[TGx]\Severance.S01E01.mkv"),
            &root,
            "tv",
        );
        let sev2 = parse_media_path(
            &PathBuf::from(r"F:\00-TV\0-Watched\Severance Season 2 Mp4 1080p\Severance.S02E01.mp4"),
            &root,
            "tv",
        );
        assert_eq!(sev1.title, "Severance");
        assert_eq!(sev2.title, "Severance");

        let reh = parse_media_path(
            &PathBuf::from(r"F:\00-TV\0-Watched\The.Rehearsal.S01.1080p.WEBRip.x265[eztv.re]\The.Rehearsal.S01E01.mkv"),
            &root,
            "tv",
        );
        assert_eq!(reh.title, "The Rehearsal");

        let curb_pack = parse_media_path(
            &PathBuf::from(
                r"F:\00-TV\0-Watched\Curb\Curb Your Enthusiasm Season 1, 2, 3, 4, 5, 6, 7 & 8 + Extras DVDRip TSV\Season 1\Curb.S01E02.avi",
            ),
            &root,
            "tv",
        );
        assert_eq!(curb_pack.title, "Curb Your Enthusiasm");
    }

    #[test]
    fn detects_book_and_audiobook_extensions() {
        assert!(is_ebook_file(&PathBuf::from("a.PDF")));
        assert!(is_ebook_file(&PathBuf::from("a.epub")));
        assert!(is_ebook_file(&PathBuf::from("a.azw3")));
        assert!(!is_ebook_file(&PathBuf::from("a.m4b")));
        assert!(is_audiobook_file(&PathBuf::from("a.m4b")));
        assert!(is_audiobook_file(&PathBuf::from("a.MP3")));
        assert!(!is_audiobook_file(&PathBuf::from("a.mkv")));
        assert!(is_book_file(&PathBuf::from("a.docx")));
    }

    #[test]
    fn parses_author_title_year_book_file() {
        let root = PathBuf::from(r"D:\Books");
        let parsed = parse_book_path(
            &PathBuf::from(r"D:\Books\Dan Brown - Angels and Demons (2000).epub"),
            &root,
        );
        assert_eq!(parsed.title, "Angels and Demons");
        assert_eq!(parsed.author.as_deref(), Some("Dan Brown"));
        assert_eq!(parsed.year, Some(2000));
        assert_eq!(parsed.file_format, "EPUB");
        assert!(!parsed.is_audio);
        assert_eq!(parsed.part, None);
    }

    #[test]
    fn parses_title_author_isbn_book_file() {
        let root = PathBuf::from(r"D:\Books");
        let parsed = parse_book_path(
            &PathBuf::from(r"D:\Books\The Hobbit (J.R.R. Tolkien) [9780547928227].pdf"),
            &root,
        );
        assert_eq!(parsed.title, "The Hobbit");
        assert_eq!(parsed.author.as_deref(), Some("J.R.R. Tolkien"));
        assert_eq!(parsed.isbn.as_deref(), Some("9780547928227"));
        assert_eq!(parsed.file_format, "PDF");
    }

    #[test]
    fn parses_author_title_folder_with_generic_ebook_name() {
        let root = PathBuf::from(r"D:\Books");
        let parsed = parse_book_path(
            &PathBuf::from(r"D:\Books\Frank Herbert\Dune\Book.epub"),
            &root,
        );
        assert_eq!(parsed.title, "Dune");
        assert_eq!(parsed.author.as_deref(), Some("Frank Herbert"));
        assert_eq!(parsed.file_format, "EPUB");
        assert_eq!(parsed.group_key, None);
    }

    #[test]
    fn parses_author_title_folder_with_book_file_name() {
        let root = PathBuf::from(r"D:\Books");
        let parsed = parse_book_path(
            &PathBuf::from(r"D:\Books\Frank Herbert\Dune\Dune.epub"),
            &root,
        );
        assert_eq!(parsed.title, "Dune");
        assert_eq!(parsed.author.as_deref(), Some("Frank Herbert"));
    }

    #[test]
    fn groups_multipart_audiobook_from_parent_folder() {
        let root = PathBuf::from(r"D:\Audiobooks");
        let p1 = PathBuf::from(r"D:\Audiobooks\Dan Brown\Angels and Demons\Chapter 01.mp3");
        let p2 = PathBuf::from(r"D:\Audiobooks\Dan Brown\Angels and Demons\Chapter 02.mp3");
        let b1 = parse_book_path(&p1, &root);
        let b2 = parse_book_path(&p2, &root);
        assert_eq!(b1.title, "Angels and Demons");
        assert_eq!(b1.author.as_deref(), Some("Dan Brown"));
        assert_eq!(b1.part, Some(1));
        assert_eq!(b2.part, Some(2));
        assert!(b1.is_audio);
        assert_eq!(b1.file_format, "MP3");
        assert_eq!(b1.group_key, b2.group_key);
        assert!(b1.group_key.is_some());
    }

    #[test]
    fn groups_numbered_audio_parts_and_generic_parts() {
        let root = PathBuf::from(r"D:\Audiobooks");
        let a = parse_book_path(
            &PathBuf::from(r"D:\Audiobooks\Dune\01 - Prologue.mp3"),
            &root,
        );
        let b = parse_book_path(
            &PathBuf::from(r"D:\Audiobooks\Dune\Part 01.mp3"),
            &root,
        );
        assert_eq!(a.title, "Dune");
        assert_eq!(a.part, Some(1));
        assert_eq!(b.title, "Dune");
        assert_eq!(b.part, Some(1));
        assert_eq!(a.group_key, b.group_key);
    }

    #[test]
    fn root_folder_as_book_folder_for_audiobook() {
        let root = PathBuf::from(r"D:\Audiobooks\The Martian");
        let parsed = parse_book_path(&PathBuf::from(r"D:\Audiobooks\The Martian\Chapter 01.mp3"), &root);
        assert_eq!(parsed.title, "The Martian");
    }

    #[test]
    fn standalone_audio_uses_filename() {
        let root = PathBuf::from(r"D:\Audiobooks");
        let parsed = parse_book_path(
            &PathBuf::from(r"D:\Audiobooks\Andy Weir - Project Hail Mary (2021).m4b"),
            &root,
        );
        assert_eq!(parsed.title, "Project Hail Mary");
        assert_eq!(parsed.author.as_deref(), Some("Andy Weir"));
        assert_eq!(parsed.year, Some(2021));
        assert_eq!(parsed.is_audio, true);
        assert_eq!(parsed.file_format, "M4B");
        assert_eq!(parsed.group_key, None);
    }

    #[test]
    fn keeps_year_like_titles_intact() {
        let root = PathBuf::from(r"D:\Books");
        let parsed = parse_book_path(&PathBuf::from(r"D:\Books\1984 - George Orwell.epub"), &root);
        assert_eq!(parsed.title, "1984");
        assert_eq!(parsed.author.as_deref(), Some("George Orwell"));
        let parsed2 = parse_book_path(&PathBuf::from(r"D:\Books\2001 A Space Odyssey.epub"), &root);
        assert_eq!(parsed2.title, "2001 A Space Odyssey");
    }

    #[test]
    fn validates_isbn_checksums() {
        assert_eq!(
            extract_isbn("[9780547928227]"),
            Some("9780547928227".to_string())
        );
        assert_eq!(
            extract_isbn("isbn 0-306-40615-2"),
            Some("0306406152".to_string())
        );
        assert_eq!(extract_isbn("9780547928228"), None);
    }

    #[test]
    fn strips_libgen_site_and_publisher_suffixes() {
        let root = PathBuf::from(r"F:\00-Books");
        let parsed = parse_book_path(
            &PathBuf::from(
                r"F:\00-Books\ Angelo Dilullo - Awake_ It's Your Turn (2021) - libgen.li.pdf",
            ),
            &root,
        );
        assert_eq!(parsed.title, "Awake It's Your Turn");
        assert_eq!(parsed.author.as_deref(), Some("Angelo Dilullo"));
        assert_eq!(parsed.year, Some(2021));

        let direct = parse_book_path(
            &PathBuf::from(
                r"F:\00-Books\Greg Goode - The Direct Path_ A User Guide-Non-Duality Press (2012).pdf",
            ),
            &root,
        );
        assert_eq!(direct.title, "The Direct Path A User Guide");
        assert_eq!(direct.author.as_deref(), Some("Greg Goode"));
        assert_eq!(direct.year, Some(2012));

        let kit = parse_book_path(
            &PathBuf::from(
                r"F:\00-Books\Mark Rosenfelder-The Language Construction Kit-Yonagu Books (2011).pdf",
            ),
            &root,
        );
        assert_eq!(kit.title, "The Language Construction Kit");
        assert_eq!(kit.author.as_deref(), Some("Mark Rosenfelder"));
        assert_eq!(kit.year, Some(2011));
    }

    #[test]
    fn parses_title_author_orientation_and_generic_folders() {
        let root = PathBuf::from(r"F:\00-Books");
        let parsed = parse_book_path(
            &PathBuf::from(r"F:\00-Books\Journeys Out of the Body - Robert Monroe.pdf"),
            &root,
        );
        assert_eq!(parsed.title, "Journeys Out of the Body");
        assert_eq!(parsed.author.as_deref(), Some("Robert Monroe"));

        let osho = parse_book_path(
            &PathBuf::from(r"F:\00-Books\Osho - the Book of secrets.pdf"),
            &root,
        );
        assert_eq!(osho.title, "the Book of secrets");
        assert_eq!(osho.author.as_deref(), Some("Osho"));

        assert!(is_generic_folder_name("00-Books"));
        assert!(is_generic_book_stem("Untitled-1"));

        let cover = parse_book_path(
            &PathBuf::from(
                r"F:\00-Books\Ludwig Wittgenstein - On Certainty (Arabic edition cover).pdf",
            ),
            &root,
        );
        assert_eq!(cover.title, "On Certainty");
        assert_eq!(cover.author.as_deref(), Some("Ludwig Wittgenstein"));
        assert_eq!(
            book_group_key_from_stem("Ludwig Wittgenstein - On Certainty (Arabic)"),
            "on certainty"
        );
        assert_eq!(
            book_group_key_from_stem("Thomas Ligotti - The Conspiracy Against the Human Race (audiobook)"),
            "conspiracy against the human race"
        );
    }

    #[test]
    fn book_group_keys_fold_copies_and_author_slugs() {
        let root = PathBuf::from(r"F:\00-Books");
        let base = parse_book_path(
            &PathBuf::from(r"F:\00-Books\Gateless-Gatecrashers.pdf"),
            &root,
        );
        let copy = parse_book_path(
            &PathBuf::from(r"F:\00-Books\Gateless-Gatecrashers (1).pdf"),
            &root,
        );
        let base_stem = "Gateless-Gatecrashers";
        let copy_stem = "Gateless-Gatecrashers (1)";
        assert_eq!(base.title, copy.title);
        assert_eq!(
            book_group_key_from_stem(base_stem),
            book_group_key_from_stem(copy_stem)
        );

        let seduction = book_group_key_from_stem("The Art of Seduction ( PDFDrive )");
        let seduction_slug =
            book_group_key_from_stem("the-art-of-seduction-robert-greene");
        assert_eq!(seduction, "art of seduction");
        assert_eq!(seduction_slug, "art of seduction robert greene");
        assert!(book_group_keys_compatible(&seduction, &seduction_slug));
        assert!(!book_group_keys_compatible(
            &seduction,
            &book_group_key_from_stem("The Art of Seduction Sequel")
        ));

        let self_therapy = book_group_key_from_stem(
            "Jay Earley - Self-Therapy_ A Step-By-Step Guide to Creating Wholeness and Healing Your Inner Child Using IFS, A New, Cutting-Edge Psychothera (2009, Mill City Press, Inc.) - libgen.li",
        );
        assert_eq!(self_therapy, "self therapy");
        assert_eq!(
            book_main_title_from_stem(
                "Jay Earley - Self-Therapy_ A Step-By-Step Guide to Creating Wholeness (2012, Pattern System Books) - libgen.li"
            ),
            "Self-Therapy"
        );
        assert_eq!(
            book_group_key_from_stem("Atomic Habits_ An Easy Proven Way to Build Good Habits"),
            book_group_key_from_stem("Atomic Habits")
        );

        let habits_audio = parse_book_path(
            &PathBuf::from(r"F:\00-Books\Atomic Habits by James Clear [Knowdemia].mp3"),
            &root,
        );
        assert_eq!(habits_audio.title, "Atomic Habits");
        assert_eq!(habits_audio.author.as_deref(), Some("James Clear"));
        assert_eq!(
            book_group_key_from_stem("Atomic Habits by James Clear [Knowdemia]"),
            book_group_key_from_stem("Atomic Habits")
        );
        assert!(habits_audio.is_audio);

        let conspiracy = parse_book_path(
            &PathBuf::from(r"F:\00-Books\The Conspiracy Against the Human Race Unabridged.m4b"),
            &root,
        );
        assert_eq!(conspiracy.title, "The Conspiracy Against the Human Race");
        assert_eq!(
            book_group_key_from_stem("The Conspiracy Against the Human Race Unabridged"),
            "conspiracy against the human race"
        );
    }
}

