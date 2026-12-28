//! Albums router — ported from the Python backend.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::Value;
use std::sync::Arc;

use crate::AppState;
use super::envelope;

#[derive(serde::Deserialize)]
pub struct AlbumsQuery {
    /// Only the ids of each album's songs: what playing many albums needs.
    #[serde(default)]
    song_ids: bool,
}

/// GET /api/albums — list all albums with aggregated metadata, or with `?song_ids=true` the songs of each.
pub async fn list_albums(
    State(state): State<Arc<AppState>>,
    Query(query): Query<AlbumsQuery>,
) -> Response {
    state.read(move |conn| {
        let albums = if query.song_ids {
            aurora_core::db::queries::list_album_song_ids(conn)
        } else {
            aurora_core::db::queries::list_albums(conn)
        };
        match albums {
            Ok((data, total)) => envelope::ok_meta(
                Value::Array(data),
                "ok",
                serde_json::json!({ "total": total }),
            )
            .into_response(),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"detail": e.to_string()})),
            )
                .into_response(),
        }
    }).await
}

#[derive(serde::Deserialize)]
pub struct AlbumQuery {
    /// The artist `GET /api/albums` names the album with: two albums can share a name.
    artist: Option<String>,
}

/// GET /api/albums/{album_name}?artist= — songs in an album.
pub async fn get_album(
    State(state): State<Arc<AppState>>,
    Path(album_name): Path<String>,
    Query(query): Query<AlbumQuery>,
) -> Response {
    state.read(move |conn| {
        match aurora_core::db::queries::get_album_songs(conn, &album_name, query.artist.as_deref()) {
            Ok((album_artist, songs)) => {
                if songs.is_empty() {
                    return envelope::not_found("Album not found").into_response();
                }
                let mut data = serde_json::json!({
                    "album_name": album_name,
                    "songs": songs,
                });
                // said only where an artist was asked for
                if let Some(artist) = album_artist {
                    data["album_artist"] = artist.into();
                }
                envelope::ok(data, "ok").into_response()
            }
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"detail": e.to_string()})),
            )
                .into_response(),
        }
    }).await
}
