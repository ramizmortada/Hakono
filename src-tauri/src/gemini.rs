use crate::db::Database;
use crate::models::{AiChatMessage, AiChatResponse, AiMoodSuggestion};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::Emitter;

fn build_models_to_try(configured: &str) -> Vec<String> {
    let model = if configured.trim().is_empty() {
        "gemini-3.5-flash-lite".to_string()
    } else {
        configured.trim().to_string()
    };
    let mut models_to_try = vec![model];
    for fallback in ["gemini-3.5-flash-lite", "gemini-3.5-flash"] {
        if !models_to_try.iter().any(|m| m == fallback) {
            models_to_try.push(fallback.to_string());
        }
    }
    models_to_try
}

async fn call_gemini_json_with_model(
    app: Option<&tauri::AppHandle>,
    client: &reqwest::Client,
    api_key: &str,
    models_to_try: &[String],
    body: &Value,
    progress_base: Option<(usize, usize)>,
) -> Result<(String, String), String> {
    let url_for_model = |m: &str| {
        format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
            m
        )
    };

    let mut last_err = String::new();
    let mut raw_json_opt: Option<Value> = None;
    let mut matched_model: Option<String> = None;

    'outer: for m in models_to_try {
        for attempt in 0..2 {
            if let (Some(app), Some((current, total))) = (app, progress_base) {
                let msg = if attempt == 0 {
                    "Reviewing your titles...".to_string()
                } else {
                    "Taking a second look...".to_string()
                };
                let _ = app.emit(
                    "ai-mood-progress",
                    json!({
                        "current": current,
                        "total": total,
                        "message": msg
                    }),
                );
            }

            let resp = client
                .post(url_for_model(m))
                .query(&[("key", api_key)])
                .json(body)
                .send()
                .await;

            match resp {
                Ok(r) if r.status().is_success() => {
                    if let (Some(app), Some((current, total))) = (app, progress_base) {
                        let _ = app.emit(
                            "ai-mood-progress",
                            json!({
                                "current": current,
                                "total": total,
                                "message": "Wrapping up the suggestions..."
                            }),
                        );
                    }
                    let parsed: Value = r
                        .json()
                        .await
                        .map_err(|e| format!("Failed to parse Gemini response: {}", e))?;
                    raw_json_opt = Some(parsed);
                    matched_model = Some(m.clone());
                    break 'outer;
                }
                Ok(r) => {
                    let status = r.status();
                    let err_text = r.text().await.unwrap_or_default();
                    last_err = format!("Gemini API error ({} on {}): {}", status, m, err_text);
                    if status.as_u16() == 503 || status.as_u16() == 429 {
                        if attempt == 0 {
                            tokio::time::sleep(std::time::Duration::from_millis(800)).await;
                            continue;
                        }
                        break;
                    } else if status.as_u16() == 404 {
                        break;
                    } else {
                        return Err(last_err);
                    }
                }
                Err(e) => {
                    let clean_err = e.without_url().to_string();
                    last_err = format!("Gemini request failed ({}): {}", m, clean_err);
                    if attempt == 0 {
                        tokio::time::sleep(std::time::Duration::from_millis(800)).await;
                        continue;
                    }
                    break;
                }
            }
        }
    }

    let raw_json = raw_json_opt.ok_or(last_err)?;
    let text = raw_json
        .get("candidates")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("content"))
        .and_then(|c| c.get("parts"))
        .and_then(|p| p.get(0))
        .and_then(|p| p.get("text"))
        .and_then(|t| t.as_str())
        .ok_or_else(|| "Gemini returned an empty response.".to_string())?;
    let model = matched_model.ok_or_else(|| "Gemini returned no model.".to_string())?;

    Ok((text.to_string(), model))
}

async fn call_gemini_json(
    app: Option<&tauri::AppHandle>,
    client: &reqwest::Client,
    api_key: &str,
    models_to_try: &[String],
    body: &Value,
    progress_base: Option<(usize, usize)>,
) -> Result<String, String> {
    call_gemini_json_with_model(app, client, api_key, models_to_try, body, progress_base)
        .await
        .map(|(text, _model)| text)
}

pub struct CleanedOcrPage {
    pub text: String,
    pub model: String,
}

/// Strip a surrounding markdown code fence if the model wrapped its answer.
fn strip_code_fence(raw: &str) -> String {
    let trimmed = raw.trim();
    if !trimmed.starts_with("```") {
        return trimmed.to_string();
    }
    let without_open = match trimmed.find('\n') {
        Some(idx) => &trimmed[idx + 1..],
        None => return trimmed.to_string(),
    };
    let body = without_open.trim_end();
    let body = body.strip_suffix("```").unwrap_or(body);
    body.trim().to_string()
}

/// ASCII alphabetic words of at least 6 letters, lowercased. Used to check that
/// a cleanup did not drop or replace names, titles, or citations.
fn ascii_words(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_ascii_alphabetic())
        .filter(|w| w.len() >= 6)
        .map(|w| w.to_ascii_lowercase())
        .collect()
}

/// Standalone ASCII numbers (at least 2 digits) not glued to letters. Numbers
/// inside mixed OCR tokens like "wittgenste1n" are ignored so a fixed
/// letter/digit confusion does not trip the check.
fn standalone_ascii_numbers(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let is_standalone_start =
            chars[i].is_ascii_digit() && (i == 0 || !chars[i - 1].is_ascii_alphanumeric());
        if is_standalone_start {
            let start = i;
            while i < chars.len() && chars[i].is_ascii_digit() {
                i += 1;
            }
            let standalone_end = i == chars.len() || !chars[i].is_ascii_alphabetic();
            if standalone_end && i - start >= 2 {
                out.push(chars[start..i].iter().collect());
            }
        } else {
            i += 1;
        }
    }
    out
}

fn edit_distance(a: &str, b: &str) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    let mut cur = vec![0usize; b.len() + 1];
    for (i, ca) in a.iter().enumerate() {
        cur[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let cost = usize::from(ca != cb);
            cur[j + 1] = (prev[j + 1] + 1)
                .min(cur[j] + 1)
                .min(prev[j] + cost);
        }
        std::mem::swap(&mut prev, &mut cur);
    }
    prev[b.len()]
}

fn word_covered(source_word: &str, output_words: &[String]) -> bool {
    let len = source_word.chars().count();
    // Tolerate corrected OCR letters in a word, scaled by word length.
    let allowed = (len / 4).max(1);
    output_words.iter().any(|candidate| {
        if candidate == source_word {
            return true;
        }
        let clen = candidate.chars().count();
        if clen.abs_diff(len) > allowed {
            return false;
        }
        edit_distance(source_word, candidate) <= allowed
    })
}

/// Guardrail for AI cleanup output: reject responses that drop or replace
/// long Latin words (names, titles, citations) or standalone numbers that
/// were present in the source OCR text. Prevents the model from "correcting"
/// references from memory or silently losing page content.
pub fn validate_cleanup_output(source: &str, cleaned: &str) -> Result<(), String> {
    let output_words = ascii_words(cleaned);
    for word in ascii_words(source) {
        if !word_covered(&word, &output_words) {
            return Err(format!(
                "AI cleanup changed or dropped original text (e.g. \"{}\"). The original OCR text was kept.",
                word
            ));
        }
    }
    // Protect numbers on lines that contain Latin letters (citations,
    // references, dates in Latin-script footnotes). Numbers inside other
    // scripts are left to the model, since OCR often misreads them (e.g. a
    // spurious "1176" in Arabic body text).
    let output_numbers = standalone_ascii_numbers(cleaned);
    for line in source.lines() {
        if !line.chars().any(|c| c.is_ascii_alphabetic()) {
            continue;
        }
        for num in standalone_ascii_numbers(line) {
            if !output_numbers.iter().any(|n| n == &num) {
                return Err(format!(
                    "AI cleanup changed or dropped original text (e.g. \"{}\"). The original OCR text was kept.",
                    num
                ));
            }
        }
    }
    let source_len = source.chars().filter(|c| !c.is_whitespace()).count();
    let cleaned_len = cleaned.chars().filter(|c| !c.is_whitespace()).count();
    if source_len >= 80 && cleaned_len * 2 < source_len {
        return Err(
            "AI cleanup returned far less text than the page. The original OCR text was kept."
                .to_string(),
        );
    }
    Ok(())
}

pub const MAX_PAGE_IMAGE_BASE64_BYTES: usize = 12 * 1024 * 1024;

/// Transcribe one scanned page with Gemini from a rendered page image, using
/// the cached OCR text only as a hint. The original OCR text in the cache is
/// never modified; callers store the result separately so it can be restored.
pub async fn cleanup_ocr_text(
    db: &Database,
    text: &str,
    image_base64: Option<&str>,
) -> Result<CleanedOcrPage, String> {
    let settings = db.get_settings()?;
    let api_key = settings.gemini_api_key.trim().to_string();
    if api_key.is_empty() {
        return Err("Gemini API key is not configured. Add it in Settings first.".to_string());
    }
    let source = text.trim();
    if source.is_empty() {
        return Err("There is no OCR text on this page to clean.".to_string());
    }
    let image = image_base64.map(str::trim).filter(|i| !i.is_empty());
    if let Some(img) = image {
        if img.len() > MAX_PAGE_IMAGE_BASE64_BYTES {
            return Err("The page image is too large for AI cleanup.".to_string());
        }
    }
    let models_to_try = build_models_to_try(&settings.gemini_model);
    let system_prompt = "You transcribe one scanned book page from the attached page image. \
The image is the only source of truth. Transcribe every visible element exactly as printed: \
body paragraphs, short centered lines and headings, quotations, and footnotes. Preserve the \
page's original language(s) and script, paragraph breaks, the separation between headings, \
quotations and footnotes, and reading order. Never translate, summarize, explain, or add \
content that is not visible on the page. Do not complete, expand, or 'correct' names, titles, \
citations, numbers, dates, or footnote references: copy them exactly as printed, even if they \
look wrong. Keep punctuation and quotation marks as printed; do not normalize them. \
A raw OCR transcription is included only as a hint for spelling hard words; trust the image \
over the OCR hint, and include text the OCR missed. Return only the transcribed page text, \
with no commentary or code fences.";
    let user_parts = match image {
        Some(img) => json!([
            { "inlineData": { "mimeType": "image/jpeg", "data": img } },
            { "text": format!("OCR HINT (may contain errors and omissions):\n{}", source) }
        ]),
        None => json!([
            { "text": format!("OCR TEXT (no image was provided):\n{}", source) }
        ]),
    };
    let body = json!({
        "systemInstruction": { "parts": [{ "text": system_prompt }] },
        "contents": [{ "role": "user", "parts": user_parts }],
        "generationConfig": { "temperature": 0.1, "responseMimeType": "text/plain" }
    });
    let client = crate::shared_http_client();
    let (raw, model) = call_gemini_json_with_model(
        None,
        &client,
        &api_key,
        &models_to_try,
        &body,
        None,
    )
    .await?;
    let cleaned = strip_code_fence(&raw);
    if cleaned.trim().is_empty() {
        return Err("Gemini returned an empty cleanup.".to_string());
    }
    validate_cleanup_output(source, &cleaned)?;
    Ok(CleanedOcrPage {
        text: cleaned,
        model,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleanup_guardrail_allows_typo_fixes_and_arabic() {
        let source = "حياة له، ويكافح لحماية ذلك البعد العميق. Footnote: (1) Wittgensteln, Philosophical Investigations. p.123.";
        let cleaned = "حياة له؛ ويكافح لحماية ذلك البعد العميق. Footnote: (1) Wittgenstein, Philosophical Investigations. p.123.";
        assert!(validate_cleanup_output(source, cleaned).is_ok());
    }

    #[test]
    fn cleanup_guardrail_rejects_replaced_citation() {
        let source = "قالها لزوجة طبيبه. Footnote (1) Wittgenstein, Philosophical Investigations. p.123.";
        let cleaned = "قالها لزوجة طبيبه. (1) G. H. von Wright, \"Ludwig Wittgenstein, a biographical sketch,\" The Philosophical Review 64, no. 4 (1955): 527.";
        let err = validate_cleanup_output(source, cleaned).unwrap_err();
        assert!(err.contains("original OCR text was kept"), "unexpected: {err}");
    }

    #[test]
    fn cleanup_guardrail_allows_fixing_numbers_outside_latin_lines() {
        let source = "حياة له، ويكافح لحماية ذلك البعد العميق في عام 1176. ومن المهم أن ننظر إلى هذا الجانب المهمل من الفيلسوف.";
        let cleaned = "حياة له؛ ويكافح لحماية ذلك البعد العميق في عام ١٩٧٦. ومن المهم أن ننظر إلى هذا الجانب المهمل من الفيلسوف.";
        assert!(validate_cleanup_output(source, cleaned).is_ok());
    }

    #[test]
    fn cleanup_guardrail_rejects_missing_number() {
        let source = "Some page body text that is long enough to matter here. (1) Wittgenstein 1955 p.123.";
        let cleaned = "Some page body text that is long enough to matter here. (1) Wittgenstein 1955 p.12.";
        assert!(validate_cleanup_output(source, cleaned).is_err());
    }

    #[test]
    fn cleanup_guardrail_rejects_massively_truncated_output() {
        let source = "هذا نص عربي طويل نسبيًا لاختبار عدم ضياع محتوى الصفحة عند التنظيف بالذكاء الاصطناعي. وهذا الجزء الثاني من النص لضمان الطول الكافي.";
        assert!(validate_cleanup_output(source, "نص قصير").is_err());
    }

    #[test]
    fn strip_code_fence_removes_wrapper() {
        assert_eq!(strip_code_fence("```
hello
```"), "hello");
        assert_eq!(strip_code_fence("plain text"), "plain text");
    }
}

pub async fn chat_with_library(
    db: &Database,
    messages: Vec<AiChatMessage>,
    statuses: &[String],
    allow_outside: bool,
    media_filter: &str, // "all" | "movie" | "tv"
) -> Result<AiChatResponse, String> {
    let settings = db.get_settings()?;
    let api_key = settings.gemini_api_key.trim().to_string();
    if api_key.is_empty() {
        return Err("Gemini API key is not configured. Add it in Settings first.".to_string());
    }
    let models_to_try = build_models_to_try(&settings.gemini_model);

    let catalog = build_compact_catalog(db, statuses, media_filter)?;

    let scope_instruction = if allow_outside {
        "Prioritize titles from the user's library list below, and mention their [id] when recommending owned titles. If nothing in the library fits their mood well, you may also suggest outside titles (clearly noting they are not in the local library)."
    } else {
        "Only recommend titles from the user's library list below (which is already filtered to the user's selected statuses). Never invent titles not in the list."
    };

    let system_prompt = format!(
        "You are Musubi Vault's AI Watch Advisor—a concise, knowledgeable film & TV curator helping the user pick what to watch based on their mood.\n\
         {scope_instruction}\n\
         When recommending titles from the library, include their exact numeric IDs in `recommended_ids` (up to 6 picks) so the app can display clickable cards for them.\n\
         Keep your `reply` warm, insightful, and concise (2–4 short paragraphs or bullet points).\n\n\
         USER LIBRARY:\n{catalog}"
    );

    let contents: Vec<Value> = messages
        .into_iter()
        .map(|m| {
            let role = if m.role == "model" { "model" } else { "user" };
            json!({
                "role": role,
                "parts": [{ "text": m.text }]
            })
        })
        .collect();

    let body = json!({
        "systemInstruction": {
            "parts": [{ "text": system_prompt }]
        },
        "contents": contents,
        "generationConfig": {
            "temperature": 0.7,
            "responseMimeType": "application/json",
            "responseSchema": {
                "type": "OBJECT",
                "properties": {
                    "reply": { "type": "STRING" },
                    "recommended_ids": {
                        "type": "ARRAY",
                        "items": { "type": "INTEGER" }
                    }
                },
                "required": ["reply", "recommended_ids"]
            }
        }
    });

    let client = crate::shared_http_client();

    let text = call_gemini_json(None, &client, &api_key, &models_to_try, &body, None).await?;

    if let Ok(parsed) = serde_json::from_str::<AiChatResponse>(&text) {
        return Ok(parsed);
    }

    Ok(AiChatResponse {
        reply: text,
        recommended_ids: Vec::new(),
    })
}

#[derive(Deserialize)]
struct MoodBatchResponse {
    items: Vec<MoodBatchItem>,
}

#[derive(Deserialize)]
struct MoodBatchItem {
    id: i64,
    suggested_mood: String,
    reason: String,
    source: String,
}

struct MoodCandidateRow {
    id: i64,
    media_type: String,
    title: String,
    year: Option<i32>,
    director: Option<String>,
    genres: Vec<String>,
    keywords: Vec<String>,
    overview: Option<String>,
    poster_local_path: Option<String>,
    current_mood: String,
}

pub async fn suggest_moods_with_ai(
    app: &tauri::AppHandle,
    db: &Database,
    scope: &str, // "uncategorized" | "all_unlocked" | "selected"
    media_ids: Option<Vec<i64>>,
) -> Result<Vec<AiMoodSuggestion>, String> {
    let settings = db.get_settings()?;
    let api_key = settings.gemini_api_key.trim().to_string();
    if api_key.is_empty() {
        return Err("Gemini API key is not configured. Add it in Settings first.".to_string());
    }
    let models_to_try = build_models_to_try(&settings.gemini_model);

    let candidates: Vec<MoodCandidateRow> = {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        let selected_set: Option<std::collections::HashSet<i64>> = media_ids
            .filter(|ids| !ids.is_empty())
            .map(|ids| ids.into_iter().collect());

        let sql = if selected_set.is_some() {
            "SELECT id, media_type, title, year, director, genres_json, keywords_json, overview, poster_local_path, mood
             FROM media_items
             ORDER BY title ASC"
        } else if scope == "uncategorized" {
            "SELECT id, media_type, title, year, director, genres_json, keywords_json, overview, poster_local_path, mood
             FROM media_items
             WHERE mood = 'uncategorized' AND mood_locked = 0
             ORDER BY title ASC"
        } else {
            "SELECT id, media_type, title, year, director, genres_json, keywords_json, overview, poster_local_path, mood
             FROM media_items
             WHERE mood_locked = 0
             ORDER BY title ASC"
        };
        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let g_str: String = r.get(5)?;
                let k_str: String = r.get(6)?;
                Ok(MoodCandidateRow {
                    id: r.get(0)?,
                    media_type: r.get(1)?,
                    title: r.get(2)?,
                    year: r.get(3)?,
                    director: r.get(4)?,
                    genres: serde_json::from_str(&g_str).unwrap_or_default(),
                    keywords: serde_json::from_str(&k_str).unwrap_or_default(),
                    overview: r.get(7)?,
                    poster_local_path: r.get(8)?,
                    current_mood: r.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .filter(|row| match &selected_set {
                Some(set) => set.contains(&row.id),
                None => true,
            })
            .collect();
        rows
    };

    if candidates.is_empty() {
        return Ok(Vec::new());
    }

    let system_prompt = "You are a film & TV mood curator reviewing existing mood assignments across four moods:\n\
        - light: Effortless / Playful (comedies, slapstick, action-comedies, cozy animation, fun/playful adventures, feel-good romances, sitcoms, stand-up)\n\
        - heavy: Emotional / Reflective (arthouse dramas, tragedies, slow cinema, poignant biographies, war dramas, melancholic/philosophical films)\n\
        - intense: Visceral / Adrenaline (horror, survival, tense thrillers, visceral/gritty action, disaster)\n\
        - curious: Mental / Investigative (mysteries, neo-noir, mind-bending sci-fi, investigative crime, documentaries)\n\n\
        CRITICAL RULES:\n\
        1. Each title includes its `current_mood`. PRESERVE `current_mood` by default whenever it is already reasonable or a valid fit.\n\
           - Do NOT move comedies, action-comedies (e.g. Police Story), slapstick/silent comedies (e.g. Safety Last!), playful/romantic comedies (e.g. Love Exposure), or fun animated/comic-book adventures (e.g. Spider-Man) out of `light` just because they contain action, stunts, or drama.\n\
        2. ONLY include a title in `items` if you are highly confident `current_mood` is clearly wrong (or `uncategorized`) and needs to change.\n\
           - If no titles in the batch need changes, return `{\"items\": []}`.\n\
        3. First rely on your own knowledge of the title's tone and pacing (source=\"knowledge\"). If unfamiliar, use synopsis, genres, keywords, and director (source=\"metadata\").\n\
        4. Keep `reason` to 1 concise sentence explaining why the new mood fits better.";

    let client = crate::shared_http_client();

    let mut suggestions = Vec::new();
    let total_titles = candidates.len();
    let batch_size = 10usize;
    let mut processed = 0usize;

    let _ = app.emit(
        "ai-mood-progress",
        json!({
            "current": 0,
            "total": total_titles,
            "message": format!("Getting {} title{} ready...", total_titles, if total_titles == 1 { "" } else { "s" })
        }),
    );

    for chunk in candidates.chunks(batch_size) {
        let mut lines = Vec::with_capacity(chunk.len());
        for c in chunk {
            let yr = c.year.map(|y| y.to_string()).unwrap_or_else(|| "?".to_string());
            let dir = c.director.as_deref().unwrap_or("Unknown");
            let genres_str = if c.genres.is_empty() {
                "None".to_string()
            } else {
                c.genres.join(", ")
            };
            let kw = if c.keywords.is_empty() {
                "None".to_string()
            } else {
                c.keywords.iter().take(6).cloned().collect::<Vec<_>>().join(", ")
            };
            let ov = c
                .overview
                .as_deref()
                .unwrap_or("")
                .chars()
                .take(120)
                .collect::<String>();
            lines.push(format!(
                "id={} | current_mood={} | {} | {} ({}) | dir: {} | genres: {} | keywords: {} | synopsis: {}",
                c.id, c.current_mood, c.media_type, c.title, yr, dir, genres_str, kw, ov
            ));
        }

        let body = json!({
            "systemInstruction": {
                "parts": [{ "text": system_prompt }]
            },
            "contents": [{
                "role": "user",
                "parts": [{ "text": format!("Categorize these titles:\n{}", lines.join("\n")) }]
            }],
            "generationConfig": {
                "temperature": 0.1,
                "responseMimeType": "application/json",
                "responseSchema": {
                    "type": "OBJECT",
                    "properties": {
                        "items": {
                            "type": "ARRAY",
                            "items": {
                                "type": "OBJECT",
                                "properties": {
                                    "id": { "type": "INTEGER" },
                                    "suggested_mood": {
                                        "type": "STRING",
                                        "enum": ["light", "heavy", "intense", "curious"]
                                    },
                                    "reason": { "type": "STRING" },
                                    "source": {
                                        "type": "STRING",
                                        "enum": ["knowledge", "metadata"]
                                    }
                                },
                                "required": ["id", "suggested_mood", "reason", "source"]
                            }
                        }
                    },
                    "required": ["items"]
                }
            }
        });

        let text = call_gemini_json(
            Some(app),
            &client,
            &api_key,
            &models_to_try,
            &body,
            Some((processed, total_titles)),
        )
        .await?;
        let parsed: MoodBatchResponse = serde_json::from_str(&text)
            .map_err(|e| format!("Failed to parse AI mood suggestions: {}", e))?;

        for item in parsed.items {
            if let Some(cand) = chunk.iter().find(|c| c.id == item.id) {
                let mood_norm = item.suggested_mood.trim().to_lowercase();
                if matches!(mood_norm.as_str(), "light" | "heavy" | "intense" | "curious")
                    && mood_norm != cand.current_mood
                {
                    suggestions.push(AiMoodSuggestion {
                        id: cand.id,
                        title: cand.title.clone(),
                        year: cand.year,
                        poster_local_path: cand.poster_local_path.clone(),
                        current_mood: cand.current_mood.clone(),
                        suggested_mood: mood_norm,
                        reason: item.reason.trim().to_string(),
                        source: if item.source == "metadata" {
                            "metadata".to_string()
                        } else {
                            "knowledge".to_string()
                        },
                    });
                }
            }
        }

        processed += chunk.len();
        let _ = app.emit(
            "ai-mood-progress",
            json!({
                "current": processed,
                "total": total_titles,
                "message": format!("Reviewed {} of {} titles...", processed, total_titles)
            }),
        );
    }

    Ok(suggestions)
}

fn build_compact_catalog(
    db: &Database,
    statuses: &[String],
    media_filter: &str,
) -> Result<String, String> {
    let conn = db.conn.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT id, media_type, title, year, director, genres_json, runtime, rating, want_to_watch, planned_priority
             FROM media_items
             ORDER BY added_at DESC
             LIMIT 1200",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<i32>>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, Option<i32>>(6)?,
                row.get::<_, Option<f64>>(7)?,
                row.get::<_, i64>(8)?,
                row.get::<_, Option<String>>(9)?,
            ))
        })
        .map_err(|e| e.to_string())?;

    let mut lines = Vec::new();
    for r in rows {
        let (id, media_type, title, year, director, genres_json, runtime, rating, want_to_watch, planned_priority) =
            r.map_err(|e| e.to_string())?;

        if (media_filter == "movie" || media_filter == "tv") && media_type != media_filter {
            continue;
        }
        if want_to_watch == 0 || statuses.is_empty() {
            continue;
        }
        let prio = planned_priority.as_deref().unwrap_or("normal");
        if !statuses.iter().any(|s| s == prio) {
            continue;
        }

        let genres: Vec<String> = serde_json::from_str(&genres_json).unwrap_or_default();
        let yr_str = year.map(|y| format!(" ({})", y)).unwrap_or_default();
        let dir_str = director
            .filter(|d| !d.is_empty())
            .map(|d| format!(" | Dir: {}", d))
            .unwrap_or_default();
        let gen_str = if genres.is_empty() {
            String::new()
        } else {
            format!(" | {}", genres.join(", "))
        };
        let rt_str = runtime.map(|m| format!(" | {}m", m)).unwrap_or_default();
        let rat_str = rating
            .map(|r| format!(" | ★{:.1}", r))
            .unwrap_or_default();

        lines.push(format!(
            "[id:{}] {}{} | {}{}{}{}{} | planned:{}",
            id, title, yr_str, media_type, dir_str, gen_str, rt_str, rat_str, prio
        ));
    }

    if lines.is_empty() {
        return Ok("(Library is currently empty)".to_string());
    }
    Ok(lines.join("\n"))
}
