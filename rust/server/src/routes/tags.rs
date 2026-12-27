//! Tags router — ported from the Python backend.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;

use aurora_core::db::tag_tidy::{self, RemovedTag, TagChange};

use crate::AppState;
use super::envelope;

#[derive(Deserialize)]
pub struct CreateTag {
    pub name: String,
}

/// POST /api/tags — create a new tag (201). Of several with commas between them, the first new one is the answer.
pub async fn create_tag(
    State(state): State<Arc<AppState>>,
    Json(body): Json<CreateTag>,
) -> Response {
    if body.name.trim().is_empty() {
        return envelope::unprocessable("String should have at least 1 character").into_response();
    }

    let conn = state.conn.lock().await;
    match aurora_core::db::queries::create_tag(&conn, &body.name) {
        Ok((tag_id, name, created_at)) => {
            let data = serde_json::json!({
                "id": tag_id,
                "name": name,
                "song_count": 0,
                "created_at": created_at,
            });
            (StatusCode::CREATED, envelope::ok(data, "Tag created successfully")).into_response()
        }
        Err(e) => {
            let msg = e.to_string();
            if msg.contains("duplicate_tag") {
                envelope::conflict("tag with this name already exists").into_response()
            } else if msg.contains("empty_name") {
                envelope::unprocessable("String should have at least 1 character").into_response()
            } else {
                (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": msg}))).into_response()
            }
        }
    }
}

/// GET /api/tags — list all tags with song_count.
pub async fn list_tags(
    State(state): State<Arc<AppState>>,
) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::list_tags(&conn) {
        Ok((data, total)) => {
            envelope::ok_meta(Value::Array(data), "ok", serde_json::json!({"total": total})).into_response()
        }
        Err(e) => {
            eprintln!("tag list failed: {e}");
            (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": "Tag list failed"}))).into_response()
        }
    }
}

fn failed(e: anyhow::Error) -> Response {
    (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response()
}

/// GET /api/tags/tidy — every tag, and whether it only repeats a genre.
pub async fn tidy_tags(State(state): State<Arc<AppState>>) -> Response {
    let conn = state.conn.lock().await;
    match tag_tidy::tidy_list(&conn) {
        Ok(tags) => envelope::ok(serde_json::json!(tags), "ok").into_response(),
        Err(e) => failed(e),
    }
}

#[derive(Deserialize)]
pub struct RemoveTags {
    pub ids: Vec<i64>,
}

/// POST /api/tags/remove — remove many tags; answers with what undoes it.
pub async fn remove_tags(State(state): State<Arc<AppState>>, Json(body): Json<RemoveTags>) -> Response {
    let conn = state.conn.lock().await;
    match tag_tidy::remove_tags(&conn, &body.ids) {
        Ok(removed) => envelope::ok(serde_json::json!(removed), "ok").into_response(),
        Err(e) => failed(e),
    }
}

#[derive(Deserialize)]
pub struct RestoreTags {
    pub tags: Vec<RemovedTag>,
}

/// POST /api/tags/restore — the undo of `remove`.
pub async fn restore_tags(State(state): State<Arc<AppState>>, Json(body): Json<RestoreTags>) -> Response {
    let conn = state.conn.lock().await;
    match tag_tidy::restore_tags(&conn, &body.tags) {
        Ok(()) => envelope::ok(Value::Null, "ok").into_response(),
        Err(e) => failed(e),
    }
}

#[derive(Deserialize)]
pub struct TagSongs {
    pub song_ids: Vec<i64>,
    pub tag_names: Vec<String>,
}

/// POST /api/tags/songs — give many songs these tags; answers with what `untag` undoes.
pub async fn tag_songs(State(state): State<Arc<AppState>>, Json(body): Json<TagSongs>) -> Response {
    let conn = state.conn.lock().await;
    match tag_tidy::tag_songs(&conn, &body.song_ids, &body.tag_names) {
        Ok(changes) => envelope::ok(serde_json::json!(changes), "ok").into_response(),
        Err(e) => failed(e),
    }
}

#[derive(Deserialize)]
pub struct UntagSongs {
    pub song_ids: Vec<i64>,
    pub tag_ids: Vec<i64>,
}

/// POST /api/tags/songs/remove — take these tags off many songs; answers with what `restore` undoes.
pub async fn untag_songs(State(state): State<Arc<AppState>>, Json(body): Json<UntagSongs>) -> Response {
    let conn = state.conn.lock().await;
    match tag_tidy::untag_songs(&conn, &body.song_ids, &body.tag_ids) {
        Ok(changes) => envelope::ok(serde_json::json!(changes), "ok").into_response(),
        Err(e) => failed(e),
    }
}

#[derive(Deserialize)]
pub struct UndoTagging {
    pub tags: Vec<TagChange>,
}

/// POST /api/tags/untag — the undo of tagging many songs at once.
pub async fn undo_tagging(State(state): State<Arc<AppState>>, Json(body): Json<UndoTagging>) -> Response {
    let conn = state.conn.lock().await;
    match tag_tidy::undo_tagging(&conn, &body.tags) {
        Ok(()) => envelope::ok(Value::Null, "ok").into_response(),
        Err(e) => failed(e),
    }
}

/// DELETE /api/tags/{tag_id} — delete a tag.
pub async fn delete_tag(
    State(state): State<Arc<AppState>>,
    Path(tag_id): Path<i64>,
) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::delete_tag(&conn, tag_id) {
        Ok(true) => envelope::ok(Value::Null, "Tag deleted successfully").into_response(),
        Ok(false) => envelope::not_found("tag not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

#[derive(Deserialize)]
pub struct AssignTags {
    pub tag_names: Vec<String>,
}

/// POST /api/songs/{song_id}/tags — assign tags to a song.
pub async fn assign_tags(
    State(state): State<Arc<AppState>>,
    Path(song_id): Path<i64>,
    Json(body): Json<AssignTags>,
) -> Response {
    if body.tag_names.is_empty() {
        return envelope::unprocessable("List should have at least 1 item after validation, not 0").into_response();
    }

    let conn = state.conn.lock().await;
    match aurora_core::db::queries::assign_tags(&conn, song_id, &body.tag_names) {
        Ok(true) => {
            // Fetch updated song
            match aurora_core::db::queries::get_song(&conn, song_id) {
                Ok(Some(song)) => envelope::ok(song, "ok").into_response(),
                Ok(None) => envelope::not_found("Song not found").into_response(),
                Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
            }
        }
        Ok(false) => envelope::not_found("Song not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

/// DELETE /api/songs/{song_id}/tags/{tag_id} — remove a tag from a song.
pub async fn remove_tag(
    State(state): State<Arc<AppState>>,
    Path((song_id, tag_id)): Path<(i64, i64)>,
) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::remove_tag(&conn, song_id, tag_id) {
        Ok(()) => {
            // Fetch updated song
            match aurora_core::db::queries::get_song(&conn, song_id) {
                Ok(Some(song)) => envelope::ok(song, "ok").into_response(),
                Ok(None) => envelope::not_found("Song not found").into_response(),
                Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
            }
        }
        Err(e) => {
            let msg = e.to_string();
            if msg.contains("song_not_found") {
                envelope::not_found("Song not found").into_response()
            } else if msg.contains("tag_not_found") {
                envelope::not_found("Tag not found").into_response()
            } else if msg.contains("link_not_found") {
                envelope::not_found("Song-tag link not found").into_response()
            } else {
                (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": msg}))).into_response()
            }
        }
    }
}
