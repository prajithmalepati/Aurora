//! The user's own music servers: `/api/servers`, and playing and covers for
//! their songs. No answer here carries a sign-in or a request address.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, SystemTime};

use axum::Json;
use axum::body::Body;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use md5::{Digest, Md5};
use serde::Deserialize;
use serde_json::{Value, json};

use aurora_core::db::servers;
use aurora_core::scrobble::secrets::{self, ServerSecret};
use aurora_core::subsonic::{Address, Client, Credential, Error, ServerInfo};
use aurora_core::webdav;

use super::envelope;
use crate::AppState;
use crate::server_sync::{self, Claim};
use crate::webdav::{Loading, Step, Storage};

/// `servers.kind` of cloud storage.
const WEBDAV: &str = "webdav";

/// A registered server, ready to be asked.
pub(super) enum Remote {
    Music(Arc<Client>),
    Storage(Storage),
}

#[derive(Clone)]
enum Connected {
    Music(Arc<Client>),
    Storage(Arc<webdav::Client>),
}

/// The client made for a sign-in, so that its connections are used again. No
/// `Debug`: it holds the password or key.
struct Kept {
    place: servers::Place,
    secret: ServerSecret,
    used: SystemTime,
    client: Connected,
}

/// By the clock on the wall, which goes on while the computer sleeps: the
/// connections from before that are dead, and the first song would wait for one.
const KEPT_FOR: Duration = Duration::from_secs(60);

/// By database file and server id.
static KEPT: LazyLock<Mutex<HashMap<(PathBuf, i64), Kept>>> = LazyLock::new(Default::default);

fn kept() -> std::sync::MutexGuard<'static, HashMap<(PathBuf, i64), Kept>> {
    KEPT.lock().unwrap_or_else(|e| e.into_inner())
}

/// The kept client if it is for this very sign-in, else a new one.
fn connected(key: &(PathBuf, i64), place: servers::Place, secret: &ServerSecret) -> Result<Connected, Error> {
    let now = SystemTime::now();
    let mut all = kept();
    if let Some(k) = all.get_mut(key)
        && k.place == place
        && (k.secret.api_key, &k.secret.secret) == (secret.api_key, &secret.secret)
        && now.duration_since(k.used).is_ok_and(|quiet| quiet < KEPT_FOR)
    {
        k.used = now;
        return Ok(k.client.clone());
    }
    let client = if place.kind == WEBDAV {
        Connected::Storage(Arc::new(webdav::Client::new(&place.base_url, &place.username, &secret.secret)?))
    } else {
        let cred = if secret.api_key {
            Credential::ApiKey(secret.secret.clone())
        } else {
            Credential::Password { username: place.username.clone(), password: secret.secret.clone() }
        };
        Connected::Music(Arc::new(Client::new(&place.base_url, cred)?))
    };
    all.insert(key.clone(), Kept { place, secret: secret.clone(), used: now, client: client.clone() });
    Ok(client)
}

pub fn router() -> axum::Router<Arc<AppState>> {
    axum::Router::new()
        .route("/api/servers", get(list).post(add))
        .route("/api/servers/test", post(test))
        .route("/api/servers/{id}", put(change).delete(remove))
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
pub(super) async fn client_for(state: &AppState, id: i64) -> Result<Remote, Response> {
    let place = servers::place(&*state.conn.lock().await, id)
        .map_err(|_| broken())?
        .ok_or_else(|| envelope::not_found("Server not found").into_response())?;
    let key = (db_path(state)?, id);
    let store = secrets::load(&secrets::path_for(&key.0));
    let secret = store
        .servers
        .get(&id.to_string())
        .filter(|s| s.base_url == place.base_url)
        .ok_or_else(|| problem(StatusCode::CONFLICT, "Enter the sign-in for this server again"))?;
    Ok(match connected(&key, place, secret).map_err(failed)? {
        Connected::Music(client) => Remote::Music(client),
        Connected::Storage(client) => Remote::Storage(Storage { client, addons: state.addon_state.clone(), key }),
    })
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
    /// `webdav` for cloud storage.
    kind: Option<String>,
    /// For cloud storage: the folder to look in, as the test listed it.
    folder: Option<String>,
}

/// The body, or a fixed text: serde's own message repeats what it could not
/// read, a password included.
type Form = Result<Json<SignIn>, JsonRejection>;

fn filled(v: Option<String>) -> Option<String> {
    v.filter(|s| !s.is_empty())
}

#[allow(clippy::result_large_err)]
fn read_form(body: Form) -> Result<SignIn, Response> {
    body.map(|Json(form)| form)
        .map_err(|_| envelope::bad_request("The request body is not what this expects").into_response())
}

/// The form signed in with.
struct SignedIn {
    /// The address to keep.
    url: String,
    cred: Credential,
    kind: String,
    name: Option<String>,
    info: ServerInfo,
    /// Cloud storage: the folders to choose from.
    folders: Vec<webdav::Entry>,
}

/// A refused sign-in. A wrong password is the form's mistake.
fn refused(e: Error) -> Response {
    let status = match e {
        Error::Auth(_) | Error::BadAddress(_) => StatusCode::BAD_REQUEST,
        _ => StatusCode::BAD_GATEWAY,
    };
    (status, Json(json!({"detail": e.to_string(), "code": e.kind()}))).into_response()
}

/// The typed address with the chosen folder, which stays below it.
fn folder_address(address: &str, folder: Option<String>) -> Result<String, Error> {
    let Some(folder) = filled(folder) else { return Ok(address.to_string()) };
    let parts = webdav::listing::readable(&folder);
    if parts.iter().any(|p| matches!(p.as_str(), "." | "..") || p.contains('/')) {
        return Err(Error::BadAddress("That is not a folder of this address"));
    }
    Ok(format!("{address}/{}", folder.trim_matches('/')))
}

/// Check the form and sign in.
async fn sign_in(form: SignIn) -> Result<SignedIn, Response> {
    let storage = form.kind.as_deref() == Some(WEBDAV);
    let cred = match (filled(form.username), filled(form.password), filled(form.api_key)) {
        (Some(username), Some(password), None) => Credential::Password { username, password },
        (None, None, Some(key)) if !storage => Credential::ApiKey(key),
        _ => {
            let detail = if storage { "Give a user name and password" } else { "Give a user name and password, or an API key" };
            return Err(envelope::bad_request(detail).into_response());
        }
    };
    let name = form.name;
    if let (true, Credential::Password { username, password }) = (storage, &cred) {
        let client = webdav::Client::new(&form.url, username, password).map_err(refused)?;
        let mut folders = client.connect().await.map_err(refused)?;
        folders.retain(|e| e.dir);
        // a server lists them in no particular order
        folders.sort_by_cached_key(|e| e.name.to_lowercase());
        let url = folder_address(client.base_url(), form.folder).map_err(refused)?;
        let info = ServerInfo { kind: WEBDAV.into(), ..ServerInfo::default() };
        return Ok(SignedIn { url, cred, kind: WEBDAV.into(), name, info, folders });
    }
    let client = Client::new(&form.url, cred.clone()).map_err(refused)?;
    let info = client.connect().await.map_err(refused)?;
    // what a server calls itself must not make it cloud storage
    let kind = if info.kind == WEBDAV { "subsonic".into() } else { info.kind.clone() };
    Ok(SignedIn { url: client.base_url().to_string(), cred, kind, name, info, folders: Vec::new() })
}

/// POST /api/servers/test — sign in without keeping anything.
async fn test(body: Form) -> Response {
    let form = match read_form(body) {
        Ok(f) => f,
        Err(resp) => return resp,
    };
    match sign_in(form).await {
        Ok(s) => {
            let folders: Vec<Value> =
                s.folders.iter().map(|f| json!({"path": f.path, "name": f.name})).collect();
            envelope::ok(
                json!({
                    "url": s.url,
                    "kind": s.kind,
                    "server_version": s.info.server_version,
                    "open_subsonic": s.info.open_subsonic,
                    "folders": folders,
                }),
                "ok",
            )
            .into_response()
        }
        Err(resp) => resp,
    }
}

fn shown(server: &servers::Server, db_path: Option<&std::path::Path>) -> Value {
    let mut v = json!(server);
    v["sign_in_again"] = server.last_error.as_deref().is_some_and(Error::is_sign_in_text).into();
    v["syncing"] = db_path.is_some_and(|p| Claim::held(p, server.id)).into();
    v
}

/// GET /api/servers
async fn list(State(state): State<Arc<AppState>>) -> Response {
    let Ok(all) = servers::list(&*state.conn.lock().await) else { return broken() };
    let store = state.db_path.as_deref().map(|p| secrets::load(&secrets::path_for(p)));
    let all: Vec<Value> = all
        .iter()
        .map(|s| {
            let mut v = shown(s, state.db_path.as_deref());
            let kept = store.as_ref().and_then(|st| st.servers.get(&s.id.to_string()));
            if kept.is_none_or(|k| k.base_url != s.base_url) {
                v["sign_in_again"] = true.into();
            }
            v
        })
        .collect();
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
    let form = match read_form(body) {
        Ok(f) => f,
        Err(resp) => return resp,
    };
    let SignedIn { url, cred, kind, name, .. } = match sign_in(form).await {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let db_path = match db_path(&state) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    // Held over both writes, so nothing sees a server without its sign-in.
    let conn = state.conn.lock().await;
    match servers::exists(&conn, &url, cred.username()) {
        Ok(false) => {}
        Ok(true) => return envelope::conflict("This server is already added").into_response(),
        Err(_) => return broken(),
    }
    let Ok(id) = servers::insert(&conn, &kind, &name_for(name, &url), &url, cred.username()) else {
        return broken();
    };
    if save_sign_in(&db_path, id, &url, &cred).is_err() {
        let _ = servers::delete(&conn, id);
        return problem(StatusCode::INTERNAL_SERVER_ERROR, "The sign-in could not be saved");
    }
    match servers::get(&conn, id) {
        Ok(Some(server)) => envelope::ok(shown(&server, Some(&db_path)), "ok").into_response(),
        _ => broken(),
    }
}

fn save_sign_in(db_path: &std::path::Path, id: i64, url: &str, cred: &Credential) -> std::io::Result<()> {
    let (api_key, secret) = match cred {
        Credential::Password { password, .. } => (false, password.clone()),
        Credential::ApiKey(key) => (true, key.clone()),
    };
    secrets::update(&secrets::path_for(db_path), |s| {
        let entry = ServerSecret { base_url: url.to_string(), api_key, secret };
        s.servers.insert(id.to_string(), entry);
    })
}

/// PUT /api/servers/{id} — the add form again, keeping the songs and what hangs
/// on them. With neither password nor key only the name changes.
async fn change(State(state): State<Arc<AppState>>, Path(id): Path<i64>, body: Form) -> Response {
    let mut form = match read_form(body) {
        Ok(f) => f,
        Err(resp) => return resp,
    };
    let db_path = match db_path(&state) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    // Also keeps a sync from starting with half of the change.
    let Some(_claim) = Claim::take(&db_path, id) else {
        return envelope::conflict("This server is syncing").into_response();
    };
    let old = match servers::get(&*state.conn.lock().await, id) {
        Ok(Some(s)) => s,
        Ok(None) => return envelope::not_found("Server not found").into_response(),
        Err(_) => return broken(),
    };
    // what a server is does not change
    form.kind = (old.kind == WEBDAV).then(|| WEBDAV.to_string());
    form.folder = None;
    form.password = filled(form.password);
    form.api_key = filled(form.api_key);
    if form.password.is_none() && form.api_key.is_none() {
        return rename(&state, old, form).await;
    }
    let SignedIn { url, cred, kind, name, .. } = match sign_in(form).await {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let name = filled(name.map(|n| n.trim().to_string())).unwrap_or_else(|| old.name.clone());

    let conn = state.conn.lock().await;
    let Ok(all) = servers::list(&conn) else { return broken() };
    if all.iter().any(|s| s.id != id && s.base_url == url && s.username == cred.username()) {
        return envelope::conflict("Another server already has this address and user name").into_response();
    }
    let name = name_for(Some(name), &url);
    if servers::update(&conn, id, &kind, &name, &url, cred.username()).is_err() {
        return broken();
    }
    if save_sign_in(&db_path, id, &url, &cred).is_err() {
        let restored = servers::update(&conn, id, &old.kind, &old.name, &old.base_url, &old.username);
        if restored.is_err() {
            return broken();
        }
        return problem(StatusCode::INTERNAL_SERVER_ERROR, "The sign-in could not be saved");
    }
    let server = servers::get(&conn, id);
    drop(conn);
    if url != old.base_url {
        // Cover ids mean something else on another server.
        let _ = tokio::fs::remove_dir_all(cover_dir(&db_path, id)).await;
    }
    match server {
        Ok(Some(s)) => envelope::ok(shown(&s, None), "ok").into_response(),
        _ => broken(),
    }
}

async fn rename(state: &AppState, old: servers::Server, form: SignIn) -> Response {
    let same_address = Address::parse(&form.url).is_ok_and(|a| a.as_str() == old.base_url);
    if !same_address || form.username.unwrap_or_default() != old.username {
        let detail = "Enter the password or API key to change the address or user name";
        return envelope::bad_request(detail).into_response();
    }
    let name = name_for(form.name.or(Some(old.name)), &old.base_url);
    let conn = state.conn.lock().await;
    if servers::update(&conn, old.id, &old.kind, &name, &old.base_url, &old.username).is_err() {
        return broken();
    }
    match servers::get(&conn, old.id) {
        Ok(Some(s)) => envelope::ok(shown(&s, None), "ok").into_response(),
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
        // first: a server without its sign-in can be removed again, a sign-in without its server cannot
        let erased = secrets::update(&secrets::path_for(&db_path), |s| {
            s.servers.remove(&id.to_string());
        });
        if erased.is_err() {
            let detail = "The sign-in could not be erased from secrets.json, so the server was not removed";
            return problem(StatusCode::INTERNAL_SERVER_ERROR, detail);
        }
        if servers::delete(&conn, id).is_err() {
            return broken();
        }
        footprint
    };
    let _ = tokio::fs::remove_dir_all(cover_dir(&db_path, id)).await;
    kept().remove(&(db_path, id));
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
    let remote = match client_for(&state, id).await {
        Ok(c) => c,
        Err(resp) => return resp,
    };
    let (tx, mut rx) = tokio::sync::mpsc::channel::<String>(64);
    tokio::spawn(async move {
        let progress = tx.clone();
        // A slow reader misses counts, never the end.
        let told = move |v: Value| {
            let _ = progress.try_send(event(v));
        };
        let result = match &remote {
            Remote::Music(client) => {
                let report = move |done: usize| told(json!({"type": "progress", "done": done}));
                server_sync::run(&state.conn, client, id, report, tx.closed()).await
            }
            Remote::Storage(storage) => {
                let report = move |step: Step| {
                    told(match step {
                        Step::Found(done) => json!({"type": "progress", "done": done}),
                        Step::Listed { found } => json!({"type": "listed", "done": found}),
                        Step::Tags { found, read, of } => {
                            json!({"type": "progress", "done": found, "read": read, "of": of})
                        }
                    })
                };
                crate::webdav::run(&state.conn, storage, report, tx.closed()).await
            }
        };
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

/// The type a file of cloud storage is played as, when the storage names none
/// that says anything.
fn audio_type(path: &str) -> &'static str {
    match path.rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase()).as_deref() {
        Some("mp3") => "audio/mpeg",
        Some("flac") => "audio/flac",
        Some("m4a") => "audio/mp4",
        Some("ogg" | "opus") => "audio/ogg",
        Some("wav") => "audio/wav",
        Some("aac") => "audio/aac",
        Some("aiff") => "audio/aiff",
        _ => "application/octet-stream",
    }
}

/// A file of cloud storage, answered as audio or not at all.
async fn storage_stream(storage: &Storage, path: &str, range: Option<&str>) -> Result<reqwest::Response, Error> {
    let mut resp = crate::webdav::file(&storage.addons, &storage.client, path, range).await?;
    let status = resp.status().as_u16();
    if matches!(status, 429 | 503) {
        return Err(Error::Unreachable("it says it is too busy"));
    }
    let said = resp.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("");
    let said = said.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    // a page about an error, not the file
    if status != 416 && (said.starts_with("text/") || said.ends_with("xml") || said.ends_with("json")) {
        return Err(Error::NotWebdav("the answer is not audio"));
    }
    if resp.content_length().is_some_and(|n| n > storage.client.limits().stream_bytes) {
        return Err(Error::NotWebdav("the answer is too large"));
    }
    if !said.starts_with("audio/") && !said.starts_with("video/") {
        resp.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(audio_type(path)));
    }
    Ok(resp)
}

/// The song's original file, passed through with its range.
pub(super) async fn stream(state: &AppState, server_id: i64, song_id: &str, range: Option<&str>) -> Response {
    let remote = match client_for(state, server_id).await {
        Ok(c) => c,
        Err(resp) => return resp,
    };
    let (upstream, mut left, mut loading) = match &remote {
        Remote::Music(client) => (client.stream(song_id, range).await, client.limits().stream_bytes, None),
        Remote::Storage(storage) => {
            let loading = Loading::begin(storage.key.clone());
            let upstream = storage_stream(storage, song_id, range).await;
            (upstream, storage.client.limits().stream_bytes, Some(loading))
        }
    };
    let mut upstream = match upstream {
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
    let body = if status == StatusCode::RANGE_NOT_SATISFIABLE {
        Body::empty()
    } else {
        // The error text is fixed: reqwest's own carries the request address.
        Body::from_stream(async_stream::stream! {
            loop {
                match upstream.chunk().await {
                    Ok(Some(chunk)) if chunk.len() as u64 <= left => {
                        left -= chunk.len() as u64;
                        if let Some(l) = loading.as_mut() {
                            l.bytes();
                        }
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
    let dir = match db_path(&state) {
        Ok(p) => cover_dir(&p, id),
        Err(resp) => return resp,
    };
    // Given out without a look at the library: the folder goes with the server
    // and with its address. The name is a hash, so the server's id never becomes part of a path.
    let file = dir.join(format!(
        "{}.{}",
        aurora_core::hex(&Md5::digest(cover_id.as_bytes())),
        size.map_or("full".to_string(), |s| s.to_string())
    ));
    if let Ok(bytes) = tokio::fs::read(&file).await
        && let Some(ct) = picture_type(&bytes)
    {
        return picture(ct, bytes);
    }
    let client = match client_for(&state, id).await {
        Ok(Remote::Music(c)) => c,
        // its covers are ordinary album art
        Ok(Remote::Storage(_)) => return envelope::not_found("No cover here").into_response(),
        Err(resp) => return resp,
    };
    let bytes = match client.cover_art(&cover_id, size).await {
        Ok((_, bytes)) => bytes,
        Err(e) => return failed(e),
    };
    let Some(ct) = picture_type(&bytes) else {
        return failed(Error::NotSubsonic("the answer is not a picture"));
    };
    store_cover(&dir, &file, &bytes).await;
    // looked up after storing: a server that went meanwhile may have taken its folder before that
    let place = servers::place(&*state.conn.lock().await, id);
    if !matches!(place, Ok(Some(p)) if p.base_url == client.base_url()) {
        let _ = tokio::fs::remove_file(&file).await;
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    async fn music(state: &AppState) -> Arc<Client> {
        match client_for(state, 1).await {
            Ok(Remote::Music(client)) => client,
            _ => panic!("no client for the server"),
        }
    }

    #[tokio::test]
    async fn a_client_is_kept_for_its_sign_in_and_address_alone() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("aurora.db");
        let conn = aurora_core::db::open_and_migrate(&db_path).unwrap();
        servers::insert(&conn, "navidrome", "Home", "http://127.0.0.1:1", "demo").unwrap();
        let state = AppState {
            conn: tokio::sync::Mutex::new(conn),
            db_path: Some(db_path.clone()),
            addon_state: Arc::new(crate::routes::addons::AddonState::new()),
            watcher_handle: None,
            aurora_token: None,
        };
        let sign_in = |url: &str, password: &str| {
            let cred = Credential::Password { username: "demo".into(), password: password.into() };
            save_sign_in(&db_path, 1, url, &cred).unwrap();
        };

        sign_in("http://127.0.0.1:1", "first");
        let first = music(&state).await;
        assert!(Arc::ptr_eq(&first, &music(&state).await));

        sign_in("http://127.0.0.1:1", "second");
        let second = music(&state).await;
        assert!(!Arc::ptr_eq(&first, &second), "another password");

        servers::update(&*state.conn.lock().await, 1, "navidrome", "Home", "http://127.0.0.1:2", "demo").unwrap();
        assert!(client_for(&state, 1).await.is_err(), "the sign-in was for the old address");
        sign_in("http://127.0.0.1:2", "second");
        let moved = music(&state).await;
        assert_eq!(moved.base_url(), "http://127.0.0.1:2");

        kept().get_mut(&(db_path.clone(), 1)).unwrap().used -= KEPT_FOR;
        assert!(!Arc::ptr_eq(&moved, &music(&state).await), "nothing was asked for a while");
    }
}
