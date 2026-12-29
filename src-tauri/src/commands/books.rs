use crate::metadata::provider::download_and_cache_image;
use crate::models::{
    MediaItem, SwitchBookEditionInput, TrackBookInput, UpdateBookProgressInput,
};
use crate::AppState;
use tauri::State;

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
