//! What is asked of the library as a whole.

use std::sync::Arc;

use aurora_core::db::first_covers;
use aurora_core::db::library_index::{LibraryIndex, library_index};
use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use serde::Serialize;

use super::envelope;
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

/// As many as lie on the ground at once.
const ON_THE_GROUND: usize = 256;

/// GET /api/library/covers — songs from all over the library whose covers differ, for the ground.
async fn covers(State(state): State<Arc<AppState>>) -> Response {
    state.read(|conn| match first_covers::of_library(conn, ON_THE_GROUND) {
        Ok(covers) => envelope::ok(covers.into(), "ok").into_response(),
        Err(e) => {
            eprintln!("library covers failed: {e}");
            (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": "Library covers failed"}))).into_response()
        }
    })
    .await
}

/// Routes owned by this module, merged into the API router.
pub(crate) fn router() -> axum::Router<Arc<AppState>> {
    axum::Router::new().route("/api/library/index", get(index)).route("/api/library/covers", get(covers))
}
