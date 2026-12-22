//! The user's own music servers: `/api/servers`, and playing and covers for
//! their songs. No answer here carries a sign-in or a request address.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use axum::Json;
use axum::body::Body;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use md5::{Digest, Md5};
use serde::Deserialize;
use serde_json::{Value, json};

use aurora_core::db::servers;
use aurora_core::scrobble::secrets::{self, ServerSecret};
use aurora_core::subsonic::{Address, Client, Credential, Error, ServerInfo};

use super::envelope;
use crate::AppState;
use crate::server_sync::{self, Claim};

pub fn router() -> axum::Router<Arc<AppState>> {
    axum::Router::new()
        .route("/api/servers", get(list).post(add))
        .route("/api/servers/test", post(test))
        .route("/api/servers/{id}", delete(remove))
        .route("/api/servers/{id}/sync", post(sync))
        .route("/api/servers/{id}/cover/{cover_id}", get(cover))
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
        .ok_or_else(|| problem(StatusCode::CONFLICT, "Its sign-in is gone: remove this server and add it again"))?;
    let cred = if secret.api_key {
        Credential::ApiKey(secret.secret.clone())
    } else {
        Credential::Password { username: server.username, password: secret.secret.clone() }
    };
    Client::new(&server.base_url, cred).map_err(failed)
}

// ── Adding, listing, removing ────────────────────────────────────────

/// What the add form sends. No `Debug`: it holds the password or key.
#[derive(Deserialize)]
struct SignIn {
    url: String,
    name: Option<String>,
    username: Option<String>,
    password: Option<String>,
    api_key: Option<String>,
}

/// The body, or a fixed text: serde's own message repeats what it could not
/// read, a password included.
type Form = Result<Json<SignIn>, JsonRejection>;

fn filled(v: Option<String>) -> Option<String> {
    v.filter(|s| !s.is_empty())
}

/// Check the form and sign in. Returns the client, the sign-in and what the
/// server says it is.
async fn sign_in(body: Form) -> Result<(Client, Credential, ServerInfo, Option<String>), Response> {
    let Ok(Json(form)) = body else {
        return Err(envelope::bad_request("The request body is not what this expects").into_response());
    };
    let cred = match (filled(form.username), filled(form.password), filled(form.api_key)) {
        (Some(username), Some(password), None) => Credential::Password { username, password },
        (None, None, Some(key)) => Credential::ApiKey(key),
        _ => {
            let detail = "Give a user name and password, or an API key";
            return Err(envelope::bad_request(detail).into_response());
        }
    };
    let refused = |e: Error| {
        let status = match e {
            Error::Auth(_) | Error::BadAddress(_) => StatusCode::BAD_REQUEST,
            _ => StatusCode::BAD_GATEWAY,
        };
        (status, Json(json!({"detail": e.to_string(), "code": e.kind()}))).into_response()
    };
    let client = Client::new(&form.url, cred.clone()).map_err(refused)?;
    let info = client.connect().await.map_err(refused)?;
    Ok((client, cred, info, form.name))
}

/// POST /api/servers/test — sign in without keeping anything.
async fn test(body: Form) -> Response {
    match sign_in(body).await {
        Ok((client, _, info, _)) => envelope::ok(
            json!({
                "url": client.base_url(),
                "kind": info.kind,
                "server_version": info.server_version,
                "open_subsonic": info.open_subsonic,
            }),
            "ok",
        )
        .into_response(),
        Err(resp) => resp,
    }
}

fn shown(server: &servers::Server, db_path: Option<&std::path::Path>) -> Value {
    let mut v = json!(server);
    v["syncing"] = db_path.is_some_and(|p| Claim::held(p, server.id)).into();
    v
}

/// GET /api/servers
async fn list(State(state): State<Arc<AppState>>) -> Response {
    let Ok(all) = servers::list(&*state.conn.lock().await) else { return broken() };
    let all: Vec<Value> = all.iter().map(|s| shown(s, state.db_path.as_deref())).collect();
    envelope::ok(all.into(), "ok").into_response()
}

/// The name shown when none was given.
fn name_for(given: Option<String>, base_url: &str) -> String {
    let given: String = given.unwrap_or_default().trim().chars().take(100).collect();
    if !given.is_empty() {
        return given;
    }
    Address::parse(base_url).ok().and_then(|a| a.host()).unwrap_or_else(|| "Server".into())
}

/// POST /api/servers — sign in, then keep the server and its sign-in.
async fn add(State(state): State<Arc<AppState>>, body: Form) -> Response {
    let (client, cred, info, name) = match sign_in(body).await {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let db_path = match db_path(&state) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    let url = client.base_url().to_string();
    let secret = match &cred {
        Credential::Password { password, .. } => (false, password.clone()),
        Credential::ApiKey(key) => (true, key.clone()),
    };
    // Held over both writes, so nothing sees a server without its sign-in.
    let conn = state.conn.lock().await;
    match servers::exists(&conn, &url, cred.username()) {
        Ok(false) => {}
        Ok(true) => return envelope::conflict("This server is already added").into_response(),
        Err(_) => return broken(),
    }
    let Ok(id) = servers::insert(&conn, &info.kind, &name_for(name, &url), &url, cred.username()) else {
        return broken();
    };
    let saved = secrets::update(&secrets::path_for(&db_path), |s| {
        let secret = ServerSecret { base_url: url.clone(), api_key: secret.0, secret: secret.1 };
        s.servers.insert(id.to_string(), secret);
    });
    if saved.is_err() {
        let _ = servers::delete(&conn, id);
        return problem(StatusCode::INTERNAL_SERVER_ERROR, "The sign-in could not be saved");
    }
    match servers::get(&conn, id) {
        Ok(Some(server)) => envelope::ok(shown(&server, Some(&db_path)), "ok").into_response(),
        _ => broken(),
    }
}

/// DELETE /api/servers/{id}?confirm=true — without `confirm`, only say what
/// would go.
async fn remove(
    State(state): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let db_path = match db_path(&state) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    // Also keeps a sync from starting while the songs are being removed.
    let Some(_claim) = Claim::take(&db_path, id) else {
        return envelope::conflict("This server is syncing").into_response();
    };
    let footprint = {
        let conn = state.conn.lock().await;
        match servers::get(&conn, id) {
            Ok(Some(_)) => {}
            Ok(None) => return envelope::not_found("Server not found").into_response(),
            Err(_) => return broken(),
        }
        let Ok(footprint) = servers::footprint(&conn, id) else { return broken() };
        if params.get("confirm").map(String::as_str) != Some("true") {
            let body = json!({"detail": "Removing this server needs confirm=true", "data": footprint});
            return (StatusCode::CONFLICT, Json(body)).into_response();
        }
        if servers::delete(&conn, id).is_err() {
            return broken();
        }
        footprint
    };
    let _ = tokio::fs::remove_dir_all(cover_dir(&db_path, id)).await;
    let erased = secrets::update(&secrets::path_for(&db_path), |s| {
        s.servers.remove(&id.to_string());
    });
    if erased.is_err() {
        let detail = "The server was removed, but its sign-in could not be erased from secrets.json";
        return problem(StatusCode::INTERNAL_SERVER_ERROR, detail);
    }
    envelope::ok(json!(footprint), "ok").into_response()
}

// ── Sync ─────────────────────────────────────────────────────────────

fn event(v: Value) -> String {
    format!("data: {v}\n\n")
}

/// POST /api/servers/{id}/sync — the pass's progress as events, like a scan's.
/// Closing the connection cancels it.
async fn sync(State(state): State<Arc<AppState>>, Path(id): Path<i64>) -> Response {
    let db_path = match db_path(&state) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    let Some(claim) = Claim::take(&db_path, id) else {
        return envelope::conflict("A sync of this server is already running").into_response();
    };
    let client = match client_for(&state, id).await {
        Ok(c) => c,
        Err(resp) => return resp,
    };
    let (tx, mut rx) = tokio::sync::mpsc::channel::<String>(64);
    tokio::spawn(async move {
        let progress = tx.clone();
        // A slow reader misses counts, never the end.
        let report = move |done: usize| {
            let _ = progress.try_send(event(json!({"type": "progress", "done": done})));
        };
        let result = server_sync::run(&state.conn, &client, id, report, tx.closed()).await;
        // Released before the end is told, so another may start at once.
        drop(claim);
        let last = match result {
            Ok(outcome) => {
                let mut v = json!(outcome);
                v["type"] = "done".into();
                v
            }
            Err(e) => json!({"type": "error", "message": e.to_string(), "code": e.kind()}),
        };
        let _ = tx.send(event(last)).await;
    });
    let stream = async_stream::stream! {
        loop {
            match tokio::time::timeout(std::time::Duration::from_secs(30), rx.recv()).await {
                Ok(Some(e)) => yield Ok::<_, std::convert::Infallible>(e),
                Ok(None) => break,
                Err(_) => yield Ok(": keepalive\n\n".to_string()),
            }
        }
    };
    Response::builder()
        .header(header::CONTENT_TYPE, "text/event-stream")
        .header(header::CACHE_CONTROL, "no-cache")
        .header("x-accel-buffering", "no")
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| broken())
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
