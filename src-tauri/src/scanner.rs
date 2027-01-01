use crate::db::Database;
use crate::AppState;
use notify::{RecursiveMode, Watcher};
use crate::models::{ScanProgress, ScanResult, TorrentMatch};
use crate::parser::{
    book_group_key_from_stem, book_group_keys_compatible, book_main_title_from_stem,
    detect_subtitles, is_book_file, is_ebook_file, is_generic_book_stem, is_sample_or_trailer,
    is_video_file, normalize_book_title_tokens, parse_book_path, parse_media_path, ParsedBook,
};
use crate::tmdb;
use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::Emitter;
use walkdir::WalkDir;

fn emit_progress(app: &tauri::AppHandle, stage: &str, message: String, current: usize, total: usize) {
    let _ = app.emit(
        "scan-progress",
        ScanProgress {
            stage: stage.to_string(),
            message,
            current,
            total,
        },
    );
}

#[cfg(windows)]
pub fn get_video_duration_secs(path: &Path) -> Option<i64> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{GUID, PCWSTR};
    use windows::Win32::System::Com::{
        CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::PropertiesSystem::PROPERTYKEY;
    use windows::Win32::UI::Shell::{IShellItem2, SHCreateItemFromParsingName};

    const PKEY_MEDIA_DURATION: PROPERTYKEY = PROPERTYKEY {
        fmtid: GUID::from_u128(0x64440490_4c8b_11d1_8b70_080036b11a03),
        pid: 3,
    };

    if !path.is_file() {
        return None;
    }

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    unsafe {
        let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let should_uninit = hr.is_ok();
        let result = (|| -> Option<i64> {
            let item: IShellItem2 =
                SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None).ok()?;
            let duration_100ns = item.GetUInt64(&PKEY_MEDIA_DURATION).ok()?;
            let secs = (duration_100ns / 10_000_000) as i64;
            if secs > 0 {
                Some(secs)
            } else {
                None
            }
        })();
        if should_uninit {
            CoUninitialize();
        }
        result
    }
}

#[cfg(not(windows))]
pub fn get_video_duration_secs(_path: &Path) -> Option<i64> {
    None
}

fn url_encode_query(raw: &str) -> String {
    let mut out = String::new();
    for b in raw.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char)
            }
            b' ' => out.push_str("%20"),
            other => out.push_str(&format!("%{:02X}", other)),
        }
    }
    out
}

fn sanitize_book_cache_key(raw: &str) -> String {
    raw.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

const GOODREADS_GENRE_RULES: &[(&str, &[&str])] = &[
    ("Art", &["art", "painting", "sculpture", "architecture", "photography"]),
    ("Biography", &["biography", "autobiography"]),
    ("Business", &["business", "economics", "finance", "entrepreneurship", "management"]),
    ("Chick Lit", &["chick lit"]),
    ("Children's", &["children's", "juvenile", "picture books"]),
    ("Christian", &["christian", "christianity"]),
    ("Classics", &["classics", "classic literature", "mythology"]),
    ("Comics", &["comic", "comics"]),
    ("Contemporary", &["contemporary"]),
    ("Cookbooks", &["cookbook", "cooking", "recipes"]),
    ("Crime", &["crime", "true crime"]),
    ("Fantasy", &["fantasy", "magic", "sword and sorcery"]),
    ("Gay and Lesbian", &["lgbt", "gay", "lesbian", "queer"]),
    ("Graphic Novels", &["graphic novel"]),
    ("Historical Fiction", &["historical fiction", "historical novel"]),
    ("History", &["history", "civilization", "world war", "ancient", "medieval"]),
    ("Horror", &["horror", "ghost stories", "haunted", "occult"]),
    ("Humor and Comedy", &["humor", "comedy", "satire"]),
    ("Manga", &["manga"]),
    ("Memoir", &["memoir", "diaries", "letters"]),
    ("Music", &["music", "musicians"]),
    ("Mystery", &["mystery", "detective", "whodunit"]),
    ("Nonfiction", &["non-fiction", "nonfiction", "non fiction", "essays"]),
    ("Paranormal", &["paranormal", "vampires", "supernatural"]),
    ("Philosophy", &["philosophy", "ethics", "existentialism", "metaphysics"]),
    ("Poetry", &["poetry", "poems"]),
    ("Psychology", &["psychology", "mindfulness", "mental health", "behavioral"]),
    ("Religion", &["religion", "theology", "islam", "buddhism", "judaism"]),
    ("Romance", &["romance", "love stories", "romantic"]),
    ("Science", &["science", "physics", "biology", "astronomy", "mathematics"]),
    ("Science Fiction", &["science fiction", "sci-fi", "space opera", "cyberpunk", "dystopian", "time travel"]),
    ("Self Help", &["self-help", "self help", "personal growth", "personal development", "productivity"]),
    ("Spirituality", &["spirituality", "spiritual"]),
    ("Sports", &["sports", "athletics"]),
    ("Suspense", &["suspense"]),
    ("Thriller", &["thriller", "espionage"]),
    ("Travel", &["travel", "voyages"]),
    ("Young Adult", &["young adult", "teen"]),
    ("Fiction", &["literature", "novels", "short stories"]),
];

fn map_subjects_to_genres(subjects: &[String]) -> Vec<String> {
    let ignored = [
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
    let mut genres: Vec<String> = Vec::new();
    for s in subjects {
        if s.len() < 3 || s.len() > 60 {
            continue;
        }
        let lower = s.to_lowercase();
        if ignored.iter().any(|noise| lower.contains(noise)) {
            continue;
        }
        for (genre, patterns) in GOODREADS_GENRE_RULES {
            let matched = patterns.iter().any(|p| lower.contains(p))
                || (*genre == "Fiction"
                    && lower.contains("fiction")
                    && !lower.contains("nonfiction")
                    && !lower.contains("non-fiction")
                    && !lower.contains("non fiction"));
            if matched {
                if !genres.iter().any(|g| g == genre) {
                    genres.push((*genre).to_string());
                }
                break;
            }
        }
        if genres.len() >= 3 {
            break;
        }
    }
    if genres.is_empty() {
        genres.push("Fiction".to_string());
    }
    genres.truncate(3);
    genres
}

#[derive(Debug, Clone, Default)]
struct BookEnrichment {
    work_id: String,
    title: Option<String>,
    authors: Vec<String>,
    year: Option<i32>,
    cover_url: Option<String>,
    subjects: Vec<String>,
    page_count: Option<i64>,
    publisher: Option<String>,
    publish_date: Option<String>,
    overview: Option<String>,
    isbn: Option<String>,
}

fn parse_year_from_str(raw: &str) -> Option<i32> {
    let bytes = raw.as_bytes();
    for i in 0..bytes.len().saturating_sub(3) {
        if bytes[i..i + 4].iter().all(|b| b.is_ascii_digit()) {
            if let Ok(y) = raw[i..i + 4].parse::<i32>() {
                if (1000..=2100).contains(&y) {
                    return Some(y);
                }
            }
        }
    }
    None
}

fn description_text(value: &serde_json::Value) -> Option<String> {
    if let Some(s) = value.as_str() {
        let trimmed = s.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    } else if let Some(obj) = value.as_object() {
        if let Some(s) = obj.get("value").and_then(|v| v.as_str()) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn enrichment_from_search_doc(doc: &serde_json::Value) -> Option<BookEnrichment> {
    let key = doc.get("key")?.as_str()?;
    let work_id = key.trim_start_matches("/works/").trim().to_string();
    if work_id.is_empty() {
        return None;
    }
    let authors: Vec<String> = doc
        .get("author_name")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let year = doc
        .get("first_publish_year")
        .and_then(|v| v.as_i64())
        .map(|y| y as i32);
    let cover_url = doc
        .get("cover_i")
        .and_then(|v| v.as_i64())
        .filter(|id| *id > 0)
        .map(|id| format!("https://covers.openlibrary.org/b/id/{}-L.jpg", id));
    let subjects: Vec<String> = doc
        .get("subject")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();
    let page_count = doc
        .get("number_of_pages_median")
        .and_then(|v| v.as_i64());
    let publisher = doc
        .get("publisher")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
        .and_then(|v| v.as_str())
        .map(String::from);
    let publish_date = doc
        .get("publish_date")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
        .and_then(|v| v.as_str())
        .map(String::from);
    let overview = doc.get("first_sentence").and_then(description_text);
    Some(BookEnrichment {
        work_id,
        title: doc.get("title").and_then(|v| v.as_str()).map(String::from),
        authors,
        year,
        cover_url,
        subjects,
        page_count,
        publisher,
        publish_date,
        overview,
        isbn: None,
    })
}

async fn fetch_open_library_by_isbn(client: &reqwest::Client, isbn: &str) -> Option<BookEnrichment> {
    let url = format!(
        "https://openlibrary.org/isbn/{}.json",
        url_encode_query(isbn)
    );
    let resp = client.get(&url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let doc: serde_json::Value = resp.json().await.ok()?;
    let work_id = doc
        .get("works")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
        .and_then(|w| w.get("key"))
        .and_then(|k| k.as_str())
        .map(|k| k.trim_start_matches("/works/").trim().to_string())
        .filter(|k| !k.is_empty())?;

    let mut enr = BookEnrichment {
        work_id: work_id.clone(),
        title: doc.get("title").and_then(|v| v.as_str()).map(String::from),
        authors: Vec::new(),
        year: None,
        cover_url: doc
            .get("covers")
            .and_then(|v| v.as_array())
            .and_then(|arr| arr.iter().find_map(|c| c.as_i64()))
            .filter(|id| *id > 0)
            .map(|id| format!("https://covers.openlibrary.org/b/id/{}-L.jpg", id)),
        subjects: Vec::new(),
        page_count: doc.get("number_of_pages").and_then(|v| v.as_i64()),
        publisher: doc
            .get("publishers")
            .and_then(|v| v.as_array())
            .and_then(|arr| arr.first())
            .and_then(|v| v.as_str())
            .map(String::from),
        publish_date: doc.get("publish_date").and_then(|v| v.as_str()).map(String::from),
        overview: None,
        isbn: Some(isbn.to_string()),
    };

    // Work document: canonical title, subjects/genres, first publish year, description, authors.
    if let Ok(wresp) = client
        .get(format!("https://openlibrary.org/works/{}.json", work_id))
        .send()
        .await
    {
        if wresp.status().is_success() {
            if let Ok(work) = wresp.json::<serde_json::Value>().await {
                if let Some(subjects) = work.get("subjects").and_then(|v| v.as_array()) {
                    enr.subjects = subjects
                        .iter()
                        .filter_map(|v| v.as_str().map(String::from))
                        .collect();
                }
                if enr.year.is_none() {
                    enr.year = work
                        .get("first_publish_date")
                        .and_then(|v| v.as_str())
                        .and_then(parse_year_from_str);
                }
                if enr.title.is_none() {
                    enr.title = work.get("title").and_then(|v| v.as_str()).map(String::from);
                }
                if enr.overview.is_none() {
                    enr.overview = work.get("description").and_then(description_text);
                }
                if enr.authors.is_empty() {
                    if let Some(authors) = work.get("authors").and_then(|v| v.as_array()) {
                        for a in authors.iter().take(3) {
                            let Some(akey) = a
                                .get("author")
                                .and_then(|x| x.get("key"))
                                .and_then(|k| k.as_str())
                            else {
                                continue;
                            };
                            if let Ok(aresp) = client
                                .get(format!("https://openlibrary.org{}.json", akey))
                                .send()
                                .await
                            {
                                if let Ok(adoc) = aresp.json::<serde_json::Value>().await {
                                    if let Some(name) = adoc.get("name").and_then(|v| v.as_str()) {
                                        let trimmed = name.trim();
                                        if !trimmed.is_empty() {
                                            enr.authors.push(trimmed.to_string());
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    if enr.year.is_none() {
        enr.year = enr.publish_date.as_deref().and_then(parse_year_from_str);
    }
    Some(enr)
}

async fn fetch_open_library_docs(
    client: &reqwest::Client,
    url: &str,
) -> Option<Vec<serde_json::Value>> {
    let resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let doc: serde_json::Value = resp.json().await.ok()?;
    doc.get("docs")
        .and_then(|v| v.as_array())
        .map(|docs| docs.to_vec())
}

/// Accepts a search doc when its title matches the parsed title, or when the
/// doc title is a prefix of the query (filename had a subtitle/author suffix
/// such as "Atomic Habits An Easy Proven Way..." or "-robert-greene").
/// Drops a leading English article ("the", "a", "an") so "The Direct Path"
/// and OL's "Direct Path" compare as the same title.
fn trim_leading_article(tokens: &[String]) -> &[String] {
    match tokens.first().map(|t| t.as_str()) {
        Some("the") | Some("a") | Some("an") if tokens.len() > 1 => &tokens[1..],
        _ => tokens,
    }
}

/// Strips a leading English article from a raw title string, if present.
fn trim_leading_article_word(title: &str) -> Option<String> {
    let title = title.trim();
    let mut parts = title.splitn(2, char::is_whitespace);
    let first = parts.next()?;
    let rest = parts.next()?.trim();
    if rest.is_empty() {
        return None;
    }
    matches!(first.to_ascii_lowercase().as_str(), "the" | "a" | "an").then(|| rest.to_string())
}

fn search_doc_matches_title(
    doc: &serde_json::Value,
    title: &str,
    extra: Option<&str>,
) -> bool {
    let Some(doc_title) = doc.get("title").and_then(|v| v.as_str()) else {
        return false;
    };
    let doc_all = normalize_book_title_tokens(doc_title);
    let doc_tokens = trim_leading_article(&doc_all);
    if doc_tokens.is_empty() {
        return false;
    }
    let query = match extra.map(str::trim).filter(|s| !s.is_empty()) {
        Some(extra) => format!("{} {}", title, extra),
        None => title.to_string(),
    };
    let query_all = normalize_book_title_tokens(&query);
    let query_tokens = trim_leading_article(&query_all);
    if query_tokens.is_empty() {
        return false;
    }
    if doc_tokens == query_tokens {
        return true;
    }
    // OL often shortens a title in search results ("Awake It's Your Turn" ->
    // "Awake", "The Direct Path: A User Guide" -> "Direct Path"), so accept a
    // doc whose title tokens are a prefix of the query tokens.
    if doc_tokens.len() < query_tokens.len()
        && query_tokens[..doc_tokens.len()] == doc_tokens[..]
    {
        return true;
    }
    // The query may be an exact title with extra edition words in the doc
    // (e.g. "Fear and Trembling/Repetition").
    if query_tokens.len() >= 2
        && doc_tokens.len() > query_tokens.len()
        && doc_tokens.len() - query_tokens.len() <= 2
        && doc_tokens[..query_tokens.len()] == query_tokens[..]
    {
        return true;
    }
    false
}

async fn fetch_open_library_by_search(
    client: &reqwest::Client,
    title: &str,
    author: Option<&str>,
) -> Option<BookEnrichment> {
    let title = title.trim();
    if title.is_empty() {
        return None;
    }
    let author = author.map(str::trim).filter(|a| !a.is_empty());

    // 1. Title (+ author) query, sorted by editions so canonical works win.
    let mut url = format!(
        "https://openlibrary.org/search.json?title={}&sort=editions&limit=8",
        url_encode_query(title)
    );
    if let Some(author) = author {
        url.push_str(&format!("&author={}", url_encode_query(author)));
    }
    if let Some(docs) = fetch_open_library_docs(client, &url).await {
        if let Some(doc) = docs
            .iter()
            .find(|doc| search_doc_matches_title(doc, title, author))
        {
            if let Some(enr) = enrichment_from_search_doc(doc) {
                return Some(enr);
            }
        }
        // Only fall back to the first result with author when its title
        // overlaps cleanly with the parsed query (never blindly accept junk).
        if author.is_some() {
            if let Some(doc) = docs.iter().find(|doc| search_doc_matches_title(doc, title, None)) {
                if let Some(enr) = enrichment_from_search_doc(doc) {
                    return Some(enr);
                }
            }
        }
    }

    // 2. Title-only query (author may be a pen name or missing from OL).
    if author.is_some() {
        let url = format!(
            "https://openlibrary.org/search.json?title={}&sort=editions&limit=8",
            url_encode_query(title)
        );
        if let Some(docs) = fetch_open_library_docs(client, &url).await {
            if let Some(doc) = docs
                .iter()
                .find(|doc| search_doc_matches_title(doc, title, None))
            {
                if let Some(enr) = enrichment_from_search_doc(doc) {
                    return Some(enr);
                }
            }
        }
    }

    // 3. Full-text query with containment check: handles truncated subtitles,
    // underscore variants and hyphenated author slugs.
    let base_query = match author {
        Some(author) => format!("{} {}", title, author),
        None => title.to_string(),
    };
    let mut queries = vec![base_query.clone()];
    // OL's q search ANDs terms, so trailing filename junk ("-Yonagu Books")
    // can produce zero hits; retry with up to 3 trailing tokens removed.
    let tokens: Vec<&str> = base_query.split_whitespace().collect();
    let max_drop = 3.min(tokens.len().saturating_sub(2));
    for drop in 1..=max_drop {
        queries.push(tokens[..tokens.len() - drop].join(" "));
    }
    // A leading article ("The Direct Path") can produce zero full-text hits
    // even though OL indexes the title without it ("Direct Path").
    if let Some(stripped_title) = trim_leading_article_word(title) {
        let stripped_query = match author {
            Some(author) => format!("{} {}", stripped_title, author),
            None => stripped_title.to_string(),
        };
        if !queries.contains(&stripped_query) {
            queries.push(stripped_query.clone());
        }
        let stripped_tokens: Vec<&str> = stripped_query.split_whitespace().collect();
        let stripped_max_drop = 3.min(stripped_tokens.len().saturating_sub(2));
        for drop in 1..=stripped_max_drop {
            let q = stripped_tokens[..stripped_tokens.len() - drop].join(" ");
            if !queries.contains(&q) {
                queries.push(q);
            }
        }
    }
    for query in queries {
        let url = format!(
            "https://openlibrary.org/search.json?q={}&limit=5",
            url_encode_query(&query)
        );
        let Some(docs) = fetch_open_library_docs(client, &url).await else {
            continue;
        };
        if let Some(doc) = docs
            .iter()
            .find(|doc| search_doc_matches_title(doc, title, author))
        {
            if let Some(enr) = enrichment_from_search_doc(doc) {
                return Some(enr);
            }
        }
    }
    None
}

/// Enriches a scanned book media item from Open Library (ISBN lookup, then title+author search).
async fn enrich_book_item(
    db: &Database,
    cache_dir: &Path,
    item_id: i64,
    title: &str,
    author: Option<&str>,
    isbn: Option<&str>,
    year: Option<i32>,
) -> bool {
    if db.is_manual_metadata(item_id) {
        return false;
    }
    let client = crate::shared_http_client();
    let mut enrichment: Option<BookEnrichment> = None;
    if let Some(isbn) = isbn.map(str::trim).filter(|s| !s.is_empty()) {
        enrichment = fetch_open_library_by_isbn(client, isbn).await;
    }
    if enrichment.is_none() {
        enrichment = fetch_open_library_by_search(client, title, author).await;
    }
    let Some(enr) = enrichment else {
        return false;
    };

    let genres = map_subjects_to_genres(&enr.subjects);
    let cover_local = match enr.cover_url.as_deref() {
        Some(url) => {
            let dest = cache_dir
                .join("posters")
                .join(format!("book_{}.jpg", sanitize_book_cache_key(&enr.work_id)));
            crate::metadata::provider::download_and_cache_image(client, url, &dest).await
        }
        None => None,
    };

    let genres_json = serde_json::to_string(&genres).unwrap_or_else(|_| "[]".to_string());
    let publishers: Vec<String> = enr.publisher.iter().cloned().collect();
    let publishers_json = serde_json::to_string(&publishers).unwrap_or_else(|_| "[]".to_string());
    let authors_joined = enr.authors.join(", ");
    let final_title = enr
        .title
        .clone()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty());
    let final_year = enr.year.or(year);
    let final_isbn = enr
        .isbn
        .clone()
        .or_else(|| isbn.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()));
    let now = Utc::now().to_rfc3339();

    let updated = {
        let Ok(conn) = db.conn.lock() else {
            return false;
        };
        conn.execute(
            "UPDATE media_items SET
                work_id = ?1,
                external_id = CASE WHEN COALESCE(external_id, '') = '' THEN ?1 ELSE external_id END,
                title = COALESCE(?2, title),
                director = CASE WHEN COALESCE(director, '') = '' AND ?3 != '' THEN ?3 ELSE director END,
                year = COALESCE(?4, year),
                overview = CASE WHEN COALESCE(overview, '') = '' THEN ?5 ELSE overview END,
                genres_json = ?6,
                poster_local_path = COALESCE(?7, poster_local_path),
                page_count = COALESCE(page_count, ?8),
                publishers_json = CASE WHEN ?9 != '[]' THEN ?9 ELSE publishers_json END,
                publish_date = COALESCE(publish_date, ?10),
                isbn = COALESCE(isbn, ?11),
                updated_at = ?12
             WHERE id = ?13",
            params![
                enr.work_id,
                final_title,
                authors_joined,
                final_year,
                enr.overview,
                genres_json,
                cover_local,
                enr.page_count.map(|p| p as i32),
                publishers_json,
                enr.publish_date,
                final_isbn,
                now,
                item_id,
            ],
        )
        .map(|n| n > 0)
        .unwrap_or(false)
    };
    updated
}

struct ScannedBookEntry {
    path_str: String,
    file_name: String,
    size: i64,
    parsed: ParsedBook,
}

struct BookEnrichTarget {
    item_id: i64,
    title: String,
    author: Option<String>,
    isbn: Option<String>,
    year: Option<i32>,
}

fn process_scanned_book_entries(
    db: &Database,
    folder_id: i64,
    entries: Vec<ScannedBookEntry>,
) -> Result<(usize, Vec<BookEnrichTarget>), String> {
    use std::collections::BTreeMap;
    let mut raw_groups: BTreeMap<String, Vec<ScannedBookEntry>> = BTreeMap::new();
    for e in entries {
        let key = if let Some(gk) = e.parsed.group_key.clone() {
            format!("folder:{}", gk)
        } else {
            let stem = Path::new(&e.file_name)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or(&e.file_name);
            format!("title:{}", book_group_key_from_stem(stem))
        };
        raw_groups.entry(key).or_default().push(e);
    }

    // Fold title groups whose keys differ only by a leaked author suffix
    // (e.g. "art of seduction" vs "art of seduction robert greene").
    let mut groups: Vec<(String, Vec<ScannedBookEntry>)> = Vec::new();
    for (key, group) in raw_groups {
        let mut pending = Some(group);
        if let Some(title_key) = key.strip_prefix("title:") {
            for (existing_key, existing_group) in groups.iter_mut() {
                if let Some(existing_title_key) = existing_key.strip_prefix("title:") {
                    if book_group_keys_compatible(title_key, existing_title_key) {
                        if let Some(g) = pending.take() {
                            existing_group.extend(g);
                        }
                        break;
                    }
                }
            }
        }
        if let Some(g) = pending {
            groups.push((key, g));
        }
    }

    let mut new_files = 0usize;
    let mut to_enrich = Vec::new();
    for (group_key, mut group) in groups {
        group.sort_by(|a, b| {
            let pa = a.parsed.part.unwrap_or(i32::MAX);
            let pb = b.parsed.part.unwrap_or(i32::MAX);
            let ta = normalize_book_title_tokens(&a.parsed.title).len();
            let tb = normalize_book_title_tokens(&b.parsed.title).len();
            pa.cmp(&pb)
                .then_with(|| ta.cmp(&tb))
                .then_with(|| a.file_name.to_lowercase().cmp(&b.file_name.to_lowercase()))
        });
        let rep = &group[0];
        let title = rep.parsed.title.clone();
        let author = group.iter().find_map(|e| e.parsed.author.clone());
        let year = group.iter().find_map(|e| e.parsed.year);
        let isbn = group.iter().find_map(|e| e.parsed.isbn.clone());

        let title_key = group_key
            .strip_prefix("title:")
            .map(|s| s.to_string())
            .unwrap_or_else(|| normalize_book_title_tokens(&title).join(" "));

        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let mut matching: Vec<(i64, bool)> = Vec::new();
        if let Some(ref isbn_code) = isbn {
            let by_isbn: Option<(i64, bool)> = conn
                .query_row(
                    "SELECT id, (work_id IS NOT NULL AND work_id != '') FROM media_items WHERE media_type = 'book' AND isbn = ?1 LIMIT 1",
                    params![isbn_code],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(found) = by_isbn {
                matching.push(found);
            }
        }
        if matching.is_empty() {
            let candidates: Vec<(i64, String, bool)> = {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, title, (work_id IS NOT NULL AND work_id != '') FROM media_items WHERE media_type = 'book'",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                    .map_err(|e| e.to_string())?;
                rows.filter_map(|r| r.ok()).collect()
            };
            let mut file_stmt = conn
                .prepare("SELECT file_name FROM media_files WHERE media_item_id = ?1")
                .map_err(|e| e.to_string())?;
            for (id, row_title, has_work) in candidates {
                let row_key = normalize_book_title_tokens(&row_title).join(" ");
                let mut is_match = !title_key.is_empty()
                    && (row_key == title_key
                        || book_group_keys_compatible(&row_key, &title_key));
                if !is_match && !title_key.is_empty() {
                    let file_names: Vec<String> = file_stmt
                        .query_map(params![id], |r| r.get::<_, String>(0))
                        .map(|rows| rows.filter_map(|r| r.ok()).collect())
                        .unwrap_or_default();
                    for file_name in file_names {
                        let stem = Path::new(&file_name)
                            .file_stem()
                            .and_then(|s| s.to_str())
                            .unwrap_or(&file_name);
                        let file_key = book_group_key_from_stem(stem);
                        if !file_key.is_empty()
                            && (file_key == title_key
                                || book_group_keys_compatible(&file_key, &title_key))
                        {
                            is_match = true;
                            break;
                        }
                    }
                }
                if is_match {
                    matching.push((id, has_work));
                }
            }
        }

        let (item_id, matched) = if !matching.is_empty() {
            // Prefer an already-matched row as the surviving title, then merge
            // every other duplicate book row and its files into it.
            matching.sort_by_key(|(id, has_work)| (!*has_work, *id));
            let (target_id, _) = matching[0];
            let mut has_work = matching.iter().any(|(_, w)| *w);
            for (other_id, _) in matching.iter().skip(1) {
                if *other_id != target_id {
                    crate::db::media::merge_media_item_conn(&conn, *other_id, target_id, &now)
                        .map_err(|e| e.to_string())?;
                }
            }
            if let Some(ref a) = author {
                let _ = conn.execute(
                    "UPDATE media_items SET director = CASE WHEN COALESCE(director, '') = '' THEN ?1 ELSE director END, year = COALESCE(year, ?2) WHERE id = ?3",
                    params![a, year, target_id],
                );
            }
            has_work = has_work
                || conn
                    .query_row(
                        "SELECT (work_id IS NOT NULL AND work_id != '') FROM media_items WHERE id = ?1",
                        params![target_id],
                        |r| r.get::<_, bool>(0),
                    )
                    .unwrap_or(false);
            (target_id, has_work)
        } else {
            conn.execute(
                "INSERT INTO media_items (media_type, title, year, director, added_at) VALUES ('book', ?1, ?2, ?3, ?4)",
                params![title, year, author, now],
            )
            .map_err(|e| e.to_string())?;
            (conn.last_insert_rowid(), false)
        };

        for (idx, e) in group.iter().enumerate() {
            let episode = if e.parsed.is_audio {
                Some((idx + 1) as i32)
            } else {
                None
            };
            let existing_file: Option<(i64, i64)> = conn
                .query_row(
                    "SELECT id, file_size FROM media_files WHERE file_path = ?1",
                    params![e.path_str],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|err| err.to_string())?;
            let duration_secs = if e.parsed.is_audio {
                get_video_duration_secs(Path::new(&e.path_str))
            } else {
                None
            };
            if let Some((fid, prev_size)) = existing_file {
                conn.execute(
                    "UPDATE media_files SET media_item_id = ?1 WHERE id = ?2 AND media_item_id != ?1",
                    params![item_id, fid],
                )
                .map_err(|err| err.to_string())?;
                if prev_size != e.size || e.parsed.is_audio {
                    conn.execute(
                        "UPDATE media_files SET file_size = ?1, resolution = COALESCE(?2, resolution), duration_secs = COALESCE(duration_secs, ?3), episode = COALESCE(?4, episode) WHERE id = ?5",
                        params![e.size, e.parsed.file_format, duration_secs, episode, fid],
                    )
                    .map_err(|err| err.to_string())?;
                }
            } else {
                let now = Utc::now().to_rfc3339();
                conn.execute(
                    "INSERT INTO media_files (media_item_id, folder_id, file_path, file_name, file_size, episode, resolution, duration_secs, has_subtitles, added_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9)
                     ON CONFLICT(file_path) DO UPDATE SET
                        media_item_id = excluded.media_item_id,
                        folder_id = COALESCE(excluded.folder_id, media_files.folder_id),
                        file_size = excluded.file_size,
                        episode = COALESCE(excluded.episode, media_files.episode),
                        resolution = COALESCE(excluded.resolution, media_files.resolution),
                        duration_secs = COALESCE(media_files.duration_secs, excluded.duration_secs)",
                    params![
                        item_id,
                        folder_id,
                        e.path_str,
                        e.file_name,
                        e.size,
                        episode,
                        e.parsed.file_format,
                        duration_secs,
                        now
                    ],
                )
                .map_err(|err| err.to_string())?;
                new_files += 1;
            }
        }

        if !matched {
            let rep_stem = Path::new(&rep.file_name)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or(&rep.file_name);
            let standalone = group_key.starts_with("title:");
            let search_title = if standalone {
                if is_generic_book_stem(rep_stem) {
                    None
                } else {
                    Some(book_main_title_from_stem(rep_stem))
                }
            } else {
                Some(title.clone())
            };
            if let Some(search_title) = search_title {
                to_enrich.push(BookEnrichTarget {
                    item_id,
                    title: search_title,
                    author,
                    isbn,
                    year,
                });
            }
        }
    }
    Ok((new_files, to_enrich))
}


fn is_ignored_dir(name: &str) -> bool {
    // Folders starting with "_" or "." are non-library staging/notes areas
    // (e.g. a "_Non-Books" folder next to the books).
    if name.starts_with('_') || name.starts_with('.') {
        return true;
    }
    matches!(
        name.to_lowercase().as_str(),
        "$recycle.bin" | "system volume information" | "node_modules" | "__macosx"
    )
}

async fn enrich_media_item_with_fallback(
    db: &Database,
    cache_dir: &Path,
    settings: &crate::models::AppSettings,
    item_id: i64,
    title: &str,
    year: Option<i32>,
    media_type: &str,
) -> bool {
    if db.is_manual_metadata(item_id) {
        return false;
    }
    if crate::metadata::service::is_tmdb_byok_active(settings) {
        return tmdb::enrich_media_item(
            db,
            cache_dir,
            settings.effective_tmdb_api_key(),
            item_id,
            title,
            year,
            media_type,
        )
        .await
        .is_ok();
    }
    let Ok(candidates) = crate::metadata::cinemeta::search(
        crate::metadata::cinemeta::CINEMETA_BASE,
        media_type,
        title,
        year,
    )
    .await
    else {
        return false;
    };
    let Some(best) = candidates.into_iter().next() else {
        return false;
    };
    let Some(imdb_id) = best.imdb_id else {
        return false;
    };
    let Ok(detail) = crate::metadata::cinemeta::fetch_meta(
        crate::metadata::cinemeta::CINEMETA_BASE,
        media_type,
        &imdb_id,
    )
    .await
    else {
        return false;
    };
    crate::metadata::service::apply_detail_to_media_item(db, cache_dir, item_id, &detail)
        .await
        .is_ok()
}

pub async fn scan_all_folders(
    app: &tauri::AppHandle,
    db: &Arc<Database>,
    cache_dir: &Path,
    media_filter: Option<&str>,
    cancel_requested: &Arc<AtomicBool>,
    incomplete_qbt_paths: Vec<String>,
) -> Result<ScanResult, String> {
    let all_folders = db.list_folders()?;
    let watched_roots_lc: std::collections::HashSet<String> = all_folders
        .iter()
        .map(|f| f.path.trim().trim_end_matches(['\\', '/']).to_lowercase())
        .collect();
    // Never allow a watched folder root to block scanning the entire library
    let incomplete_qbt_paths: Vec<String> = incomplete_qbt_paths
        .into_iter()
        .filter(|p| {
            let norm = p.trim().trim_end_matches(['\\', '/']).to_lowercase();
            !norm.is_empty() && !watched_roots_lc.contains(&norm)
        })
        .collect();
    let folders: Vec<_> = all_folders
        .into_iter()
        .filter(|f| match media_filter {
            Some(mf) if mf == "movie" || mf == "tv" => f.media_hint == mf || f.media_hint == "auto",
            Some("book") => f.media_hint == "book" || f.media_hint == "auto",
            _ => true,
        })
        .collect();
    let settings = db.get_settings()?;
    let book_scan_only = matches!(media_filter, Some("book"));
    let video_scan_only = matches!(media_filter, Some("movie") | Some("tv"));

    emit_progress(app, "scanning", "Scanning watched folders...".to_string(), 0, 0);

    let app_clone = app.clone();
    let db_clone = Arc::clone(db);
    let cancel_clone = Arc::clone(cancel_requested);

    let (
        files_found,
        new_files,
        removed_files,
        items_to_enrich,
        book_items_to_enrich,
        cancelled,
    ) = tokio::task::spawn_blocking(move || -> Result<_, String> {
            let mut files_found = 0usize;
            let mut entries_checked = 0usize;
            let mut new_files = 0usize;
            let mut scanned_folder_ids = Vec::<i64>::new();
            let mut seen_paths = HashSet::<String>::new();
            let mut items_to_enrich = Vec::<(i64, String, Option<i32>, String)>::new();
            let mut book_items_to_enrich = Vec::<BookEnrichTarget>::new();

            for folder in &folders {
                let root = Path::new(&folder.path);
                if !root.exists() {
                    continue;
                }
                scanned_folder_ids.push(folder.id);
                let is_book_hint = folder.media_hint == "book";
                let is_auto_book_hint = folder.media_hint == "auto" && !video_scan_only;
                let scan_videos = folder.media_hint == "movie"
                    || folder.media_hint == "tv"
                    || (folder.media_hint == "auto" && !book_scan_only);
                let mut book_entries = Vec::<ScannedBookEntry>::new();

                let walker = WalkDir::new(root).into_iter().filter_entry(|e| {
                    if e.file_type().is_dir() {
                        if let Some(name) = e.file_name().to_str() {
                            return !is_ignored_dir(name);
                        }
                    }
                    true
                });

                for entry in walker.flatten() {
                    if cancel_clone.load(Ordering::SeqCst) {
                        return Ok((files_found, new_files, 0, items_to_enrich, book_items_to_enrich, true));
                    }

                    entries_checked += 1;
                    if entries_checked % 150 == 0 {
                        emit_progress(
                            &app_clone,
                            "scanning",
                            format!(
                                "Scanning... ({} items checked, {} files found)",
                                entries_checked, files_found
                            ),
                            files_found,
                            0,
                        );
                    }

                    let path = entry.path();
                    if !path.is_file() {
                        continue;
                    }
                    let is_book_candidate = if is_book_hint {
                        is_book_file(path)
                    } else if is_auto_book_hint {
                        is_ebook_file(path)
                    } else {
                        false
                    };
                    let is_video_candidate = scan_videos && is_video_file(path);
                    if !is_book_candidate && !is_video_candidate {
                        continue;
                    }
                    let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                    if is_video_candidate && is_sample_or_trailer(path, size) {
                        continue;
                    }

                    let path_str = path.to_string_lossy().to_string();
                    let path_lc = path_str.to_lowercase();
                    if incomplete_qbt_paths.iter().any(|inc| {
                        path_lc == *inc
                            || path_lc.starts_with(&format!("{}\\", inc))
                            || path_lc.starts_with(&format!("{}/", inc))
                    }) {
                        continue;
                    }
                    if db_clone.is_path_ignored(&path_str) {
                        continue;
                    }
                    seen_paths.insert(path_str.clone());
                    files_found += 1;

                    if is_book_candidate {
                        let parsed_book = parse_book_path(path, root);
                        if files_found == 1 || files_found % 25 == 0 {
                            emit_progress(
                                &app_clone,
                                "scanning",
                                format!("Found {} book files...", files_found),
                                files_found,
                                0,
                            );
                        }
                        let file_name = path
                            .file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or("book")
                            .to_string();
                        book_entries.push(ScannedBookEntry {
                            path_str,
                            file_name,
                            size: size as i64,
                            parsed: parsed_book,
                        });
                        continue;
                    }

                    let parsed = parse_media_path(path, root, &folder.media_hint);
                    let file_name = path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("video")
                        .to_string();

                    if files_found == 1 || files_found % 10 == 0 {
                        emit_progress(
                            &app_clone,
                            "scanning",
                            format!("Found {} video files...", files_found),
                            files_found,
                            0,
                        );
                    }

                    let (inserted, item_id, needs_tmdb) = upsert_scanned_file(
                        &db_clone,
                        folder.id,
                        &path_str,
                        &file_name,
                        size as i64,
                        &parsed.title,
                        parsed.year,
                        &parsed.media_type,
                        parsed.season,
                        parsed.episode,
                        parsed.resolution.as_deref(),
                        path,
                    )?;

                    if inserted {
                        new_files += 1;
                    }
                    if inserted && needs_tmdb {
                        items_to_enrich.push((item_id, parsed.title, parsed.year, parsed.media_type));
                    }
                }

                if !book_entries.is_empty() {
                    let (new_book_files, enrich_targets) =
                        process_scanned_book_entries(&db_clone, folder.id, book_entries)?;
                    new_files += new_book_files;
                    book_items_to_enrich.extend(enrich_targets);
                }
            }

            let removed_files = prune_missing_files(
                &db_clone,
                &scanned_folder_ids,
                &seen_paths,
                &incomplete_qbt_paths,
            )?;
            Ok((files_found, new_files, removed_files, items_to_enrich, book_items_to_enrich, false))
        })
        .await
        .map_err(|e| format!("Scan task failed: {}", e))??;

    if cancelled {
        emit_progress(app, "done", "Scan cancelled.".to_string(), 0, 0);
        return Ok(ScanResult {
            files_found,
            new_files,
            removed_files: 0,
            tmdb_matched: 0,
        });
    }

    // Notify UI to refresh immediately with newly discovered files before TMDB enrichment
    emit_progress(
        app,
        "matching",
        format!("Found {} files", files_found),
        0,
        items_to_enrich.len() + book_items_to_enrich.len(),
    );

    // Deduplicate items_to_enrich by item_id (already-matched items are skipped)
    let mut unique_items = Vec::new();
    let mut seen_ids = HashSet::new();
    for entry in items_to_enrich {
        if seen_ids.insert(entry.0) {
            unique_items.push(entry);
        }
    }

    let video_total = unique_items.len();
    let total_to_match = video_total + book_items_to_enrich.len();
    let mut tmdb_matched = 0usize;

    if video_total > 0 {
        for (idx, (item_id, title, year, media_type)) in unique_items.into_iter().enumerate() {
            if cancel_requested.load(Ordering::SeqCst) {
                emit_progress(
                    app,
                    "done",
                    format!(
                        "Cancelled ({} matched so far)",
                        tmdb_matched
                    ),
                    idx,
                    total_to_match,
                );
                return Ok(ScanResult {
                    files_found,
                    new_files,
                    removed_files,
                    tmdb_matched,
                });
            }
            emit_progress(
                app,
                "matching",
                format!("{}/{}: {}", idx + 1, total_to_match, title),
                idx + 1,
                total_to_match,
            );

            if enrich_media_item_with_fallback(
                db,
                cache_dir,
                &settings,
                item_id,
                &title,
                year,
                &media_type,
            )
            .await
            {
                tmdb_matched += 1;
            }
            // Gentle pacing to avoid TMDB rate limits on large libraries
            tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        }
    }

    // Book metadata enrichment via Open Library (ISBN first, then title + author search)
    if !book_items_to_enrich.is_empty() {
        let mut seen_book_ids = HashSet::new();
        let book_targets: Vec<BookEnrichTarget> = book_items_to_enrich
            .into_iter()
            .filter(|t| seen_book_ids.insert(t.item_id))
            .collect();
        let book_total = book_targets.len();
        for (idx, target) in book_targets.into_iter().enumerate() {
            if cancel_requested.load(Ordering::SeqCst) {
                emit_progress(
                    app,
                    "done",
                    format!("Cancelled ({} matched so far)", tmdb_matched),
                    video_total + idx,
                    video_total + book_total,
                );
                return Ok(ScanResult {
                    files_found,
                    new_files,
                    removed_files,
                    tmdb_matched,
                });
            }
            emit_progress(
                app,
                "matching",
                format!(
                    "{}/{}: {}",
                    video_total + idx + 1,
                    total_to_match,
                    target.title
                ),
                video_total + idx + 1,
                video_total + book_total,
            );
            if enrich_book_item(
                db,
                cache_dir,
                target.item_id,
                &target.title,
                target.author.as_deref(),
                target.isbn.as_deref(),
                target.year,
            )
            .await
            {
                tmdb_matched += 1;
            }
            tokio::time::sleep(std::time::Duration::from_millis(120)).await;
        }
    }

    let result = ScanResult {
        files_found,
        new_files,
        removed_files,
        tmdb_matched,
    };

    emit_progress(
        app,
        "done",
        format!(
            "Done: {} files ({} new, {} matched)",
            files_found, new_files, tmdb_matched
        ),
        total_to_match,
        total_to_match,
    );

    Ok(result)
}

async fn rematch_book_target(
    db: &Database,
    cache_dir: &Path,
    item_id: i64,
    file_path: &str,
    root_path: &str,
    clear_work_id: bool,
) -> (String, bool) {
    let parsed_book = parse_book_path(Path::new(file_path), Path::new(root_path));
    let title_for_progress = parsed_book.title.clone();
    let author_str = parsed_book.author.clone().unwrap_or_default();
    if let Ok(conn) = db.conn.lock() {
        if clear_work_id {
            let _ = conn.execute(
                "UPDATE media_items SET work_id = NULL, external_id = NULL, title = ?1, year = COALESCE(?2, year), director = CASE WHEN ?3 != '' THEN ?3 ELSE director END WHERE id = ?4",
                params![parsed_book.title, parsed_book.year, author_str, item_id],
            );
        } else {
            let _ = conn.execute(
                "UPDATE media_items SET title = ?1, year = COALESCE(?2, year), director = CASE WHEN COALESCE(director, '') = '' AND ?3 != '' THEN ?3 ELSE director END WHERE id = ?4",
                params![parsed_book.title, parsed_book.year, author_str, item_id],
            );
        }
    }
    let matched = enrich_book_item(
        db,
        cache_dir,
        item_id,
        &parsed_book.title,
        parsed_book.author.as_deref(),
        parsed_book.isbn.as_deref(),
        parsed_book.year,
    )
    .await;
    (title_for_progress, matched)
}

pub async fn rematch_unmatched(
    app: &tauri::AppHandle,
    db: &Database,
    cache_dir: &Path,
    cancel_requested: &AtomicBool,
) -> Result<ScanResult, String> {
    let settings = db.get_settings()?;

    let targets: Vec<(i64, String, String, String, String)> = {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT m.id, mf.file_path, COALESCE(wf.path, ''), COALESCE(wf.media_hint, m.media_type), m.media_type
                 FROM media_items m
                 JOIN media_files mf ON mf.media_item_id = m.id
                 LEFT JOIN watched_folders wf ON wf.id = mf.folder_id
                 WHERE ((m.media_type = 'book' AND (m.work_id IS NULL OR m.work_id = ''))
                        OR (m.media_type != 'book' AND m.tmdb_id IS NULL))
                   AND COALESCE(m.auto_match_disabled, 0) = 0
                   AND COALESCE(m.metadata_source, 'auto') != 'manual'
                 GROUP BY m.id",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        out
    };

    let total = targets.len();
    let mut tmdb_matched = 0usize;

    for (idx, (item_id, file_path, root_path, hint, media_type)) in targets.into_iter().enumerate() {
        if cancel_requested.load(Ordering::SeqCst) {
            emit_progress(
                app,
                "done",
                format!("Cancelled ({} matched)", tmdb_matched),
                idx,
                total,
            );
            return Ok(ScanResult {
                files_found: total,
                new_files: 0,
                removed_files: 0,
                tmdb_matched,
            });
        }

        if media_type == "book" {
            let parsed_book = parse_book_path(Path::new(&file_path), Path::new(&root_path));
            emit_progress(
                app,
                "matching",
                format!("Re-matching book ({}/{}): {}", idx + 1, total, parsed_book.title),
                idx + 1,
                total,
            );
            let (_title, matched) = rematch_book_target(
                db,
                cache_dir,
                item_id,
                &file_path,
                &root_path,
                false,
            )
            .await;
            if matched {
                tmdb_matched += 1;
            }
            tokio::time::sleep(std::time::Duration::from_millis(120)).await;
            continue;
        }

        let parsed = parse_media_path(Path::new(&file_path), Path::new(&root_path), &hint);

        emit_progress(
            app,
            "matching",
            format!("Re-matching ({}/{}): {}", idx + 1, total, parsed.title),
            idx + 1,
            total,
        );

        // Update parsed title/year/type before TMDB lookup
        if let Ok(conn) = db.conn.lock() {
            let _ = conn.execute(
                "UPDATE media_items SET title = ?1, year = ?2, media_type = ?3 WHERE id = ?4",
                params![parsed.title, parsed.year, parsed.media_type, item_id],
            );
        }

        if enrich_media_item_with_fallback(
            db,
            cache_dir,
            &settings,
            item_id,
            &parsed.title,
            parsed.year,
            &parsed.media_type,
        )
        .await
        {
            tmdb_matched += 1;
        }

        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
    }

    emit_progress(
        app,
        "done",
        format!("Re-matched {} of {} unmatched items", tmdb_matched, total),
        total,
        total,
    );

    Ok(ScanResult {
        files_found: total,
        new_files: 0,
        removed_files: 0,
        tmdb_matched,
    })
}

pub async fn rematch_items(
    app: &tauri::AppHandle,
    db: &Database,
    cache_dir: &Path,
    media_ids: &[i64],
    cancel_requested: &AtomicBool,
) -> Result<ScanResult, String> {
    let settings = db.get_settings()?;

    let targets: Vec<(i64, String, String, String, String)> = {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for &mid in media_ids {
            let row: Option<(i64, String, String, String, String)> = conn
                .query_row(
                    "SELECT m.id, mf.file_path, COALESCE(wf.path, ''), COALESCE(wf.media_hint, m.media_type), m.media_type
                     FROM media_items m
                     JOIN media_files mf ON mf.media_item_id = m.id
                     LEFT JOIN watched_folders wf ON wf.id = mf.folder_id
                     WHERE m.id = ?1
                       AND COALESCE(m.metadata_source, 'auto') != 'manual'
                     LIMIT 1",
                    params![mid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(t) = row {
                out.push(t);
            }
        }
        out
    };

    let total = targets.len();
    let mut tmdb_matched = 0usize;

    for (idx, (item_id, file_path, root_path, hint, media_type)) in targets.into_iter().enumerate() {
        if cancel_requested.load(Ordering::SeqCst) {
            emit_progress(
                app,
                "done",
                format!("Cancelled ({} matched)", tmdb_matched),
                idx,
                total,
            );
            return Ok(ScanResult {
                files_found: total,
                new_files: 0,
                removed_files: 0,
                tmdb_matched,
            });
        }

        if media_type == "book" {
            let parsed_book = parse_book_path(Path::new(&file_path), Path::new(&root_path));
            emit_progress(
                app,
                "matching",
                format!("Re-matching book ({}/{}): {}", idx + 1, total, parsed_book.title),
                idx + 1,
                total,
            );
            let (_title, matched) = rematch_book_target(
                db,
                cache_dir,
                item_id,
                &file_path,
                &root_path,
                true,
            )
            .await;
            if matched {
                tmdb_matched += 1;
            }
            tokio::time::sleep(std::time::Duration::from_millis(120)).await;
            continue;
        }

        let parsed = parse_media_path(Path::new(&file_path), Path::new(&root_path), &hint);

        emit_progress(
            app,
            "matching",
            format!("Re-matching ({}/{}): {}", idx + 1, total, parsed.title),
            idx + 1,
            total,
        );

        if let Ok(conn) = db.conn.lock() {
            let _ = conn.execute(
                "UPDATE media_items SET tmdb_id = NULL, title = ?1, year = ?2, media_type = ?3 WHERE id = ?4",
                params![parsed.title, parsed.year, parsed.media_type, item_id],
            );
        }

        if enrich_media_item_with_fallback(
            db,
            cache_dir,
            &settings,
            item_id,
            &parsed.title,
            parsed.year,
            &parsed.media_type,
        )
        .await
        {
            tmdb_matched += 1;
        }

        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
    }

    emit_progress(
        app,
        "done",
        format!("Re-matched {} of {} selected items", tmdb_matched, total),
        total,
        total,
    );

    Ok(ScanResult {
        files_found: total,
        new_files: 0,
        removed_files: 0,
        tmdb_matched,
    })
}

pub async fn import_folder_as_title(
    db: &Arc<Database>,
    cache_dir: &Path,
    folder_path: &str,
    media_type: &str,
    title_or_tmdb: &str,
    year: Option<i32>,
) -> Result<i64, String> {
    let root = Path::new(folder_path);
    if !root.exists() || (!root.is_dir() && !root.is_file()) {
        return Err("Selected file or folder does not exist.".to_string());
    }

    let settings = db.get_settings()?;

    // Link to an existing watched source folder if it's inside one, otherwise keep folder_id = None
    // so this specific folder is NOT added as a watched source.
    let existing_folders = db.list_folders()?;
    let folder_id: Option<i64> = existing_folders
        .iter()
        .find(|f| root.starts_with(Path::new(&f.path)))
        .map(|f| f.id);

    // Collect video files (either the single picked file or recursively in the folder)
    let mut video_files = Vec::new();
    if root.is_file() {
        if !is_video_file(root) {
            return Err("Selected file is not a supported video file.".to_string());
        }
        let size = root.metadata().map(|m| m.len()).unwrap_or(0);
        video_files.push((root.to_path_buf(), size as i64));
    } else {
        for entry in WalkDir::new(root).into_iter().flatten() {
            let p = entry.path();
            if !p.is_file() || !is_video_file(p) {
                continue;
            }
            let stem_lc = p
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_lowercase();
            if stem_lc == "sample"
                || stem_lc.ends_with("-sample")
                || stem_lc.ends_with(".sample")
                || stem_lc.contains("trailer")
            {
                continue;
            }
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            video_files.push((p.to_path_buf(), size as i64));
        }
    }

    if video_files.is_empty() {
        return Err("No video files found in that folder.".to_string());
    }

    let trimmed_input = title_or_tmdb.trim();
    let direct_tmdb_id: Option<i64> = if let Ok(id) = trimmed_input.parse::<i64>() {
        Some(id)
    } else if trimmed_input.contains("themoviedb.org/") {
        trimmed_input
            .split('/')
            .find_map(|seg| seg.split('-').next()?.parse::<i64>().ok())
    } else {
        None
    };

    let display_title = if direct_tmdb_id.is_some() || trimmed_input.is_empty() {
        root.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("Untitled")
            .to_string()
    } else {
        trimmed_input.to_string()
    };

    let now = Utc::now().to_rfc3339();
    let (item_id, already_matched): (i64, bool) = {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;

        // Reuse existing media_item if one matches by TMDB ID or by (title, media_type)
        let existing_by_tmdb: Option<i64> = match direct_tmdb_id {
            Some(tid) => conn
                .query_row(
                    "SELECT id FROM media_items WHERE tmdb_id = ?1 AND media_type = ?2 LIMIT 1",
                    params![tid, media_type],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?,
            None => None,
        };

        let existing_by_title: Option<(i64, bool)> = if existing_by_tmdb.is_none() {
            conn.query_row(
                "SELECT id, tmdb_id IS NOT NULL FROM media_items WHERE LOWER(title) = LOWER(?1) AND media_type = ?2 LIMIT 1",
                params![display_title, media_type],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?
        } else {
            None
        };

        let (mid, matched) = if let Some(eid) = existing_by_tmdb {
            (eid, true)
        } else if let Some((eid, has_tmdb)) = existing_by_title {
            (eid, has_tmdb)
        } else {
            conn.execute(
                "INSERT INTO media_items (media_type, title, year, added_at) VALUES (?1, ?2, ?3, ?4)",
                params![media_type, display_title, year, now],
            )
            .map_err(|e| e.to_string())?;
            (conn.last_insert_rowid(), false)
        };

        for (p, size) in &video_files {
            let path_str = p.to_string_lossy().to_string();
            let file_name = p
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("video")
                .to_string();
            let parse_root = if root.is_file() {
                root.parent().unwrap_or(root)
            } else {
                root
            };
            let parsed = parse_media_path(p, parse_root, media_type);
            let has_subs = detect_subtitles(p);

            // Ensure explicitly imported files are not blocked by ignored_paths
            let _ = conn.execute(
                "DELETE FROM ignored_paths WHERE file_path = ?1",
                params![path_str],
            );

            // Insert new files or move existing ones to this item
            conn.execute(
                "INSERT INTO media_files (media_item_id, folder_id, file_path, file_name, file_size, season, episode, resolution, has_subtitles, added_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(file_path) DO UPDATE SET
                    media_item_id = excluded.media_item_id,
                    season = COALESCE(excluded.season, media_files.season),
                    episode = COALESCE(excluded.episode, media_files.episode),
                    resolution = COALESCE(excluded.resolution, media_files.resolution),
                    has_subtitles = excluded.has_subtitles",
                params![
                    mid,
                    folder_id,
                    path_str,
                    file_name,
                    size,
                    if media_type == "tv" { parsed.season } else { None },
                    if media_type == "tv" { parsed.episode } else { None },
                    parsed.resolution,
                    if has_subs { 1 } else { 0 },
                    now
                ],
            )
            .map_err(|e| e.to_string())?;
        }

        // Only prune completely untracked orphaned items left behind after moving files
        crate::db::prune_untracked_orphans(&conn)?;

        (mid, matched)
    };

    if !already_matched && !db.is_manual_metadata(item_id) {
        if let Some(tid) = direct_tmdb_id {
            if crate::metadata::service::is_tmdb_byok_active(&settings) {
                let _ = tmdb::apply_tmdb_match(
                    db,
                    cache_dir,
                    settings.effective_tmdb_api_key(),
                    item_id,
                    tid,
                    media_type,
                )
                .await;
            } else {
                let _ = enrich_media_item_with_fallback(
                    db,
                    cache_dir,
                    &settings,
                    item_id,
                    &display_title,
                    year,
                    media_type,
                )
                .await;
            }
        } else {
            let _ = enrich_media_item_with_fallback(
                db,
                cache_dir,
                &settings,
                item_id,
                &display_title,
                year,
                media_type,
            )
            .await;
        }
    }

    Ok(item_id)
}

#[allow(clippy::too_many_arguments)]
fn upsert_scanned_file(
    db: &Database,
    folder_id: i64,
    file_path: &str,
    file_name: &str,
    file_size: i64,
    title: &str,
    year: Option<i32>,
    media_type: &str,
    season: Option<i32>,
    episode: Option<i32>,
    resolution: Option<&str>,
    raw_path: &Path,
) -> Result<(bool, i64, bool), String> {
    let conn = db.conn.lock().map_err(|e| e.to_string())?;
    let existing: Option<(i64, i64, i64)> = conn
        .query_row(
            "SELECT id, media_item_id, file_size FROM media_files WHERE file_path = ?1",
            params![file_path],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    if let Some((fid, mid, prev_size)) = existing {
        // Fast path: skip subtitle disk scan if file size hasn't changed
        if prev_size != file_size {
            let has_subs = detect_subtitles(raw_path);
            conn.execute(
                "UPDATE media_files SET file_size = ?1, resolution = COALESCE(?2, resolution), has_subtitles = ?3 WHERE id = ?4",
                params![file_size, resolution, if has_subs { 1 } else { 0 }, fid],
            )
            .map_err(|e| e.to_string())?;
        }

        let has_tmdb: bool = conn
            .query_row(
                "SELECT tmdb_id IS NOT NULL FROM media_items WHERE id = ?1",
                params![mid],
                |r| r.get(0),
            )
            .unwrap_or(false);

        return Ok((false, mid, !has_tmdb));
    }

    // Check if this exact file (same file_name and file_size) was moved from a path that no longer exists
    let mut move_stmt = conn
        .prepare("SELECT id, media_item_id, file_path FROM media_files WHERE file_name = ?1 AND file_size = ?2")
        .map_err(|e| e.to_string())?;
    let move_candidates: Vec<(i64, i64, String)> = move_stmt
        .query_map(params![file_name, file_size], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    drop(move_stmt);

    if let Some((fid, mid, _)) = move_candidates
        .into_iter()
        .find(|(_, _, old_path)| !Path::new(old_path).exists())
    {
        let has_subs = detect_subtitles(raw_path);
        conn.execute(
            "UPDATE media_files SET file_path = ?1, folder_id = ?2, has_subtitles = ?3 WHERE id = ?4",
            params![file_path, folder_id, if has_subs { 1 } else { 0 }, fid],
        )
        .map_err(|e| e.to_string())?;

        let has_tmdb: bool = conn
            .query_row(
                "SELECT tmdb_id IS NOT NULL FROM media_items WHERE id = ?1",
                params![mid],
                |r| r.get(0),
            )
            .unwrap_or(false);

        return Ok((false, mid, !has_tmdb));
    }

    let has_subtitles = detect_subtitles(raw_path);
    let duration_secs = get_video_duration_secs(raw_path);
    let now = Utc::now().to_rfc3339();

    let existing_item: Option<(i64, bool)> = conn
        .query_row(
            "SELECT id, tmdb_id IS NOT NULL FROM media_items WHERE LOWER(title) = LOWER(?1) AND media_type = ?2 LIMIT 1",
            params![title, media_type],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    let (media_item_id, needs_tmdb) = match existing_item {
        Some((id, has_tmdb)) => (id, !has_tmdb),
        None => {
            conn.execute(
                "INSERT INTO media_items (media_type, title, year, added_at) VALUES (?1, ?2, ?3, ?4)",
                params![media_type, title, year, now],
            )
            .map_err(|e| e.to_string())?;
            (conn.last_insert_rowid(), true)
        }
    };

    conn.execute(
        "INSERT INTO media_files (media_item_id, folder_id, file_path, file_name, file_size, season, episode, resolution, duration_secs, has_subtitles, added_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            media_item_id,
            folder_id,
            file_path,
            file_name,
            file_size,
            season,
            episode,
            resolution,
            duration_secs,
            if has_subtitles { 1 } else { 0 },
            now
        ],
    )
    .map_err(|e| e.to_string())?;

    Ok((true, media_item_id, needs_tmdb))
}

/// Indexes a completed torrent's video file(s) into `media_items` and `media_files`
/// using its linked `TorrentMatch` (`tmdb_id` / `media_type`), even when the
/// filename differs from the TMDB title or the download folder is not a watched folder.
pub(crate) fn index_completed_torrent_to_library(
    db: &Database,
    content_path: &str,
    m: &TorrentMatch,
) -> Result<Option<i64>, String> {
    if !m.is_media || (m.media_type != "movie" && m.media_type != "tv") {
        return Ok(None);
    }
    let Some(tmdb_id) = m.tmdb_id else {
        return Ok(None);
    };
    let trimmed = content_path.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let root = Path::new(trimmed);
    if !root.exists() {
        return Ok(None);
    }

    let norm = trimmed.trim_end_matches(['\\', '/']).to_lowercase();
    let existing_folders = db.list_folders()?;
    if existing_folders
        .iter()
        .any(|f| f.path.trim().trim_end_matches(['\\', '/']).to_lowercase() == norm)
    {
        return Ok(None);
    }

    let mut video_files: Vec<(PathBuf, i64)> = Vec::new();
    if root.is_file() {
        if is_video_file(root) {
            let size = root.metadata().map(|meta| meta.len()).unwrap_or(0);
            if !is_sample_or_trailer(root, size) {
                video_files.push((root.to_path_buf(), size as i64));
            }
        }
    } else if root.is_dir() {
        let walker = WalkDir::new(root).into_iter().filter_entry(|e| {
            if e.file_type().is_dir() {
                if let Some(name) = e.file_name().to_str() {
                    return !is_ignored_dir(name);
                }
            }
            true
        });
        for entry in walker.flatten() {
            let p = entry.path();
            if !p.is_file() || !is_video_file(p) {
                continue;
            }
            let size = entry.metadata().map(|meta| meta.len()).unwrap_or(0);
            if is_sample_or_trailer(p, size) {
                continue;
            }
            video_files.push((p.to_path_buf(), size as i64));
        }
    }

    if video_files.is_empty() {
        return Ok(None);
    }

    let folder_id: Option<i64> = existing_folders
        .iter()
        .find(|f| root.starts_with(Path::new(&f.path)))
        .map(|f| f.id);
    let parse_root = if root.is_file() {
        root.parent().unwrap_or(root)
    } else {
        root
    };
    let now = Utc::now().to_rfc3339();
    let display_title = if m.title.trim().is_empty() {
        root.file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Untitled")
            .to_string()
    } else {
        m.title.trim().to_string()
    };

    let conn = db.conn.lock().map_err(|e| e.to_string())?;
    let existing_by_tmdb: Option<i64> = conn
        .query_row(
            "SELECT id FROM media_items WHERE tmdb_id = ?1 AND media_type = ?2 LIMIT 1",
            params![tmdb_id, m.media_type],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    let existing_by_imdb: Option<i64> = if existing_by_tmdb.is_none() {
        if let Some(imdb) = m.imdb_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            conn.query_row(
                "SELECT id FROM media_items WHERE LOWER(imdb_id) = LOWER(?1) AND media_type = ?2 LIMIT 1",
                params![imdb, m.media_type],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
        } else {
            None
        }
    } else {
        None
    };

    let media_item_id = if let Some(eid) = existing_by_tmdb.or(existing_by_imdb) {
        eid
    } else {
        let genres_json = serde_json::to_string(&m.genres).unwrap_or_else(|_| "[]".to_string());
        conn.execute(
            "INSERT INTO media_items (tmdb_id, imdb_id, media_type, title, year, director, genres_json, poster_local_path, rating, runtime, added_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                tmdb_id,
                m.imdb_id,
                m.media_type,
                display_title,
                m.year,
                m.director,
                genres_json,
                m.poster_local_path,
                m.rating,
                m.runtime,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        conn.last_insert_rowid()
    };

    for (p, size) in &video_files {
        let path_str = p.to_string_lossy().to_string();
        let file_name = p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("video")
            .to_string();
        let parsed = parse_media_path(p, parse_root, &m.media_type);
        let has_subs = detect_subtitles(p);
        let duration_secs = get_video_duration_secs(p);

        conn.execute(
            "INSERT INTO media_files (media_item_id, folder_id, file_path, file_name, file_size, season, episode, resolution, duration_secs, has_subtitles, added_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(file_path) DO UPDATE SET
                media_item_id = excluded.media_item_id,
                folder_id = COALESCE(excluded.folder_id, media_files.folder_id),
                file_size = excluded.file_size,
                season = COALESCE(excluded.season, media_files.season),
                episode = COALESCE(excluded.episode, media_files.episode),
                resolution = COALESCE(excluded.resolution, media_files.resolution),
                duration_secs = COALESCE(media_files.duration_secs, excluded.duration_secs),
                has_subtitles = excluded.has_subtitles",
            params![
                media_item_id,
                folder_id,
                path_str,
                file_name,
                size,
                if m.media_type == "tv" { parsed.season } else { None },
                if m.media_type == "tv" { parsed.episode } else { None },
                parsed.resolution.or_else(|| m.resolution.clone()),
                duration_secs,
                if has_subs { 1 } else { 0 },
                now
            ],
        )
        .map_err(|e| e.to_string())?;
    }

    crate::db::prune_untracked_orphans(&conn)?;
    Ok(Some(media_item_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn completed_torrent_indexes_into_linked_tmdb_item_even_with_different_filename() {
        let dir = std::env::temp_dir().join(format!(
            "watchflow_torrent_index_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let db = Database::init(dir.join("test.db")).unwrap();
        // Pre-existing tracked TMDB title with no files yet.
        let target_id: i64 = {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO media_items (tmdb_id, media_type, title, year, track_status, added_at)
                 VALUES (99999, 'movie', 'The Further Mis-Adventures of Cliff Booth', 2026, 'planned', '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();
            conn.last_insert_rowid()
        };

        // Downloaded file with a completely different filename (>5 MB so not treated as sample).
        let video_path = dir.join("Untitled.Cliff.Booth.Movie.2026.1080p.WEBRip.mp4");
        {
            let f = std::fs::File::create(&video_path).unwrap();
            f.set_len(6 * 1024 * 1024).unwrap();
        }

        let tm = TorrentMatch {
            hash: "abc123".to_string(),
            tmdb_id: Some(99999),
            imdb_id: None,
            media_type: "movie".to_string(),
            title: "The Further Mis-Adventures of Cliff Booth".to_string(),
            year: Some(2026),
            director: None,
            genres: vec![],
            poster_local_path: None,
            rating: None,
            runtime: Some(120),
            resolution: Some("1080p".to_string()),
            is_media: true,
            media_item_id: None,
            files_checked: true,
        };

        let linked_id = index_completed_torrent_to_library(
            &db,
            video_path.to_str().unwrap(),
            &tm,
        )
        .unwrap();

        assert_eq!(linked_id, Some(target_id));
        assert!(db.media_item_has_tmdb(target_id, 99999, "movie"));

        let detail = db.get_media_detail(target_id).unwrap();
        assert_eq!(detail.files.len(), 1);
        assert_eq!(
            detail.files[0].file_name,
            "Untitled.Cliff.Booth.Movie.2026.1080p.WEBRip.mp4"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}

fn prune_missing_files(
    db: &Database,
    scanned_folder_ids: &[i64],
    seen_paths: &HashSet<String>,
    incomplete_qbt_paths: &[String],
) -> Result<usize, String> {
    if scanned_folder_ids.is_empty() {
        return Ok(0);
    }
    let conn = db.conn.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id, folder_id, file_path FROM media_files")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, Option<i64>>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;

    let mut to_delete = Vec::new();
    for r in rows {
        let (id, folder_id, path) = r.map_err(|e| e.to_string())?;
        if let Some(fid) = folder_id {
            if scanned_folder_ids.contains(&fid) && !seen_paths.contains(&path) {
                let path_lc = path.to_lowercase();
                let is_incomplete = incomplete_qbt_paths.iter().any(|inc| {
                    path_lc == *inc
                        || path_lc.starts_with(&format!("{}\\", inc))
                        || path_lc.starts_with(&format!("{}/", inc))
                });
                if is_incomplete || !PathBuf::from(&path).exists() {
                    to_delete.push(id);
                }
            }
        }
    }
    drop(stmt);

    let count = to_delete.len();
    for id in to_delete {
        conn.execute("DELETE FROM media_files WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
    }
    if count > 0 {
        crate::db::prune_untracked_orphans(&conn)?;
    }
    Ok(count)
}

pub(crate) fn refresh_watchers(app: &tauri::AppHandle, state: &AppState) -> Result<(), String> {
    let folders = state.db.list_folders()?;
    let handle = app.clone();

    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(event) = res {
            use notify::{event::ModifyKind, EventKind};
            if matches!(
                event.kind,
                EventKind::Create(_)
                    | EventKind::Remove(_)
                    | EventKind::Modify(ModifyKind::Name(_))
            ) {
                // Ignore non-video files (e.g. poster.ico, poster.jpg, desktop.ini, .srt, .!qB)
                // and ignore bare directory creation (e.g. qBittorrent creating a new download folder);
                // include directory removals/renames and video file creations/renames.
                let is_create = matches!(event.kind, EventKind::Create(_));
                let relevant = event.paths.iter().any(|p| {
                    let ext_lc = p
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|s| s.to_lowercase())
                        .unwrap_or_default();
                    if ext_lc == "!qb" || ext_lc == "part" || ext_lc == "parts" {
                        return false;
                    }
                    if is_create {
                        is_video_file(p) || is_book_file(p)
                    } else {
                        is_video_file(p) || is_book_file(p) || p.is_dir() || p.extension().is_none()
                    }
                });
                if relevant {
                    let _ = handle.emit("library-fs-changed", ());
                }
            }
        }
    })
    .map_err(|e| e.to_string())?;

    for f in folders {
        let p = PathBuf::from(&f.path);
        if p.exists() {
            let _ = watcher.watch(&p, RecursiveMode::Recursive);
        }
    }

    let mut guard = state.watcher.lock().map_err(|e| e.to_string())?;
    *guard = Some(watcher);
    Ok(())
}
