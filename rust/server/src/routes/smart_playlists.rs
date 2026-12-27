//! Smart playlist definitions router — G3/B2.
//!
//! New `/api/smart-playlists` route family. Does NOT modify any legacy
//! `/api/playlists` responses.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;

use aurora_core::db::queries::PlaylistError;
use crate::AppState;
use super::envelope;

// ── Request types ────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct CreateSmartPlaylist {
    pub name: String,
    pub color: Option<String>,
    pub emoji: Option<String>,
    pub query: String,
}

#[derive(Deserialize)]
pub struct UpdateSmartPlaylist {
    pub name: Option<String>,
    /// absent = keep; null = clear
    #[serde(default, deserialize_with = "given")]
    pub color: Option<Option<String>>,
    #[serde(default, deserialize_with = "given")]
    pub emoji: Option<Option<String>>,
    pub query: Option<String>,
}

/// A key that is there, also with null. serde alone takes null for absent.
fn given<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::deserialize(d).map(Some)
}

/// Optional paging for `GET /api/smart-playlists/{id}/songs`. With none of
/// these present the response is the unpaged, title-ordered list.
#[derive(Deserialize, Default)]
pub struct ResolveParams {
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub sort: Option<String>,
    pub order: Option<String>,
}

impl ResolveParams {
    fn is_paged(&self) -> bool {
        self.limit.is_some() || self.offset.is_some() || self.sort.is_some() || self.order.is_some()
    }
}

// ── Handlers ─────────────────────────────────────────────────────────

/// POST /api/smart-playlists — atomically create a smart playlist.
pub async fn create_smart_playlist(
    State(state): State<Arc<AppState>>,
    Json(body): Json<CreateSmartPlaylist>,
) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::create_smart_playlist(
        &conn,
        &body.name,
        body.color.as_deref(),
        body.emoji.as_deref(),
        &body.query,
    ) {
        Ok(id) => {
            // Fetch the created definition to return it
            match aurora_core::db::queries::get_smart_playlist(&conn, id) {
                Ok(Some(data)) => (StatusCode::CREATED, envelope::ok(data, "created")).into_response(),
                Ok(None) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": "created but not found"}))).into_response(),
                Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
            }
        }
        Err(PlaylistError::EmptyName) => envelope::unprocessable("Name cannot be empty").into_response(),
        Err(PlaylistError::InvalidQuery(detail)) => {
            envelope::unprocessable(&format!("Invalid query: {detail}")).into_response()
        }
        Err(PlaylistError::DuplicateName) => {
            envelope::conflict("A playlist with this name already exists").into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

/// GET /api/smart-playlists — list all smart playlist definitions.
pub async fn list_smart_playlists(
    State(state): State<Arc<AppState>>,
) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::list_smart_playlists(&conn) {
        Ok(playlists) => {
            let total = playlists.len() as i64;
            envelope::ok_meta(Value::Array(playlists), "ok", serde_json::json!({ "total": total })).into_response()
        }
        Err(e) => {
            (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({ "detail": e.to_string() }))).into_response()
        }
    }
}

/// GET /api/smart-playlists/{id} — get one smart playlist definition.
pub async fn get_smart_playlist(
    State(state): State<Arc<AppState>>,
    Path(playlist_id): Path<i64>,
) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::get_smart_playlist(&conn, playlist_id) {
        Ok(Some(data)) => envelope::ok(data, "ok").into_response(),
        Ok(None) => envelope::not_found("Smart playlist not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

/// PUT /api/smart-playlists/{id} — update a smart playlist definition.
pub async fn update_smart_playlist(
    State(state): State<Arc<AppState>>,
    Path(playlist_id): Path<i64>,
    Json(body): Json<UpdateSmartPlaylist>,
) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::update_smart_playlist(
        &conn,
        playlist_id,
        body.name.as_deref(),
        body.color.as_ref().map(|c| c.as_deref()),
        body.emoji.as_ref().map(|e| e.as_deref()),
        body.query.as_deref(),
    ) {
        Ok(true) => {
            // Fetch and return the updated definition
            match aurora_core::db::queries::get_smart_playlist(&conn, playlist_id) {
                Ok(Some(data)) => envelope::ok(data, "updated").into_response(),
                Ok(None) => envelope::not_found("Smart playlist not found").into_response(),
                Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
            }
        }
        Ok(false) => envelope::not_found("Smart playlist not found").into_response(),
        Err(PlaylistError::EmptyName) => envelope::bad_request("Name cannot be empty").into_response(),
        Err(PlaylistError::InvalidQuery(detail)) => {
            envelope::unprocessable(&format!("Invalid query: {detail}")).into_response()
        }
        Err(PlaylistError::DuplicateName) => {
            envelope::conflict("A playlist with this name already exists").into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

/// DELETE /api/smart-playlists/{id} — delete a smart playlist.
pub async fn delete_smart_playlist(
    State(state): State<Arc<AppState>>,
    Path(playlist_id): Path<i64>,
) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::delete_smart_playlist(&conn, playlist_id) {
        Ok(true) => envelope::ok(serde_json::json!({"deleted": true}), "deleted").into_response(),
        Ok(false) => envelope::not_found("Smart playlist not found").into_response(),
        Err(PlaylistError::IsManual) => {
            envelope::not_found("Cannot delete a manual playlist via smart playlist endpoint").into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

/// GET /api/smart-playlists/{id}/songs — resolve a smart playlist's songs dynamically.
/// F3: pre-validate the stored query before calling resolve to avoid leaking
/// FilterError details (erased into anyhow by queries::resolve_smart_playlist).
pub async fn resolve_smart_playlist(
    State(state): State<Arc<AppState>>,
    Path(playlist_id): Path<i64>,
    Query(params): Query<ResolveParams>,
) -> Response {
    state.read(move |conn| {
        // Step 1: load definition (not resolve) to validate the query first
        match aurora_core::db::queries::get_smart_playlist(conn, playlist_id) {
            Ok(None) => envelope::not_found("Smart playlist not found").into_response(),
            Err(_) => {
                (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({
                    "detail": "Unable to resolve smart playlist"
                }))).into_response()
            }
            Ok(Some(def)) => {
                // Step 2: validate the stored query is parseable
                let query = def.get("query").and_then(|v| v.as_str()).unwrap_or("");
                if aurora_core::filter::parse(query).is_err() {
                    return (StatusCode::BAD_REQUEST, Json(serde_json::json!({
                        "detail": "Smart playlist query is invalid"
                    }))).into_response();
                }
                if params.is_paged() {
                    let page = aurora_core::db::queries::FilterPage {
                        limit: params.limit.unwrap_or(50).clamp(1, 1000),
                        offset: params.offset.unwrap_or(0).max(0),
                        sort: params.sort.as_deref().unwrap_or("title"),
                        order: params.order.as_deref().unwrap_or("asc"),
                    };
                    return match aurora_core::db::queries::resolve_smart_playlist_page(
                        conn,
                        playlist_id,
                        &page,
                    ) {
                        Ok(Some((songs, total))) => envelope::ok_meta(
                            Value::Array(songs),
                            "ok",
                            serde_json::json!({
                                "total": total,
                                "limit": page.limit,
                                "offset": page.offset,
                            }),
                        )
                        .into_response(),
                        Ok(None) => envelope::not_found("Smart playlist not found").into_response(),
                        Err(e) => {
                            eprintln!("smart playlist page failed: {e:#}");
                            (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({
                                "detail": "Unable to resolve smart playlist"
                            }))).into_response()
                        }
                    };
                }
                // Step 3: resolve — map ALL remaining errors to a fixed 500
                match aurora_core::db::queries::resolve_smart_playlist(conn, playlist_id) {
                    Ok(Some(songs)) => {
                        envelope::written(&songs.json, Some(&serde_json::json!({ "total": songs.count })))
                    }
                    Ok(None) => envelope::not_found("Smart playlist not found").into_response(),
                    Err(_) => {
                        (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({
                            "detail": "Unable to resolve smart playlist"
                        }))).into_response()
                    }
                }
            }
        }
    }).await
}

/// GET /api/smart-playlists/{id}/covers — the first songs whose covers differ, for its picture in the side bar.
pub async fn smart_playlist_covers(State(state): State<Arc<AppState>>, Path(playlist_id): Path<i64>) -> Response {
    state.read(move |conn| {
        match aurora_core::db::first_covers::of_smart_playlist(conn, playlist_id) {
            Ok(Some(covers)) => envelope::ok(covers.into(), "ok").into_response(),
            Ok(None) => envelope::not_found("Smart playlist not found").into_response(),
            // what is wrong with a rule is told on its own page
            Err(_) => envelope::bad_request("Unable to resolve smart playlist").into_response(),
        }
    }).await
}

const STARTERS: [(&str, &str); 4] = [
    ("Recently added", "added:<30d"),
    ("Never played", "last_played:never"),
    ("Most played", "played:>=10"),
    ("Forgotten favourites", "played:>5 AND last_played:>90d"),
];

/// POST /api/smart-playlists/starter — create the starter smart playlists,
/// skipping any whose name is already taken. Returns the created ones.
pub async fn create_starter_smart_playlists(State(state): State<Arc<AppState>>) -> Response {
    let conn = state.conn.lock().await;
    let mut created = Vec::new();
    for (name, query) in STARTERS {
        match aurora_core::db::queries::create_smart_playlist(&conn, name, None, None, query) {
            Ok(id) => match aurora_core::db::queries::get_smart_playlist(&conn, id) {
                Ok(Some(data)) => created.push(data),
                Ok(None) => {}
                Err(e) => return internal(e.to_string()),
            },
            Err(PlaylistError::DuplicateName) => {}
            Err(e) => return internal(format!("{e:?}")),
        }
    }
    (StatusCode::CREATED, envelope::ok(Value::Array(created), "created")).into_response()
}

fn internal(detail: String) -> Response {
    (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": detail}))).into_response()
}
