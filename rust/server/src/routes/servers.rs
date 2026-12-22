//! The user's own music servers: playing, covers and lyrics.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use axum::Json;
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use md5::{Digest, Md5};
use serde_json::json;

use aurora_core::db::servers;
use aurora_core::scrobble::secrets;
use aurora_core::subsonic::{Client, Credential, Error};

use super::envelope;
use crate::AppState;

pub fn router() -> axum::Router<Arc<AppState>> {
    axum::Router::new().route("/api/servers/{id}/cover/{cover_id}", axum::routing::get(cover))
}

/// A failed server call. Never 401: the window reads that as its own token.
fn failed(e: Error) -> Response {
    let status = match e {
        Error::BadAddress(_) => StatusCode::BAD_REQUEST,
        Error::NotFound => StatusCode::NOT_FOUND,
        _ => StatusCode::BAD_GATEWAY,
    };
    (status, Json(json!({"detail": e.to_string(), "code": e.kind()}))).into_response()
}

fn problem(status: StatusCode, detail: &str) -> Response {
    (status, Json(json!({"detail": detail}))).into_response()
}

fn broken() -> Response {
    problem(StatusCode::INTERNAL_SERVER_ERROR, "The library could not be read")
}

/// The database file, next to which sign-ins and covers are kept.
#[allow(clippy::result_large_err)]
fn db_path(state: &AppState) -> Result<PathBuf, Response> {
    state
        .db_path
        .clone()
        .ok_or_else(|| problem(StatusCode::INTERNAL_SERVER_ERROR, "There is no data folder"))
}

/// A client for a registered server, with the sign-in entered for its address.
pub(super) async fn client_for(state: &AppState, id: i64) -> Result<Client, Response> {
    let server = servers::get(&*state.conn.lock().await, id)
        .map_err(|_| broken())?
        .ok_or_else(|| envelope::not_found("Server not found").into_response())?;
    let store = secrets::load(&secrets::path_for(&db_path(state)?));
    let secret = store
        .servers
        .get(&id.to_string())
        .filter(|s| s.base_url == server.base_url)
        .ok_or_else(|| problem(StatusCode::CONFLICT, "Sign in to this server again"))?;
    let cred = if secret.api_key {
        Credential::ApiKey(secret.secret.clone())
    } else {
        Credential::Password { username: server.username, password: secret.secret.clone() }
    };
    Client::new(&server.base_url, cred).map_err(failed)
}

// ── Audio ────────────────────────────────────────────────────────────

/// The song's original file, passed through with its range.
pub(super) async fn stream(state: &AppState, server_id: i64, song_id: &str, range: Option<&str>) -> Response {
    let client = match client_for(state, server_id).await {
        Ok(c) => c,
        Err(resp) => return resp,
    };
    let mut upstream = match client.stream(song_id, range).await {
        Ok(r) => r,
        Err(e) => return failed(e),
    };
    let status = upstream.status();
    let mut builder = Response::builder()
        .status(status)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    let mut pass = vec![header::CONTENT_RANGE, header::ACCEPT_RANGES];
    if status != StatusCode::RANGE_NOT_SATISFIABLE {
        pass.extend([header::CONTENT_TYPE, header::CONTENT_LENGTH, header::ETAG, header::LAST_MODIFIED]);
    }
    for name in pass {
        if let Some(v) = upstream.headers().get(&name) {
            builder = builder.header(name, v.clone());
        }
    }
    let mut left = client.limits().stream_bytes;
    let body = if status == StatusCode::RANGE_NOT_SATISFIABLE {
        Body::empty()
    } else {
        // The error text is fixed: reqwest's own carries the request address.
        Body::from_stream(async_stream::stream! {
            loop {
                match upstream.chunk().await {
                    Ok(Some(chunk)) if chunk.len() as u64 <= left => {
                        left -= chunk.len() as u64;
                        yield Ok(chunk);
                    }
                    Ok(None) => break,
                    _ => {
                        yield Err(std::io::Error::other("the audio stream broke off"));
                        break;
                    }
                }
            }
        })
    };
    builder.body(body).unwrap_or_else(|_| broken())
}

// ── Covers ───────────────────────────────────────────────────────────

/// Raster formats only, told by their first bytes.
fn picture_type(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [0xFF, 0xD8, 0xFF, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

fn picture(content_type: &'static str, bytes: Vec<u8>) -> Response {
    let mut out = Response::new(Body::from(bytes));
    let h = out.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=86400"));
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    out
}

pub(super) fn cover_dir(db_path: &std::path::Path, server_id: i64) -> PathBuf {
    let data = db_path.parent().unwrap_or_else(|| std::path::Path::new("."));
    data.join("cache").join("server-covers").join(server_id.to_string())
}

/// GET /api/servers/{id}/cover/{cover_id}?size=160|480
async fn cover(
    State(state): State<Arc<AppState>>,
    Path((id, cover_id)): Path<(i64, String)>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let size = match params.get("size").map(String::as_str) {
        None => None,
        Some("160") => Some(160),
        Some("480") => Some(480),
        Some(_) => return envelope::bad_request("size must be 160 or 480").into_response(),
    };
    // Looked up first, so a removed server's cache is not served.
    let client = match client_for(&state, id).await {
        Ok(c) => c,
        Err(resp) => return resp,
    };
    let dir = match db_path(&state) {
        Ok(p) => cover_dir(&p, id),
        Err(resp) => return resp,
    };
    // The name is a hash, so the server's id never becomes part of a path.
    let file = dir.join(format!(
        "{:x}.{}",
        Md5::digest(cover_id.as_bytes()),
        size.map_or("full".to_string(), |s| s.to_string())
    ));
    if let Ok(bytes) = tokio::fs::read(&file).await
        && let Some(ct) = picture_type(&bytes)
    {
        return picture(ct, bytes);
    }
    let bytes = match client.cover_art(&cover_id, size).await {
        Ok((_, bytes)) => bytes,
        Err(e) => return failed(e),
    };
    let Some(ct) = picture_type(&bytes) else {
        return failed(Error::NotSubsonic("the answer is not a picture"));
    };
    store_cover(&dir, &file, &bytes).await;
    picture(ct, bytes)
}

/// Written whole or not at all; a failure only means fetching again.
async fn store_cover(dir: &std::path::Path, file: &std::path::Path, bytes: &[u8]) {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = file.with_extension(format!("{}-{n}.tmp", std::process::id()));
    if tokio::fs::create_dir_all(dir).await.is_err() {
        return;
    }
    if tokio::fs::write(&tmp, bytes).await.is_err() || tokio::fs::rename(&tmp, file).await.is_err() {
        let _ = tokio::fs::remove_file(&tmp).await;
    }
}
