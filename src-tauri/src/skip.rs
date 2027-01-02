use crate::models::SkipSegment;
use crate::AppState;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::State;

const HTTP_TIMEOUT: Duration = Duration::from_secs(8);
/// A segment longer than this fraction of the file is treated as a cut mismatch.
const MAX_SEGMENT_FRACTION: f64 = 0.35;
/// AniSkip results whose reported episode length differs from the file by more
/// than this are rejected (wrong anime / different cut).
const ANISKIP_LENGTH_TOLERANCE_MS: i64 = 120_000;

static SKIP_CACHE: OnceLock<Mutex<HashMap<String, Vec<SkipSegment>>>> = OnceLock::new();

fn skip_cache() -> &'static Mutex<HashMap<String, Vec<SkipSegment>>> {
    SKIP_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Validates candidate segments against the real file duration:
/// drops negative/reversed ranges, ranges that end well past EOF, and ranges
/// too long to be a segment (cut mismatch). Ends are clamped to the duration.
pub(crate) fn validate_segments(segments: Vec<SkipSegment>, duration_ms: i64) -> Vec<SkipSegment> {
    if duration_ms <= 0 {
        return Vec::new();
    }
    let mut out: Vec<SkipSegment> = Vec::new();
    for mut s in segments {
        if s.start_ms < 0 || s.end_ms <= s.start_ms {
            continue;
        }
        // A "credits" segment near the start of the file is opening credits.
        if s.kind == "credits" && s.start_ms < duration_ms / 4 {
            s.kind = "intro".to_string();
        }
        if s.end_ms > duration_ms + 2000 {
            // Movie outro timings are submitted against a different cut and
            // often end past EOF. That is fine as long as the segment starts
            // before the end: the end is clamped below (and Skip Credits only
            // needs the start to jump near EOF). Intro/recap still reject
            // large overshoots as stale timing.
            if s.kind == "credits" {
                if s.start_ms >= duration_ms {
                    continue;
                }
            } else {
                continue;
            }
        }
        let clamped_end = s.end_ms.min(duration_ms);
        if clamped_end <= s.start_ms {
            continue;
        }
        let len = (clamped_end - s.start_ms) as f64;
        if len > MAX_SEGMENT_FRACTION * duration_ms as f64 {
            continue;
        }
        s.end_ms = clamped_end;
        out.push(s);
    }
    out
}

/// Keeps the first segment of each kind (source priority is the input order).
pub(crate) fn dedupe_by_kind(segments: Vec<SkipSegment>) -> Vec<SkipSegment> {
    let mut seen = std::collections::HashSet::new();
    segments
        .into_iter()
        .filter(|s| seen.insert(s.kind.clone()))
        .collect()
}

fn valid_imdb_id(imdb: &str) -> bool {
    let trimmed = imdb.trim();
    trimmed.len() >= 9
        && trimmed.starts_with("tt")
        && trimmed[2..].chars().all(|c| c.is_ascii_digit())
}

fn cached(key: &str) -> Option<Vec<SkipSegment>> {
    skip_cache().lock().ok()?.get(key).cloned()
}

fn store(key: &str, segments: &[SkipSegment]) {
    if let Ok(mut guard) = skip_cache().lock() {
        guard.insert(key.to_string(), segments.to_vec());
    }
}

// ---------------------------------------------------------------------------
// IntroDB (https://api.introdb.app) — reads need no key/account.
// GET /segments?imdb_id=tt…&season=1&episode=2  (TV)
// GET /segments?imdb_id=tt…&is_movie=true       (movie)
// Response has intro / recap / outro ({ start_ms, end_ms } | null).
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct IntroDbResponse {
    #[serde(default)]
    intro: Option<IntroDbSegment>,
    #[serde(default)]
    recap: Option<IntroDbSegment>,
    #[serde(default)]
    outro: Option<IntroDbSegment>,
}

#[derive(Debug, Deserialize)]
struct IntroDbSegment {
    #[serde(default)]
    start_ms: Option<i64>,
    #[serde(default)]
    end_ms: Option<i64>,
}

fn segment_from_db(kind: &str, source: &str, seg: Option<IntroDbSegment>) -> Option<SkipSegment> {
    let seg = seg?;
    Some(SkipSegment {
        kind: kind.to_string(),
        start_ms: seg.start_ms?,
        end_ms: seg.end_ms?,
        source: source.to_string(),
    })
}

fn parse_introdb(body: &IntroDbResponse) -> Vec<SkipSegment> {
    [
        ("intro", "introdb", body.intro.as_ref()),
        ("recap", "introdb", body.recap.as_ref()),
        ("credits", "introdb", body.outro.as_ref()),
    ]
    .into_iter()
    .filter_map(|(kind, label, seg)| {
        let start = seg?.start_ms?;
        let end = seg?.end_ms?;
        Some(SkipSegment {
            kind: kind.to_string(),
            start_ms: start,
            end_ms: end,
            source: label.to_string(),
        })
    })
    .collect()
}

async fn fetch_introdb(
    imdb_id: &str,
    is_movie: bool,
    season: Option<i32>,
    episode: Option<i32>,
) -> Vec<SkipSegment> {
    let imdb_id = imdb_id.trim();
    if !valid_imdb_id(imdb_id) {
        return Vec::new();
    }
    let cache_key = if is_movie {
        format!("introdb:movie:{}", imdb_id)
    } else {
        format!(
            "introdb:tv:{}:{}:{}",
            imdb_id,
            season.unwrap_or(0),
            episode.unwrap_or(0)
        )
    };
    if let Some(hit) = cached(&cache_key) {
        return hit;
    }
    let mut query: Vec<(&str, String)> = vec![("imdb_id", imdb_id.to_string())];
    if is_movie {
        query.push(("is_movie", "true".to_string()));
    } else {
        query.push(("season", season.unwrap_or(0).to_string()));
        query.push(("episode", episode.unwrap_or(0).to_string()));
    }
    let result: Vec<SkipSegment> = async {
        let resp = crate::shared_http_client()
            .get("https://api.introdb.app/segments")
            .query(&query)
            .timeout(HTTP_TIMEOUT)
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return Some(Vec::new());
        }
        let body: IntroDbResponse = resp.json().await.ok()?;
        Some(parse_introdb(&body))
    }
    .await
    .unwrap_or_default();
    store(&cache_key, &result);
    result
}

// ---------------------------------------------------------------------------
// AniSkip (https://api.aniskip.com) — fallback for season-1 TV episodes.
// Needs a MAL id: resolved by title via Jikan (https://api.jikan.moe/v4).
// GET /v2/skip-times/{malId}/{episode}?types[]=op&types[]=ed&types[]=recap&episodeLength=secs
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct JikanSearchResponse {
    #[serde(default)]
    data: Vec<JikanAnime>,
}

#[derive(Debug, Deserialize)]
struct JikanAnime {
    #[serde(default)]
    mal_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct AniSkipResponse {
    #[serde(default)]
    found: bool,
    #[serde(default)]
    results: Vec<AniSkipResult>,
}

#[derive(Debug, Deserialize)]
struct AniSkipResult {
    interval: AniSkipInterval,
    #[serde(default, rename = "skipType")]
    skip_type: String,
    #[serde(default, rename = "episodeLength")]
    episode_length: Option<f64>,
}

#[derive(Debug, Deserialize)]
struct AniSkipInterval {
    #[serde(default, rename = "startTime")]
    start_time: f64,
    #[serde(default, rename = "endTime")]
    end_time: f64,
}

fn aniskip_kind(skip_type: &str) -> Option<&'static str> {
    match skip_type {
        "op" | "mixed-op" => Some("intro"),
        "ed" | "mixed-ed" => Some("credits"),
        "recap" => Some("recap"),
        _ => None,
    }
}

fn parse_aniskip(body: &AniSkipResponse, duration_ms: i64) -> Vec<SkipSegment> {
    if !body.found || body.results.is_empty() {
        return Vec::new();
    }
    // Reject wrong-anime / different-cut matches by episode length.
    let reported_ms = body
        .results
        .iter()
        .filter_map(|r| r.episode_length)
        .find(|len| *len > 0.0)
        .map(|secs| (secs * 1000.0).round() as i64);
    if let Some(reported) = reported_ms {
        if (reported - duration_ms).abs() > ANISKIP_LENGTH_TOLERANCE_MS {
            return Vec::new();
        }
    }
    body.results
        .iter()
        .filter_map(|r| {
            let kind = aniskip_kind(&r.skip_type)?;
            Some(SkipSegment {
                kind: kind.to_string(),
                start_ms: (r.interval.start_time * 1000.0).round() as i64,
                end_ms: (r.interval.end_time * 1000.0).round() as i64,
                source: "aniskip".to_string(),
            })
        })
        .collect()
}

async fn resolve_mal_id(title: &str) -> Option<i64> {
    let title = title.trim();
    if title.is_empty() {
        return None;
    }
    let cache_key = format!("jikan:{}", title.to_lowercase());
    if let Some(hit) = cached(&cache_key) {
        return hit.first().map(|s| s.start_ms);
    }
    let mal_id = async {
        let resp = crate::shared_http_client()
            .get("https://api.jikan.moe/v4/anime")
            .query(&[("q", title), ("limit", "1")])
            .timeout(HTTP_TIMEOUT)
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let body: JikanSearchResponse = resp.json().await.ok()?;
        body.data.first().and_then(|a| a.mal_id)
    }
    .await;
    // Cache the id in the same map (encoded as a one-off segment) so repeated
    // episode lookups skip the rate-limited Jikan request.
    if let Some(id) = mal_id {
        store(
            &cache_key,
            &[SkipSegment {
                kind: "mal-id".to_string(),
                start_ms: id,
                end_ms: id,
                source: "jikan".to_string(),
            }],
        );
    }
    mal_id
}

async fn fetch_aniskip(title: &str, episode: i32, duration_ms: i64) -> Vec<SkipSegment> {
    let Some(mal_id) = resolve_mal_id(title).await else {
        return Vec::new();
    };
    let episode_secs = format!("{:.3}", duration_ms as f64 / 1000.0);
    let cache_key = format!("aniskip:{}:{}:{}", mal_id, episode, duration_ms / 1000);
    if let Some(hit) = cached(&cache_key) {
        return hit;
    }
    let result: Vec<SkipSegment> = async {
        let url = format!("https://api.aniskip.com/v2/skip-times/{}/{}", mal_id, episode);
        let resp = crate::shared_http_client()
            .get(url)
            .query(&[
                ("types[]", "op"),
                ("types[]", "ed"),
                ("types[]", "recap"),
                ("episodeLength", episode_secs.as_str()),
            ])
            .timeout(HTTP_TIMEOUT)
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return Some(Vec::new());
        }
        let body: AniSkipResponse = resp.json().await.ok()?;
        Some(parse_aniskip(&body, duration_ms))
    }
    .await
    .unwrap_or_default();
    store(&cache_key, &result);
    result
}

/// Media type used when resolving a missing IMDb id through TMDB: the
/// library row / playback hint wins, else the movie/tv shape of the segments.
fn skip_lookup_media_type(
    db_media_type: Option<&str>,
    passed_media_type: Option<&str>,
    is_movie: bool,
) -> &'static str {
    if db_media_type == Some("movie") || passed_media_type == Some("movie") {
        "movie"
    } else if db_media_type == Some("tv") || passed_media_type == Some("tv") {
        "tv"
    } else if is_movie {
        "movie"
    } else {
        "tv"
    }
}

/// Fetches skip segments for the currently playing playable.
///
/// Identity comes from the library row when present, otherwise (streams) from
/// the playback TMDB context. A missing IMDb id is resolved through TMDB's
/// external ids; MKV chapters are merged on the frontend. Network/API failures
/// are swallowed so playback is never affected.
#[tauri::command]
pub(crate) async fn get_skip_segments(
    state: State<'_, AppState>,
    media_item_id: Option<i64>,
    media_type: Option<String>,
    tmdb_id: Option<i64>,
    title: Option<String>,
    season: Option<i32>,
    episode: Option<i32>,
    duration_ms: i64,
) -> Result<Vec<SkipSegment>, String> {
    if duration_ms <= 0 {
        return Ok(Vec::new());
    }
    let identity = match media_item_id {
        Some(item_id) => state.db.get_skip_identity(item_id).ok().flatten(),
        None => None,
    };
    let (db_imdb, db_title, db_tmdb_id, db_media_type) = match identity {
        Some((imdb, title, tmdb, media_type)) => (imdb, Some(title), tmdb, Some(media_type)),
        None => (None, None, None, None),
    };
    let db_media_type = db_media_type.as_deref();
    let title = db_title.or(title).unwrap_or_default();

    let is_movie = media_type.as_deref() == Some("movie")
        || db_media_type == Some("movie")
        || (season.unwrap_or(0) <= 0 && episode.unwrap_or(0) <= 0);

    let mut imdb_id = db_imdb.filter(|s| valid_imdb_id(s));
    if imdb_id.is_none() {
        if let Some(tid) = db_tmdb_id.or(tmdb_id).filter(|id| *id > 0) {
            let lookup_type =
                skip_lookup_media_type(db_media_type, media_type.as_deref(), is_movie);
            let api_key = state
                .db
                .get_settings()
                .map(|s| s.effective_tmdb_api_key().to_string())
                .unwrap_or_default();
            imdb_id = crate::tmdb::get_imdb_id(&api_key, tid, lookup_type)
                .await
                .filter(|s| valid_imdb_id(s));
        }
    }

    let mut segments: Vec<SkipSegment> = Vec::new();
    if let Some(imdb) = imdb_id.as_deref() {
        if is_movie {
            segments.extend(fetch_introdb(imdb, true, None, None).await);
        } else if let (Some(s), Some(e)) = (season, episode) {
            if s >= 1 && e >= 1 {
                segments.extend(fetch_introdb(imdb, false, Some(s), Some(e)).await);
            }
        }
    }

    // AniSkip covers anime that IntroDB has no intro timings for. Only season 1
    // maps cleanly to AniSkip's absolute episode numbering.
    if !is_movie
        && season == Some(1)
        && !segments.iter().any(|s| s.kind == "intro")
    {
        if let Some(e) = episode.filter(|e| *e >= 1) {
            segments.extend(fetch_aniskip(&title, e, duration_ms).await);
        }
    }

    Ok(dedupe_by_kind(validate_segments(segments, duration_ms)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seg(kind: &str, start: i64, end: i64) -> SkipSegment {
        SkipSegment {
            kind: kind.to_string(),
            start_ms: start,
            end_ms: end,
            source: "test".to_string(),
        }
    }

    #[test]
    fn lookup_media_type_prefers_hints_and_falls_back_to_shape() {
        assert_eq!(skip_lookup_media_type(Some("tv"), None, false), "tv");
        assert_eq!(skip_lookup_media_type(None, Some("movie"), true), "movie");
        assert_eq!(skip_lookup_media_type(Some("tv"), Some("movie"), false), "movie");
        assert_eq!(skip_lookup_media_type(None, None, false), "tv");
        assert_eq!(skip_lookup_media_type(None, None, true), "movie");
        assert_eq!(skip_lookup_media_type(Some("book"), None, false), "tv");
    }

    #[test]
    fn validate_drops_bad_ranges_and_clamps_end() {
        let out = validate_segments(
            vec![
                seg("intro", 10_000, 60_000),
                seg("recap", 60_000, 30_000),
                seg("credits", 1_000_000, 1_100_000),
                seg("intro", 1000, 250_000), // > 35% of 600s
                seg("credits", 590_000, 602_000), // clamped to 600_000
            ],
            600_000,
        );
        assert_eq!(out, vec![seg("intro", 10_000, 60_000), seg("credits", 590_000, 600_000)]);
    }

    #[test]
    fn validate_allows_movie_credits_overshoot_and_reclassifies_early_credits() {
        // Inception-style movie outro submitted against a longer cut: end is
        // past EOF but start is valid, so the end is clamped.
        let out = validate_segments(
            vec![
                seg("credits", 8_455_000, 8_888_000),
                seg("credits", 0, 26_000),
            ],
            8_800_000,
        );
        assert_eq!(
            out,
            vec![
                seg("credits", 8_455_000, 8_800_000),
                seg("intro", 0, 26_000),
            ]
        );
    }

    #[test]
    fn validate_drops_anything_for_zero_duration() {
        assert!(validate_segments(vec![seg("intro", 0, 1000)], 0).is_empty());
    }

    #[test]
    fn dedupe_keeps_first_of_each_kind() {
        let out = dedupe_by_kind(vec![
            seg("intro", 0, 1000),
            seg("credits", 0, 1000),
            seg("intro", 5000, 9000),
        ]);
        assert_eq!(out, vec![seg("intro", 0, 1000), seg("credits", 0, 1000)]);
    }

    #[test]
    fn introdb_parses_segments_and_skips_nulls() {
        let body: IntroDbResponse = serde_json::from_str(
            r#"{"intro":{"start_ms":2500,"end_ms":58000},"recap":null,"outro":{"start_ms":1300000,"end_ms":1400000}}"#,
        )
        .unwrap();
        let out = parse_introdb(&body);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].kind, "intro");
        assert_eq!(out[1].kind, "credits");
        assert_eq!(out[1].source, "introdb");
    }

    #[test]
    fn aniskip_maps_types_and_rejects_length_mismatch() {
        let body: AniSkipResponse = serde_json::from_str(
            r#"{"found":true,"results":[
                {"interval":{"startTime":57.397,"endTime":145.737},"skipType":"op","episodeLength":1491.506},
                {"interval":{"startTime":1357.923,"endTime":1480},"skipType":"ed","episodeLength":1480.155}
            ]}"#,
        )
        .unwrap();
        let ok = parse_aniskip(&body, 1_450_000);
        assert_eq!(ok.len(), 2);
        assert_eq!(ok[0].kind, "intro");
        assert_eq!(ok[0].start_ms, 57_397);
        assert_eq!(ok[1].kind, "credits");
        // 24-minute file vs 24-minute episode, but reported length far off.
        assert!(parse_aniskip(&body, 600_000).is_empty());
    }

    #[test]
    fn imdb_ids_are_validated() {
        assert!(valid_imdb_id("tt0903747"));
        assert!(valid_imdb_id("tt12345678"));
        assert!(!valid_imdb_id("nm0903747"));
        assert!(!valid_imdb_id("ttabc"));
        assert!(!valid_imdb_id(""));
    }
}
