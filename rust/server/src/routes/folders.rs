//! Folders router — ported from the Python backend.

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;

use crate::AppState;
use super::envelope;

#[derive(Deserialize)]
pub struct FolderSongsParams {
    pub path: String,
    pub recursive: Option<bool>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

/// GET /api/folders — return the folder tree.
pub async fn get_folder_tree(
    State(state): State<Arc<AppState>>,
) -> Response {
    state.read(move |conn| {
        match aurora_core::db::queries::list_folder_tree(conn) {
            Ok((tree, total_folders, total_songs)) => envelope::ok_meta(
                serde_json::json!({ "folders": tree }),
                "ok",
                serde_json::json!({ "total_folders": total_folders, "total_songs": total_songs }),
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

/// GET /api/folders/songs — songs within a folder path.
pub async fn get_folder_songs(
    State(state): State<Arc<AppState>>,
    Query(params): Query<FolderSongsParams>,
) -> Response {
    state.read(move |conn| {
        let recursive = params.recursive.unwrap_or(false);
        let limit = params.limit.unwrap_or(500);
        let offset = params.offset.unwrap_or(0);

        match aurora_core::db::queries::list_folder_songs(
            conn,
            &params.path,
            recursive,
            limit,
            offset,
        ) {
            Ok((songs, total)) => envelope::ok_meta(
                Value::Array(songs),
                "ok",
                serde_json::json!({
                    "total": total,
                    "path": params.path,
                    "recursive": recursive,
                }),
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

#[derive(Deserialize)]
pub struct FolderPlaylistsRequest {
    pub path: String,
}

/// POST /api/folders/playlists — a playlist for every folder at or below `path`.
pub async fn make_folder_playlists(
    State(state): State<Arc<AppState>>,
    Json(req): Json<FolderPlaylistsRequest>,
) -> Response {
    use aurora_core::scanner::folder_playlists::make_folder_playlists as make;
    let made = match state.db_path.clone() {
        // reads tags from disk: off the async threads, on a connection of its own
        Some(db_path) => tokio::task::spawn_blocking(move || {
            make(&aurora_core::db::open_and_migrate(&db_path)?, &req.path)
        })
        .await
        .unwrap_or_else(|e| Err(e.into())),
        None => make(&*state.conn.lock().await, &req.path),
    };
    match made {
        Ok(created) => envelope::ok(serde_json::json!({ "created": created }), "ok").into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"detail": e.to_string()})),
        )
            .into_response(),
    }
}
