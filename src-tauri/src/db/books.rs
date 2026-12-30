use super::Database;
use crate::models::{
    AddBookChapterBookmarkInput, BookChapterBookmark, MediaItem, ReadingProgress,
    SaveReadingProgressInput, SwitchBookEditionInput, TrackBookInput, UpdateBookProgressInput,
};
use chrono::Utc;
use rusqlite::{params, OptionalExtension};

/// Bump when the OCR pipeline changes in a way that invalidates cached text
/// (language handling, cleanup/normalization). Rows with older versions are
/// ignored on read and regenerated on the next OCR pass.
pub(crate) const OCR_CACHE_VERSION: i64 = 4;

/// Trim a bookmark title to the shared limit and fall back to "Page N".
fn normalize_bookmark_title(raw: &str, page: i32) -> String {
    let trimmed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let title: String = trimmed.chars().take(120).collect();
    let title = title.trim();
    if title.is_empty() {
        format!("Page {}", page.max(1))
    } else {
        title.to_string()
    }
}

impl Database {
    pub fn find_book_by_work_id(&self, work_id: &str) -> Result<Option<i64>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT id FROM media_items WHERE work_id = ?1 AND media_type = 'book' LIMIT 1",
            params![work_id.trim()],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn track_book(
        &self,
        input: &TrackBookInput,
        cached_poster_path: Option<&str>,
    ) -> Result<i64, String> {
        let work_id = input.work_id.trim();
        if work_id.is_empty() {
            return Err("work_id is required".to_string());
        }
        if let Some(ref st) = input.status {
            super::validate_track_status(st)?;
        }
        if let Some(ref t) = input.tier {
            super::validate_tier(Some(t))?;
        }

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let existing_id: Option<i64> = conn
            .query_row(
                "SELECT id FROM media_items WHERE work_id = ?1 AND media_type = 'book' LIMIT 1",
                params![work_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let authors_str = input
            .authors
            .iter()
            .map(|a| a.split_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|a| !a.is_empty())
            .collect::<Vec<_>>()
            .join(", ");
        let director = if authors_str.is_empty() {
            None
        } else {
            Some(authors_str)
        };
        let genres_json =
            serde_json::to_string(&input.genres).unwrap_or_else(|_| "[]".to_string());
        let keywords_json =
            serde_json::to_string(&input.themes).unwrap_or_else(|_| "[]".to_string());
        let publishers_json =
            serde_json::to_string(&input.publishers).unwrap_or_else(|_| "[]".to_string());
        let poster_val = cached_poster_path.or(input.cover_url.as_deref());

        let status = input.status.as_deref().unwrap_or("none");
        let want_to_watch = input
            .want_to_watch
            .unwrap_or(status == "planned");
        let completed_at = if status == "completed" {
            Some(now.clone())
        } else {
            None
        };
        let last_watched_at = if status == "in_progress" || status == "completed" {
            Some(now.clone())
        } else {
            None
        };

        let media_id = if let Some(id) = existing_id {
            conn.execute(
                "UPDATE media_items SET
                    title = ?1,
                    director = COALESCE(?2, director),
                    year = COALESCE(?3, year),
                    overview = COALESCE(?4, overview),
                    genres_json = CASE WHEN ?5 != '[]' THEN ?5 ELSE genres_json END,
                    keywords_json = CASE WHEN ?6 != '[]' THEN ?6 ELSE keywords_json END,
                    rating = COALESCE(?7, rating),
                    poster_local_path = COALESCE(?8, poster_local_path),
                    edition_id = COALESCE(?9, edition_id),
                    isbn = COALESCE(?10, isbn),
                    book_format = COALESCE(?11, book_format),
                    edition_title = COALESCE(?12, edition_title),
                    page_count = COALESCE(?13, page_count),
                    publishers_json = CASE WHEN ?14 != '[]' THEN ?14 ELSE publishers_json END,
                    publish_date = COALESCE(?15, publish_date),
                    current_page = COALESCE(?16, current_page),
                    updated_at = ?17
                 WHERE id = ?18",
                params![
                    input.title,
                    director,
                    input.year,
                    input.overview,
                    genres_json,
                    keywords_json,
                    input.rating,
                    poster_val,
                    input.edition_id,
                    input.isbn,
                    input.book_format,
                    input.edition_title,
                    input.page_count,
                    publishers_json,
                    input.publish_date,
                    input.current_page,
                    now,
                    id,
                ],
            )
            .map_err(|e| e.to_string())?;
            id
        } else {
            conn.execute(
                "INSERT INTO media_items (
                    tmdb_id, external_id, work_id, media_type, title, year, overview,
                    director, genres_json, keywords_json, rating, poster_local_path,
                    edition_id, isbn, book_format, edition_title, page_count, current_page,
                    publishers_json, publish_date,
                    track_status, want_to_watch, planned_priority, tier,
                    completed_at, last_watched_at, added_at, updated_at
                ) VALUES (
                    NULL, ?1, ?1, 'book', ?2, ?3, ?4,
                    ?5, ?6, ?7, ?8, ?9,
                    ?10, ?11, ?12, ?13, ?14, ?15,
                    ?16, ?17,
                    ?18, ?19, ?20, ?21,
                    ?22, ?23, ?24, ?24
                )",
                params![
                    work_id,
                    input.title,
                    input.year,
                    input.overview,
                    director,
                    genres_json,
                    keywords_json,
                    input.rating,
                    poster_val,
                    input.edition_id,
                    input.isbn,
                    input.book_format,
                    input.edition_title,
                    input.page_count,
                    input.current_page,
                    publishers_json,
                    input.publish_date,
                    status,
                    if want_to_watch { 1i64 } else { 0i64 },
                    input.planned_priority,
                    input.tier,
                    completed_at,
                    last_watched_at,
                    now,
                ],
            )
            .map_err(|e| e.to_string())?;
            conn.last_insert_rowid()
        };

        // Upsert authors into unified `people` + `credits` tables without duplicating existing people.
        for (pos, raw_author) in input.authors.iter().enumerate() {
            let author_name = raw_author
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            if author_name.is_empty() {
                continue;
            }
            let ol_author_id: Option<String> = input
                .author_ids
                .as_ref()
                .and_then(|ids| ids.get(pos))
                .map(|id| {
                    id.trim()
                        .trim_start_matches("/authors/")
                        .trim_start_matches("authors/")
                        .to_string()
                })
                .filter(|id| !id.is_empty());
            let existing_by_ol: Option<i64> = if let Some(ref aid) = ol_author_id {
                conn.query_row(
                    "SELECT id FROM people WHERE open_library_author_id = ?1 LIMIT 1",
                    params![aid],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
            } else {
                None
            };
            let existing_person: Option<i64> = match existing_by_ol {
                Some(pid) => Some(pid),
                None => conn
                    .query_row(
                        "SELECT id FROM people WHERE name = ?1 COLLATE NOCASE LIMIT 1",
                        params![author_name],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?,
            };
            let person_id = if let Some(pid) = existing_person {
                if let Some(ref aid) = ol_author_id {
                    let _ = conn.execute(
                        "UPDATE people SET open_library_author_id = ?1, updated_at = ?2
                         WHERE id = ?3 AND (open_library_author_id IS NULL OR open_library_author_id = '')",
                        params![aid, now, pid],
                    );
                }
                pid
            } else {
                conn.execute(
                    "INSERT INTO people (name, open_library_author_id, origin, created_at, updated_at)
                     VALUES (?1, ?2, 'local', ?3, ?3)",
                    params![author_name, ol_author_id, now],
                )
                .map_err(|e| e.to_string())?;
                conn.last_insert_rowid()
            };
            let _ = conn.execute(
                "INSERT OR IGNORE INTO credits (media_id, person_id, credit_type, department, job, position)
                 VALUES (?1, ?2, 'crew', 'Writing', 'Author', ?3)",
                params![media_id, person_id, pos as i32],
            );
        }

        if existing_id.is_some() && input.status.is_some() {
            conn.execute(
                "UPDATE media_items SET
                    track_status = ?1,
                    want_to_watch = ?2,
                    planned_priority = COALESCE(?3, planned_priority),
                    tier = COALESCE(?4, tier),
                    completed_at = COALESCE(?5, completed_at),
                    last_watched_at = COALESCE(?6, last_watched_at),
                    updated_at = ?7
                 WHERE id = ?8",
                params![
                    status,
                    if want_to_watch { 1i64 } else { 0i64 },
                    input.planned_priority,
                    input.tier,
                    completed_at,
                    last_watched_at,
                    now,
                    media_id,
                ],
            )
            .map_err(|e| e.to_string())?;
        }

        Ok(media_id)
    }

    pub fn apply_book_metadata_match(
        &self,
        media_id: i64,
        input: &TrackBookInput,
        cached_poster_path: Option<&str>,
    ) -> Result<i64, String> {
        let work_id = input.work_id.trim();
        if work_id.is_empty() {
            return Err("work_id is required".to_string());
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        // If another book row already owns this work_id (e.g. a scanned local
        // PDF matching an already-tracked Goodreads book), merge files, entries,
        // lists, and tracking state into the existing row instead of duplicating.
        let existing_id: Option<i64> = conn
            .query_row(
                "SELECT id FROM media_items WHERE work_id = ?1 AND media_type = 'book' AND id != ?2 LIMIT 1",
                params![work_id, media_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let target_id = if let Some(eid) = existing_id {
            super::media::merge_media_item_conn(&conn, media_id, eid, &now)?;
            eid
        } else {
            media_id
        };

        let authors_str = input
            .authors
            .iter()
            .map(|a| a.split_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|a| !a.is_empty())
            .collect::<Vec<_>>()
            .join(", ");
        let director = if authors_str.is_empty() {
            None
        } else {
            Some(authors_str)
        };
        let genres_json =
            serde_json::to_string(&input.genres).unwrap_or_else(|_| "[]".to_string());
        let keywords_json =
            serde_json::to_string(&input.themes).unwrap_or_else(|_| "[]".to_string());
        let publishers_json =
            serde_json::to_string(&input.publishers).unwrap_or_else(|_| "[]".to_string());
        let poster_val = cached_poster_path.or(input.cover_url.as_deref());

        conn.execute(
            "UPDATE media_items SET
                external_id = ?1,
                work_id = ?1,
                media_type = 'book',
                title = ?2,
                director = COALESCE(?3, director),
                year = COALESCE(?4, year),
                overview = COALESCE(?5, overview),
                genres_json = CASE WHEN ?6 != '[]' THEN ?6 ELSE genres_json END,
                keywords_json = CASE WHEN ?7 != '[]' THEN ?7 ELSE keywords_json END,
                rating = COALESCE(?8, rating),
                poster_local_path = COALESCE(?9, poster_local_path),
                page_count = COALESCE(?10, page_count),
                publishers_json = CASE WHEN ?11 != '[]' THEN ?11 ELSE publishers_json END,
                publish_date = COALESCE(?12, publish_date),
                metadata_source = 'auto',
                updated_at = ?13,
                sync_dirty = 1
             WHERE id = ?14",
            params![
                work_id,
                input.title,
                director,
                input.year,
                input.overview,
                genres_json,
                keywords_json,
                input.rating,
                poster_val,
                input.page_count,
                publishers_json,
                input.publish_date,
                now,
                target_id,
            ],
        )
        .map_err(|e| e.to_string())?;

        // Replace author credits cleanly while preserving people.id and existing links.
        // Collect the canonical local person names (e.g. "Osho" instead of OL's
        // "Bhagwan Rajneesh") so media_items.director stays consistent.
        let _ = conn.execute(
            "DELETE FROM credits WHERE media_id = ?1 AND department = 'Writing' AND job = 'Author'",
            params![target_id],
        );
        let mut canonical_authors: Vec<String> = Vec::new();
        for (pos, raw_author) in input.authors.iter().enumerate() {
            let author_name = raw_author
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            if author_name.is_empty() {
                continue;
            }
            let ol_author_id: Option<String> = input
                .author_ids
                .as_ref()
                .and_then(|ids| ids.get(pos))
                .map(|id| {
                    id.trim()
                        .trim_start_matches("/authors/")
                        .trim_start_matches("authors/")
                        .to_string()
                })
                .filter(|id| !id.is_empty());
            let existing_by_ol: Option<i64> = if let Some(ref aid) = ol_author_id {
                conn.query_row(
                    "SELECT id FROM people WHERE open_library_author_id = ?1 LIMIT 1",
                    params![aid],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
            } else {
                None
            };
            let existing_person: Option<i64> = match existing_by_ol {
                Some(pid) => Some(pid),
                None => conn
                    .query_row(
                        "SELECT id FROM people WHERE name = ?1 COLLATE NOCASE LIMIT 1",
                        params![author_name],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?,
            };
            let (person_id, resolved_name) = if let Some(pid) = existing_person {
                if let Some(ref aid) = ol_author_id {
                    let _ = conn.execute(
                        "UPDATE people SET open_library_author_id = ?1, updated_at = ?2
                         WHERE id = ?3 AND (open_library_author_id IS NULL OR open_library_author_id = '')",
                        params![aid, now, pid],
                    );
                }
                let local_name: String = conn
                    .query_row("SELECT name FROM people WHERE id = ?1", params![pid], |r| r.get(0))
                    .unwrap_or_else(|_| author_name.clone());
                (pid, local_name)
            } else {
                conn.execute(
                    "INSERT INTO people (name, open_library_author_id, origin, created_at, updated_at)
                     VALUES (?1, ?2, 'local', ?3, ?3)",
                    params![author_name, ol_author_id, now],
                )
                .map_err(|e| e.to_string())?;
                (conn.last_insert_rowid(), author_name.clone())
            };
            canonical_authors.push(resolved_name);
            let _ = conn.execute(
                "INSERT OR IGNORE INTO credits (media_id, person_id, credit_type, department, job, position)
                 VALUES (?1, ?2, 'crew', 'Writing', 'Author', ?3)",
                params![target_id, person_id, pos as i32],
            );
        }
        if !canonical_authors.is_empty() {
            let canonical_dir = canonical_authors.join(", ");
            let _ = conn.execute(
                "UPDATE media_items SET director = ?1, updated_at = ?2 WHERE id = ?3",
                params![canonical_dir, now, target_id],
            );
        }

        Ok(target_id)
    }

    pub fn update_book_reading_progress(
        &self,
        input: &UpdateBookProgressInput,
    ) -> Result<MediaItem, String> {
        {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let (existing_total, existing_status, existing_completed_at): (
                Option<i32>,
                String,
                Option<String>,
            ) = conn
                .query_row(
                    "SELECT page_count, track_status, completed_at FROM media_items WHERE id = ?1",
                    params![input.media_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(|e| e.to_string())?;

            let effective_total = input
                .page_count
                .filter(|&p| p > 0)
                .or(existing_total.filter(|&p| p > 0));

            let mut clamped_page = input.current_page.max(0);
            if let Some(total) = effective_total {
                clamped_page = clamped_page.min(total);
            }

            let is_completed = effective_total
                .map(|total| total > 0 && clamped_page >= total)
                .unwrap_or(false);

            let now = Utc::now().to_rfc3339();
            let new_status = if is_completed {
                "completed".to_string()
            } else if existing_status == "none" || existing_status == "planned" {
                "in_progress".to_string()
            } else {
                existing_status
            };
            let new_completed_at = if is_completed {
                Some(existing_completed_at.unwrap_or_else(|| now.clone()))
            } else {
                existing_completed_at
            };

            conn.execute(
                "UPDATE media_items SET
                    current_page = ?1,
                    page_count = COALESCE(?2, page_count),
                    pdf_page_offset = COALESCE(?3, pdf_page_offset),
                    track_status = ?4,
                    completed_at = ?5,
                    last_watched_at = ?6,
                    updated_at = ?6,
                    sync_dirty = 1
                 WHERE id = ?7",
                params![
                    clamped_page,
                    effective_total,
                    input.pdf_page_offset,
                    new_status,
                    new_completed_at,
                    now,
                    input.media_id,
                ],
            )
            .map_err(|e| e.to_string())?;
        }

        self.get_media_detail(input.media_id).map(|d| d.item)
    }

    pub fn switch_book_edition(
        &self,
        input: &SwitchBookEditionInput,
        cached_poster_path: Option<&str>,
    ) -> Result<MediaItem, String> {
        {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let (old_current, old_total): (Option<i32>, Option<i32>) = conn
                .query_row(
                    "SELECT current_page, page_count FROM media_items WHERE id = ?1",
                    params![input.media_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(|e| e.to_string())?;

            let new_total = input.page_count.filter(|&p| p > 0);
            let mode = input
                .progress_mode
                .as_deref()
                .unwrap_or("preserve_percentage");

            let new_current = match (old_current, old_total, new_total) {
                (Some(cp), Some(ot), Some(nt)) if mode != "keep_page" && ot > 0 && nt > 0 => {
                    let ratio = (cp as f64) / (ot as f64);
                    Some(((ratio * (nt as f64)).round() as i32).clamp(0, nt))
                }
                (Some(cp), _, Some(nt)) if nt > 0 => Some(cp.clamp(0, nt)),
                (Some(cp), _, _) => Some(cp.max(0)),
                _ => None,
            };

            let publishers_json = input
                .publishers
                .as_ref()
                .map(|p| serde_json::to_string(p).unwrap_or_else(|_| "[]".to_string()));
            let poster_val = cached_poster_path.or(input.cover_url.as_deref());
            let now = Utc::now().to_rfc3339();

            conn.execute(
                "UPDATE media_items SET
                    edition_id = ?1,
                    isbn = ?2,
                    book_format = ?3,
                    edition_title = ?4,
                    page_count = COALESCE(?5, page_count),
                    current_page = COALESCE(?6, current_page),
                    publishers_json = COALESCE(?7, publishers_json),
                    publish_date = COALESCE(?8, publish_date),
                    poster_local_path = COALESCE(?9, poster_local_path),
                    updated_at = ?10,
                    sync_dirty = 1
                 WHERE id = ?11",
                params![
                    input.edition_id,
                    input.isbn,
                    input.book_format,
                    input.edition_title,
                    new_total,
                    new_current,
                    publishers_json,
                    input.publish_date,
                    poster_val,
                    now,
                    input.media_id,
                ],
            )
            .map_err(|e| e.to_string())?;
        }

        self.get_media_detail(input.media_id).map(|d| d.item)
    }

    pub fn list_book_chapter_bookmarks(
        &self,
        media_id: i64,
        file_path: &str,
    ) -> Result<Vec<BookChapterBookmark>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, media_item_id, file_path, page, title, created_at, updated_at
                 FROM book_chapter_bookmarks
                 WHERE media_item_id = ?1 AND file_path = ?2
                 ORDER BY page ASC, created_at ASC, id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![media_id, file_path.trim()], |r| {
                Ok(BookChapterBookmark {
                    id: r.get(0)?,
                    media_item_id: r.get(1)?,
                    file_path: r.get(2)?,
                    page: r.get(3)?,
                    title: r.get(4)?,
                    created_at: r.get(5)?,
                    updated_at: r.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn add_book_chapter_bookmark(
        &self,
        input: &AddBookChapterBookmarkInput,
    ) -> Result<BookChapterBookmark, String> {
        let fp = input.file_path.trim();
        if fp.is_empty() {
            return Err("Book file path is required.".to_string());
        }
        let page = input.page.max(1);
        let title = normalize_bookmark_title(&input.title, page);
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO book_chapter_bookmarks
                (media_item_id, file_path, page, title, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![input.media_item_id, fp, page, title, now, now],
        )
        .map_err(|e| e.to_string())?;
        let id = conn.last_insert_rowid();
        Ok(BookChapterBookmark {
            id,
            media_item_id: input.media_item_id,
            file_path: fp.to_string(),
            page,
            title,
            created_at: now.clone(),
            updated_at: now,
        })
    }

    pub fn rename_book_chapter_bookmark(
        &self,
        id: i64,
        title: &str,
        page: Option<i32>,
    ) -> Result<BookChapterBookmark, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut bookmark = conn
            .query_row(
                "SELECT id, media_item_id, file_path, page, title, created_at, updated_at
                 FROM book_chapter_bookmarks WHERE id = ?1",
                params![id],
                |r| {
                    Ok(BookChapterBookmark {
                        id: r.get(0)?,
                        media_item_id: r.get(1)?,
                        file_path: r.get(2)?,
                        page: r.get(3)?,
                        title: r.get(4)?,
                        created_at: r.get(5)?,
                        updated_at: r.get(6)?,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Bookmark not found.".to_string())?;
        let next_page = page.map(|p| p.max(1)).unwrap_or(bookmark.page);
        let next_title = normalize_bookmark_title(title, next_page);
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE book_chapter_bookmarks SET title = ?1, page = ?2, updated_at = ?3 WHERE id = ?4",
            params![next_title, next_page, now, id],
        )
        .map_err(|e| e.to_string())?;
        bookmark.page = next_page;
        bookmark.title = next_title;
        bookmark.updated_at = now;
        Ok(bookmark)
    }

    pub fn delete_book_chapter_bookmark(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM book_chapter_bookmarks WHERE id = ?1",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_reading_progress(
        &self,
        media_id: i64,
        file_path: &str,
    ) -> Result<Option<ReadingProgress>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT media_item_id, file_path, current_page, total_pages, scroll_top,
                    last_sentence_index, pdf_page_offset, is_primary, updated_at
             FROM reading_progress
             WHERE media_item_id = ?1 AND file_path = ?2
             LIMIT 1",
            params![media_id, file_path.trim()],
            |r| {
                Ok(ReadingProgress {
                    media_item_id: r.get(0)?,
                    file_path: r.get(1)?,
                    current_page: r.get(2)?,
                    total_pages: r.get(3)?,
                    scroll_top: r.get(4)?,
                    last_sentence_index: r.get(5)?,
                    pdf_page_offset: r.get(6)?,
                    is_primary: r.get::<_, i64>(7)? != 0,
                    updated_at: r.get(8)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn list_reading_progress_for_media(
        &self,
        media_id: i64,
    ) -> Result<Vec<ReadingProgress>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT media_item_id, file_path, current_page, total_pages, scroll_top,
                        last_sentence_index, pdf_page_offset, is_primary, updated_at
                 FROM reading_progress
                 WHERE media_item_id = ?1
                 ORDER BY is_primary DESC, updated_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![media_id], |r| {
                Ok(ReadingProgress {
                    media_item_id: r.get(0)?,
                    file_path: r.get(1)?,
                    current_page: r.get(2)?,
                    total_pages: r.get(3)?,
                    scroll_top: r.get(4)?,
                    last_sentence_index: r.get(5)?,
                    pdf_page_offset: r.get(6)?,
                    is_primary: r.get::<_, i64>(7)? != 0,
                    updated_at: r.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn save_reading_progress(
        &self,
        input: &SaveReadingProgressInput,
    ) -> Result<ReadingProgress, String> {
        let fp = input.file_path.trim();
        let now = Utc::now().to_rfc3339();
        let current_page = input.current_page.max(1);
        let scroll_top = input.scroll_top.unwrap_or(0.0).max(0.0);
        let last_sentence_index = input.last_sentence_index.unwrap_or(0).max(0);
        let pdf_page_offset = input.pdf_page_offset.unwrap_or(0);

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let existing_primary: Option<i64> = conn
            .query_row(
                "SELECT is_primary FROM reading_progress WHERE media_item_id = ?1 AND file_path = ?2 LIMIT 1",
                params![input.media_item_id, fp],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let any_primary: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM reading_progress WHERE media_item_id = ?1 AND is_primary = 1)",
                params![input.media_item_id],
                |r| r.get::<_, i64>(0),
            )
            .map(|v| v != 0)
            .unwrap_or(false);
        let is_primary = existing_primary.map(|v| v != 0).unwrap_or(!any_primary);

        conn.execute(
            "INSERT INTO reading_progress (
                media_item_id, file_path, current_page, total_pages, scroll_top,
                last_sentence_index, pdf_page_offset, is_primary, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(media_item_id, file_path) DO UPDATE SET
                current_page = excluded.current_page,
                total_pages = COALESCE(excluded.total_pages, reading_progress.total_pages),
                scroll_top = excluded.scroll_top,
                last_sentence_index = excluded.last_sentence_index,
                pdf_page_offset = COALESCE(?10, reading_progress.pdf_page_offset),
                updated_at = excluded.updated_at",
            params![
                input.media_item_id,
                fp,
                current_page,
                input.total_pages,
                scroll_top,
                last_sentence_index,
                pdf_page_offset,
                if is_primary { 1i64 } else { 0i64 },
                now,
                input.pdf_page_offset,
            ],
        )
        .map_err(|e| e.to_string())?;

        // Mirror active/primary file progress to the book's canonical tracker.
        let should_sync = input.sync_to_media.unwrap_or(is_primary);
        if should_sync {
            let effective_total = input.total_pages.filter(|&p| p > 0);
            let effective_page = if pdf_page_offset != 0 {
                (current_page - pdf_page_offset).max(1)
            } else {
                current_page
            };
            let is_completed = effective_total
                .map(|t| t > 0 && effective_page >= t)
                .unwrap_or(false);
            if is_completed {
                conn.execute(
                    "UPDATE media_items SET
                        current_page = ?1,
                        page_count = COALESCE(?2, page_count),
                        track_status = 'completed',
                        completed_at = COALESCE(completed_at, ?3),
                        last_watched_at = ?3,
                        updated_at = ?3,
                        sync_dirty = 1
                     WHERE id = ?4",
                    params![effective_page, effective_total, now, input.media_item_id],
                )
                .map_err(|e| e.to_string())?;
            } else {
                conn.execute(
                    "UPDATE media_items SET
                        current_page = ?1,
                        page_count = COALESCE(?2, page_count),
                        track_status = CASE WHEN track_status IN ('none', 'planned') THEN 'in_progress' ELSE track_status END,
                        last_watched_at = ?3,
                        updated_at = ?3,
                        sync_dirty = 1
                     WHERE id = ?4",
                    params![effective_page, effective_total, now, input.media_item_id],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        let stored_offset: i32 = conn
            .query_row(
                "SELECT pdf_page_offset FROM reading_progress WHERE media_item_id = ?1 AND file_path = ?2",
                params![input.media_item_id, fp],
                |r| r.get(0),
            )
            .unwrap_or(pdf_page_offset);
        let stored_total: Option<i32> = conn
            .query_row(
                "SELECT total_pages FROM reading_progress WHERE media_item_id = ?1 AND file_path = ?2",
                params![input.media_item_id, fp],
                |r| r.get(0),
            )
            .unwrap_or(input.total_pages);

        Ok(ReadingProgress {
            media_item_id: input.media_item_id,
            file_path: fp.to_string(),
            current_page,
            total_pages: stored_total,
            scroll_top,
            last_sentence_index,
            pdf_page_offset: stored_offset,
            is_primary,
            updated_at: now,
        })
    }

    pub fn set_primary_book_file(
        &self,
        media_id: i64,
        file_path: &str,
    ) -> Result<MediaItem, String> {
        let fp = file_path.trim();
        let now = Utc::now().to_rfc3339();
        {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            conn.execute(
                "UPDATE reading_progress SET is_primary = 0 WHERE media_item_id = ?1",
                params![media_id],
            )
            .map_err(|e| e.to_string())?;
            let changed = conn
                .execute(
                    "UPDATE reading_progress SET is_primary = 1, updated_at = ?1
                     WHERE media_item_id = ?2 AND file_path = ?3",
                    params![now, media_id, fp],
                )
                .map_err(|e| e.to_string())?;
            if changed == 0 {
                conn.execute(
                    "INSERT INTO reading_progress (media_item_id, file_path, current_page, is_primary, updated_at)
                     VALUES (?1, ?2, 1, 1, ?3)",
                    params![media_id, fp, now],
                )
                .map_err(|e| e.to_string())?;
            }
            if let Ok((cp, tp, off)) = conn.query_row(
                "SELECT current_page, total_pages, pdf_page_offset FROM reading_progress WHERE media_item_id = ?1 AND file_path = ?2",
                params![media_id, fp],
                |r| Ok((r.get::<_, i32>(0)?, r.get::<_, Option<i32>>(1)?, r.get::<_, i32>(2)?)),
            ) {
                let effective_page = if off != 0 { (cp - off).max(1) } else { cp };
                let _ = conn.execute(
                    "UPDATE media_items SET
                        current_page = ?1,
                        page_count = COALESCE(?2, page_count),
                        updated_at = ?3
                     WHERE id = ?4",
                    params![effective_page, tp.filter(|&p| p > 0), now, media_id],
                );
            }
        }
        self.get_media_detail(media_id).map(|d| d.item)
    }

    pub fn get_ocr_pages(
        &self,
        file_path: &str,
        lang: &str,
    ) -> Result<Vec<crate::models::OcrPageRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        // Only rows produced by the current OCR pipeline are trusted. Legacy
        // rows (cache_version 1) stay in the DB but are ignored until re-OCR'd.
        let mut stmt = conn
            .prepare(
                "SELECT file_path, page_number, lang, raw_text, cleaned_text, ai_text, ai_model, ai_updated_at, updated_at, cache_version
                 FROM page_ocr_cache
                 WHERE file_path = ?1 AND lang = ?2 AND cache_version = ?3
                 ORDER BY page_number ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(
                params![file_path.trim(), lang.trim(), OCR_CACHE_VERSION],
                |r| {
                    Ok(crate::models::OcrPageRecord {
                        file_path: r.get(0)?,
                        page_number: r.get(1)?,
                        lang: r.get(2)?,
                        raw_text: r.get(3)?,
                        cleaned_text: r.get(4)?,
                        ai_text: r.get(5)?,
                        ai_model: r.get(6)?,
                        ai_updated_at: r.get(7)?,
                        updated_at: r.get(8)?,
                        cache_version: r.get(9)?,
                    })
                },
            )
            .map_err(|e| e.to_string())?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    /// All valid cached OCR rows for a file across every resolved language.
    /// Used by Auto mode, where each page may have been OCR'd in a different
    /// language. Newest row wins when a page exists under several languages.
    pub fn get_all_ocr_pages(
        &self,
        file_path: &str,
    ) -> Result<Vec<crate::models::OcrPageRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT file_path, page_number, lang, raw_text, cleaned_text, ai_text, ai_model, ai_updated_at, updated_at, cache_version
                 FROM page_ocr_cache
                 WHERE file_path = ?1 AND cache_version = ?2
                 ORDER BY page_number ASC, updated_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(
                params![file_path.trim(), OCR_CACHE_VERSION],
                |r| {
                    Ok(crate::models::OcrPageRecord {
                        file_path: r.get(0)?,
                        page_number: r.get(1)?,
                        lang: r.get(2)?,
                        raw_text: r.get(3)?,
                        cleaned_text: r.get(4)?,
                        ai_text: r.get(5)?,
                        ai_model: r.get(6)?,
                        ai_updated_at: r.get(7)?,
                        updated_at: r.get(8)?,
                        cache_version: r.get(9)?,
                    })
                },
            )
            .map_err(|e| e.to_string())?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn save_ocr_page(
        &self,
        input: &crate::models::SaveOcrPageInput,
    ) -> Result<crate::models::OcrPageRecord, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let fp = input.file_path.trim();
        let lang = input.lang.trim();
        conn.execute(
            "INSERT INTO page_ocr_cache (file_path, page_number, lang, raw_text, cleaned_text, updated_at, cache_version)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(file_path, page_number, lang) DO UPDATE SET
                 raw_text = excluded.raw_text,
                 cleaned_text = COALESCE(excluded.cleaned_text, page_ocr_cache.cleaned_text),
                 ai_text = NULL,
                 ai_model = NULL,
                 ai_updated_at = NULL,
                 updated_at = excluded.updated_at,
                 cache_version = excluded.cache_version",
            params![
                fp,
                input.page_number,
                lang,
                input.raw_text,
                input.cleaned_text,
                now,
                OCR_CACHE_VERSION,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(crate::models::OcrPageRecord {
            file_path: fp.to_string(),
            page_number: input.page_number,
            lang: lang.to_string(),
            raw_text: input.raw_text.clone(),
            cleaned_text: input.cleaned_text.clone(),
            ai_text: None,
            ai_model: None,
            ai_updated_at: None,
            updated_at: now,
            cache_version: OCR_CACHE_VERSION,
        })
    }

    /// Fetch one cached OCR row for a specific language.
    pub fn get_ocr_page(
        &self,
        file_path: &str,
        page_number: i32,
        lang: &str,
    ) -> Result<Option<crate::models::OcrPageRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT file_path, page_number, lang, raw_text, cleaned_text, ai_text, ai_model, ai_updated_at, updated_at, cache_version
                 FROM page_ocr_cache
                 WHERE file_path = ?1 AND page_number = ?2 AND lang = ?3 AND cache_version = ?4
                 LIMIT 1",
            )
            .map_err(|e| e.to_string())?;
        let mut rows = stmt
            .query_map(
                params![file_path.trim(), page_number, lang.trim(), OCR_CACHE_VERSION],
                |r| {
                    Ok(crate::models::OcrPageRecord {
                        file_path: r.get(0)?,
                        page_number: r.get(1)?,
                        lang: r.get(2)?,
                        raw_text: r.get(3)?,
                        cleaned_text: r.get(4)?,
                        ai_text: r.get(5)?,
                        ai_model: r.get(6)?,
                        ai_updated_at: r.get(7)?,
                        updated_at: r.get(8)?,
                        cache_version: r.get(9)?,
                    })
                },
            )
            .map_err(|e| e.to_string())?;
        match rows.next() {
            Some(row) => row.map(Some).map_err(|e| e.to_string()),
            None => Ok(None),
        }
    }

    /// Store the AI-cleaned text for one OCR row without touching the raw OCR
    /// text, so the cleanup can be restored later.
    pub fn save_ocr_ai_cleanup(
        &self,
        file_path: &str,
        page_number: i32,
        lang: &str,
        ai_text: &str,
        ai_model: &str,
    ) -> Result<crate::models::OcrPageRecord, String> {
        let fp = file_path.trim();
        let l = lang.trim();
        {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let now = Utc::now().to_rfc3339();
            let updated = conn
                .execute(
                    "UPDATE page_ocr_cache SET ai_text = ?1, ai_model = ?2, ai_updated_at = ?3
                     WHERE file_path = ?4 AND page_number = ?5 AND lang = ?6 AND cache_version = ?7",
                    params![ai_text, ai_model, now, fp, page_number, l, OCR_CACHE_VERSION],
                )
                .map_err(|e| e.to_string())?;
            if updated == 0 {
                return Err("Cached OCR page not found for AI cleanup.".to_string());
            }
        }
        self.get_ocr_page(fp, page_number, l)?
            .ok_or_else(|| "Cached OCR page not found after AI cleanup.".to_string())
    }

    /// Remove the AI cleanup for a page across all languages (Restore).
    pub fn clear_ocr_ai_cleanup(
        &self,
        file_path: &str,
        page_number: i32,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE page_ocr_cache SET ai_text = NULL, ai_model = NULL, ai_updated_at = NULL
             WHERE file_path = ?1 AND page_number = ?2",
            params![file_path.trim(), page_number],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Clear cached OCR text for one language of a file, or every language when
    /// `lang` is None.
    pub fn clear_ocr_cache(&self, file_path: &str, lang: Option<&str>) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        match lang.map(str::trim).filter(|l| !l.is_empty()) {
            Some(l) => conn.execute(
                "DELETE FROM page_ocr_cache WHERE file_path = ?1 AND lang = ?2",
                params![file_path.trim(), l],
            ),
            None => conn.execute(
                "DELETE FROM page_ocr_cache WHERE file_path = ?1",
                params![file_path.trim()],
            ),
        }
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Delete specific cached pages for one language; an empty list deletes all
    /// pages for that language.
    pub fn delete_ocr_pages(
        &self,
        file_path: &str,
        lang: &str,
        pages: &[i32],
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let fp = file_path.trim();
        let l = lang.trim();
        if pages.is_empty() {
            conn.execute(
                "DELETE FROM page_ocr_cache WHERE file_path = ?1 AND lang = ?2",
                params![fp, l],
            )
            .map_err(|e| e.to_string())?;
            return Ok(());
        }
        let mut stmt = conn
            .prepare(
                "DELETE FROM page_ocr_cache WHERE file_path = ?1 AND lang = ?2 AND page_number = ?3",
            )
            .map_err(|e| e.to_string())?;
        for page in pages {
            stmt.execute(params![fp, l, page])
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// Delete one cached page across every resolved language. Used before a
    /// forced per-page Re-OCR so no stale row survives under another language.
    pub fn delete_ocr_page_any_lang(
        &self,
        file_path: &str,
        page_number: i32,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM page_ocr_cache WHERE file_path = ?1 AND page_number = ?2",
            params![file_path.trim(), page_number],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }
}
