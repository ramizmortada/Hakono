use super::helpers::{query_i64, query_string, remove_db_files, temp_db_path};
use super::*;

#[test]
fn clear_all_data_wipes_library_and_tracking_but_keeps_configuration() {
    let path = temp_db_path("clear-all-data");
    let db = Database::init(path.clone()).unwrap();
    {
        let conn = db.conn.lock().unwrap();
        conn.execute_batch(
            "
            INSERT INTO settings (key, value) VALUES ('theme', 'dark');
            INSERT INTO watched_folders (id, path, media_hint, created_at)
                VALUES (1, 'C:/media', 'auto', '2026-01-01T00:00:00Z');
            INSERT INTO media_items (id, media_type, title, added_at)
                VALUES (1, 'movie', 'Tracked Movie', '2026-01-01T00:00:00Z');
            INSERT INTO media_files (media_item_id, folder_id, file_path, file_name, added_at)
                VALUES (1, 1, 'C:/media/movie.mkv', 'movie.mkv', '2026-01-01T00:00:00Z');
            INSERT INTO entries (media_item_id, created_at, updated_at)
                VALUES (1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
            INSERT INTO watched_episodes (media_item_id, season_number, episode_number, watched_at)
                VALUES (1, 1, 1, '2026-01-01T00:00:00Z');
            INSERT INTO playback_progress (media_item_id, updated_at)
                VALUES (1, '2026-01-01T00:00:00Z');
            INSERT INTO reading_progress (media_item_id, updated_at)
                VALUES (1, '2026-01-01T00:00:00Z');
            INSERT INTO screenshots (media_item_id, file_path, created_at)
                VALUES (1, 'C:/shots/shot.jpg', '2026-01-01T00:00:00Z');
            INSERT INTO custom_lists (id, name, slug, created_at, updated_at)
                VALUES (1, 'Favorites', 'favorites', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
            INSERT INTO custom_list_items (list_id, media_item_id, added_at)
                VALUES (1, 1, '2026-01-01T00:00:00Z');
            INSERT INTO custom_list_people (list_id, name, added_at)
                VALUES (1, 'Director', '2026-01-01T00:00:00Z');
            INSERT INTO people (id, name, created_at, updated_at)
                VALUES (1, 'Director', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
            INSERT INTO credits (media_id, person_id, credit_type)
                VALUES (1, 1, 'crew');
            INSERT INTO want_to_download (tmdb_id, external_key, media_type, title, added_at)
                VALUES (99, 'tmdb:99', 'movie', 'Wanted Movie', '2026-01-01T00:00:00Z');
            INSERT INTO ignored_paths (file_path, created_at)
                VALUES ('C:/media/hidden.mkv', '2026-01-01T00:00:00Z');
            INSERT INTO torrent_matches (hash, media_type, title, media_item_id, updated_at)
                VALUES ('abc', 'movie', 'Tracked Movie', 1, '2026-01-01T00:00:00Z');
            INSERT INTO response_cache (cache_key, payload, expires_at)
                VALUES ('cache-key', '{}', 9999999999);
            INSERT INTO subtitle_prefs (file_key) VALUES ('c:/media/movie.mkv');
            ",
        )
        .unwrap();
    }

    db.clear_all_data().unwrap();

    for table in [
        "media_items",
        "media_files",
        "entries",
        "watched_episodes",
        "playback_progress",
        "reading_progress",
        "screenshots",
        "custom_lists",
        "custom_list_items",
        "custom_list_people",
        "people",
        "credits",
        "want_to_download",
        "ignored_paths",
    ] {
        assert_eq!(
            query_i64(&db, &format!("SELECT COUNT(*) FROM {table}")),
            0,
            "{table} should be empty"
        );
    }

    // Profile configuration, settings, caches, and download match records stay.
    assert_eq!(query_string(&db, "SELECT value FROM settings WHERE key = 'theme'"), "dark");
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM watched_folders"), 1);
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM torrent_matches"), 1);
    assert_eq!(
        query_i64(
            &db,
            "SELECT COUNT(*) FROM torrent_matches WHERE hash = 'abc' AND media_item_id IS NULL"
        ),
        1
    );
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM response_cache"), 1);
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM subtitle_prefs"), 1);

    drop(db);
    remove_db_files(&path);
}
