//! Lists kept on this computer: `/api/kept`.

use std::io::ErrorKind;
use std::path::PathBuf;
use std::sync::Arc;

use aurora_core::db::kept as db;
use aurora_core::db::queries::list_watched_folders;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, put};
use serde::Deserialize;
use serde_json::json;

use super::envelope;
use crate::AppState;
use crate::kept;

pub(crate) fn router() -> axum::Router<Arc<AppState>> {
    axum::Router::new()
        .route("/api/kept", get(show).post(keep))
        .route("/api/kept/offer", get(offer))
        .route("/api/kept/limit", put(limit))
        .route("/api/kept/played", get(played).put(keep_played))
        .route("/api/kept/played/place", put(place))
        .route("/api/kept/songs/{song_id}", get(copy))
        .route("/api/kept/{id}", delete(stop))
}

fn failed(what: &str) -> Response {
    (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"detail": what}))).into_response()
}

const UNREAD: &str = "The library could not be read";

fn db_path(state: &AppState) -> Result<PathBuf, Response> {
    state.db_path.clone().ok_or_else(|| failed("There is no data folder"))
}

/// GET /api/kept — the kept lists and how far each has come, the space they take, and what stands in the way.
async fn show(State(state): State<Arc<AppState>>) -> Response {
    let db_path = match db_path(&state) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    match kept::status(&state, &db_path).await {
        Ok(status) => envelope::ok(json!(status), "ok").into_response(),
        Err(_) => failed(UNREAD),
    }
}

/// GET /api/kept/songs/{song_id} — the name of the song's whole copy in the folder of kept songs, for the shell, which
/// knows where the folder is. Never of one that is half loaded, or of an earlier file of the server's.
async fn copy(State(state): State<Arc<AppState>>, Path(song_id): Path<i64>) -> Response {
    let found = kept::copy_of(&state, song_id, false).await;
    match found.as_ref().and_then(|(path, _)| path.file_name()?.to_str()) {
        Some(name) => envelope::ok(json!({"name": name}), "ok").into_response(),
        None => envelope::not_found("This song is not kept").into_response(),
    }
}

/// GET /api/kept/offer — the playlists and albums that can be kept: those with songs of a server.
async fn offer(State(state): State<Arc<AppState>>) -> Response {
    match db::offer(&*state.conn.lock().await) {
        Ok((playlists, albums)) => {
            let albums: Vec<_> = albums.iter().map(|(name, artist)| json!({"album": name, "album_artist": artist})).collect();
            envelope::ok(json!({"playlists": playlists, "albums": albums}), "ok").into_response()
        }
        Err(_) => failed(UNREAD),
    }
}

#[derive(Deserialize)]
struct Which {
    playlist_id: Option<i64>,
    album: Option<String>,
    album_artist: Option<String>,
}

/// POST /api/kept — keep a playlist (`playlist_id`) or an album (`album`, `album_artist` as the wall names them).
async fn keep(State(state): State<Arc<AppState>>, Json(which): Json<Which>) -> Response {
    let db_path = match db_path(&state) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    let kept = {
        let conn = state.conn.lock().await;
        let Ok((playlists, albums)) = db::offer(&conn) else { return failed(UNREAD) };
        match (which.playlist_id, which.album, which.album_artist) {
            (Some(id), None, None) => playlists.contains(&id).then(|| db::keep_playlist(&conn, id)),
            (None, Some(album), Some(artist)) => {
                let key = (album, artist);
                albums.contains(&key).then(|| db::keep_album(&conn, &key.0, &key.1))
            }
            _ => return envelope::bad_request("Give a playlist, or an album and its artist").into_response(),
        }
    };
    match kept {
        None => envelope::conflict("This list has no songs from a server or cloud storage").into_response(),
        Some(Err(_)) => failed("The library could not be written"),
        Some(Ok(())) => shown_anew(state, db_path).await,
    }
}

/// DELETE /api/kept/{id} — stop keeping a list. Its copies go, unless another kept list needs them.
async fn stop(State(state): State<Arc<AppState>>, Path(id): Path<i64>) -> Response {
    let db_path = match db_path(&state) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    let stopped = db::stop_keeping(&*state.conn.lock().await, id);
    match stopped {
        Ok(true) => shown_anew(state, db_path).await,
        Ok(false) => envelope::not_found("This list is not kept").into_response(),
        Err(_) => failed("The library could not be written"),
    }
}

async fn shown_anew(state: Arc<AppState>, db_path: PathBuf) -> Response {
    if kept::look_now(&db_path).await.is_err() {
        return failed(UNREAD);
    }
    show(State(state)).await
}

#[derive(Deserialize)]
struct Limit {
    gb: Option<u64>,
}

/// PUT /api/kept/limit — `{"gb": 5 | 10 | 25 | 50 | 100 | null}`; `null` is no limit. Removes nothing.
async fn limit(State(state): State<Arc<AppState>>, Json(body): Json<Limit>) -> Response {
    let db_path = match db_path(&state) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    if body.gb.is_some_and(|gb| !kept::LIMITS.contains(&gb)) {
        return envelope::bad_request("The limit is 5, 10, 25, 50 or 100 GB, or none").into_response();
    }
    if kept::set_limit(&db_path, body.gb).is_err() {
        return failed("The limit could not be saved");
    }
    show(State(state)).await
}

/// GET /api/kept/played — whether songs of a source Aurora brings along are kept once they have played, and which are.
async fn played(State(state): State<Arc<AppState>>) -> Response {
    let db_path = match db_path(&state) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    match kept::played::status(&state, &db_path, &state.addon_state.sources.ids()).await {
        Ok(status) => envelope::ok(json!(status), "ok").into_response(),
        Err(_) => failed(UNREAD),
    }
}

#[derive(Deserialize)]
struct Switch {
    on: bool,
}

/// PUT /api/kept/played — `{"on": bool}`. Switched off, the kept ones are removed.
async fn keep_played(State(state): State<Arc<AppState>>, Json(body): Json<Switch>) -> Response {
    let db_path = match db_path(&state) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    let music = if body.on { most_music(&state).await } else { None };
    let done = tokio::task::spawn_blocking(move || kept::played::switch(&db_path, body.on, music)).await;
    if !matches!(done, Ok(Ok(()))) {
        return failed(if body.on { "This could not be saved" } else { "Some kept songs could not be removed" });
    }
    played(State(state)).await
}

/// The listener's folder with the most songs.
async fn most_music(state: &AppState) -> Option<PathBuf> {
    let folders = list_watched_folders(&*state.conn.lock().await).ok()?;
    let largest = folders.iter().max_by_key(|folder| folder["song_count"].as_i64())?;
    largest["folder_path"].as_str().map(PathBuf::from)
}

#[derive(Deserialize)]
struct Place {
    path: PathBuf,
}

/// PUT /api/kept/played/place — `{"path": "…"}`: Aurora's folder for these songs is made there, and the kept ones move.
async fn place(State(state): State<Arc<AppState>>, Json(body): Json<Place>) -> Response {
    let db_path = match db_path(&state) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    match tokio::task::spawn_blocking(move || kept::played::move_to(&db_path, &body.path)).await {
        Ok(Ok(())) => played(State(state)).await,
        Ok(Err(e)) if e.kind() == ErrorKind::NotFound => envelope::bad_request("Aurora cannot write in this folder").into_response(),
        _ => failed("The kept songs could not be moved. They are where they were."),
    }
}
