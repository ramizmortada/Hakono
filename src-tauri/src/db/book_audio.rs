//! Audiobook playback state for the reader audio dock (Phase 1).
//!
//! Progress is stored per (media_item_id, file_path) so multipart audiobooks
//! keep an independent position per part, matching how text reading progress
//! is stored in `reading_progress`.

use super::Database;
use crate::models::{BookAudioProgress, SaveBookAudioProgressInput};
use chrono::Utc;
use rusqlite::{params, OptionalExtension};

/// Saved positions below this are treated as "start of file" and never resumed.
pub(crate) const BOOK_AUDIO_MIN_RESUME_SECS: f64 = 3.0;
/// A file counts as finished once playback reaches the smaller of 10% of its
/// duration and 30 seconds from the end (same tail idea as video playback).
pub(crate) const BOOK_AUDIO_MAX_END_TAIL_SECS: f64 = 30.0;
pub(crate) const BOOK_AUDIO_END_TAIL_FRACTION: f64 = 0.10;
pub(crate) const BOOK_AUDIO_MIN_RATE: f64 = 0.5;
pub(crate) const BOOK_AUDIO_MAX_RATE: f64 = 3.0;

/// Cached ffmpeg probe row for one audio file (`book_audio_metadata`).
#[derive(Debug, Clone)]
pub(crate) struct StoredBookAudioMetadata {
    pub file_path: String,
    pub duration_ms: Option<i64>,
    pub chapters_json: String,
    pub file_size: Option<i64>,
    pub file_mtime: Option<i64>,
    pub probed_at: String,
    pub probe_error: Option<String>,
}

/// Length of the "finished" tail for a known duration. Unknown/invalid
/// durations have no tail.
pub(crate) fn book_audio_end_tail_secs(duration_secs: f64) -> f64 {
    if !duration_secs.is_finite() || duration_secs <= 0.0 {
        return 0.0;
    }
    (duration_secs * BOOK_AUDIO_END_TAIL_FRACTION).min(BOOK_AUDIO_MAX_END_TAIL_SECS)
}

/// True when `position_secs` lies inside the finished tail of a known duration.
pub(crate) fn book_audio_is_near_end(position_secs: f64, duration_secs: Option<f64>) -> bool {
    let Some(duration) = duration_secs.filter(|d| d.is_finite() && *d > 0.0) else {
        return false;
    };
    if !position_secs.is_finite() {
        return false;
    }
    position_secs >= (duration - book_audio_end_tail_secs(duration)).max(0.0)
}

/// Where playback should start when resuming a saved row: 0 for finished
/// files, near-end positions, tiny positions, and invalid data; otherwise the
/// saved position.
pub(crate) fn book_audio_resume_position(progress: &BookAudioProgress) -> f64 {
    if progress.finished {
        return 0.0;
    }
    if !progress.position_secs.is_finite() || progress.position_secs < BOOK_AUDIO_MIN_RESUME_SECS {
        return 0.0;
    }
    if book_audio_is_near_end(progress.position_secs, progress.duration_secs) {
        return 0.0;
    }
    progress.position_secs
}

/// Playback rate clamp; non-finite or non-positive values fall back to 1x.
pub(crate) fn clamp_book_audio_rate(rate: f64) -> f64 {
    if !rate.is_finite() || rate <= 0.0 {
        1.0
    } else {
        rate.clamp(BOOK_AUDIO_MIN_RATE, BOOK_AUDIO_MAX_RATE)
    }
}

fn sanitize_duration(duration: Option<f64>) -> Option<f64> {
    duration.filter(|d| d.is_finite() && *d > 0.0)
}

fn sanitize_position(position: f64, duration: Option<f64>) -> f64 {
    let pos = if position.is_finite() {
        position.max(0.0)
    } else {
        0.0
    };
    match duration {
        Some(d) => pos.min(d),
        None => pos,
    }
}

fn row_to_progress(r: &rusqlite::Row) -> rusqlite::Result<BookAudioProgress> {
    Ok(BookAudioProgress {
        media_item_id: r.get(0)?,
        file_path: r.get(1)?,
        position_secs: r.get(2)?,
        duration_secs: r.get(3)?,
        playback_rate: r.get(4)?,
        finished: r.get::<_, i64>(5)? != 0,
        updated_at: r.get(6)?,
    })
}

impl Database {
    pub fn get_book_audio_progress(
        &self,
        media_id: i64,
        file_path: &str,
    ) -> Result<Option<BookAudioProgress>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT media_item_id, file_path, position_secs, duration_secs,
                    playback_rate, finished, updated_at
             FROM book_audio_progress
             WHERE media_item_id = ?1 AND file_path = ?2
             LIMIT 1",
            params![media_id, file_path.trim()],
            row_to_progress,
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn list_book_audio_progress(
        &self,
        media_id: i64,
    ) -> Result<Vec<BookAudioProgress>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT media_item_id, file_path, position_secs, duration_secs,
                        playback_rate, finished, updated_at
                 FROM book_audio_progress
                 WHERE media_item_id = ?1
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![media_id], row_to_progress)
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    /// True when `file_path` is one of the files attached to `media_id`.
    /// Used to gate asset-protocol access for audiobook playback.
    pub(crate) fn book_file_is_attached(
        &self,
        media_id: i64,
        file_path: &str,
    ) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT EXISTS(
                SELECT 1 FROM media_files WHERE media_item_id = ?1 AND file_path = ?2
             )",
            params![media_id, file_path.trim()],
            |r| r.get::<_, i64>(0),
        )
        .map(|v| v != 0)
        .map_err(|e| e.to_string())
    }

    pub(crate) fn get_book_audio_metadata(
        &self,
        file_path: &str,
    ) -> Result<Option<StoredBookAudioMetadata>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT file_path, duration_ms, chapters_json, file_size, file_mtime,
                    probed_at, probe_error
             FROM book_audio_metadata
             WHERE file_path = ?1
             LIMIT 1",
            params![file_path.trim()],
            |r| {
                Ok(StoredBookAudioMetadata {
                    file_path: r.get(0)?,
                    duration_ms: r.get(1)?,
                    chapters_json: r.get(2)?,
                    file_size: r.get(3)?,
                    file_mtime: r.get(4)?,
                    probed_at: r.get(5)?,
                    probe_error: r.get(6)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub(crate) fn save_book_audio_metadata(
        &self,
        meta: &StoredBookAudioMetadata,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO book_audio_metadata
                (file_path, duration_ms, chapters_json, file_size, file_mtime, probed_at, probe_error)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(file_path) DO UPDATE SET
                duration_ms = excluded.duration_ms,
                chapters_json = excluded.chapters_json,
                file_size = excluded.file_size,
                file_mtime = excluded.file_mtime,
                probed_at = excluded.probed_at,
                probe_error = excluded.probe_error",
            params![
                meta.file_path.trim(),
                meta.duration_ms,
                meta.chapters_json,
                meta.file_size,
                meta.file_mtime,
                meta.probed_at,
                meta.probe_error
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn save_book_audio_progress(
        &self,
        input: &SaveBookAudioProgressInput,
    ) -> Result<BookAudioProgress, String> {
        let fp = input.file_path.trim();
        if fp.is_empty() {
            return Err("Audiobook file path is required".to_string());
        }
        let duration = sanitize_duration(input.duration_secs);
        let position = sanitize_position(input.position_secs, duration);
        let rate = clamp_book_audio_rate(input.playback_rate);
        let finished =
            input.finished.unwrap_or(false) || book_audio_is_near_end(position, duration);
        let now = Utc::now().to_rfc3339();

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO book_audio_progress
                (media_item_id, file_path, position_secs, duration_secs,
                 playback_rate, finished, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(media_item_id, file_path) DO UPDATE SET
                position_secs = excluded.position_secs,
                duration_secs = COALESCE(excluded.duration_secs, book_audio_progress.duration_secs),
                playback_rate = excluded.playback_rate,
                finished = excluded.finished,
                updated_at = excluded.updated_at",
            params![
                input.media_item_id,
                fp,
                position,
                duration,
                rate,
                if finished { 1i64 } else { 0i64 },
                now
            ],
        )
        .map_err(|e| e.to_string())?;

        conn.query_row(
            "SELECT media_item_id, file_path, position_secs, duration_secs,
                    playback_rate, finished, updated_at
             FROM book_audio_progress
             WHERE media_item_id = ?1 AND file_path = ?2
             LIMIT 1",
            params![input.media_item_id, fp],
            row_to_progress,
        )
        .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
            "watchflow_book_audio_{}_{}_{}",
            name,
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let db = Database::init(dir.join("test.db")).unwrap();
        TestDb { db, dir }
    }

    fn insert_book(db: &Database, title: &str) -> i64 {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO media_items (media_type, title, added_at)
             VALUES ('book', ?1, '2026-01-01T00:00:00Z')",
            params![title],
        )
        .unwrap();
        conn.last_insert_rowid()
    }

    fn progress(position: f64, duration: Option<f64>, finished: bool) -> BookAudioProgress {
        BookAudioProgress {
            media_item_id: 1,
            file_path: "/books/a.mp3".to_string(),
            position_secs: position,
            duration_secs: duration,
            playback_rate: 1.0,
            finished,
            updated_at: String::new(),
        }
    }

    #[test]
    fn end_tail_uses_smaller_of_ten_percent_and_thirty_seconds() {
        assert_eq!(book_audio_end_tail_secs(10.0 * 3600.0), 30.0);
        assert_eq!(book_audio_end_tail_secs(60.0), 6.0);
        assert_eq!(book_audio_end_tail_secs(5.0), 0.5);
        assert_eq!(book_audio_end_tail_secs(0.0), 0.0);
        assert_eq!(book_audio_end_tail_secs(-5.0), 0.0);
        assert_eq!(book_audio_end_tail_secs(f64::NAN), 0.0);
    }

    #[test]
    fn near_end_requires_a_known_duration() {
        assert!(book_audio_is_near_end(9975.0, Some(10_000.0)));
        assert!(!book_audio_is_near_end(9960.0, Some(10_000.0)));
        assert!(book_audio_is_near_end(57.0, Some(60.0)));
        assert!(!book_audio_is_near_end(53.0, Some(60.0)));
        assert!(!book_audio_is_near_end(500.0, None));
        assert!(!book_audio_is_near_end(500.0, Some(0.0)));
        assert!(!book_audio_is_near_end(f64::NAN, Some(60.0)));
    }

    #[test]
    fn resume_policy_returns_zero_for_finished_tail_and_tiny_positions() {
        assert_eq!(book_audio_resume_position(&progress(120.0, Some(600.0), false)), 120.0);
        assert_eq!(book_audio_resume_position(&progress(120.0, Some(600.0), true)), 0.0);
        assert_eq!(book_audio_resume_position(&progress(2.9, Some(600.0), false)), 0.0);
        assert_eq!(book_audio_resume_position(&progress(590.0, Some(600.0), false)), 0.0);
        assert_eq!(book_audio_resume_position(&progress(0.0, None, false)), 0.0);
        assert_eq!(book_audio_resume_position(&progress(-4.0, Some(600.0), false)), 0.0);
        assert_eq!(book_audio_resume_position(&progress(f64::NAN, Some(600.0), false)), 0.0);
        // Unknown duration: a mid-file saved position is still resumed.
        assert_eq!(book_audio_resume_position(&progress(120.0, None, false)), 120.0);
    }

    #[test]
    fn rate_is_clamped_and_bad_values_fall_back_to_one() {
        assert_eq!(clamp_book_audio_rate(1.5), 1.5);
        assert_eq!(clamp_book_audio_rate(0.1), 0.5);
        assert_eq!(clamp_book_audio_rate(10.0), 3.0);
        assert_eq!(clamp_book_audio_rate(f64::NAN), 1.0);
        assert_eq!(clamp_book_audio_rate(-1.0), 1.0);
        assert_eq!(clamp_book_audio_rate(0.0), 1.0);
    }

    #[test]
    fn save_clamps_values_and_flags_end_tail_as_finished() {
        let t = test_db("save_clamps");
        let book = insert_book(&t.db, "Dune");
        let saved = t
            .db
            .save_book_audio_progress(&SaveBookAudioProgressInput {
                media_item_id: book,
                file_path: "  /books/a.mp3  ".to_string(),
                position_secs: 9999.0,
                duration_secs: Some(600.0),
                playback_rate: 9.0,
                finished: None,
            })
            .unwrap();
        assert_eq!(saved.file_path, "/books/a.mp3");
        assert_eq!(saved.position_secs, 600.0);
        assert_eq!(saved.duration_secs, Some(600.0));
        assert_eq!(saved.playback_rate, 3.0);
        assert!(saved.finished, "saving at the end marks the file finished");

        // Replaying from the beginning clears the finished flag.
        let replayed = t
            .db
            .save_book_audio_progress(&SaveBookAudioProgressInput {
                media_item_id: book,
                file_path: "/books/a.mp3".to_string(),
                position_secs: 0.0,
                duration_secs: Some(600.0),
                playback_rate: 1.25,
                finished: Some(false),
            })
            .unwrap();
        assert_eq!(replayed.position_secs, 0.0);
        assert!(!replayed.finished);
        assert_eq!(replayed.playback_rate, 1.25);

        // Negative/invalid positions reset to 0, duration stays known.
        let invalid = t
            .db
            .save_book_audio_progress(&SaveBookAudioProgressInput {
                media_item_id: book,
                file_path: "/books/a.mp3".to_string(),
                position_secs: f64::NAN,
                duration_secs: None,
                playback_rate: f64::NAN,
                finished: None,
            })
            .unwrap();
        assert_eq!(invalid.position_secs, 0.0);
        assert_eq!(invalid.duration_secs, Some(600.0), "known duration is kept");
        assert_eq!(invalid.playback_rate, 1.0);
        assert!(!invalid.finished);
    }

    #[test]
    fn progress_is_per_file_and_isolated_per_book() {
        let t = test_db("per_file");
        let book_a = insert_book(&t.db, "Dune");
        let book_b = insert_book(&t.db, "Messiah");
        for (media_id, path, pos) in [
            (book_a, "/books/a.mp3", 30.0),
            (book_a, "/books/b.mp3", 90.0),
            (book_b, "/books/c.mp3", 45.0),
        ] {
            t.db.save_book_audio_progress(&SaveBookAudioProgressInput {
                media_item_id: media_id,
                file_path: path.to_string(),
                position_secs: pos,
                duration_secs: Some(1000.0),
                playback_rate: 1.0,
                finished: Some(false),
            })
            .unwrap();
        }
        let a = t.db.get_book_audio_progress(book_a, "/books/a.mp3").unwrap().unwrap();
        assert_eq!(a.position_secs, 30.0);
        let b = t.db.get_book_audio_progress(book_a, "/books/b.mp3").unwrap().unwrap();
        assert_eq!(b.position_secs, 90.0);
        assert!(t.db.get_book_audio_progress(book_b, "/books/a.mp3").unwrap().is_none());
        let listed = t.db.list_book_audio_progress(book_a).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].file_path, "/books/b.mp3", "most recent first");
    }

    #[test]
    fn attachment_gate_matches_only_files_belonging_to_the_book() {
        let t = test_db("attach_gate");
        let book = insert_book(&t.db, "Dune");
        let other = insert_book(&t.db, "Messiah");
        {
            let conn = t.db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO media_files
                    (media_item_id, file_path, file_name, file_size, has_subtitles, added_at)
                 VALUES (?1, '/books/dune.mp3', 'dune.mp3', 100, 0, '2026-01-01T00:00:00Z')",
                params![book],
            )
            .unwrap();
        }
        assert!(t.db.book_file_is_attached(book, "/books/dune.mp3").unwrap());
        assert!(t.db.book_file_is_attached(book, "  /books/dune.mp3  ").unwrap());
        assert!(!t.db.book_file_is_attached(book, "/books/other.mp3").unwrap());
        assert!(!t.db.book_file_is_attached(other, "/books/dune.mp3").unwrap());
    }

    #[test]
    fn save_rejects_empty_path_and_marks_explicit_finish() {
        let t = test_db("empty_path");
        let book = insert_book(&t.db, "Dune");
        let err = t
            .db
            .save_book_audio_progress(&SaveBookAudioProgressInput {
                media_item_id: book,
                file_path: "   ".to_string(),
                position_secs: 10.0,
                duration_secs: None,
                playback_rate: 1.0,
                finished: None,
            })
            .unwrap_err();
        assert!(err.contains("file path is required"));

        let done = t
            .db
            .save_book_audio_progress(&SaveBookAudioProgressInput {
                media_item_id: book,
                file_path: "/books/a.mp3".to_string(),
                position_secs: 100.0,
                duration_secs: Some(1000.0),
                playback_rate: 1.0,
                finished: Some(true),
            })
            .unwrap();
        assert!(done.finished);
        assert_eq!(
            book_audio_resume_position(&done),
            0.0,
            "explicitly finished file restarts from 0"
        );
    }
}
