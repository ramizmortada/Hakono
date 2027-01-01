//! Tauri command wrappers, split by feature (see `docs/lib-split-plan.md`).

pub(crate) mod ai;
pub(crate) mod availability;
pub(crate) mod book_audio;
pub(crate) mod books;
pub(crate) mod discover;
pub(crate) mod entries;
pub(crate) mod files;
pub(crate) mod folders;
pub(crate) mod import;
pub(crate) mod library;
pub(crate) mod lists;
pub(crate) mod metadata;
pub(crate) mod people;
pub(crate) mod playback;
pub(crate) mod player;
pub(crate) mod player_window;
pub(crate) mod profiles;
pub(crate) mod screenshots;
pub(crate) mod settings;
pub(crate) mod startup;
pub(crate) mod streams;
pub(crate) mod subtitles;
pub(crate) mod system;
pub(crate) mod tags;
pub(crate) mod tmdb;
pub(crate) mod torrents;
pub(crate) mod tts;
pub(crate) mod wishlist;

/// Decodes embedded PNG bytes into a Tauri window icon.
pub(crate) fn png_to_window_icon(bytes: &[u8]) -> Option<tauri::image::Image<'static>> {
    let img = image::load_from_memory(bytes).ok()?.into_rgba8();
    let (width, height) = img.dimensions();
    Some(tauri::image::Image::new_owned(img.into_raw(), width, height))
}
