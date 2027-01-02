pub mod addons;
mod albums;
mod details;
mod envelope;
pub(crate) mod facets;
mod filter;
pub(crate) mod finding;
mod folders;
pub(crate) mod history;
pub(crate) mod kept;
pub(crate) mod library;
pub(crate) mod lyrics;
pub(crate) mod lyrics_choice;
pub(crate) mod move_in;
mod playlists;
pub(crate) mod proxy;
pub mod scanner;
pub(crate) mod scrobble;
pub(crate) mod servers;
mod smart_playlists;
mod songs;
pub mod sources;
pub(crate) mod tag_io;
pub(crate) mod take_along;
mod tags;
pub(crate) mod translator;
pub(crate) mod update;
pub mod watcher;

pub use albums::{get_album, list_albums};
pub use finding::go_on as go_on_finding;
pub use details::{edit_details, restore_details, use_file_details};
pub use filter::filter_endpoint;
pub use folders::{get_folder_tree, get_folder_songs, make_folder_playlists};
pub use playlists::{
    add_song_to_playlist, add_songs_to_playlist, answer_waiting, create_playlist, delete_playlist, delete_playlist_image,
    export_playlist, get_playlist, import_playlist, list_playlists, remove_song_from_playlist, remove_songs_from_playlist,
    playlist_covers, remove_waiting, reorder_playlist_songs, restore_waiting, serve_playlist_image, update_playlist,
    update_song_timing, upload_playlist_image,
};
pub use smart_playlists::{
    create_smart_playlist, delete_smart_playlist, get_smart_playlist, list_smart_playlists,
    resolve_smart_playlist, smart_playlist_covers, update_smart_playlist,
};
pub use songs::{album_art, bleed_thumb, create_song, delete_song, get_song, goes_with, list_songs, mark_played, song_levels, song_spectrum, song_waveform, songs_by_ids, stream_song, update_song};
pub use tags::{
    assign_tags, create_tag, delete_tag, list_tags, remove_tag, remove_tags, restore_tags, tag_songs, tidy_tags,
    undo_tagging, untag_songs,
};

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, Uri};
use axum::response::{IntoResponse, Response};
use serde::Serialize;
use std::sync::Arc;

#[derive(Serialize)]
pub struct HealthResponse {
    pub status: &'static str,
    pub database: &'static str,
    pub song_count: i64,
    pub tag_count: i64,
    pub playlist_count: i64,
    pub db_path: String,
    pub data_dir: String,
}

/// GET /api/health — without the app's token only that the server is up: any
/// page in a browser can ask. With it, the full probe (7-key body).
pub async fn health(
    State(state): State<Arc<crate::AppState>>,
    headers: HeaderMap,
    uri: Uri,
) -> Response {
    if !crate::has_token(&state, &headers, &uri) {
        return Json(serde_json::json!({"status": "ok"})).into_response();
    }
    let conn = state.conn.lock().await;
    let song_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM songs WHERE source <> 'server:0'", [], |r| r.get(0))
        .unwrap_or(0);
    let tag_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM tags", [], |r| r.get(0))
        .unwrap_or(0);
    let playlist_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM playlists", [], |r| r.get(0))
        .unwrap_or(0);

    let db_path = state
        .db_path
        .as_ref()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| aurora_core::paths::DB_PATH.to_string_lossy().into_owned());
    let data_dir = aurora_core::paths::DATA_DIR.to_string_lossy().into_owned();

    Json(HealthResponse {
        status: "ok",
        database: "connected",
        song_count,
        tag_count,
        playlist_count,
        db_path,
        data_dir,
    })
    .into_response()
}
