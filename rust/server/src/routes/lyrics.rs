//! Lyrics routes: local sources first, then the song's own server, then LRCLIB
//! only when the request opts in.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::extract::{Path as AxPath, Query, State};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use aurora_core::db::lyrics::{
    self as store, CachedLyrics, SongLookup, NEGATIVE_TTL_SECS, SOURCE_NONE,
};
use aurora_core::lyrics::local::resolve_local;
use aurora_core::lyrics::lrc::{parse_lrc, SyncedLine};

use super::envelope;
use crate::AppState;

const DEFAULT_LRCLIB_URL: &str = "https://lrclib.net";

/// Routes owned by this module, merged into the API router.
pub fn router() -> axum::Router<Arc<AppState>> {
    axum::Router::new().route(
        "/api/songs/{song_id}/lyrics",
        axum::routing::get(get_lyrics),
    )
}

/// One lyrics result before it is stored or serialised.
struct Found {
    source: String,
    synced: Option<Vec<SyncedLine>>,
    plain: Option<String>,
}

fn now_secs() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn mtime_secs(p: &Path) -> i64 {
    std::fs::metadata(p)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// True when the audio file or a `.lrc` beside it changed after `fetched_at`.
fn local_files_newer(audio: &Path, fetched_at: i64) -> bool {
    mtime_secs(audio) > fetched_at
        || aurora_core::lyrics::local::find_lrc(audio)
            .is_some_and(|p| mtime_secs(&p) > fetched_at)
}

fn to_json(f: &Found) -> Value {
    json!({ "source": f.source, "synced": f.synced, "plain": f.plain })
}

fn empty_json() -> Value {
    json!({ "source": null, "synced": null, "plain": null })
}

fn from_cache(c: &CachedLyrics) -> Option<Found> {
    if c.source == SOURCE_NONE {
        return None;
    }
    let synced = c
        .synced
        .as_deref()
        .and_then(|s| serde_json::from_str::<Vec<SyncedLine>>(s).ok());
    Some(Found { source: c.source.clone(), synced, plain: c.plain.clone() })
}

fn to_cache(f: Option<&Found>) -> CachedLyrics {
    match f {
        Some(f) => CachedLyrics {
            source: f.source.clone(),
            synced: f.synced.as_ref().and_then(|s| serde_json::to_string(s).ok()),
            plain: f.plain.clone(),
            fetched_at: now_secs(),
        },
        None => CachedLyrics {
            source: SOURCE_NONE.into(),
            synced: None,
            plain: None,
            fetched_at: now_secs(),
        },
    }
}

enum Online {
    Found(Found),
    NotFound,
    /// Network error or 5xx: do not cache.
    Failed,
}

/// The lyrics of a song of the user's server: `Ok(None)` for other songs and
/// songs without any, `Err` when the server could not say.
async fn server_lookup(state: &AppState, song: &SongLookup) -> Result<Option<Found>, ()> {
    let server = song.source.as_deref().and_then(aurora_core::db::servers::id_of);
    let (Some(server), Some(external_id)) = (server, song.external_id.as_deref()) else {
        return Ok(None);
    };
    let client = super::servers::client_for(state, server).await.map_err(|_| ())?;
    let parsed = client.lyrics(external_id).await.map_err(|_| ())?;
    Ok(parsed.map(|p| Found {
        source: "server".into(),
        synced: (!p.synced.is_empty()).then_some(p.synced),
        plain: p.plain,
    }))
}

async fn lrclib_lookup(song: &SongLookup) -> Online {
    let base = std::env::var("AURORA_LRCLIB_URL").unwrap_or_else(|_| DEFAULT_LRCLIB_URL.into());
    let url = format!("{}/api/get", base.trim_end_matches('/'));
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .user_agent(concat!(
            "Aurora/",
            env!("CARGO_PKG_VERSION"),
            " (+https://github.com/prajithmalepati/Aurora)"
        ))
        .build()
    {
        Ok(c) => c,
        Err(_) => return Online::Failed,
    };
    let mut query: Vec<(&str, String)> = vec![
        ("artist_name", song.artist.clone()),
        ("track_name", song.title.clone()),
    ];
    if let Some(a) = song.album.as_ref().filter(|a| !a.is_empty()) {
        query.push(("album_name", a.clone()));
    }
    if let Some(d) = song.duration.filter(|d| *d >= 1.0) {
        query.push(("duration", format!("{}", d.round() as i64)));
    }
    let resp = match client.get(&url).query(&query).send().await {
        Ok(r) => r,
        Err(_) => return Online::Failed,
    };
    let status = resp.status();
    if status == reqwest::StatusCode::NOT_FOUND {
        return Online::NotFound;
    }
    if !status.is_success() {
        return Online::Failed;
    }
    let body: Value = match resp.json().await {
        Ok(b) => b,
        Err(_) => return Online::Failed,
    };
    let text = |k: &str| {
        body.get(k)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    let synced = text("syncedLyrics")
        .map(|s| parse_lrc(&s).synced)
        .filter(|s| !s.is_empty());
    let plain = text("plainLyrics");
    if synced.is_none() && plain.is_none() {
        return Online::NotFound;
    }
    Online::Found(Found { source: "lrclib".into(), synced, plain })
}

fn internal(e: impl ToString) -> Response {
    (
        axum::http::StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({"detail": e.to_string()})),
    )
        .into_response()
}

async fn get_lyrics(
    State(state): State<Arc<AppState>>,
    AxPath(song_id): AxPath<i64>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let online = params.get("online").is_some_and(|v| v == "1");

    let (song, cached) = {
        let conn = state.conn.lock().await;
        let song = match store::song_lookup(&conn, song_id) {
            Ok(Some(s)) => s,
            Ok(None) => return envelope::not_found("Song not found").into_response(),
            Err(e) => return internal(e),
        };
        match store::get_cached(&conn, song_id) {
            Ok(c) => (song, c),
            Err(e) => return internal(e),
        }
    };
    let audio: Option<PathBuf> = song.file_path.as_deref().map(PathBuf::from);

    // A cache row is usable only if neither the audio file nor a .lrc beside
    // it changed since it was written.
    let cached = cached.filter(|c| match &audio {
        Some(a) => !local_files_newer(a, c.fetched_at),
        None => true,
    });
    if let Some(c) = &cached {
        match c.source.as_str() {
            "lrc_file" | "embedded" | "server" => {
                if let Some(f) = from_cache(c) {
                    return envelope::ok(to_json(&f), "ok").into_response();
                }
            }
            "lrclib" if online => {
                if let Some(f) = from_cache(c) {
                    return envelope::ok(to_json(&f), "ok").into_response();
                }
            }
            SOURCE_NONE if online && now_secs() - c.fetched_at < NEGATIVE_TTL_SECS => {
                return envelope::ok(empty_json(), "ok").into_response();
            }
            _ => {}
        }
    }

    let local = match audio.clone() {
        Some(audio) => tokio::task::spawn_blocking(move || resolve_local(&audio))
            .await
            .ok()
            .flatten(),
        None => None,
    };
    if let Some((src, parsed)) = local {
        let found = Found {
            source: src.as_str().into(),
            synced: if parsed.synced.is_empty() { None } else { Some(parsed.synced) },
            plain: parsed.plain,
        };
        let conn = state.conn.lock().await;
        let _ = store::put_cached(&conn, song_id, &to_cache(Some(&found)));
        return envelope::ok(to_json(&found), "ok").into_response();
    }

    let server = server_lookup(&state, &song).await;
    if let Ok(Some(found)) = &server {
        let conn = state.conn.lock().await;
        let _ = store::put_cached(&conn, song_id, &to_cache(Some(found)));
        return envelope::ok(to_json(found), "ok").into_response();
    }

    if !online {
        return envelope::ok(empty_json(), "ok").into_response();
    }

    match lrclib_lookup(&song).await {
        Online::Found(f) => {
            let conn = state.conn.lock().await;
            let _ = store::put_cached(&conn, song_id, &to_cache(Some(&f)));
            envelope::ok(to_json(&f), "ok").into_response()
        }
        Online::NotFound => {
            // Not remembered while the song's server is still unheard.
            if server.is_ok() {
                let conn = state.conn.lock().await;
                let _ = store::put_cached(&conn, song_id, &to_cache(None));
            }
            envelope::ok(empty_json(), "ok").into_response()
        }
        Online::Failed => envelope::ok(empty_json(), "ok").into_response(),
    }
}
