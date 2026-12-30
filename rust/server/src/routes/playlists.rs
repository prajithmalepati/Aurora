//! Playlists router — ported from the Python backend.
//!
//! 15 endpoints: CRUD, songs in playlist, image, export/import.

use axum::body::Body;
use axum::extract::{Multipart, Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::Value;
use image::ImageFormat;
use std::path::PathBuf;
use std::sync::Arc;

use aurora_core::csv_list;
use aurora_core::db::queries::{ImportSong, PlaylistError};
use aurora_core::db::waiting;
use aurora_core::m3u::{self, Error};
use aurora_core::recording;
use crate::AppState;
use super::envelope;

// ── Playlist CRUD ─────────────────────────────────────────────────────

/// GET /api/playlists — list all with song_count.
/// Includes lazy backfill: if a playlist has image_url but NULL dominant_color,
/// reads the stored file, extracts colors, persists, and returns filled values.
pub async fn list_playlists(
    State(state): State<Arc<AppState>>,
) -> Response {
    let conn = state.conn.lock().await;
    let mut playlists = match aurora_core::db::queries::list_playlists(&conn) {
        Ok(playlists) => playlists,
        Err(e) => return list_failed(e),
    };
    // T4b — lazy backfill per playlist
    for pl in playlists.iter_mut() {
        backfill_dominant_color_from_json(&conn, pl);
    }
    let total = playlists.len() as i64;
    let mut meta = serde_json::json!({ "total": total });
    // told once: the window says it, and reads an open playlist again
    let placed = waiting::take_placed(&conn);
    if placed > 0 {
        meta["placed"] = placed.into();
    }
    envelope::ok_meta(Value::Array(playlists), "ok", meta).into_response()
}

fn list_failed(e: anyhow::Error) -> Response {
    eprintln!("playlist list failed: {e}");
    refused(StatusCode::INTERNAL_SERVER_ERROR, "Playlist list failed")
}

/// GET /api/playlists/{id} — single playlist with songs.
/// Includes lazy backfill for dominant colors.
pub async fn get_playlist(
    State(state): State<Arc<AppState>>,
    Path(playlist_id): Path<i64>,
) -> Response {
    match state.read(move |conn| aurora_core::db::queries::playlist_written(conn, playlist_id)).await {
        Ok(Some((mut head, songs))) => {
            // T4b — lazy backfill
            if head["image_url"].is_string() && head["dominant_color"].is_null() {
                let mut pl = head.into();
                backfill_dominant_color_from_json(&*state.conn.lock().await, &mut pl);
                head = std::mem::take(pl.as_object_mut().expect("it was one"));
            }
            envelope::written(&songs.within(&head), None)
        }
        Ok(None) => envelope::not_found("Playlist not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

/// GET /api/playlists/{id}/covers — the first songs whose covers differ, for its picture in the side bar.
pub async fn playlist_covers(State(state): State<Arc<AppState>>, Path(playlist_id): Path<i64>) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::first_covers::of_playlist(&conn, playlist_id) {
        Ok(covers) => envelope::ok(covers.into(), "ok").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

/// T4b — lazy backfill: if a playlist JSON has image_url but NULL dominant_color,
/// read the stored file, extract colors, persist, and fill the JSON in-place.
/// Errors are silently swallowed (matches Python behavior — :49).
fn backfill_dominant_color_from_json(conn: &aurora_core::rusqlite::Connection, pl: &mut serde_json::Value) {
    // Only backfill if image_url exists and dominant_color is NULL
    let image_url = match pl.get("image_url").and_then(|v| v.as_str()) {
        Some(u) if !u.is_empty() => u,
        _ => return,
    };
    let dc = pl.get("dominant_color");
    if dc.is_some() && !dc.unwrap().is_null() {
        return; // already has color
    }

    let playlist_id = match pl.get("id").and_then(|v| v.as_i64()) {
        Some(id) => id,
        None => return,
    };

    // Resolve file path from image_url (/api/playlist-images/123.jpg → PLAYLIST_IMAGES_DIR/123.jpg)
    let filename = image_url.rsplit('/').next().unwrap_or(image_url);
    let file_path = aurora_core::paths::playlist_images_dir().join(filename);
    let data = match std::fs::read(&file_path) {
        Ok(d) => d,
        Err(_) => return,
    };

    let (new_dc, new_dc2) = aurora_core::scanner::analysis::extract_dominant_colors(&data);
    if new_dc.is_none() {
        return;
    }

    // Persist to DB (best-effort)
    let _ = aurora_core::db::queries::update_playlist_dominant_colors(
        conn, playlist_id, new_dc.as_deref(), new_dc2.as_deref(),
    );

    // Update the JSON in-place
    if let Some(obj) = pl.as_object_mut() {
        obj.insert("dominant_color".into(), serde_json::json!(new_dc));
        obj.insert("dominant_color_2".into(), serde_json::json!(new_dc2));
    }
}

#[derive(Deserialize)]
pub struct CreatePlaylist {
    pub name: String,
    pub color: Option<String>,
    pub emoji: Option<String>,
}

/// POST /api/playlists — create a new playlist (201).
pub async fn create_playlist(
    State(state): State<Arc<AppState>>,
    Json(body): Json<CreatePlaylist>,
) -> Response {
    let name = body.name.trim();
    if name.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(serde_json::json!({"detail": "name is empty"}))).into_response();
    }
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::create_playlist(
        &conn, name, body.color.as_deref(), body.emoji.as_deref(),
    ) {
        Ok(playlist_id) => {
            let created_at = conn
                .query_row("SELECT created_at FROM playlists WHERE id = ?1", [playlist_id], |r| r.get::<_, String>(0))
                .ok();
            let data = serde_json::json!({
                "id": playlist_id,
                "name": name,
                "color": body.color,
                "emoji": body.emoji,
                "song_count": 0,
                "created_at": created_at,
                "updated_at": created_at,
            });
            (StatusCode::CREATED, envelope::ok(data, "Playlist created successfully")).into_response()
        }
        Err(PlaylistError::DuplicateName) => {
            envelope::conflict("playlist with this name already exists").into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

#[derive(Deserialize)]
pub struct UpdatePlaylist {
    pub name: Option<String>,
    pub color: Option<String>,
    pub emoji: Option<String>,
    #[serde(flatten)]
    pub extra: std::collections::HashMap<String, serde_json::Value>,
}

impl UpdatePlaylist {
    /// Extract a nullable integer field from the extra map.
    /// Handles both JSON integer (`1`) and float (`1.0`) values —
    /// serde_json stores `1.0` as f64, for which `as_i64()` returns None.
    fn extract_optional_i64(&self, key: &str) -> Option<Option<i64>> {
        match self.extra.get(key) {
            None => None,
            Some(v) if v.is_null() => Some(None),
            Some(v) => Some(v.as_i64().or_else(|| v.as_f64().map(|f| f as i64))),
        }
    }

    /// Extract crossfade_enabled as Option<Option<i64>>:
    ///   key absent  → None  (don't update column)
    ///   key = null  → Some(None) (set column to NULL)
    ///   key = num   → Some(Some(n)) (set column to n)
    fn crossfade_enabled(&self) -> Option<Option<i64>> {
        self.extract_optional_i64("crossfade_enabled")
    }

    fn crossfade_duration_s(&self) -> Option<Option<i64>> {
        self.extract_optional_i64("crossfade_duration_s")
    }

    /// Like `crossfade_enabled`; Err for a shape that does not exist.
    fn crossfade_curve(&self) -> Result<Option<Option<&str>>, ()> {
        match self.extra.get("crossfade_curve") {
            None => Ok(None),
            Some(v) if v.is_null() => Ok(Some(None)),
            Some(v) => v.as_str().filter(|c| is_curve(c)).map(|c| Some(Some(c))).ok_or(()),
        }
    }
}

fn is_curve(name: &str) -> bool {
    aurora_core::db::queries::FADE_CURVES.contains(&name)
}

/// PUT /api/playlists/{id} — update playlist metadata.
pub async fn update_playlist(
    State(state): State<Arc<AppState>>,
    Path(playlist_id): Path<i64>,
    Json(body): Json<UpdatePlaylist>,
) -> Response {
    let Ok(curve) = body.crossfade_curve() else {
        return envelope::unprocessable("crossfade_curve is not a known shape").into_response();
    };
    let conn = state.conn.lock().await;
    // Check existence + name uniqueness
    match aurora_core::db::queries::update_playlist(
        &conn,
        playlist_id,
        body.name.as_deref(),
        body.color.as_deref(),
        body.emoji.as_deref(),
        body.crossfade_enabled(),
        body.crossfade_duration_s(),
        curve,
    ) {
        Ok(true) => {
            // the list query gives song_count
            let playlists = match aurora_core::db::queries::list_playlists(&conn) {
                Ok(playlists) => playlists,
                Err(e) => return list_failed(e),
            };
            match playlists.into_iter().find(|p| p["id"] == playlist_id) {
                Some(pl) => envelope::ok(pl, "ok").into_response(),
                None => envelope::not_found("Playlist not found").into_response(),
            }
        }
        Ok(false) => envelope::not_found("Playlist not found").into_response(),
        Err(PlaylistError::IsSmart) => envelope::conflict(SMART_VIA_MANUAL_API).into_response(),
        Err(PlaylistError::DuplicateName) => {
            envelope::conflict("playlist with this name already exists").into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

const SMART_VIA_MANUAL_API: &str = "Cannot modify a smart playlist through the playlists endpoint";

/// DELETE /api/playlists/{id} — delete a playlist.
pub async fn delete_playlist(
    State(state): State<Arc<AppState>>,
    Path(playlist_id): Path<i64>,
) -> Response {
    let conn = state.conn.lock().await;
    let cover = aurora_core::db::queries::get_playlist_image_info(&conn, playlist_id).ok().flatten().flatten();
    match aurora_core::db::queries::delete_playlist(&conn, playlist_id) {
        Ok(true) => {
            if let Some(file) = cover.as_deref().and_then(|url| url.rsplit('/').next()).filter(|f| !f.is_empty()) {
                let _ = std::fs::remove_file(playlist_images_dir().join(file));
            }
            envelope::ok(Value::Null, "Playlist deleted successfully").into_response()
        }
        Ok(false) => envelope::not_found("Playlist not found").into_response(),
        Err(PlaylistError::IsSmart) => envelope::conflict(SMART_VIA_MANUAL_API).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

// ── Songs in playlist ─────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct AddSong {
    pub song_id: i64,
}

/// The playlist with its songs, as `get_playlist` gives it.
fn whole(conn: &aurora_core::rusqlite::Connection, playlist_id: i64) -> Response {
    match aurora_core::db::queries::playlist_written(conn, playlist_id) {
        Ok(Some((head, songs))) => envelope::written(&songs.within(&head), None),
        Ok(None) => envelope::not_found("Playlist not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

/// POST /api/playlists/{id}/songs — add a song to a playlist.
pub async fn add_song_to_playlist(
    State(state): State<Arc<AppState>>,
    Path(playlist_id): Path<i64>,
    Json(body): Json<AddSong>,
) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::add_song_to_playlist(&conn, playlist_id, body.song_id) {
        Ok(_) => whole(&conn, playlist_id),
        Err(PlaylistError::IsSmart) => {
            envelope::conflict("Cannot manually modify a smart playlist's songs").into_response()
        }
        Err(PlaylistError::NotFound) => envelope::not_found("Playlist not found").into_response(),
        Err(PlaylistError::SongNotFound) => envelope::not_found("Song not found").into_response(),
        Err(PlaylistError::DuplicateSong) => envelope::conflict("Song already in playlist").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

#[derive(Deserialize)]
pub struct SongIds {
    pub song_ids: Vec<i64>,
}

/// POST /api/playlists/{id}/songs/batch — add many songs in one go; answers with what became of them.
pub async fn add_songs_to_playlist(
    State(state): State<Arc<AppState>>,
    Path(playlist_id): Path<i64>,
    Json(body): Json<SongIds>,
) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::add_songs_to_playlist(&conn, playlist_id, &body.song_ids) {
        Ok(done) => envelope::ok(serde_json::json!(done), "ok").into_response(),
        Err(PlaylistError::IsSmart) => {
            envelope::conflict("Cannot manually modify a smart playlist's songs").into_response()
        }
        Err(PlaylistError::NotFound) => envelope::not_found("Playlist not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

/// POST /api/playlists/{id}/songs/remove — remove many songs in one go; answers with the ids of those that were in it.
pub async fn remove_songs_from_playlist(
    State(state): State<Arc<AppState>>,
    Path(playlist_id): Path<i64>,
    Json(body): Json<SongIds>,
) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::remove_songs_from_playlist(&conn, playlist_id, &body.song_ids) {
        Ok(removed) => envelope::ok(serde_json::json!({ "removed": removed }), "ok").into_response(),
        Err(PlaylistError::IsSmart) => {
            envelope::conflict("Cannot manually modify a smart playlist's songs").into_response()
        }
        Err(PlaylistError::NotFound) => envelope::not_found("Playlist not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

/// DELETE /api/playlists/{id}/songs/{song_id} — remove a song from a playlist.
pub async fn remove_song_from_playlist(
    State(state): State<Arc<AppState>>,
    Path((playlist_id, song_id)): Path<(i64, i64)>,
) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::remove_song_from_playlist(&conn, playlist_id, song_id) {
        Ok(_) => whole(&conn, playlist_id),
        Err(PlaylistError::IsSmart) => {
            envelope::conflict("Cannot manually modify a smart playlist's songs").into_response()
        }
        Err(PlaylistError::NotFound) => envelope::not_found("Playlist not found").into_response(),
        Err(PlaylistError::SongNotFound) => envelope::not_found("Song not found").into_response(),
        Err(PlaylistError::NotInPlaylist) => envelope::not_found("Song not in playlist").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

#[derive(Deserialize)]
pub struct ReorderSongs {
    pub song_ids: Vec<i64>,
    /// Pairs of a waiting row and its place in the whole list, songs and waiting rows together.
    #[serde(default)]
    pub waiting: Vec<(i64, i64)>,
}

/// PUT /api/playlists/{id}/songs/reorder — reorder songs.
pub async fn reorder_playlist_songs(
    State(state): State<Arc<AppState>>,
    Path(playlist_id): Path<i64>,
    Json(body): Json<ReorderSongs>,
) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::reorder_playlist_songs(&conn, playlist_id, &body.song_ids, &body.waiting) {
        Ok(_) => whole(&conn, playlist_id),
        Err(PlaylistError::IsSmart) => {
            envelope::conflict("Cannot manually modify a smart playlist's songs").into_response()
        }
        Err(PlaylistError::NotFound) => envelope::not_found("Playlist not found").into_response(),
        Err(PlaylistError::IdMismatch) => {
            envelope::bad_request("song_ids doesn't match the actual songs in the playlist").into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

/// The playlist after a waiting row was changed; `done` is false when there was no such row or song.
fn after_waiting(
    conn: &aurora_core::rusqlite::Connection,
    playlist_id: i64,
    done: anyhow::Result<bool>,
) -> Response {
    let playlist = done.and_then(|done| {
        if done { aurora_core::db::queries::get_playlist(conn, playlist_id) } else { Ok(None) }
    });
    match playlist {
        Ok(Some(pl)) => envelope::ok(pl, "ok").into_response(),
        Ok(None) => envelope::not_found("This row is no longer in the playlist").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

#[derive(Deserialize)]
pub struct WaitingAnswer {
    pub song_id: i64,
    /// Whether the row means this song.
    pub same: bool,
}

/// POST /api/playlists/{id}/waiting/{row} — the answer to "Is it this one?".
pub async fn answer_waiting(
    State(state): State<Arc<AppState>>,
    Path((playlist_id, row)): Path<(i64, i64)>,
    Json(body): Json<WaitingAnswer>,
) -> Response {
    let conn = state.conn.lock().await;
    let done = waiting::answer(&conn, playlist_id, row, body.song_id, body.same);
    after_waiting(&conn, playlist_id, done)
}

/// DELETE /api/playlists/{id}/waiting/{row} — no longer wait for a song.
pub async fn remove_waiting(
    State(state): State<Arc<AppState>>,
    Path((playlist_id, row)): Path<(i64, i64)>,
) -> Response {
    let conn = state.conn.lock().await;
    match waiting::remove(&conn, playlist_id, row) {
        Ok(Some(removed)) => with_playlist(&conn, playlist_id, serde_json::json!({ "removed": removed })),
        Ok(None) => envelope::not_found("This row is no longer in the playlist").into_response(),
        Err(e) => refused(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

/// POST /api/playlists/{id}/waiting — a removed row back at its place, as the removal handed it out.
pub async fn restore_waiting(
    State(state): State<Arc<AppState>>,
    Path(playlist_id): Path<i64>,
    Json(mut row): Json<waiting::Removed>,
) -> Response {
    if row.position < 0 {
        return envelope::bad_request("position must not be negative").into_response();
    }
    if row.title.is_empty() && row.line.as_deref().unwrap_or_default().is_empty() {
        return envelope::bad_request("The row has no title.").into_response();
    }
    row.isrc = row.isrc.and_then(|t| recording::isrc(&t));
    row.mbid = row.mbid.and_then(|t| recording::mbid(&t));
    (row.start_time_ms, row.end_time_ms) = trim_of(row.start_time_ms, row.end_time_ms);
    let conn = state.conn.lock().await;
    match waiting::restore(&conn, playlist_id, &row) {
        Ok(Some(id)) => with_playlist(&conn, playlist_id, serde_json::json!({ "id": id })),
        Ok(None) => envelope::not_found("Playlist not found").into_response(),
        Err(e) => refused(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

/// The whole playlist, with `meta` beside it.
fn with_playlist(conn: &aurora_core::rusqlite::Connection, playlist_id: i64, meta: Value) -> Response {
    match aurora_core::db::queries::get_playlist(conn, playlist_id) {
        Ok(Some(pl)) => envelope::ok_meta(pl, "ok", meta).into_response(),
        Ok(None) => envelope::not_found("Playlist not found").into_response(),
        Err(e) => refused(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

#[derive(Deserialize)]
pub struct SongTiming {
    pub start_time_ms: i64,
    pub end_time_ms: i64,
}

/// PATCH /api/playlists/{id}/songs/{song_id}/timing — set timing.
pub async fn update_song_timing(
    State(state): State<Arc<AppState>>,
    Path((playlist_id, song_id)): Path<(i64, i64)>,
    Json(body): Json<SongTiming>,
) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::update_song_timing(
        &conn, playlist_id, song_id, body.start_time_ms, body.end_time_ms,
    ) {
        Ok((start, end)) => {
            envelope::ok(serde_json::json!({"start_time_ms": start, "end_time_ms": end}), "ok").into_response()
        }
        Err(PlaylistError::IsSmart) => {
            envelope::conflict("Cannot manually modify a smart playlist's songs").into_response()
        }
        Err(PlaylistError::NotInPlaylist) => envelope::not_found("Song not in playlist").into_response(),
        Err(PlaylistError::InvalidTiming) => {
            envelope::unprocessable("start_time_ms must be less than end_time_ms").into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

// ── Image ─────────────────────────────────────────────────────────────

/// Helper to get the playlist images directory.
fn playlist_images_dir() -> PathBuf {
    aurora_core::paths::playlist_images_dir()
}

/// PUT /api/playlists/{id}/image — upload a cover image.
///
/// Parity with Python (playlists.py:58-129):
/// 1. content-type must start with `image/` → 400
/// 2. body > 10 MB → 413
/// 3. structure validation via image crate decode → 400
/// 4. extension from MIME map (png/gif/webp explicit, else jpg)
/// 5. re-encode through decoder (polyglot defense)
/// 6. dominant colors: extract + persist
/// 7. the old cover goes only when the new one is stored
pub async fn upload_playlist_image(
    State(state): State<Arc<AppState>>,
    Path(playlist_id): Path<i64>,
    mut multipart: Multipart,
) -> Response {
    // Check playlist exists
    {
        let conn = state.conn.lock().await;
        let exists: bool = conn.query_row(
            "SELECT COUNT(*) FROM playlists WHERE id = ?1",
            [playlist_id],
            |r| r.get::<_, i64>(0),
        ).unwrap_or(0) > 0;
        if !exists {
            return envelope::not_found("Playlist not found").into_response();
        }
    }

    // Process multipart
    let mut file_data: Option<Vec<u8>> = None;
    let mut content_type: Option<String> = None;

    while let Some(field) = multipart.next_field().await.unwrap_or(None) {
        if field.name() == Some("file") {
            content_type = field.content_type().map(|s| s.to_string());
            file_data = Some(field.bytes().await.unwrap_or_default().to_vec());
        }
    }

    let data = match file_data {
        Some(d) => d,
        None => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({"detail": "File must be an image"}))).into_response();
        }
    };

    // T4.1 — content-type must start with image/
    let ct = content_type.unwrap_or_default();
    if !ct.starts_with("image/") {
        return (StatusCode::BAD_REQUEST, Json(serde_json::json!({"detail": "File must be an image"}))).into_response();
    }

    // T4.2 — body > 10 MB → 413
    if data.len() > 10 * 1024 * 1024 {
        return (StatusCode::PAYLOAD_TOO_LARGE, Json(serde_json::json!({"detail": "Image too large (max 10 MB)"}))).into_response();
    }

    // T4.3 — structure validation: decode with image crate
    let img = match image::load_from_memory(&data) {
        Ok(img) => img,
        Err(_) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({"detail": "Invalid or corrupt image file"}))).into_response();
        }
    };

    // T4.4 — extension from MIME map
    let ext = match ct.as_str() {
        "image/png" => "png",
        "image/gif" => "gif",
        "image/webp" => "webp",
        _ => "jpg",
    };

    // T4.5 — re-encode through decoder (polyglot defense)
    let Some(picture) = reencode_image(&img, ext) else {
        return refused(StatusCode::INTERNAL_SERVER_ERROR, "Failed to save image");
    };

    // T4.6 — dominant colors
    let colors = aurora_core::scanner::analysis::extract_dominant_colors(&data);

    let filename = format!("{playlist_id}.{ext}");
    let image_url = format!("/api/playlist-images/{filename}");

    // T4.7 — the file and its row
    let conn = state.conn.lock().await;
    match store_cover(&conn, playlist_id, &filename, &picture, &image_url, colors) {
        Ok(true) => envelope::ok(serde_json::json!({"image_url": image_url}), "ok").into_response(),
        Ok(false) => envelope::not_found("Playlist not found").into_response(),
        Err(e) => {
            eprintln!("playlist cover failed: {e}");
            refused(StatusCode::INTERNAL_SERVER_ERROR, "Failed to save image")
        }
    }
}

/// The new cover is written beside the old one and takes its place only once the
/// row is written too. False if there is no such playlist any more.
fn store_cover(
    conn: &rusqlite::Connection,
    playlist_id: i64,
    filename: &str,
    picture: &[u8],
    image_url: &str,
    (color, color_2): (Option<String>, Option<String>),
) -> anyhow::Result<bool> {
    let dir = playlist_images_dir();
    std::fs::create_dir_all(&dir)?;
    let part = dir.join(format!("{playlist_id}.part"));
    std::fs::write(&part, picture)?;
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)?;
    if !aurora_core::db::queries::update_playlist_image(
        conn, playlist_id, Some(image_url), color.as_deref(), color_2.as_deref(),
    )? {
        return Ok(false);
    }
    std::fs::rename(&part, dir.join(filename))?;
    tx.commit()?;
    for file in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
        let name = file.file_name();
        if name != *filename && name.to_string_lossy().starts_with(&format!("{playlist_id}.")) {
            let _ = std::fs::remove_file(file.path());
        }
    }
    Ok(true)
}

/// Re-encode a decoded image for the target extension (polyglot defense).
/// Converts RGBA/P → RGB for JPEG. Returns raw bytes to write, None if the
/// format cannot hold the picture.
fn reencode_image(img: &image::DynamicImage, ext: &str) -> Option<Vec<u8>> {
    use image::codecs::jpeg::JpegEncoder;
    use image::codecs::png::PngEncoder;
    use image::ImageEncoder;

    let mut buf = std::io::Cursor::new(Vec::new());
    match ext {
        "jpg" => {
            let rgb = img.to_rgb8();
            let encoder = JpegEncoder::new_with_quality(&mut buf, 90);
            encoder.write_image(rgb.as_raw(), rgb.width(), rgb.height(), image::ColorType::Rgb8.into())
        }
        "png" => {
            let encoder = PngEncoder::new(&mut buf);
            let rgba = img.to_rgba8();
            encoder.write_image(rgba.as_raw(), rgba.width(), rgba.height(), image::ColorType::Rgba8.into())
        }
        "gif" => img.write_to(&mut buf, ImageFormat::Gif),
        "webp" => img.write_to(&mut buf, ImageFormat::WebP),
        _ => img.write_to(&mut buf, ImageFormat::Jpeg),
    }
    .ok()?;
    Some(buf.into_inner()).filter(|bytes| !bytes.is_empty())
}

/// DELETE /api/playlists/{id}/image — remove cover image.
pub async fn delete_playlist_image(
    State(state): State<Arc<AppState>>,
    Path(playlist_id): Path<i64>,
) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::get_playlist_image_info(&conn, playlist_id) {
        Ok(Some(image_url_opt)) => {
            // Remove file if exists
            if let Some(ref url) = image_url_opt {
                let filename = url.rsplit('/').next().unwrap_or("");
                let filepath = playlist_images_dir().join(filename);
                std::fs::remove_file(filepath).ok();
            }
            // Clear in DB
            drop(conn);
            let conn = state.conn.lock().await;
            aurora_core::db::queries::update_playlist_image(&conn, playlist_id, None, None, None).ok();
            envelope::ok(Value::Null, "Image removed").into_response()
        }
        Ok(None) => envelope::not_found("Playlist not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

/// GET /api/playlist-images/{filename} — serve a playlist cover image.
pub async fn serve_playlist_image(
    Path(filename): Path<String>,
) -> Response {
    let safe_name = std::path::Path::new(&filename)
        .file_name()
        .and_then(|f| f.to_str())
        .unwrap_or(&filename);
    let filepath = playlist_images_dir().join(safe_name);
    if !filepath.exists() {
        return envelope::not_found("Image not found").into_response();
    }
    let mime = if safe_name.ends_with(".png") { "image/png" }
        else if safe_name.ends_with(".webp") { "image/webp" }
        else if safe_name.ends_with(".gif") { "image/gif" }
        else { "image/jpeg" };
    match std::fs::read(&filepath) {
        Ok(data) => {
            Response::builder()
                .status(StatusCode::OK)
                .header("content-type", mime)
                .body(Body::from(data))
                .unwrap()
        }
        Err(_) => envelope::not_found("Image not found").into_response(),
    }
}

// ── Export ────────────────────────────────────────────────────────────

/// GET /api/playlists/{id}/export — export playlist.
pub async fn export_playlist(
    State(state): State<Arc<AppState>>,
    Path(playlist_id): Path<i64>,
    Query(params): Query<ExportParams>,
) -> Response {
    let format = params.format.as_deref().unwrap_or("m3u8");
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::get_playlist_for_export(&conn, playlist_id) {
        Ok(Some((playlist_meta, songs))) => {
            let name = playlist_meta.get("name").and_then(|v| v.as_str()).unwrap_or("Playlist");
            let safe_name: String = name.chars()
                .map(|c| if c.is_control() || "\\/*?:\"<>|".contains(c) { '_' } else { c })
                .collect();

            if format == "missing" {
                let table = match waiting::as_csv(&conn, playlist_id) {
                    Ok(Some(table)) => table,
                    Ok(None) => return envelope::not_found("No songs are missing from this playlist").into_response(),
                    Err(e) => return refused(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
                };
                Response::builder()
                    .status(StatusCode::OK)
                    .header("content-type", "text/csv; charset=utf-8")
                    .header("content-disposition", format!("attachment; filename=\"{safe_name} - missing songs.csv\""))
                    .body(Body::from(table))
                    .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
            } else if format == "json" {
                let songs = match waiting::among(&conn, playlist_id, songs) {
                    Ok(songs) => songs,
                    Err(e) => return refused(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
                };
                let export = serde_json::json!({
                    "aurora_version": "1.0",
                    "playlist": playlist_meta,
                    "songs": songs,
                });
                let body = serde_json::to_string_pretty(&export).unwrap_or_default();
                Response::builder()
                    .status(StatusCode::OK)
                    .header("content-type", "application/json")
                    .header("content-disposition", format!("attachment; filename=\"{}.aurora.json\"", safe_name))
                    .body(Body::from(body))
                    .unwrap_or_else(|_| Response::builder().status(StatusCode::INTERNAL_SERVER_ERROR).body(Body::empty()).expect("fallback"))
            } else {
                // M3U / M3U8 — return raw text (Python parity)
                let mut lines = vec!["#EXTM3U".to_string()];
                // a list of paths has no place for a song without a file: left out, and the window says how many
                // a path with a line break would read back as two songs
                let written = |p: &str| !p.is_empty() && !p.contains(['\n', '\r']);
                for s in songs.iter().filter(|s| s["file_path"].as_str().is_some_and(written)) {
                    let duration = s.get("duration").and_then(|v| v.as_i64()).unwrap_or(-1);
                    let artist = s.get("artist").and_then(|v| v.as_str()).unwrap_or("");
                    let title = s.get("title").and_then(|v| v.as_str()).unwrap_or("");
                    let file_path = s.get("file_path").and_then(|v| v.as_str()).unwrap_or("");
                    let artist_title = if artist.is_empty() {
                        title.to_string()
                    } else {
                        format!("{} - {}", artist, title)
                    };
                    let artist_title = artist_title.replace(char::is_control, " ");
                    lines.push(format!("#EXTINF:{},{}", duration, artist_title));
                    lines.push(file_path.replace('\\', "/"));
                }
                let content = lines.join("\n") + "\n";
                let mime = if format == "m3u" { "audio/x-mpegurl" } else { "application/vnd.apple.mpegurl" };
                let ext = if format == "m3u8" { "m3u8" } else { "m3u" };

                Response::builder()
                    .status(StatusCode::OK)
                    .header("content-type", mime)
                    .header("content-disposition", format!("attachment; filename=\"{}.{}\"", safe_name, ext))
                    .body(Body::from(content))
                    .unwrap_or_else(|_| Response::builder().status(StatusCode::INTERNAL_SERVER_ERROR).body(Body::empty()).expect("fallback"))
            }
        }
        Ok(None) => envelope::not_found("Playlist not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

#[derive(Deserialize)]
pub struct ExportParams {
    pub format: Option<String>,
}

// ── Import ────────────────────────────────────────────────────────────

/// What a playlist file says, of either sort.
#[derive(Default)]
struct ListFile {
    name: String,
    color: Option<String>,
    emoji: Option<String>,
    crossfade_enabled: Option<i64>,
    crossfade_duration_s: Option<i64>,
    crossfade_curve: Option<String>,
    songs: Vec<ImportSong>,
}

const UNNAMED: &str = "Imported Playlist";

fn refused(status: StatusCode, detail: &str) -> Response {
    (status, Json(serde_json::json!({ "detail": detail }))).into_response()
}

fn name_from(filename: &str) -> String {
    let stem = filename.rsplit_once('.').map_or(filename, |(stem, _)| stem).trim();
    if stem.is_empty() { UNNAMED } else { stem }.to_string()
}

/// Start and end as a file or a window names them; ones that cannot be are none.
fn trim_of(start: i64, end: i64) -> (i64, i64) {
    match (start.max(0), end.max(0)) {
        (start, end) if end != 0 && start >= end => (0, 0),
        trim => trim,
    }
}

fn from_csv(data: &[u8], filename: &str) -> Result<ListFile, String> {
    if data.contains(&0) {
        return Err(Error::NotAPlaylist.to_string());
    }
    let songs = csv_list::read(data)
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|e| ImportSong {
            file_path: None,
            title: e.title,
            artist: e.artist,
            album: e.album,
            duration: e.duration,
            isrc: e.isrc,
            mbid: e.mbid,
            ..Default::default()
        })
        .collect();
    Ok(ListFile { name: name_from(filename), songs, ..Default::default() })
}

fn from_m3u(data: &[u8], filename: &str) -> Result<ListFile, String> {
    let list = m3u::read(data).map_err(|e| e.to_string())?;
    let name = list.name.unwrap_or_else(|| name_from(filename));
    let songs = list
        .entries
        .into_iter()
        .map(|e| ImportSong {
            file_path: Some(e.path),
            title: e.title,
            artist: e.artist,
            duration: e.duration,
            ..Default::default()
        })
        .collect();
    Ok(ListFile { name, songs, ..Default::default() })
}

fn from_json(data: &[u8]) -> Result<ListFile, String> {
    let parsed: Value = serde_json::from_slice(data).map_err(|_| "Invalid JSON file".to_string())?;
    let Some(songs) = parsed.get("songs").and_then(Value::as_array) else {
        return Err(Error::NotAPlaylist.to_string());
    };
    let playlist = parsed.get("playlist").unwrap_or(&Value::Null);
    let word = |key: &str| playlist.get(key).and_then(Value::as_str).map(str::to_string);
    let number = |key: &str| playlist.get(key).and_then(Value::as_i64);
    let songs = songs
        .iter()
        .map(|s| {
            let text = |key: &str| s.get(key).and_then(Value::as_str).filter(|v| !v.is_empty()).map(str::to_string);
            let ms = |key: &str| s.get(key).and_then(Value::as_i64).unwrap_or(0);
            ImportSong {
                file_path: text("file_path"),
                title: text("title").unwrap_or_default(),
                artist: text("artist").unwrap_or_default(),
                album: text("album"),
                duration: s.get("duration").and_then(Value::as_f64),
                isrc: text("isrc").and_then(|t| recording::isrc(&t)),
                mbid: text("mbid").and_then(|t| recording::mbid(&t)),
                trim: trim_of(ms("start_time_ms"), ms("end_time_ms")),
            }
        })
        .collect();
    Ok(ListFile {
        name: word("name").unwrap_or_else(|| UNNAMED.to_string()),
        color: word("color"),
        emoji: word("emoji"),
        crossfade_enabled: number("crossfade_enabled"),
        crossfade_duration_s: number("crossfade_duration_s"),
        crossfade_curve: word("crossfade_curve").filter(|c| is_curve(c)),
        songs,
    })
}

/// POST /api/playlists/import — import a playlist from a JSON, M3U or CSV file.
pub async fn import_playlist(
    State(state): State<Arc<AppState>>,
    mut multipart: Multipart,
) -> Response {
    let mut file_data: Option<Vec<u8>> = None;
    let mut filename = String::new();
    let mut playlist_name: Option<String> = None;

    while let Some(field) = multipart.next_field().await.unwrap_or(None) {
        match field.name() {
            Some("file") => {
                filename = field.file_name().unwrap_or("").to_string();
                match field.bytes().await {
                    Ok(bytes) => file_data = Some(bytes.to_vec()),
                    Err(e) => return refused(e.status(), "This playlist is too large to read."),
                }
            }
            Some("playlist_name") => {
                playlist_name = Some(String::from_utf8_lossy(&field.bytes().await.unwrap_or_default()).to_string());
            }
            _ => {}
        }
    }

    let data = file_data.unwrap_or_default();
    let ending = filename.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    let start = data.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&data).trim_ascii_start();
    let read = if ending == "m3u" || ending == "m3u8" || start.starts_with(b"#EXTM3U") {
        from_m3u(&data, &filename)
    } else if ending == "json" || start.starts_with(b"{") {
        from_json(start)
    } else if ending == "csv" || ending == "tsv" {
        from_csv(&data, &filename)
    } else {
        Err(Error::NotAPlaylist.to_string())
    };
    let list = match read {
        Ok(list) => list,
        Err(detail) => return refused(StatusCode::BAD_REQUEST, &detail),
    };
    let name = playlist_name.unwrap_or(list.name);
    let wanted = list.songs;
    if wanted.iter().all(|s| s.file_path.is_none() && s.title.is_empty()) {
        return refused(StatusCode::BAD_REQUEST, "This playlist has no songs.");
    }

    let conn = state.conn.lock().await;
    match aurora_core::db::queries::import_playlist(
        &conn, &name, list.color.as_deref(), list.emoji.as_deref(),
        list.crossfade_enabled, list.crossfade_duration_s, list.crossfade_curve.as_deref(), &wanted,
    ) {
        Ok(done) => {
            let mut data = serde_json::json!({
                "playlist_id": done.playlist_id,
                "name": done.name,
                "matched_count": done.matched,
                "unmatched_paths": done.unmatched,
            });
            if done.unsure > 0 {
                data["unsure_count"] = done.unsure.into();
            }
            envelope::ok(data, "ok").into_response()
        }
        Err(e) => refused(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}
