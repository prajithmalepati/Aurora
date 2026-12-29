//! Tag export and import routes.
//!
//! GET  /api/tags/export          download every tagged song's tags as JSON
//! POST /api/tags/import          apply a tag document (adds only)
//! POST /api/tags/import?dry_run=1 preview the same plan without writing

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Json;
use serde::Deserialize;

use super::envelope;
use crate::AppState;

const IMPORT_BODY_LIMIT: usize = 20 * 1024 * 1024;

/// Routes owned by this module, merged into the API router.
pub(crate) fn router() -> axum::Router<Arc<AppState>> {
    axum::Router::new()
        .route("/api/tags/export", get(export_tags))
        .route(
            "/api/tags/import",
            post(import_tags).layer(DefaultBodyLimit::max(IMPORT_BODY_LIMIT)),
        )
}

fn server_error(e: impl std::fmt::Display) -> Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(serde_json::json!({"detail": e.to_string()})),
    )
        .into_response()
}

async fn export_tags(State(state): State<Arc<AppState>>) -> Response {
    let conn = state.conn.lock().await;
    let doc = match aurora_core::db::tag_io::export_tags(&conn) {
        Ok(d) => d,
        Err(e) => return server_error(e),
    };
    drop(conn);
    let date: String = doc.exported_at.chars().take(10).collect();
    let body = match serde_json::to_vec_pretty(&doc) {
        Ok(b) => b,
        Err(e) => return server_error(e),
    };
    (
        [
            (header::CONTENT_TYPE, "application/json".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"aurora-tags-{date}.json\""),
            ),
        ],
        body,
    )
        .into_response()
}

#[derive(Deserialize)]
struct ImportParams {
    dry_run: Option<String>,
}

async fn import_tags(
    State(state): State<Arc<AppState>>,
    Query(params): Query<ImportParams>,
    body: Bytes,
) -> Response {
    let dry_run = matches!(params.dry_run.as_deref(), Some("1" | "true"));
    let doc: aurora_core::db::tag_io::TagDocument = match serde_json::from_slice(&body) {
        Ok(d) => d,
        Err(e) => {
            return envelope::bad_request(&format!("Not a valid Aurora tags file: {e}"))
                .into_response()
        }
    };
    if let Err(e) = aurora_core::db::tag_io::validate(&doc) {
        return envelope::bad_request(&e.to_string()).into_response();
    }
    let conn = state.conn.lock().await;
    let result = if dry_run {
        aurora_core::db::tag_io::preview_import(&conn, &doc)
    } else {
        aurora_core::db::tag_io::apply_import(&conn, &doc)
    };
    match result {
        Ok(summary) => Json(summary).into_response(),
        Err(e) => server_error(e),
    }
}
