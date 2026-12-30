use super::Database;
use crate::models::{
    MediaItem, SwitchBookEditionInput, TrackBookInput, UpdateBookProgressInput,
};
use chrono::Utc;
use rusqlite::{params, OptionalExtension};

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
}
