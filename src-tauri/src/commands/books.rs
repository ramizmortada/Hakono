use crate::metadata::provider::download_and_cache_image;
use crate::models::{
    MediaItem, SwitchBookEditionInput, TrackBookInput, UpdateBookProgressInput,
};
use crate::AppState;
use tauri::State;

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
