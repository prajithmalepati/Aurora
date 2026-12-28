//! The library index route.

use std::sync::Arc;

use aurora_core::db::library_index::{LibraryIndex, library_index};
use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use serde::Serialize;

use crate::AppState;

#[derive(Serialize)]
struct Envelope {
    data: LibraryIndex,
    message: &'static str,
}

/// GET /api/library/index
/// Every song that is not missing, as columns, plus tag and playlist names.
async fn index(State(state): State<Arc<AppState>>) -> Response {
    state.read(|conn| match library_index(conn) {
        Ok(data) => Json(Envelope {
            data,
            message: "ok",
        })
        .into_response(),
        Err(e) => {
            eprintln!("library index failed: {e}");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"detail": "Library index failed"})),
            )
                .into_response()
        }
    })
    .await
}

/// Routes owned by this module, merged into the API router.
pub(crate) fn router() -> axum::Router<Arc<AppState>> {
    axum::Router::new().route("/api/library/index", get(index))
}
