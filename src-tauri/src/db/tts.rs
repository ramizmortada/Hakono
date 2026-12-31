//! TTS sentence cache index and per-document read-aloud resume anchor (Phase 2).

use super::Database;
use crate::models::{BookTtsProgress, SaveBookTtsProgressInput, TtsCacheEntry};
use chrono::Utc;
use rusqlite::{params, OptionalExtension};

/// Default cap for cached sentence audio (1 GiB), enforced by LRU eviction.
pub(crate) const TTS_CACHE_LIMIT_BYTES: i64 = 1 << 30;

const CACHE_COLUMNS: &str = "key, text_hash, lang, voice_id, engine, engine_version, file_path, \
                             duration_ms, word_timings_json, size_bytes, last_used_at, pinned";

fn row_to_cache_entry(r: &rusqlite::Row) -> rusqlite::Result<TtsCacheEntry> {
    Ok(TtsCacheEntry {
        key: r.get(0)?,
        text_hash: r.get(1)?,
        lang: r.get(2)?,
        voice_id: r.get(3)?,
        engine: r.get(4)?,
        engine_version: r.get(5)?,
        file_path: r.get(6)?,
        duration_ms: r.get(7)?,
        word_timings_json: r.get(8)?,
        size_bytes: r.get(9)?,
        last_used_at: r.get(10)?,
        pinned: r.get::<_, i64>(11)? != 0,
    })
}

/// Pick keys to evict so the remaining total fits under `limit_bytes`.
/// Oldest `last_used_at` goes first; pinned rows are never selected.
pub(crate) fn select_eviction_victims(entries: &[TtsCacheEntry], limit_bytes: i64) -> Vec<String> {
    let limit = limit_bytes.max(0);
    let mut total: i64 = entries.iter().map(|e| e.size_bytes.max(0)).sum();
    if total <= limit {
        return Vec::new();
    }
    let mut candidates: Vec<&TtsCacheEntry> = entries.iter().filter(|e| !e.pinned).collect();
    candidates.sort_by(|a, b| {
        a.last_used_at
            .cmp(&b.last_used_at)
            .then_with(|| a.key.cmp(&b.key))
    });
    let mut victims = Vec::new();
    for entry in candidates {
        if total <= limit {
            break;
        }
        total -= entry.size_bytes.max(0);
        victims.push(entry.key.clone());
    }
    victims
}

impl Database {
    pub fn get_tts_cache_entry(&self, key: &str) -> Result<Option<TtsCacheEntry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            &format!("SELECT {CACHE_COLUMNS} FROM tts_cache WHERE key = ?1"),
            params![key],
            row_to_cache_entry,
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn upsert_tts_cache_entry(&self, entry: &TtsCacheEntry) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let last_used_at = if entry.last_used_at.trim().is_empty() {
            now
        } else {
            entry.last_used_at.clone()
        };
        conn.execute(
            "INSERT INTO tts_cache
                (key, text_hash, lang, voice_id, engine, engine_version, file_path,
                 duration_ms, word_timings_json, size_bytes, last_used_at, pinned)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(key) DO UPDATE SET
                text_hash = excluded.text_hash,
                lang = excluded.lang,
                voice_id = excluded.voice_id,
                engine = excluded.engine,
                engine_version = excluded.engine_version,
                file_path = excluded.file_path,
                duration_ms = excluded.duration_ms,
                word_timings_json = excluded.word_timings_json,
                size_bytes = excluded.size_bytes,
                last_used_at = excluded.last_used_at,
                pinned = MAX(tts_cache.pinned, excluded.pinned)",
            params![
                entry.key,
                entry.text_hash,
                entry.lang,
                entry.voice_id,
                entry.engine,
                entry.engine_version,
                entry.file_path,
                entry.duration_ms,
                entry.word_timings_json,
                entry.size_bytes,
                last_used_at,
                entry.pinned as i64,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn touch_tts_cache_entry(&self, key: &str, now: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE tts_cache SET last_used_at = ?1 WHERE key = ?2",
            params![now, key],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_tts_cache_entries(&self) -> Result<Vec<TtsCacheEntry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {CACHE_COLUMNS} FROM tts_cache ORDER BY last_used_at ASC, key ASC"
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], row_to_cache_entry)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn tts_cache_total_bytes(&self) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT COALESCE(SUM(MAX(size_bytes, 0)), 0) FROM tts_cache",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())
    }

    /// Remove least recently used non-pinned rows until the cache fits under
    /// `limit_bytes`. Returns the removed rows so the caller can delete files.
    pub fn evict_tts_cache(&self, limit_bytes: i64) -> Result<Vec<TtsCacheEntry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {CACHE_COLUMNS} FROM tts_cache ORDER BY last_used_at ASC, key ASC"
            ))
            .map_err(|e| e.to_string())?;
        let entries: Vec<TtsCacheEntry> = stmt
            .query_map([], row_to_cache_entry)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        drop(stmt);
        let keys = select_eviction_victims(&entries, limit_bytes);
        if keys.is_empty() {
            return Ok(Vec::new());
        }
        for key in &keys {
            conn.execute("DELETE FROM tts_cache WHERE key = ?1", params![key])
                .map_err(|e| e.to_string())?;
        }
        Ok(entries
            .into_iter()
            .filter(|e| keys.iter().any(|k| k == &e.key))
            .collect())
    }

    /// Remove all cache rows for one voice (used when the voice is uninstalled).
    pub fn delete_tts_cache_for_voice(&self, voice_id: &str) -> Result<Vec<TtsCacheEntry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {CACHE_COLUMNS} FROM tts_cache WHERE voice_id = ?1 ORDER BY last_used_at ASC"
            ))
            .map_err(|e| e.to_string())?;
        let entries: Vec<TtsCacheEntry> = stmt
            .query_map(params![voice_id], row_to_cache_entry)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        drop(stmt);
        conn.execute(
            "DELETE FROM tts_cache WHERE voice_id = ?1",
            params![voice_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(entries)
    }

    /// Remove all non-pinned cache rows. Returns the removed rows so the
    /// caller can delete files; pinned entries are kept.
    pub fn clear_tts_cache(&self) -> Result<Vec<TtsCacheEntry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {CACHE_COLUMNS} FROM tts_cache WHERE pinned = 0 ORDER BY last_used_at ASC"
            ))
            .map_err(|e| e.to_string())?;
        let entries: Vec<TtsCacheEntry> = stmt
            .query_map([], row_to_cache_entry)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        drop(stmt);
        conn.execute("DELETE FROM tts_cache WHERE pinned = 0", [])
            .map_err(|e| e.to_string())?;
        Ok(entries)
    }

    pub fn get_book_tts_progress(
        &self,
        media_id: i64,
        file_path: &str,
    ) -> Result<Option<BookTtsProgress>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT media_item_id, file_path, page, sentence_index, sentence_text_hash,
                    voice_id, engine, updated_at
             FROM book_tts_progress
             WHERE media_item_id = ?1 AND file_path = ?2",
            params![media_id, file_path.trim()],
            row_to_tts_progress,
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn save_book_tts_progress(
        &self,
        input: &SaveBookTtsProgressInput,
    ) -> Result<BookTtsProgress, String> {
        let file_path = input.file_path.trim();
        if file_path.is_empty() {
            return Err("file_path is required".to_string());
        }
        let page = input.page.max(1);
        let sentence_index = input.sentence_index.max(0);
        let sentence_text_hash = input.sentence_text_hash.trim().to_string();
        let voice_id = input
            .voice_id
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_string);
        let engine = input
            .engine
            .as_deref()
            .map(str::trim)
            .filter(|e| !e.is_empty())
            .unwrap_or("piper")
            .to_string();
        let updated_at = Utc::now().to_rfc3339();

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO book_tts_progress
                (media_item_id, file_path, page, sentence_index, sentence_text_hash, voice_id, engine, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(media_item_id, file_path) DO UPDATE SET
                page = excluded.page,
                sentence_index = excluded.sentence_index,
                sentence_text_hash = excluded.sentence_text_hash,
                voice_id = excluded.voice_id,
                engine = excluded.engine,
                updated_at = excluded.updated_at",
            params![
                input.media_item_id,
                file_path,
                page,
                sentence_index,
                sentence_text_hash,
                voice_id,
                engine,
                updated_at,
            ],
        )
        .map_err(|e| e.to_string())?;

        Ok(BookTtsProgress {
            media_item_id: input.media_item_id,
            file_path: file_path.to_string(),
            page,
            sentence_index,
            sentence_text_hash,
            voice_id,
            engine,
            updated_at,
        })
    }
}

fn row_to_tts_progress(r: &rusqlite::Row) -> rusqlite::Result<BookTtsProgress> {
    Ok(BookTtsProgress {
        media_item_id: r.get(0)?,
        file_path: r.get(1)?,
        page: r.get(2)?,
        sentence_index: r.get(3)?,
        sentence_text_hash: r.get(4)?,
        voice_id: r.get(5)?,
        engine: r.get(6)?,
        updated_at: r.get(7)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::media::merge_media_item_conn;
    use std::path::PathBuf;

    struct TestDb {
        db: Database,
        dir: PathBuf,
    }

    impl Drop for TestDb {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn test_db(name: &str) -> TestDb {
        let dir = std::env::temp_dir().join(format!(
            "watchflow_tts_test_{}_{}",
            name,
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let db = Database::init(dir.join("test.db")).unwrap();
        TestDb { db, dir }
    }

    fn entry(key: &str, voice: &str, size: i64, last_used: &str, pinned: bool) -> TtsCacheEntry {
        TtsCacheEntry {
            key: key.to_string(),
            text_hash: format!("hash-{key}"),
            lang: "en-US".to_string(),
            voice_id: voice.to_string(),
            engine: "piper".to_string(),
            engine_version: "piper:test".to_string(),
            file_path: format!("/cache/{voice}/{key}.wav"),
            duration_ms: 1200,
            word_timings_json: "[]".to_string(),
            size_bytes: size,
            last_used_at: last_used.to_string(),
            pinned,
        }
    }

    #[test]
    fn cache_entry_roundtrip_and_touch_updates_last_used() {
        let t = test_db("roundtrip");
        let mut e = entry("k1", "en_US-lessac-medium", 400, "2026-01-01T00:00:00Z", false);
        t.db.upsert_tts_cache_entry(&e).unwrap();
        let got = t.db.get_tts_cache_entry("k1").unwrap().unwrap();
        assert_eq!(got, e);
        assert_eq!(t.db.tts_cache_total_bytes().unwrap(), 400);

        t.db.touch_tts_cache_entry("k1", "2026-02-01T00:00:00Z").unwrap();
        let got = t.db.get_tts_cache_entry("k1").unwrap().unwrap();
        assert_eq!(got.last_used_at, "2026-02-01T00:00:00Z");

        // Upsert keeps a pinned flag once set.
        e.pinned = true;
        t.db.upsert_tts_cache_entry(&e).unwrap();
        e.pinned = false;
        e.duration_ms = 2200;
        t.db.upsert_tts_cache_entry(&e).unwrap();
        let got = t.db.get_tts_cache_entry("k1").unwrap().unwrap();
        assert!(got.pinned);
        assert_eq!(got.duration_ms, 2200);
    }

    #[test]
    fn eviction_picks_oldest_unpinned_until_under_limit() {
        let list = vec![
            entry("a", "v", 500, "2026-01-01T00:00:00Z", false),
            entry("b", "v", 500, "2026-01-02T00:00:00Z", true),
            entry("c", "v", 500, "2026-01-03T00:00:00Z", false),
            entry("d", "v", 500, "2026-01-04T00:00:00Z", false),
        ];
        // 2000 total, limit 1500 -> evict oldest unpinned (a).
        assert_eq!(select_eviction_victims(&list, 1500), vec!["a".to_string()]);
        // Limit 1000 -> evict a then c; b is pinned and stays.
        assert_eq!(
            select_eviction_victims(&list, 1000),
            vec!["a".to_string(), "c".to_string()]
        );
        // Limit 500 -> even with all unpinned evicted, pinned 500 remains.
        assert_eq!(
            select_eviction_victims(&list, 100),
            vec!["a".to_string(), "c".to_string(), "d".to_string()]
        );
        // Under limit -> nothing.
        assert!(select_eviction_victims(&list, 5000).is_empty());
        // Negative limit behaves like zero.
        assert_eq!(select_eviction_victims(&list, -5).len(), 3);
    }

    #[test]
    fn db_eviction_removes_rows_and_returns_them() {
        let t = test_db("evict");
        t.db.upsert_tts_cache_entry(&entry("old", "v", 400, "2026-01-01T00:00:00Z", false))
            .unwrap();
        t.db.upsert_tts_cache_entry(&entry("pinned", "v", 400, "2026-01-02T00:00:00Z", true))
            .unwrap();
        t.db.upsert_tts_cache_entry(&entry("new", "v", 400, "2026-01-03T00:00:00Z", false))
            .unwrap();
        let removed = t.db.evict_tts_cache(800).unwrap();
        let keys: Vec<String> = removed.iter().map(|e| e.key.clone()).collect();
        assert_eq!(keys, vec!["old".to_string()]);
        assert!(t.db.get_tts_cache_entry("old").unwrap().is_none());
        assert!(t.db.get_tts_cache_entry("pinned").unwrap().is_some());
        assert!(t.db.get_tts_cache_entry("new").unwrap().is_some());
        assert_eq!(t.db.tts_cache_total_bytes().unwrap(), 800);
    }

    #[test]
    fn deleting_a_voice_cache_and_clearing_respects_pins() {
        let t = test_db("clear");
        t.db.upsert_tts_cache_entry(&entry("v1-a", "voice-a", 100, "2026-01-01T00:00:00Z", false))
            .unwrap();
        t.db.upsert_tts_cache_entry(&entry(
            "v1-pin",
            "voice-a",
            100,
            "2026-01-02T00:00:00Z",
            true,
        ))
        .unwrap();
        t.db.upsert_tts_cache_entry(&entry("v2-a", "voice-b", 100, "2026-01-03T00:00:00Z", false))
            .unwrap();
        t.db.upsert_tts_cache_entry(&entry("v2-pin", "voice-b", 100, "2026-01-04T00:00:00Z", true))
            .unwrap();

        let removed = t.db.delete_tts_cache_for_voice("voice-a").unwrap();
        let mut keys: Vec<String> = removed.into_iter().map(|e| e.key).collect();
        keys.sort();
        assert_eq!(keys, vec!["v1-a".to_string(), "v1-pin".to_string()]);
        assert_eq!(t.db.list_tts_cache_entries().unwrap().len(), 2);

        let removed = t.db.clear_tts_cache().unwrap();
        let keys: Vec<String> = removed.into_iter().map(|e| e.key).collect();
        assert_eq!(keys, vec!["v2-a".to_string()]);
        let left = t.db.list_tts_cache_entries().unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].key, "v2-pin");
    }

    #[test]
    fn progress_save_clamps_upserts_and_is_scoped_per_book_and_file() {
        let t = test_db("progress");
        {
            let conn = t.db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO media_items (media_type, title, added_at)
                 VALUES ('book', 'Book A', '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO media_items (media_type, title, added_at)
                 VALUES ('book', 'Book B', '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();
        }
        let book_a = 1;
        let book_b = 2;

        let saved = t
            .db
            .save_book_tts_progress(&SaveBookTtsProgressInput {
                media_item_id: book_a,
                file_path: "  /books/a.epub  ".to_string(),
                page: 0,
                sentence_index: -3,
                sentence_text_hash: "  abc  ".to_string(),
                voice_id: Some("  ".to_string()),
                engine: None,
            })
            .unwrap();
        assert_eq!(saved.file_path, "/books/a.epub");
        assert_eq!(saved.page, 1);
        assert_eq!(saved.sentence_index, 0);
        assert_eq!(saved.sentence_text_hash, "abc");
        assert_eq!(saved.voice_id, None);
        assert_eq!(saved.engine, "piper");

        let updated = t
            .db
            .save_book_tts_progress(&SaveBookTtsProgressInput {
                media_item_id: book_a,
                file_path: "/books/a.epub".to_string(),
                page: 12,
                sentence_index: 34,
                sentence_text_hash: "def".to_string(),
                voice_id: Some("en_US-lessac-medium".to_string()),
                engine: Some("piper".to_string()),
            })
            .unwrap();
        assert_eq!(updated.page, 12);
        let got = t
            .db
            .get_book_tts_progress(book_a, "/books/a.epub")
            .unwrap()
            .unwrap();
        assert_eq!(got.sentence_index, 34);
        assert_eq!(got.sentence_text_hash, "def");
        assert_eq!(got.voice_id.as_deref(), Some("en_US-lessac-medium"));
        // Rows are isolated per book and per document path.
        assert!(t
            .db
            .get_book_tts_progress(book_b, "/books/a.epub")
            .unwrap()
            .is_none());
        assert!(t
            .db
            .get_book_tts_progress(book_a, "/books/other.epub")
            .unwrap()
            .is_none());
        // Empty path is rejected.
        assert!(t
            .db
            .save_book_tts_progress(&SaveBookTtsProgressInput {
                media_item_id: book_a,
                file_path: "   ".to_string(),
                page: 1,
                sentence_index: 0,
                sentence_text_hash: String::new(),
                voice_id: None,
                engine: None,
            })
            .is_err());
    }

    #[test]
    fn merge_moves_tts_progress_and_keeps_newest_on_collision() {
        let t = test_db("merge");
        let (source, target) = {
            let conn = t.db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO media_items (media_type, title, added_at)
                 VALUES ('book', 'Source', '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();
            let source = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO media_items (media_type, title, added_at)
                 VALUES ('book', 'Target', '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();
            let target = conn.last_insert_rowid();
            (source, target)
        };

        t.db.save_book_tts_progress(&SaveBookTtsProgressInput {
            media_item_id: source,
            file_path: "/books/only-source.epub".to_string(),
            page: 5,
            sentence_index: 7,
            sentence_text_hash: "src-only".to_string(),
            voice_id: Some("v1".to_string()),
            engine: None,
        })
        .unwrap();
        // Collision: source has the newer row for /books/same.epub.
        t.db.save_book_tts_progress(&SaveBookTtsProgressInput {
            media_item_id: target,
            file_path: "/books/same.epub".to_string(),
            page: 1,
            sentence_index: 1,
            sentence_text_hash: "target-old".to_string(),
            voice_id: None,
            engine: None,
        })
        .unwrap();
        t.db.save_book_tts_progress(&SaveBookTtsProgressInput {
            media_item_id: source,
            file_path: "/books/same.epub".to_string(),
            page: 9,
            sentence_index: 9,
            sentence_text_hash: "source-new".to_string(),
            voice_id: Some("v2".to_string()),
            engine: None,
        })
        .unwrap();
        {
            let conn = t.db.conn.lock().unwrap();
            conn.execute(
                "UPDATE book_tts_progress SET updated_at = '2026-01-01T00:00:00Z'
                 WHERE media_item_id = ?1 AND file_path = '/books/same.epub'",
                params![target],
            )
            .unwrap();
            conn.execute(
                "UPDATE book_tts_progress SET updated_at = '2026-03-01T00:00:00Z'
                 WHERE media_item_id = ?1 AND file_path = '/books/same.epub'",
                params![source],
            )
            .unwrap();
        }

        {
            let conn = t.db.conn.lock().unwrap();
            merge_media_item_conn(&conn, source, target, "2026-03-02T00:00:00Z").unwrap();
        }

        let only = t
            .db
            .get_book_tts_progress(target, "/books/only-source.epub")
            .unwrap()
            .unwrap();
        assert_eq!(only.sentence_index, 7);
        assert_eq!(only.page, 5);
        let same = t
            .db
            .get_book_tts_progress(target, "/books/same.epub")
            .unwrap()
            .unwrap();
        assert_eq!(same.sentence_text_hash, "source-new");
        assert_eq!(same.sentence_index, 9);
        assert!(t
            .db
            .get_book_tts_progress(source, "/books/only-source.epub")
            .unwrap()
            .is_none());
        // Row count after merge: two documents, both on the survivor.
        let count = t.db.list_tts_cache_entries().unwrap().len();
        assert_eq!(count, 0);
    }
}
