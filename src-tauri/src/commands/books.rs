use crate::metadata::provider::download_and_cache_image;
use crate::models::{
    AddBookChapterBookmarkInput, BookChapterBookmark, BookDuplicateInfo, MediaItem,
    MergeDuplicateBooksResult, ReadingProgress, SaveReadingProgressInput, SwitchBookEditionInput,
    TrackBookInput, UpdateBookProgressInput,
};
use crate::AppState;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{LazyLock, Mutex};
use tauri::State;

/// Metadata for one Goodreads edition, parsed from the Apollo state embedded
/// in its public book page (`<script id="__NEXT_DATA__">`).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoodreadsBookMetadata {
    pub book_id: String,
    pub work_id: Option<String>,
    pub title: String,
    pub title_complete: Option<String>,
    pub authors: Vec<String>,
    pub translators: Vec<String>,
    pub original_title: Option<String>,
    pub cover_url: Option<String>,
    pub description: Option<String>,
    pub page_count: Option<i32>,
    pub publisher: Option<String>,
    pub published_at: Option<String>,
    pub isbn: Option<String>,
    pub isbn13: Option<String>,
    pub format: Option<String>,
    pub language: Option<String>,
    pub rating: Option<f64>,
    pub genres: Vec<String>,
}

fn json_trimmed<'a>(value: &'a serde_json::Value, key: &str) -> Option<&'a str> {
    value
        .get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn strip_html(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_tag = false;
    for ch in raw.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                out.push(' ');
            }
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.replace("&nbsp;", " ")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn ms_to_date(ms: i64) -> Option<String> {
    use chrono::Datelike;
    let dt = chrono::DateTime::from_timestamp_millis(ms)?;
    if !(1000..=2100).contains(&dt.year()) {
        return None;
    }
    Some(dt.format("%Y-%m-%d").to_string())
}

fn extract_next_data(html: &str) -> Option<serde_json::Value> {
    let marker = html.find("id=\"__NEXT_DATA__\"")?;
    let open_end = html[marker..].find('>')? + marker + 1;
    let close = html[open_end..].find("</script>")? + open_end;
    serde_json::from_str(html[open_end..close].trim()).ok()
}

fn parse_goodreads_metadata(html: &str, book_id: &str) -> Option<GoodreadsBookMetadata> {
    let next = extract_next_data(html)?;
    let apollo = next.pointer("/props/pageProps/apolloState")?.as_object()?;

    // Prefer the Book record whose legacyId matches the requested edition.
    let mut matched_book: Option<&serde_json::Value> = None;
    let mut fallback_book: Option<&serde_json::Value> = None;
    for (key, value) in apollo {
        if !key.starts_with("Book:") || json_trimmed(value, "title").is_none() {
            continue;
        }
        if fallback_book.is_none() {
            fallback_book = Some(value);
        }
        if value
            .get("legacyId")
            .and_then(|v| v.as_i64())
            .map(|v| v.to_string())
            .as_deref()
            == Some(book_id)
        {
            matched_book = Some(value);
            break;
        }
    }
    let book = matched_book.or(fallback_book)?;
    let title = json_trimmed(book, "title")
        .or_else(|| json_trimmed(book, "titleComplete"))?
        .to_string();
    let title_complete = json_trimmed(book, "titleComplete").map(str::to_string);

    // Primary contributor is the author; secondary edges carry co-authors and
    // translators (which are kept separate so translators aren't listed as
    // authors).
    let mut authors: Vec<String> = Vec::new();
    let mut translators: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut push_contributor = |edge: &serde_json::Value, default_author: bool| {
        let role = json_trimmed(edge, "role").unwrap_or(if default_author {
            "Author"
        } else {
            ""
        });
        let Some(reference) = edge.pointer("/node/__ref").and_then(|v| v.as_str()) else {
            return;
        };
        let Some(name) = apollo
            .get(reference)
            .and_then(|c| json_trimmed(c, "name"))
        else {
            return;
        };
        if !seen.insert(name.to_string()) {
            return;
        }
        if role.eq_ignore_ascii_case("Author") {
            authors.push(name.to_string());
        } else if role.eq_ignore_ascii_case("Translator") {
            translators.push(name.to_string());
        }
    };
    if let Some(primary) = book.get("primaryContributorEdge") {
        push_contributor(primary, true);
    }
    if let Some(secondaries) = book.get("secondaryContributorEdges").and_then(|v| v.as_array()) {
        for edge in secondaries {
            push_contributor(edge, false);
        }
    }
    if authors.is_empty() {
        if let Some(primary) = book.get("primaryContributorEdge") {
            if let Some(name) = primary
                .pointer("/node/__ref")
                .and_then(|v| v.as_str())
                .and_then(|key| apollo.get(key))
                .and_then(|c| json_trimmed(c, "name"))
            {
                authors.push(name.to_string());
            }
        }
    }

    let work = book
        .pointer("/work/__ref")
        .and_then(|v| v.as_str())
        .and_then(|key| apollo.get(key));
    let work_details = work.and_then(|w| w.get("details"));
    let original_title = work_details
        .and_then(|d| json_trimmed(d, "originalTitle"))
        .map(str::to_string);
    let work_id = work
        .and_then(|w| w.get("legacyId"))
        .and_then(|v| v.as_i64())
        .map(|v| v.to_string())
        .or_else(|| {
            let url = work_details
                .and_then(|d| json_trimmed(d, "webUrl"))
                .unwrap_or("");
            let rest = url.split("/work/").nth(1)?;
            let slug = rest.split(['-', '/', '?']).next().unwrap_or("").trim();
            if slug.is_empty() {
                None
            } else {
                Some(slug.to_string())
            }
        });
    let rating = work
        .and_then(|w| w.pointer("/stats/averageRating"))
        .and_then(|v| v.as_f64())
        .filter(|r| *r > 0.0 && *r <= 5.0);

    let details = book.get("details");
    let page_count = details
        .and_then(|d| d.get("numPages"))
        .and_then(|v| v.as_i64())
        .filter(|n| *n > 0 && *n < 100_000)
        .map(|n| n as i32);
    let publisher = details
        .and_then(|d| json_trimmed(d, "publisher"))
        .map(str::to_string);
    let published_at = details
        .and_then(|d| d.get("publicationTime"))
        .and_then(|v| v.as_i64())
        .and_then(ms_to_date);
    let isbn = details
        .and_then(|d| json_trimmed(d, "isbn"))
        .map(str::to_string);
    let isbn13 = details
        .and_then(|d| json_trimmed(d, "isbn13"))
        .map(str::to_string);
    let format = details
        .and_then(|d| json_trimmed(d, "format"))
        .map(str::to_string);
    let language = details
        .and_then(|d| d.pointer("/language/name"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let cover_url = json_trimmed(book, "imageUrl")
        .filter(|url| url.starts_with("http"))
        .map(|url| url.replacen("http://", "https://", 1));
    let description = json_trimmed(book, "description")
        .map(strip_html)
        .filter(|s| !s.is_empty());

    let mut genres: Vec<String> = Vec::new();
    if let Some(list) = book.get("bookGenres").and_then(|v| v.as_array()) {
        for entry in list {
            if let Some(name) = entry.pointer("/genre/name").and_then(|v| v.as_str()) {
                let name = name.trim();
                if !name.is_empty()
                    && !genres.iter().any(|g| g.eq_ignore_ascii_case(name))
                {
                    genres.push(name.to_string());
                }
                if genres.len() >= 12 {
                    break;
                }
            }
        }
    }

    Some(GoodreadsBookMetadata {
        book_id: book_id.to_string(),
        work_id,
        title,
        title_complete,
        authors,
        translators,
        original_title,
        cover_url,
        description,
        page_count,
        publisher,
        published_at,
        isbn,
        isbn13,
        format,
        language,
        rating,
        genres,
    })
}

fn estimate_pdf_pages(path: &std::path::Path) -> Option<i32> {
    let meta = std::fs::metadata(path).ok()?;
    if meta.len() == 0 || meta.len() > 80 * 1024 * 1024 {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let mut count = 0i32;
    let mut from = 0usize;
    while let Some(rel) = text[from..].find("/Type") {
        let pos = from + rel + 5;
        let rest = text[pos..].trim_start();
        if let Some(after) = rest.strip_prefix("/Page") {
            if !after.starts_with('s') {
                count += 1;
            }
        }
        from = pos;
    }
    if count > 0 {
        return Some(count);
    }
    // Fall back to the page tree /Count entry (largest value found).
    if let Ok(re) = regex::Regex::new(r"/Count\s+(\d+)") {
        let mut best = 0i32;
        for caps in re.captures_iter(&text) {
            if let Some(n) = caps.get(1).and_then(|m| m.as_str().parse::<i32>().ok()) {
                if n > best && n < 100_000 {
                    best = n;
                }
            }
        }
        if best > 0 {
            return Some(best);
        }
    }
    None
}

fn estimate_epub_pages(path: &std::path::Path) -> Option<i32> {
    use std::io::Read;
    let file = std::fs::File::open(path).ok()?;
    let mut archive = zip::ZipArchive::new(file).ok()?;
    let mut container = String::new();
    if let Ok(mut entry) = archive.by_name("META-INF/container.xml") {
        let _ = entry.read_to_string(&mut container);
    }
    let opf_path = regex::Regex::new(r#"full-path="([^"]+)""#)
        .ok()
        .and_then(|re| re.captures(&container))
        .and_then(|c| c.get(1).map(|m| m.as_str().to_string()))
        .or_else(|| {
            (0..archive.len()).find_map(|i| {
                let name = archive.by_index(i).ok()?.name().to_string();
                if name.to_lowercase().ends_with(".opf") {
                    Some(name)
                } else {
                    None
                }
            })
        })?;
    let mut opf = String::new();
    archive.by_name(&opf_path).ok()?.read_to_string(&mut opf).ok()?;
    let count = opf.matches("<itemref").count();
    if count > 0 {
        Some(count as i32)
    } else {
        None
    }
}

fn estimate_book_page_count(path: &std::path::Path) -> Option<i32> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    match ext.as_str() {
        "pdf" => estimate_pdf_pages(path),
        "epub" => estimate_epub_pages(path),
        _ => None,
    }
}

fn attach_book_paths_to_item(
    db: &crate::db::Database,
    media_id: i64,
    paths: &[std::path::PathBuf],
) -> Result<(), String> {
    use rusqlite::{params, OptionalExtension};
    let conn = db.conn.lock().map_err(|e| e.to_string())?;
    let media_type: Option<String> = conn
        .query_row(
            "SELECT media_type FROM media_items WHERE id = ?1",
            params![media_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    match media_type.as_deref() {
        Some("book") => {}
        Some(_) => return Err("Files can only be attached to books.".to_string()),
        None => return Err("Book not found.".to_string()),
    }

    let mut page_count: Option<i32> = None;
    let mut first_format: Option<String> = None;
    let mut attached = 0usize;

    for path in paths {
        if !path.is_file() || !crate::parser::is_book_file(path) {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        let format = crate::parser::book_format_label(&ext);
        let is_audio = crate::parser::is_audiobook_file(path);
        let path_str = path.to_string_lossy().to_string();
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("book")
            .to_string();
        let file_size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0) as i64;
        let duration_secs = if is_audio {
            crate::scanner::get_video_duration_secs(path)
        } else {
            None
        };
        let episode: Option<i32> = if is_audio {
            let next: i64 = conn
                .query_row(
                    "SELECT COALESCE(MAX(episode), 0) + 1 FROM media_files WHERE media_item_id = ?1",
                    params![media_id],
                    |r| r.get(0),
                )
                .unwrap_or(1);
            Some(next as i32)
        } else {
            None
        };
        if first_format.is_none() {
            first_format = Some(format.clone());
        }
        if page_count.is_none() && !is_audio {
            page_count = estimate_book_page_count(path);
        }

        // Explicitly attached files must not be blocked by ignored_paths.
        let _ = conn.execute(
            "DELETE FROM ignored_paths WHERE file_path = ?1",
            params![path_str],
        );

        let now = chrono::Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO media_files (media_item_id, folder_id, file_path, file_name, file_size, episode, resolution, duration_secs, has_subtitles, added_at)
             VALUES (?1, NULL, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8)
             ON CONFLICT(file_path) DO UPDATE SET
                media_item_id = excluded.media_item_id,
                file_size = excluded.file_size,
                episode = COALESCE(media_files.episode, excluded.episode),
                resolution = COALESCE(excluded.resolution, media_files.resolution),
                duration_secs = COALESCE(media_files.duration_secs, excluded.duration_secs)",
            params![
                media_id,
                path_str,
                file_name,
                file_size,
                episode,
                format,
                duration_secs,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        attached += 1;
    }

    if attached == 0 {
        return Err("No book or audiobook files were found.".to_string());
    }

    if page_count.is_some() || first_format.is_some() {
        let _ = conn.execute(
            "UPDATE media_items SET
                page_count = COALESCE(NULLIF(page_count, 0), ?1),
                book_format = COALESCE(NULLIF(book_format, ''), ?2),
                updated_at = ?3
             WHERE id = ?4",
            params![
                page_count,
                first_format,
                chrono::Utc::now().to_rfc3339(),
                media_id
            ],
        );
    }

    Ok(())
}

#[tauri::command]
pub(crate) fn attach_book_file(
    state: State<AppState>,
    media_id: i64,
    file_path: String,
) -> Result<(), String> {
    let trimmed = file_path.trim();
    if trimmed.is_empty() {
        return Err("No file selected.".to_string());
    }
    let path = std::path::PathBuf::from(trimmed);
    if !path.is_file() {
        return Err("Selected file does not exist.".to_string());
    }
    if !crate::parser::is_book_file(&path) {
        return Err("Unsupported book file type. Use PDF, EPUB, CBZ, CBR, MOBI, AZW3, DOCX, TXT, M4B, MP3, M4A, OPUS or FLAC.".to_string());
    }
    let db = state.db.clone();
    attach_book_paths_to_item(&db, media_id, &[path])
}

#[tauri::command]
pub(crate) fn attach_book_folder(
    state: State<AppState>,
    media_id: i64,
    folder_path: String,
) -> Result<usize, String> {
    let trimmed = folder_path.trim();
    if trimmed.is_empty() {
        return Err("No folder selected.".to_string());
    }
    let root = std::path::PathBuf::from(trimmed);
    if !root.is_dir() {
        return Err("Selected folder does not exist.".to_string());
    }
    let mut files: Vec<std::path::PathBuf> = Vec::new();
    let walker = walkdir::WalkDir::new(&root).into_iter().filter_entry(|e| {
        if e.file_type().is_dir() {
            if let Some(name) = e.file_name().to_str() {
                let lower = name.to_lowercase();
                return !matches!(
                    lower.as_str(),
                    "$recycle.bin" | "system volume information" | ".git" | "node_modules" | "__macosx"
                );
            }
        }
        true
    });
    for entry in walker.flatten() {
        let p = entry.path();
        if p.is_file() && crate::parser::is_book_file(p) {
            files.push(p.to_path_buf());
        }
    }
    if files.is_empty() {
        return Err("No book or audiobook files found in that folder.".to_string());
    }
    files.sort_by(|a, b| {
        let pa = crate::parser::parse_book_path(a, &root);
        let pb = crate::parser::parse_book_path(b, &root);
        let ka = (pa.part.unwrap_or(i32::MAX), a.to_string_lossy().to_lowercase());
        let kb = (pb.part.unwrap_or(i32::MAX), b.to_string_lossy().to_lowercase());
        ka.cmp(&kb)
    });
    let db = state.db.clone();
    attach_book_paths_to_item(&db, media_id, &files)?;
    Ok(files.len())
}


fn sanitize_cache_key(raw: &str) -> String {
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

#[tauri::command]
pub(crate) async fn find_book_by_work_id(
    state: State<'_, AppState>,
    work_id: String,
) -> Result<Option<i64>, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.find_book_by_work_id(&work_id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn track_book(
    state: State<'_, AppState>,
    input: TrackBookInput,
) -> Result<i64, String> {
    let cached_poster = if let Some(ref url) = input.cover_url {
        let work_tag = sanitize_cache_key(&input.work_id);
        let ed_tag = input
            .edition_id
            .as_deref()
            .map(sanitize_cache_key)
            .unwrap_or_else(|| "default".to_string());
        let dest = state
            .cache_dir
            .join("posters")
            .join(format!("book_{}_{}.jpg", work_tag, ed_tag));
        download_and_cache_image(crate::shared_http_client(), url, &dest).await
    } else {
        None
    };

    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.track_book(&input, cached_poster.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn apply_book_metadata_match(
    state: State<'_, AppState>,
    media_id: i64,
    input: TrackBookInput,
) -> Result<i64, String> {
    let cached_poster = if let Some(ref url) = input.cover_url {
        let work_tag = sanitize_cache_key(&input.work_id);
        let dest = state
            .cache_dir
            .join("posters")
            .join(format!("book_{}_default.jpg", work_tag));
        download_and_cache_image(crate::shared_http_client(), url, &dest).await
    } else {
        None
    };

    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        db.apply_book_metadata_match(media_id, &input, cached_poster.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Check whether tracking this book would update an existing library row.
#[tauri::command]
pub(crate) async fn find_book_duplicate(
    state: State<'_, AppState>,
    input: TrackBookInput,
) -> Result<Option<BookDuplicateInfo>, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.find_book_duplicate(&input))
        .await
        .map_err(|e| e.to_string())?
}

/// Merge existing duplicate book rows in the library using the same safe
/// matching rules as tracking (provider id, ISBN, guarded title/author).
#[tauri::command]
pub(crate) async fn merge_duplicate_books(
    state: State<'_, AppState>,
) -> Result<MergeDuplicateBooksResult, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.merge_duplicate_books())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) fn get_reading_progress(
    state: State<'_, AppState>,
    media_id: i64,
    file_path: String,
) -> Result<Option<ReadingProgress>, String> {
    state.db.get_reading_progress(media_id, &file_path)
}

#[tauri::command]
pub(crate) fn list_reading_progress_for_media(
    state: State<'_, AppState>,
    media_id: i64,
) -> Result<Vec<ReadingProgress>, String> {
    state.db.list_reading_progress_for_media(media_id)
}

#[tauri::command]
pub(crate) fn save_reading_progress(
    state: State<'_, AppState>,
    input: SaveReadingProgressInput,
) -> Result<ReadingProgress, String> {
    state.db.save_reading_progress(&input)
}

#[tauri::command]
pub(crate) fn list_book_chapter_bookmarks(
    state: State<'_, AppState>,
    media_id: i64,
    file_path: String,
) -> Result<Vec<BookChapterBookmark>, String> {
    state.db.list_book_chapter_bookmarks(media_id, &file_path)
}

#[tauri::command]
pub(crate) fn add_book_chapter_bookmark(
    state: State<'_, AppState>,
    input: AddBookChapterBookmarkInput,
) -> Result<BookChapterBookmark, String> {
    state.db.add_book_chapter_bookmark(&input)
}

#[tauri::command]
pub(crate) fn rename_book_chapter_bookmark(
    state: State<'_, AppState>,
    id: i64,
    title: String,
    page: Option<i32>,
) -> Result<BookChapterBookmark, String> {
    state.db.rename_book_chapter_bookmark(id, &title, page)
}

#[tauri::command]
pub(crate) fn delete_book_chapter_bookmark(
    state: State<'_, AppState>,
    id: i64,
) -> Result<(), String> {
    state.db.delete_book_chapter_bookmark(id)
}

#[tauri::command]
pub(crate) fn set_primary_book_file(
    state: State<'_, AppState>,
    media_id: i64,
    file_path: String,
) -> Result<MediaItem, String> {
    state.db.set_primary_book_file(media_id, &file_path)
}

#[tauri::command]
pub(crate) fn get_ocr_pages(
    state: State<'_, AppState>,
    file_path: String,
    lang: String,
) -> Result<Vec<crate::models::OcrPageRecord>, String> {
    state.db.get_ocr_pages(&file_path, &lang)
}

#[tauri::command]
pub(crate) fn get_all_ocr_pages(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<Vec<crate::models::OcrPageRecord>, String> {
    state.db.get_all_ocr_pages(&file_path)
}

#[tauri::command]
pub(crate) fn save_ocr_page(
    state: State<'_, AppState>,
    input: crate::models::SaveOcrPageInput,
) -> Result<crate::models::OcrPageRecord, String> {
    state.db.save_ocr_page(&input)
}

#[tauri::command]
pub(crate) fn clear_ocr_cache(
    state: State<'_, AppState>,
    file_path: String,
    lang: Option<String>,
) -> Result<(), String> {
    state.db.clear_ocr_cache(&file_path, lang.as_deref())
}

#[tauri::command]
pub(crate) fn delete_ocr_pages(
    state: State<'_, AppState>,
    file_path: String,
    lang: String,
    pages: Vec<i32>,
) -> Result<(), String> {
    state.db.delete_ocr_pages(&file_path, &lang, &pages)
}

#[tauri::command]
pub(crate) fn delete_ocr_page(
    state: State<'_, AppState>,
    file_path: String,
    page_number: i32,
) -> Result<(), String> {
    state
        .db
        .delete_ocr_page_any_lang(&file_path, page_number)
}

#[tauri::command]
pub(crate) async fn read_local_book_bytes(path: String) -> Result<Vec<u8>, String> {
    tokio::task::spawn_blocking(move || {
        let p = std::path::Path::new(&path);
        if !p.exists() {
            return Err(format!("Book file not found: {}", path));
        }
        std::fs::read(p).map_err(|e| format!("Failed to read book file: {}", e))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn open_book_externally(path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let p = std::path::Path::new(&path);
        if !p.exists() {
            return Err(format!("File not found: {}", path));
        }
        #[cfg(target_os = "windows")]
        {
            std::process::Command::new("cmd")
                .args(["/C", "start", "", &path])
                .spawn()
                .map_err(|e| format!("Failed to open file: {}", e))?;
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open")
                .arg(&path)
                .spawn()
                .map_err(|e| format!("Failed to open file: {}", e))?;
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            std::process::Command::new("xdg-open")
                .arg(&path)
                .spawn()
                .map_err(|e| format!("Failed to open file: {}", e))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn open_book_reader_window(
    app: tauri::AppHandle,
    media_id: i64,
    title: String,
    file_path: String,
) -> Result<(), String> {
    use tauri::Manager;
    let label = format!("book-reader-{}", media_id);
    let url_path = format!(
        "index.html?reader=1&mediaId={}&title={}&filePath={}",
        media_id,
        urlencoding_simple(&title),
        urlencoding_simple(&file_path),
    );
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        // Reload URL if user switched to a different file of the same book.
        let escaped = serde_json::to_string(&format!("/{}", url_path)).unwrap_or_default();
        let _ = existing.eval(&format!("if (window.location.search.indexOf({}) === -1) window.location.replace({});",
            serde_json::to_string(&urlencoding_simple(&file_path)).unwrap_or_default(),
            escaped));
        return Ok(());
    }
    // The reader's own search sidebar owns Ctrl+F. WebView2's built-in
    // "Find on page" bar is a browser-level accelerator that intercepts
    // Ctrl+F before the page can preventDefault it, so turn off browser
    // accelerator keys for reader windows at creation time (page shortcuts
    // like F11 and clipboard editing keys keep working).
    let mut builder = tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App(url_path.into()))
        .title(format!("{} - Reader", title))
        .decorations(false)
        .inner_size(1100.0, 820.0)
        .min_inner_size(640.0, 480.0)
        .browser_accelerator_keys(false)
        .center();
    if let Some(icon) =
        super::png_to_window_icon(include_bytes!("../../../public/newbranding/new-branding/reader-512.png"))
    {
        builder = builder
            .icon(icon)
            .map_err(|e| format!("Failed to set reader window icon: {}", e))?;
    }
    builder
        .build()
        .map_err(|e| format!("Failed to open reader window: {}", e))?;
    Ok(())
}

fn urlencoding_simple(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

#[tauri::command]
pub(crate) async fn update_book_reading_progress(
    state: State<'_, AppState>,
    input: UpdateBookProgressInput,
) -> Result<MediaItem, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.update_book_reading_progress(&input))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn switch_book_edition(
    state: State<'_, AppState>,
    input: SwitchBookEditionInput,
) -> Result<MediaItem, String> {
    let cached_poster = if let Some(ref url) = input.cover_url {
        let ed_tag = input
            .edition_id
            .as_deref()
            .map(sanitize_cache_key)
            .unwrap_or_else(|| format!("ed_{}", input.media_id));
        let dest = state
            .cache_dir
            .join("posters")
            .join(format!("book_{}_{}.jpg", input.media_id, ed_tag));
        download_and_cache_image(crate::shared_http_client(), url, &dest).await
    } else {
        None
    };

    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.switch_book_edition(&input, cached_poster.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

/// Goodreads throttles repeated page loads, so request starts are spaced out
/// even when several import rows are matched concurrently. Repeated failures
/// (anti-bot 202/403/429 pages or network errors) add a growing cooldown, and
/// after a long failure streak the lookup pauses for a while so the rest of
/// the import falls back to Open Library instead of hammering Goodreads.
const GOODREADS_MIN_INTERVAL_MS: u64 = 700;
const GOODREADS_MAX_FAILURE_STREAK: u32 = 6;
const GOODREADS_PAUSE_SECS: u64 = 60;
const GOODREADS_COOLDOWN_STEP_MS: u64 = 1500;
const GOODREADS_MAX_COOLDOWN_MS: u64 = 15_000;

static GOODREADS_LAST_REQUEST: LazyLock<Mutex<Option<std::time::Instant>>> =
    LazyLock::new(|| Mutex::new(None));
static GOODREADS_COOLDOWN_UNTIL: LazyLock<Mutex<Option<std::time::Instant>>> =
    LazyLock::new(|| Mutex::new(None));
static GOODREADS_FAILURE_STREAK: AtomicU32 = AtomicU32::new(0);
static GOODREADS_PAUSED_UNTIL: LazyLock<Mutex<Option<std::time::Instant>>> =
    LazyLock::new(|| Mutex::new(None));

fn lock_instant(
    lock: &Mutex<Option<std::time::Instant>>,
) -> std::sync::MutexGuard<'_, Option<std::time::Instant>> {
    lock.lock().unwrap_or_else(|e| e.into_inner())
}

async fn goodreads_throttle() {
    let interval = std::time::Duration::from_millis(GOODREADS_MIN_INTERVAL_MS);
    let wait = {
        let now = std::time::Instant::now();
        let mut last = lock_instant(&GOODREADS_LAST_REQUEST);
        let cooldown = lock_instant(&GOODREADS_COOLDOWN_UNTIL);
        let interval_wait = match *last {
            Some(prev) if now.duration_since(prev) < interval => {
                interval - now.duration_since(prev)
            }
            _ => std::time::Duration::ZERO,
        };
        let cooldown_wait = match *cooldown {
            Some(until) if until > now => until - now,
            _ => std::time::Duration::ZERO,
        };
        let wait = interval_wait.max(cooldown_wait);
        *last = Some(now + wait);
        wait
    };
    if !wait.is_zero() {
        tokio::time::sleep(wait).await;
    }
}

fn goodreads_paused() -> bool {
    let guard = lock_instant(&GOODREADS_PAUSED_UNTIL);
    matches!(*guard, Some(until) if std::time::Instant::now() < until)
}

fn note_goodreads_result(ok: bool) {
    if ok {
        GOODREADS_FAILURE_STREAK.store(0, Ordering::Relaxed);
        *lock_instant(&GOODREADS_COOLDOWN_UNTIL) = None;
        *lock_instant(&GOODREADS_PAUSED_UNTIL) = None;
    } else {
        let streak = GOODREADS_FAILURE_STREAK.fetch_add(1, Ordering::Relaxed) + 1;
        let cooldown_ms = (GOODREADS_COOLDOWN_STEP_MS * streak as u64).min(GOODREADS_MAX_COOLDOWN_MS);
        *lock_instant(&GOODREADS_COOLDOWN_UNTIL) =
            Some(std::time::Instant::now() + std::time::Duration::from_millis(cooldown_ms));
        if streak >= GOODREADS_MAX_FAILURE_STREAK {
            *lock_instant(&GOODREADS_PAUSED_UNTIL) =
                Some(std::time::Instant::now() + std::time::Duration::from_secs(GOODREADS_PAUSE_SECS));
            GOODREADS_FAILURE_STREAK.store(0, Ordering::Relaxed);
        }
    }
}

fn retry_backoff_ms(attempt: u64) -> u64 {
    let jitter = (std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0) as u64)
        % 300;
    700 * (attempt + 1) + jitter
}

/// Fetches one Goodreads edition page and parses its embedded metadata.
/// Returns `None` when the book ID is invalid, the page is missing or blocked,
/// or the page shape is no longer recognized. The caller then falls back to
/// Open Library. A short pause is applied after repeated failures so a blocked
/// session stops hammering Goodreads.
#[tauri::command]
pub(crate) async fn fetch_goodreads_book_metadata(
    book_id: String,
) -> Result<Option<GoodreadsBookMetadata>, String> {
    let id = book_id.trim();
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_digit()) {
        return Ok(None);
    }
    if goodreads_paused() {
        return Ok(None);
    }
    let url = format!("https://www.goodreads.com/book/show/{}", id);
    let client = crate::shared_http_client();
    for attempt in 0..3u64 {
        goodreads_throttle().await;
        let result = client
            .get(&url)
            .header(
                reqwest::header::USER_AGENT,
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            )
            .header(
                reqwest::header::ACCEPT,
                "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            )
            .header(reqwest::header::ACCEPT_LANGUAGE, "en-US,en;q=0.9")
            .send()
            .await;
        match result {
            Ok(res) if res.status().is_success() => {
                if let Ok(html) = res.text().await {
                    if !html.is_empty() {
                        match parse_goodreads_metadata(&html, id) {
                            Some(metadata) => {
                                note_goodreads_result(true);
                                return Ok(Some(metadata));
                            }
                            None => {
                                // Page loaded but the embedded shape changed or
                                // is missing; retrying won't fix it.
                                note_goodreads_result(false);
                                return Ok(None);
                            }
                        }
                    }
                }
                note_goodreads_result(false);
            }
            Ok(res) if res.status().as_u16() == 404 => {
                note_goodreads_result(true);
                return Ok(None);
            }
            Ok(res) => {
                let status = res.status().as_u16();
                if status == 429 || status == 403 {
                    note_goodreads_result(false);
                    if goodreads_paused() {
                        return Ok(None);
                    }
                } else if status >= 500 {
                    note_goodreads_result(false);
                }
            }
            Err(_) => {
                note_goodreads_result(false);
            }
        }
        if attempt < 2 {
            tokio::time::sleep(std::time::Duration::from_millis(retry_backoff_ms(attempt))).await;
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(apollo_state: &str) -> String {
        format!(
            r#"<html><body><script id="__NEXT_DATA__" type="application/json">{{"props":{{"pageProps":{{"apolloState":{}}}}}}}</script></body></html>"#,
            apollo_state
        )
    }

    #[test]
    fn parses_full_goodreads_metadata_for_arabic_edition() {
        let html = page(
            r#"{
                "Book:kca://book/x": {
                    "__typename": "Book",
                    "legacyId": 6388432,
                    "title": "الخيميائي",
                    "titleComplete": "الخيميائي",
                    "description": "<p>الخيميائي هي الرواية &amp; الثانية</p>",
                    "imageUrl": "http://m.media-amazon.com/images/S/cover.jpg",
                    "primaryContributorEdge": {"node": {"__ref": "Contributor:a1"}, "role": "Author"},
                    "secondaryContributorEdges": [
                        {"node": {"__ref": "Contributor:a2"}, "role": "Author"},
                        {"node": {"__ref": "Contributor:t1"}, "role": "Translator"}
                    ],
                    "bookGenres": [
                        {"genre": {"name": "Fiction"}},
                        {"genre": {"name": "Classics"}}
                    ],
                    "details": {
                        "format": "Paperback",
                        "numPages": 192,
                        "publicationTime": 1262332800000,
                        "publisher": "شركة المطبوعات",
                        "isbn": "9953880360",
                        "isbn13": "9789953880365",
                        "language": {"name": "Arabic"}
                    },
                    "work": {"__ref": "Work:w1"}
                },
                "Work:w1": {
                    "legacyId": 4835472,
                    "details": {
                        "webUrl": "https://www.goodreads.com/work/4835472-alquimista",
                        "originalTitle": "Alquimista"
                    },
                    "stats": {"averageRating": 3.92, "ratingsCount": 3818405}
                },
                "Contributor:a1": {"name": "Paulo Coelho"},
                "Contributor:a2": {"name": "باولو كويلو"},
                "Contributor:t1": {"name": "جواد صيداوي"}
            }"#,
        );
        let meta = parse_goodreads_metadata(&html, "6388432").expect("metadata");
        assert_eq!(meta.title, "الخيميائي");
        assert_eq!(meta.authors, vec!["Paulo Coelho", "باولو كويلو"]);
        assert_eq!(meta.translators, vec!["جواد صيداوي"]);
        assert_eq!(meta.original_title.as_deref(), Some("Alquimista"));
        assert_eq!(meta.work_id.as_deref(), Some("4835472"));
        assert_eq!(
            meta.cover_url.as_deref(),
            Some("https://m.media-amazon.com/images/S/cover.jpg")
        );
        assert_eq!(meta.description.as_deref(), Some("الخيميائي هي الرواية & الثانية"));
        assert_eq!(meta.page_count, Some(192));
        assert_eq!(meta.publisher.as_deref(), Some("شركة المطبوعات"));
        assert_eq!(meta.published_at.as_deref(), Some("2010-01-01"));
        assert_eq!(meta.isbn.as_deref(), Some("9953880360"));
        assert_eq!(meta.isbn13.as_deref(), Some("9789953880365"));
        assert_eq!(meta.format.as_deref(), Some("Paperback"));
        assert_eq!(meta.language.as_deref(), Some("Arabic"));
        assert_eq!(meta.rating, Some(3.92));
        assert_eq!(meta.genres, vec!["Fiction", "Classics"]);
    }

    #[test]
    fn handles_empty_original_title_and_missing_fields() {
        let html = page(
            r#"{
                "Book:kca://book/y": {
                    "legacyId": 10585174,
                    "title": "صيدلية النفس",
                    "primaryContributorEdge": {"node": {"__ref": "Contributor:a1"}},
                    "details": {"publicationTime": 1186815600000, "isbn": null, "isbn13": null},
                    "work": {"__ref": "Work:w2"}
                },
                "Work:w2": {"details": {"webUrl": "https://www.goodreads.com/work/15492426", "originalTitle": ""}},
                "Contributor:a1": {"name": "Osho"}
            }"#,
        );
        let meta = parse_goodreads_metadata(&html, "10585174").expect("metadata");
        assert_eq!(meta.title, "صيدلية النفس");
        assert_eq!(meta.authors, vec!["Osho"]);
        assert_eq!(meta.original_title, None);
        assert_eq!(meta.work_id.as_deref(), Some("15492426"));
        assert_eq!(meta.cover_url, None);
        assert_eq!(meta.description, None);
        assert_eq!(meta.page_count, None);
        assert_eq!(meta.publisher, None);
        assert_eq!(meta.isbn, None);
        assert_eq!(meta.isbn13, None);
        assert_eq!(meta.language, None);
        assert_eq!(meta.rating, None);
        assert!(meta.genres.is_empty());
    }

    #[test]
    fn parses_original_title_from_apollo_state() {
        let html = r#"<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"apolloState":{"Work:x":{"details":{"originalTitle":"The Da Vinci Code"}}}}}}</script>"#;
        let meta = parse_goodreads_metadata(html, "1");
        assert!(meta.is_none(), "no Book record means no metadata");

        let with_book = page(
            r#"{
                "Book:kca://book/z": {
                    "legacyId": 1,
                    "title": "شيفرة دافنشي",
                    "work": {"__ref": "Work:x"}
                },
                "Work:x": {"details": {"originalTitle": "The Da Vinci Code"}}
            }"#,
        );
        let meta = parse_goodreads_metadata(&with_book, "1").expect("metadata");
        assert_eq!(meta.original_title.as_deref(), Some("The Da Vinci Code"));
        assert_eq!(meta.authors, Vec::<String>::new());
    }

    #[test]
    fn rejects_pages_without_goodreads_state() {
        assert!(parse_goodreads_metadata("<html></html>", "1").is_none());
        assert!(parse_goodreads_metadata(
            r#"<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{}}}</script>"#,
            "1"
        )
        .is_none());
    }

}
