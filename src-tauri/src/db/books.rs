use super::Database;
use crate::models::{
    AddBookChapterBookmarkInput, BookChapterBookmark, BookDuplicateInfo, MediaItem,
    MergeDuplicateBooksResult, ReadingProgress, SaveReadingProgressInput, SwitchBookEditionInput,
    TrackBookInput, UpdateBookProgressInput,
};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashSet;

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

/// How an incoming tracked book matched an existing library row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BookTrackMatch {
    WorkId,
    Isbn,
    TitleAuthor,
}

/// True when a book's `work_id` comes from a real provider (e.g. an Open
/// Library work key) rather than a synthetic Goodreads/custom fallback id.
pub(crate) fn is_real_book_work_id(work_id: &str) -> bool {
    let w = work_id.trim();
    !w.is_empty() && !w.starts_with("goodreads") && !w.starts_with("custom:")
}

/// Normalize an ISBN-10/ISBN-13 (hyphens and spaces ignored) to ISBN-13 form
/// so both forms compare equal.
fn normalize_isbn_key(raw: &str) -> Option<String> {
    let compact: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .collect();
    match compact.len() {
        13 if compact.chars().all(|c| c.is_ascii_digit()) => Some(compact),
        10 => {
            let first_nine = &compact[..9];
            let check = compact[9..].chars().next()?;
            if !first_nine.chars().all(|c| c.is_ascii_digit())
                || !(check.is_ascii_digit() || check == 'X')
            {
                return None;
            }
            let body = format!("978{first_nine}");
            let sum: u32 = body
                .chars()
                .enumerate()
                .map(|(i, c)| c.to_digit(10).unwrap_or(0) * if i % 2 == 0 { 1 } else { 3 })
                .sum();
            Some(format!("{body}{}", (10 - (sum % 10)) % 10))
        }
        _ => None,
    }
}

/// Normalized primary-author key (first author only, lowercase, Arabic
/// diacritics removed, punctuation collapsed to single spaces).
fn normalize_author_key(raw: &str) -> String {
    let primary = raw.split(',').next().unwrap_or("").trim();
    let cleaned: String = primary
        .chars()
        .filter(|c| !matches!(*c, '\u{064B}'..='\u{0652}' | '\u{0670}' | '\u{0640}'))
        .flat_map(|c| c.to_lowercase())
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect();
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn author_keys_compatible(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    let ta: Vec<&str> = a.split_whitespace().collect();
    let tb: Vec<&str> = b.split_whitespace().collect();
    if ta.is_empty() || tb.is_empty() {
        return false;
    }
    // Same surname when both names have a given name + surname.
    if ta.len() >= 2 && tb.len() >= 2 && ta.last() == tb.last() {
        return true;
    }
    let (shorter, longer) = if ta.len() <= tb.len() {
        (&ta, &tb)
    } else {
        (&tb, &ta)
    };
    let short_key = shorter.join(" ");
    short_key.chars().count() >= 3 && longer.join(" ").contains(&short_key)
}

fn normalize_title_key(raw: &str) -> String {
    crate::parser::normalize_book_title_tokens(raw).join(" ")
}

/// True when a multi-word shorter title is the complete leading phrase of the
/// longer one (e.g. "Atomic Habits" vs "Atomic Habits: An Easy & Proven Way").
/// Only used for title/author merging, where the author already matched and no
/// two distinct provider work ids compete.
fn title_prefix_compatible(a: &str, b: &str) -> bool {
    let ta: Vec<&str> = a.split_whitespace().collect();
    let tb: Vec<&str> = b.split_whitespace().collect();
    let (shorter, longer) = if ta.len() <= tb.len() {
        (&ta, &tb)
    } else {
        (&tb, &ta)
    };
    shorter.len() >= 2 && longer.len() > shorter.len() && longer.starts_with(shorter)
}

struct BookTrackCandidate {
    id: i64,
    work_id: Option<String>,
    external_id: Option<String>,
    title: String,
    author: Option<String>,
    isbn: Option<String>,
}

fn load_book_track_candidates(
    conn: &Connection,
    exclude_id: Option<i64>,
) -> Result<Vec<BookTrackCandidate>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, work_id, external_id, title, director, isbn
             FROM media_items WHERE media_type = 'book' ORDER BY id",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(BookTrackCandidate {
                id: r.get(0)?,
                work_id: r.get(1)?,
                external_id: r.get(2)?,
                title: r.get::<_, Option<String>>(3)?.unwrap_or_default(),
                author: r.get(4)?,
                isbn: r.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        let c = row.map_err(|e| e.to_string())?;
        if Some(c.id) != exclude_id {
            out.push(c);
        }
    }
    Ok(out)
}

/// Find the existing book row a tracked/imported book belongs to, so tracking
/// updates or merges instead of creating a duplicate. Resolution order:
/// exact provider id, then normalized ISBN, then title + author (only when at
/// least one side has no real Open Library work id, so distinct provider works
/// that happen to share a title are never conflated).
pub(crate) fn find_book_track_target(
    conn: &Connection,
    work_id: &str,
    isbn: Option<&str>,
    title: &str,
    author: Option<&str>,
    exclude_id: Option<i64>,
) -> Result<Option<(i64, BookTrackMatch)>, String> {
    let work_id = work_id.trim();
    let candidates = load_book_track_candidates(conn, exclude_id)?;

    // 1. Exact provider/work id (or a legacy row whose external_id holds it).
    if !work_id.is_empty() {
        if let Some(c) = candidates.iter().find(|c| {
            c.work_id.as_deref().map(str::trim) == Some(work_id)
                || c.external_id.as_deref().map(str::trim) == Some(work_id)
        }) {
            return Ok(Some((c.id, BookTrackMatch::WorkId)));
        }
    }

    // 2. Same ISBN-13 after normalizing 10-digit forms.
    if let Some(incoming_isbn) = isbn.and_then(normalize_isbn_key) {
        let mut matches: Vec<&BookTrackCandidate> = candidates
            .iter()
            .filter(|c| {
                c.isbn
                    .as_deref()
                    .and_then(normalize_isbn_key)
                    .as_deref()
                    == Some(incoming_isbn.as_str())
            })
            .collect();
        if !matches.is_empty() {
            // Prefer the row that already has real provider metadata.
            matches.sort_by_key(|c| {
                (
                    !c.work_id
                        .as_deref()
                        .map(is_real_book_work_id)
                        .unwrap_or(false),
                    c.id,
                )
            });
            return Ok(Some((matches[0].id, BookTrackMatch::Isbn)));
        }
    }

    // 3. Compatible title + author, guarded against merging two distinct
    //    real provider works.
    let incoming_title = normalize_title_key(title);
    if incoming_title.is_empty() {
        return Ok(None);
    }
    let incoming_author = author
        .map(normalize_author_key)
        .filter(|a| !a.is_empty());
    let incoming_real = is_real_book_work_id(work_id);

    let mut best: Option<(bool, bool, i64)> = None;
    for c in &candidates {
        let c_work = c.work_id.as_deref().unwrap_or("").trim();
        let c_real = is_real_book_work_id(c_work);
        if incoming_real && c_real && c_work != work_id {
            continue;
        }
        let c_title = normalize_title_key(&c.title);
        if c_title.is_empty() {
            continue;
        }
        let exact_title = c_title == incoming_title;
        if !exact_title
            && !crate::parser::book_group_keys_compatible(&c_title, &incoming_title)
            && !title_prefix_compatible(&c_title, &incoming_title)
        {
            continue;
        }
        let c_author = c
            .author
            .as_deref()
            .map(normalize_author_key)
            .filter(|a| !a.is_empty());
        match (&incoming_author, &c_author) {
            (Some(a), Some(b)) => {
                if !author_keys_compatible(a, b) {
                    continue;
                }
            }
            // Missing author on either side: only an exact title match merges.
            _ => {
                if !exact_title {
                    continue;
                }
            }
        }
        let key = (!c_real, !exact_title, c.id);
        if best.map(|b| key < b).unwrap_or(true) {
            best = Some(key);
        }
    }
    Ok(best.map(|(_, _, id)| (id, BookTrackMatch::TitleAuthor)))
}

/// After merging a duplicate row into its survivor, let the survivor inherit
/// the removed row's identity when it is equal or stronger: a real provider
/// work id always wins over a synthetic/empty one, an empty work id takes any
/// incoming id, and a missing ISBN is filled in.
fn upgrade_merged_book_identity(
    conn: &Connection,
    survivor_id: i64,
    source_work: Option<&str>,
    source_external: Option<&str>,
    source_isbn: Option<&str>,
    now: &str,
) -> Result<(), String> {
    let row: Option<(Option<String>, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT work_id, external_id, isbn FROM media_items WHERE id = ?1",
            params![survivor_id],
            |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((survivor_work, survivor_external, survivor_isbn)) = row else {
        return Ok(());
    };
    let survivor_work_trim = survivor_work.as_deref().unwrap_or("").trim().to_string();
    let survivor_real = is_real_book_work_id(&survivor_work_trim);
    let source_work_trim = source_work.unwrap_or("").trim();
    let source_real = is_real_book_work_id(source_work_trim);
    let source_external_trim = source_external.unwrap_or("").trim();

    let mut new_work: Option<String> = None;
    let mut new_external: Option<String> = None;
    if !source_work_trim.is_empty()
        && (survivor_work_trim.is_empty() || (source_real && !survivor_real))
    {
        new_work = Some(source_work_trim.to_string());
        let survivor_ext = survivor_external.as_deref().unwrap_or("").trim();
        if survivor_ext.is_empty() || survivor_ext == survivor_work_trim {
            new_external = Some(if !source_external_trim.is_empty() {
                source_external_trim.to_string()
            } else {
                source_work_trim.to_string()
            });
        }
    }
    let new_isbn = if survivor_isbn.as_deref().unwrap_or("").trim().is_empty() {
        source_isbn
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    } else {
        None
    };

    if new_work.is_none() && new_external.is_none() && new_isbn.is_none() {
        return Ok(());
    }
    conn.execute(
        "UPDATE media_items SET
            work_id = COALESCE(?1, work_id),
            external_id = COALESCE(?2, external_id),
            isbn = COALESCE(?3, isbn),
            updated_at = ?4
         WHERE id = ?5",
        params![new_work, new_external, new_isbn, now, survivor_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

impl Database {
    /// Report whether tracking `input` would update an existing library row.
    pub fn find_book_duplicate(
        &self,
        input: &TrackBookInput,
    ) -> Result<Option<BookDuplicateInfo>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let Some((id, matched)) = find_book_track_target(
            &conn,
            &input.work_id,
            input.isbn.as_deref(),
            &input.title,
            input.authors.first().map(String::as_str),
            None,
        )?
        else {
            return Ok(None);
        };
        let title: Option<String> = conn
            .query_row(
                "SELECT title FROM media_items WHERE id = ?1",
                params![id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .flatten();
        Ok(Some(BookDuplicateInfo {
            id,
            title: title.unwrap_or_default(),
            matched_by: match matched {
                BookTrackMatch::WorkId => "work_id",
                BookTrackMatch::Isbn => "isbn",
                BookTrackMatch::TitleAuthor => "title_author",
            }
            .to_string(),
        }))
    }

    /// Merge existing duplicate book rows using the same safe rules as
    /// tracking: exact provider id, normalized ISBN, or guarded title/author
    /// (never two distinct real provider works). Files, diary entries, lists,
    /// reading progress, and chapter bookmarks follow the survivor.
    pub fn merge_duplicate_books(&self) -> Result<MergeDuplicateBooksResult, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let candidates = load_book_track_candidates(&conn, None)?;
        let mut order: Vec<&BookTrackCandidate> = candidates.iter().collect();
        // Fold weaker rows into stronger ones: rows without a real provider id
        // first, and higher ids before lower ones, so the survivor (real id,
        // then lowest id) is matched last against whatever remains.
        order.sort_by_key(|c| {
            let real = c
                .work_id
                .as_deref()
                .map(is_real_book_work_id)
                .unwrap_or(false);
            (real, std::cmp::Reverse(c.id))
        });

        let mut merged = 0usize;
        let mut removed: HashSet<i64> = HashSet::new();
        for c in order {
            if removed.contains(&c.id) {
                continue;
            }
            let Some((other_id, _)) = find_book_track_target(
                &conn,
                c.work_id.as_deref().unwrap_or(""),
                c.isbn.as_deref(),
                &c.title,
                c.author.as_deref(),
                Some(c.id),
            )?
            else {
                continue;
            };
            if other_id == c.id || removed.contains(&other_id) {
                continue;
            }
            let work_of = |id: i64| -> Result<Option<String>, String> {
                Ok(conn
                    .query_row(
                        "SELECT work_id FROM media_items WHERE id = ?1",
                        params![id],
                        |r| r.get::<_, Option<String>>(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?
                    .flatten())
            };
            let c_work = work_of(c.id)?;
            let other_work = work_of(other_id)?;
            let c_real = c_work
                .as_deref()
                .map(is_real_book_work_id)
                .unwrap_or(false);
            let other_real = other_work
                .as_deref()
                .map(is_real_book_work_id)
                .unwrap_or(false);
            let (survivor, source) = if c_real && !other_real {
                (c.id, other_id)
            } else if !c_real && other_real {
                (other_id, c.id)
            } else {
                (c.id.min(other_id), c.id.max(other_id))
            };

            let source_identity: Option<(Option<String>, Option<String>, Option<String>)> = conn
                .query_row(
                    "SELECT work_id, external_id, isbn FROM media_items WHERE id = ?1",
                    params![source],
                    |r| {
                        Ok((
                            r.get::<_, Option<String>>(0)?,
                            r.get::<_, Option<String>>(1)?,
                            r.get::<_, Option<String>>(2)?,
                        ))
                    },
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let Some((source_work, source_external, source_isbn)) = source_identity else {
                continue;
            };
            super::media::merge_media_item_conn(&conn, source, survivor, &now)?;
            upgrade_merged_book_identity(
                &conn,
                survivor,
                source_work.as_deref(),
                source_external.as_deref(),
                source_isbn.as_deref(),
                &now,
            )?;
            removed.insert(source);
            merged += 1;
        }
        Ok(MergeDuplicateBooksResult { merged })
    }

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
        // Resolve the existing row by provider id, ISBN, or title/author so a
        // re-import or a scanned book never turns into a duplicate row.
        let existing_id: Option<i64> = find_book_track_target(
            &conn,
            work_id,
            input.isbn.as_deref(),
            &input.title,
            input.authors.first().map(String::as_str),
            None,
        )?
        .map(|(id, _)| id);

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

        // Merging through ISBN/title can attach a real provider id (e.g. OL…W)
        // to a row that only had a synthetic Goodreads/custom id. Upgrade it so
        // future lookups and re-imports hit the same row.
        if existing_id.is_some() && is_real_book_work_id(work_id) {
            let survivor_work: Option<String> = conn
                .query_row(
                    "SELECT work_id FROM media_items WHERE id = ?1",
                    params![media_id],
                    |r| r.get::<_, Option<String>>(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .flatten();
            let survivor_real = survivor_work
                .as_deref()
                .map(is_real_book_work_id)
                .unwrap_or(false);
            if !survivor_real {
                conn.execute(
                    "UPDATE media_items SET
                        work_id = ?1,
                        external_id = CASE
                            WHEN external_id IS NULL OR external_id = '' OR external_id = work_id
                            THEN ?1 ELSE external_id END,
                        updated_at = ?2
                     WHERE id = ?3",
                    params![work_id, now, media_id],
                )
                .map_err(|e| e.to_string())?;
            }
        }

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
        // If another book row already owns this work_id, ISBN, or title/author
        // (e.g. a scanned local PDF matching an already-tracked Goodreads book),
        // merge files, entries, lists, and tracking state into the existing row
        // instead of duplicating.
        let existing_id: Option<i64> = find_book_track_target(
            &conn,
            work_id,
            input.isbn.as_deref(),
            &input.title,
            input.authors.first().map(String::as_str),
            Some(media_id),
        )?
        .map(|(id, _)| id);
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::TrackBookInput;

    struct TestDb {
        db: Database,
        dir: std::path::PathBuf,
    }

    impl Drop for TestDb {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn test_db(name: &str) -> TestDb {
        let dir = std::env::temp_dir().join(format!(
            "watchflow_book_dedupe_{}_{}_{}",
            name,
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let db = Database::init(dir.join("test.db")).unwrap();
        TestDb { db, dir }
    }

    fn input(work_id: &str, title: &str, author: &str, isbn: Option<&str>) -> TrackBookInput {
        TrackBookInput {
            work_id: work_id.to_string(),
            title: title.to_string(),
            authors: if author.is_empty() {
                vec![]
            } else {
                vec![author.to_string()]
            },
            author_ids: None,
            year: None,
            overview: None,
            genres: vec!["Fiction".to_string()],
            themes: vec![],
            rating: None,
            cover_url: None,
            edition_id: None,
            isbn: isbn.map(str::to_string),
            book_format: None,
            edition_title: None,
            page_count: None,
            publishers: vec![],
            publish_date: None,
            status: Some("planned".to_string()),
            want_to_watch: Some(true),
            planned_priority: None,
            tier: None,
            current_page: None,
        }
    }

    fn book_count(db: &Database) -> i64 {
        let conn = db.conn.lock().unwrap();
        conn.query_row(
            "SELECT COUNT(*) FROM media_items WHERE media_type = 'book'",
            [],
            |r| r.get(0),
        )
        .unwrap()
    }

    fn book_row(db: &Database, id: i64) -> (Option<String>, Option<String>, Option<String>) {
        let conn = db.conn.lock().unwrap();
        conn.query_row(
            "SELECT work_id, external_id, isbn FROM media_items WHERE id = ?1",
            params![id],
            |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .unwrap()
    }

    fn insert_scanned_row(db: &Database, title: &str, author: Option<&str>, isbn: Option<&str>) -> i64 {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO media_items (media_type, title, director, isbn, added_at)
             VALUES ('book', ?1, ?2, ?3, '2026-01-01T00:00:00Z')",
            params![title, author, isbn],
        )
        .unwrap();
        conn.last_insert_rowid()
    }

    #[test]
    fn track_book_same_work_id_updates_in_place() {
        let t = test_db("same_work");
        let first = t.db.track_book(&input("OL1W", "The Alchemist", "Paulo Coelho", None), None).unwrap();
        let second = t.db.track_book(&input("OL1W", "The Alchemist", "Paulo Coelho", None), None).unwrap();
        assert_eq!(first, second);
        assert_eq!(book_count(&t.db), 1);
    }

    #[test]
    fn track_book_merges_isbn_10_and_13_across_work_ids_and_upgrades_work() {
        let t = test_db("isbn");
        let first = t
            .db
            .track_book(
                &input("goodreads-work:1", "The Alchemist", "Paulo Coelho", Some("0143127748")),
                None,
            )
            .unwrap();
        let second = t
            .db
            .track_book(
                &input("OL9W", "The Alchemist", "Paulo Coelho", Some("978-0-14-312774-1")),
                None,
            )
            .unwrap();
        assert_eq!(first, second, "ISBN match merges into the existing row");
        assert_eq!(book_count(&t.db), 1);
        let (work, external, _) = book_row(&t.db, first);
        assert_eq!(work.as_deref(), Some("OL9W"), "merged row upgrades to the real work id");
        assert_eq!(external.as_deref(), Some("OL9W"));
    }

    #[test]
    fn track_book_does_not_overwrite_a_real_work_id_with_a_synthetic_one() {
        let t = test_db("upgrade_real");
        let first = t
            .db
            .track_book(&input("OL2W", "The Alchemist", "Paulo Coelho", Some("9780143127741")), None)
            .unwrap();
        let second = t
            .db
            .track_book(
                &input("goodreads-work:2", "The Alchemist", "Paulo Coelho", Some("9780143127741")),
                None,
            )
            .unwrap();
        assert_eq!(first, second);
        assert_eq!(book_count(&t.db), 1);
        let (work, _, _) = book_row(&t.db, first);
        assert_eq!(work.as_deref(), Some("OL2W"));
    }

    #[test]
    fn track_book_merges_scanned_row_without_work_id_by_title_author() {
        let t = test_db("scanned");
        let scanned = insert_scanned_row(&t.db, "Atomic Habits", Some("James Clear"), None);
        let tracked = t
            .db
            .track_book(&input("OL3W", "Atomic Habits", "James Clear", None), None)
            .unwrap();
        assert_eq!(scanned, tracked, "tracking reuses the scanned row");
        assert_eq!(book_count(&t.db), 1);
        let (work, external, _) = book_row(&t.db, tracked);
        assert_eq!(work.as_deref(), Some("OL3W"));
        assert_eq!(external.as_deref(), Some("OL3W"));
    }

    #[test]
    fn track_book_merges_scanned_row_with_subtitle_variant() {
        let t = test_db("subtitle");
        let scanned = insert_scanned_row(&t.db, "Atomic Habits", Some("James Clear"), None);
        let tracked = t
            .db
            .track_book(
                &input("OL4W", "Atomic Habits: An Easy & Proven Way to Build Good Habits", "James Clear", None),
                None,
            )
            .unwrap();
        assert_eq!(scanned, tracked);
        assert_eq!(book_count(&t.db), 1);
    }

    #[test]
    fn track_book_does_not_merge_two_distinct_open_library_works() {
        let t = test_db("two_real");
        let a = t.db.track_book(&input("OL10W", "The Alchemist", "Paulo Coelho", None), None).unwrap();
        let b = t.db.track_book(&input("OL11W", "The Alchemist", "Paulo Coelho", None), None).unwrap();
        assert_ne!(a, b, "two different real provider works stay separate");
        assert_eq!(book_count(&t.db), 2);
    }

    #[test]
    fn track_book_merges_synthetic_work_id_into_existing_real_work() {
        let t = test_db("synthetic_into_real");
        let real = t.db.track_book(&input("OL12W", "The Alchemist", "Paulo Coelho", None), None).unwrap();
        let synthetic = t
            .db
            .track_book(&input("goodreads-work:12", "The Alchemist", "Paulo Coelho", None), None)
            .unwrap();
        assert_eq!(real, synthetic);
        assert_eq!(book_count(&t.db), 1);
        let (work, _, _) = book_row(&t.db, real);
        assert_eq!(work.as_deref(), Some("OL12W"));
    }

    #[test]
    fn track_book_does_not_merge_different_titles_or_authors() {
        let t = test_db("different");
        let a = t.db.track_book(&input("OL20W", "The Alchemist", "Paulo Coelho", None), None).unwrap();
        let b = t.db.track_book(&input("goodreads-work:20", "The Pilgrimage", "Paulo Coelho", None), None).unwrap();
        let c = t.db.track_book(&input("custom:goodreads:3", "The Alchemist", "Someone Else", None), None).unwrap();
        assert_ne!(a, b);
        assert_ne!(a, c);
        assert_eq!(book_count(&t.db), 3);
    }

    #[test]
    fn track_book_merges_custom_row_without_author_only_on_exact_title() {
        let t = test_db("no_author");
        let custom = insert_scanned_row(&t.db, "1984", None, None);
        let tracked = t
            .db
            .track_book(&input("OL30W", "1984", "George Orwell", None), None)
            .unwrap();
        assert_eq!(custom, tracked);
        // A different title with the same missing author must not merge.
        let other = t
            .db
            .track_book(&input("custom:goodreads:31", "Animal Farm", "George Orwell", None), None)
            .unwrap();
        assert_ne!(custom, other);
        assert_eq!(book_count(&t.db), 2);
    }

    #[test]
    fn apply_book_metadata_match_merges_by_isbn_into_existing_row() {
        let t = test_db("apply_match");
        let existing = t
            .db
            .track_book(&input("OL40W", "The Alchemist", "Paulo Coelho", Some("9780143127741")), None)
            .unwrap();
        let scanned = insert_scanned_row(&t.db, "Alchemist scan", Some("Paulo Coelho"), Some("0143127748"));
        let mut matched = input("OL40W", "The Alchemist", "Paulo Coelho", Some("0143127748"));
        matched.status = None;
        matched.want_to_watch = None;
        let result = t.db.apply_book_metadata_match(scanned, &matched, None).unwrap();
        assert_eq!(result, existing);
        assert_eq!(book_count(&t.db), 1, "the scanned row was merged into the tracked row");
    }

    fn insert_book_row(
        db: &Database,
        work_id: Option<&str>,
        external_id: Option<&str>,
        title: &str,
        author: Option<&str>,
        isbn: Option<&str>,
    ) -> i64 {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO media_items (media_type, work_id, external_id, title, director, isbn, added_at)
             VALUES ('book', ?1, ?2, ?3, ?4, ?5, '2026-01-01T00:00:00Z')",
            params![work_id, external_id, title, author, isbn],
        )
        .unwrap();
        conn.last_insert_rowid()
    }

    #[test]
    fn find_book_duplicate_reports_existing_row_and_match_kind() {
        let t = test_db("find_dup");
        let existing = t
            .db
            .track_book(
                &input("OL50W", "Dune", "Frank Herbert", Some("9780441172719")),
                None,
            )
            .unwrap();

        let by_work = t
            .db
            .find_book_duplicate(&input("OL50W", "Dune", "Frank Herbert", None))
            .unwrap()
            .expect("work id match");
        assert_eq!(by_work.id, existing);
        assert_eq!(by_work.matched_by, "work_id");
        assert_eq!(by_work.title, "Dune");

        let by_isbn = t
            .db
            .find_book_duplicate(&input(
                "goodreads-work:50",
                "Dune",
                "Frank Herbert",
                Some("978-0-441-17271-9"),
            ))
            .unwrap()
            .expect("isbn match");
        assert_eq!(by_isbn.id, existing);
        assert_eq!(by_isbn.matched_by, "isbn");

        let by_title = t
            .db
            .find_book_duplicate(&input("goodreads-work:51", "Dune", "Frank Herbert", None))
            .unwrap()
            .expect("title/author match");
        assert_eq!(by_title.id, existing);
        assert_eq!(by_title.matched_by, "title_author");

        let fresh = t
            .db
            .find_book_duplicate(&input("OL99W", "Neuromancer", "William Gibson", None))
            .unwrap();
        assert!(fresh.is_none(), "a new book is not reported as a duplicate");
    }

    #[test]
    fn merge_duplicate_books_moves_reading_state_and_keeps_distinct_works() {
        let t = test_db("merge_state");
        let real = t
            .db
            .track_book(
                &input("OL60W", "Dune", "Frank Herbert", Some("9780441172719")),
                None,
            )
            .unwrap();
        let dup = insert_book_row(
            &t.db,
            Some("goodreads-work:60"),
            None,
            "Dune",
            Some("Frank Herbert"),
            None,
        );
        // A different real provider work with the same title must survive.
        let other_real = insert_book_row(
            &t.db,
            Some("OL61W"),
            Some("OL61W"),
            "Dune",
            Some("Frank Herbert"),
            None,
        );
        assert_ne!(real, other_real);

        {
            let conn = t.db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO reading_progress
                    (media_item_id, file_path, current_page, total_pages, scroll_top,
                     last_sentence_index, pdf_page_offset, is_primary, updated_at)
                 VALUES (?1, '/books/dune.epub', 42, 500, 0, 0, 0, 1, '2026-01-01T00:00:00Z')",
                params![dup],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO book_chapter_bookmarks
                    (media_item_id, file_path, page, title, created_at, updated_at)
                 VALUES (?1, '/books/dune.epub', 12, 'Chapter 12', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
                params![dup],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO book_audio_progress
                    (media_item_id, file_path, position_secs, duration_secs, playback_rate, finished, updated_at)
                 VALUES (?1, '/books/dune.mp3', 1234.5, 7200.0, 1.25, 0, '2026-01-01T00:00:00Z')",
                params![dup],
            )
            .unwrap();
        }

        let result = t.db.merge_duplicate_books().unwrap();
        assert_eq!(result.merged, 1);
        assert_eq!(book_count(&t.db), 2, "duplicate merged; distinct work kept");
        let (work, _, _) = book_row(&t.db, real);
        assert_eq!(work.as_deref(), Some("OL60W"));

        {
        let conn = t.db.conn.lock().unwrap();
        let dup_left: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM media_items WHERE id = ?1",
                params![dup],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(dup_left, 0, "source row removed");
        let (page, total): (i32, Option<i32>) = conn
            .query_row(
                "SELECT current_page, total_pages FROM reading_progress
                 WHERE media_item_id = ?1 AND file_path = '/books/dune.epub'",
                params![real],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((page, total), (42, Some(500)));
        let bookmark_owner: i64 = conn
            .query_row(
                "SELECT media_item_id FROM book_chapter_bookmarks WHERE title = 'Chapter 12'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(bookmark_owner, real, "chapter bookmark follows the survivor");
        let source_progress: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM reading_progress WHERE media_item_id = ?1",
                params![dup],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(source_progress, 0);
        let audio_owner: i64 = conn
            .query_row(
                "SELECT media_item_id FROM book_audio_progress
                 WHERE file_path = '/books/dune.mp3'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(audio_owner, real, "audiobook progress follows the survivor");
        let (audio_pos, audio_rate): (f64, f64) = conn
            .query_row(
                "SELECT position_secs, playback_rate FROM book_audio_progress
                 WHERE media_item_id = ?1 AND file_path = '/books/dune.mp3'",
                params![real],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((audio_pos, audio_rate), (1234.5, 1.25));
        let source_audio: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM book_audio_progress WHERE media_item_id = ?1",
                params![dup],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(source_audio, 0);
        }

        // A second run is a no-op.
        assert_eq!(t.db.merge_duplicate_books().unwrap().merged, 0);
    }

    #[test]
    fn merge_duplicate_books_keeps_real_work_id_even_when_its_row_is_newer() {
        let t = test_db("merge_upgrade");
        let synthetic = insert_book_row(
            &t.db,
            Some("goodreads-work:70"),
            Some("goodreads-work:70"),
            "Dune",
            Some("Frank Herbert"),
            Some("9780441172719"),
        );
        let real = insert_book_row(
            &t.db,
            Some("OL70W"),
            Some("OL70W"),
            "Dune",
            Some("Frank Herbert"),
            None,
        );
        assert!(real > synthetic);

        let result = t.db.merge_duplicate_books().unwrap();
        assert_eq!(result.merged, 1);
        assert_eq!(book_count(&t.db), 1);
        let (work, external, isbn) = book_row(&t.db, real);
        assert_eq!(work.as_deref(), Some("OL70W"), "real row survives");
        assert_eq!(external.as_deref(), Some("OL70W"));
        assert_eq!(isbn.as_deref(), Some("9780441172719"), "missing ISBN filled in");

        let conn = t.db.conn.lock().unwrap();
        let synthetic_left: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM media_items WHERE id = ?1",
                params![synthetic],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(synthetic_left, 0);
    }

    #[test]
    fn merge_duplicate_books_refuses_two_distinct_real_works() {
        let t = test_db("merge_distinct");
        insert_book_row(
            &t.db,
            Some("OL80W"),
            Some("OL80W"),
            "The Alchemist",
            Some("Paulo Coelho"),
            None,
        );
        insert_book_row(
            &t.db,
            Some("OL81W"),
            Some("OL81W"),
            "The Alchemist",
            Some("Paulo Coelho"),
            None,
        );
        let result = t.db.merge_duplicate_books().unwrap();
        assert_eq!(result.merged, 0);
        assert_eq!(book_count(&t.db), 2);
    }
}


