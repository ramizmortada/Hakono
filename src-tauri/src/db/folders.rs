use super::media::{prune_untracked_orphans};
use super::Database;
use crate::models::*;
use rusqlite::{params};
use chrono::Utc;

impl Database {
    pub fn list_folders(&self) -> Result<Vec<WatchedFolder>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, path, media_hint, created_at FROM watched_folders ORDER BY id ASC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(WatchedFolder {
                    id: row.get(0)?,
                    path: row.get(1)?,
                    media_hint: row.get(2)?,
                    created_at: row.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn add_folder(&self, path: &str, media_hint: &str) -> Result<WatchedFolder, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO watched_folders (path, media_hint, created_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(path) DO UPDATE SET media_hint = excluded.media_hint",
            params![path, media_hint, now],
        )
        .map_err(|e| e.to_string())?;

        conn.query_row(
            "SELECT id, path, media_hint, created_at FROM watched_folders WHERE path = ?1",
            params![path],
            |row| {
                Ok(WatchedFolder {
                    id: row.get(0)?,
                    path: row.get(1)?,
                    media_hint: row.get(2)?,
                    created_at: row.get(3)?,
                })
            },
        )
        .map_err(|e| e.to_string())
    }

    pub fn remove_folder(&self, folder_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM watched_folders WHERE id = ?1", params![folder_id])
            .map_err(|e| e.to_string())?;
        // Only prune completely untracked orphaned media_items
        prune_untracked_orphans(&conn)?;
        Ok(())
    }

    pub fn reset_library(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM media_files", [])
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM ignored_paths", [])
            .map_err(|e| e.to_string())?;
        // Preserve tracked titles (they remain in tracker as Not on Disk)
        prune_untracked_orphans(&conn)?;
        Ok(())
    }

    /// Wipes all library and tracking data in the active profile while keeping
    /// watched folders, settings, caches, download records, and files on disk.
    pub fn clear_all_data(&self) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(
            "
            DELETE FROM entries;
            DELETE FROM watched_episodes;
            DELETE FROM playback_progress;
            DELETE FROM reading_progress;
            DELETE FROM screenshots;
            DELETE FROM custom_list_people;
            DELETE FROM custom_list_items;
            DELETE FROM custom_lists;
            DELETE FROM credits;
            DELETE FROM people;
            DELETE FROM want_to_download;
            DELETE FROM ignored_paths;
            UPDATE torrent_matches SET media_item_id = NULL WHERE media_item_id IS NOT NULL;
            DELETE FROM media_files;
            DELETE FROM media_items;
            ",
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        drop(conn);

        if let Ok(mut undo) = self.manual_undo.lock() {
            undo.clear();
        }
        if let Ok(mut undo) = self.playback_undo.lock() {
            undo.clear();
        }
        Ok(())
    }

    pub fn is_path_ignored(&self, file_path: &str) -> bool {
        let Ok(conn) = self.conn.lock() else {
            return false;
        };
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM ignored_paths WHERE file_path = ?1)",
            params![file_path],
            |r| r.get::<_, bool>(0),
        )
        .unwrap_or(false)
    }

    pub fn list_ignored_paths(&self) -> Result<Vec<IgnoredPathItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT file_path, title, created_at
                 FROM ignored_paths
                 ORDER BY created_at DESC, file_path ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut items = Vec::new();
        for row in rows {
            let (file_path, title, created_at) = row.map_err(|e| e.to_string())?;
            let file_name = std::path::Path::new(&file_path)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| file_path.clone());
            items.push(IgnoredPathItem {
                file_path,
                file_name,
                title,
                created_at,
            });
        }
        Ok(items)
    }

    pub fn unignore_path(&self, file_path: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM ignored_paths WHERE file_path = ?1",
            params![file_path],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn unignore_all_paths(&self) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM ignored_paths", [])
            .map_err(|e| e.to_string())
    }

    pub fn list_media_file_paths(&self, media_ids: &[i64]) -> Result<Vec<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT file_path FROM media_files WHERE media_item_id = ?1")
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for &id in media_ids {
            let rows = stmt
                .query_map(params![id], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
        }
        Ok(out)
    }

    pub fn unignore_path_prefix(&self, path: &str) -> Result<(), String> {
        let norm = path.trim().trim_end_matches(['\\', '/']);
        if norm.is_empty() {
            return Ok(());
        }
        let prefix_win = format!("{}\\%", norm);
        let prefix_unix = format!("{}/%", norm);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM ignored_paths
             WHERE LOWER(file_path) = LOWER(?1)
                OR LOWER(file_path) LIKE LOWER(?2)
                OR LOWER(file_path) LIKE LOWER(?3)",
            params![norm, prefix_win, prefix_unix],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Removes titles from the library. Files on disk are kept; when
    /// `ignore_files` is true their paths are remembered so a later scan does
    /// not re-add them. By default diary entries survive as detached
    /// snapshots; `delete_entries` makes the removal also delete every entry
    /// that belongs to these titles.
    pub fn remove_media_items(
        &self,
        media_ids: &[i64],
        ignore_files: bool,
        delete_entries: bool,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();

        for &id in media_ids {
            if delete_entries {
                conn.execute(
                    "DELETE FROM entries WHERE media_item_id = ?1",
                    params![id],
                )
                .map_err(|e| e.to_string())?;
            }
            if ignore_files {
                let mut stmt = conn
                    .prepare(
                        "SELECT mf.file_path, mi.title
                         FROM media_files mf
                         LEFT JOIN media_items mi ON mi.id = mf.media_item_id
                         WHERE mf.media_item_id = ?1",
                    )
                    .map_err(|e| e.to_string())?;
                let paths = stmt
                    .query_map(params![id], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
                    })
                    .map_err(|e| e.to_string())?;
                let mut to_ignore = Vec::new();
                for p in paths {
                    to_ignore.push(p.map_err(|e| e.to_string())?);
                }
                drop(stmt);
                for (p, title) in to_ignore {
                    conn.execute(
                        "INSERT OR IGNORE INTO ignored_paths (file_path, created_at, title)
                         VALUES (?1, ?2, ?3)",
                        params![p, now, title],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
            conn.execute(
                "UPDATE torrent_matches SET media_item_id = NULL WHERE media_item_id = ?1",
                params![id],
            )
            .map_err(|e| e.to_string())?;
            super::people::delete_media_credits_conn(&conn, id)?;
            conn.execute(
                "DELETE FROM want_to_download WHERE external_key = 'media:' || ?1",
                params![id],
            )
            .map_err(|e| e.to_string())?;
            conn.execute("DELETE FROM media_items WHERE id = ?1", params![id])
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}
