use crate::models::*;
use crate::AppState;
use crate::gemini;
use tauri::State;

#[tauri::command]
pub(crate) async fn chat_with_ai(
    state: State<'_, AppState>,
    messages: Vec<AiChatMessage>,
    statuses: Vec<String>,
    allow_outside: bool,
    media_filter: String,
) -> Result<AiChatResponse, String> {
    tokio::select! {
        _ = state.ai_cancel.notified() => Err("Cancelled".to_string()),
        res = gemini::chat_with_library(&state.db, messages, &statuses, allow_outside, &media_filter) => res,
    }
}

#[tauri::command]
pub(crate) fn cancel_ai_chat(state: State<AppState>) -> Result<(), String> {
    state.ai_cancel.notify_waiters();
    Ok(())
}

#[tauri::command]
pub(crate) async fn cleanup_ocr_page(
    state: State<'_, AppState>,
    file_path: String,
    page_number: i32,
    lang: String,
    image_base64: String,
) -> Result<OcrPageRecord, String> {
    let record = state
        .db
        .get_ocr_page(&file_path, page_number, &lang)?
        .ok_or_else(|| "No cached OCR text for this page. Run OCR first.".to_string())?;
    let source = record
        .cleaned_text
        .as_deref()
        .filter(|t| !t.trim().is_empty())
        .unwrap_or(&record.raw_text)
        .trim()
        .to_string();
    if source.is_empty() {
        return Err("There is no OCR text on this page to clean.".to_string());
    }
    // The page image is rendered locally by the reader; accept it with or
    // without an inline data-URL prefix, and require it for OCR cleanup.
    let image = image_base64.trim();
    let image = image
        .rsplit_once("base64,")
        .map(|(_, b64)| b64)
        .unwrap_or(image)
        .trim()
        .to_string();
    if image.is_empty() {
        return Err("AI cleanup needs the rendered page image.".to_string());
    }
    let cleaned = tokio::select! {
        _ = state.ai_cleanup_cancel.notified() => Err("Cancelled".to_string()),
        res = gemini::cleanup_ocr_text(&state.db, &source, Some(&image)) => res,
    }?;
    state.db.save_ocr_ai_cleanup(
        &file_path,
        page_number,
        &lang,
        &cleaned.text,
        &cleaned.model,
    )
}

#[tauri::command]
pub(crate) fn cancel_ai_cleanup(state: State<AppState>) -> Result<(), String> {
    state.ai_cleanup_cancel.notify_waiters();
    Ok(())
}

#[tauri::command]
pub(crate) fn clear_ocr_ai_cleanup(
    state: State<'_, AppState>,
    file_path: String,
    page_number: i32,
) -> Result<(), String> {
    state.db.clear_ocr_ai_cleanup(&file_path, page_number)
}
