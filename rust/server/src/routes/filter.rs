//! Filter router — ported from the Python backend.

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use std::sync::Arc;

use crate::AppState;
use super::envelope;

#[derive(Deserialize)]
pub struct FilterRequest {
    pub query: String,
}

/// POST /api/filter — run a boolean tag query.
pub async fn filter_endpoint(
    State(state): State<Arc<AppState>>,
    Json(body): Json<FilterRequest>,
) -> Response {
    state.read(move |conn| {
        match aurora_core::db::queries::filter_songs_written(conn, &body.query) {
            Ok(results) => {
                let total = results.count;
                let meta = serde_json::json!({
                    "total": total,
                    "query": body.query,
                });
                envelope::written(&results.json, Some(&meta))
            }
            Err(e) => {
                if e.downcast_ref::<aurora_core::filter::FilterError>().is_some() {
                    // Query parse errors are the caller's: 400 with the engine's message.
                    envelope::bad_request(&e.to_string()).into_response()
                } else {
                    eprintln!("filter failed: {e:#}");
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(serde_json::json!({"detail": "Filter failed"})),
                    )
                        .into_response()
                }
            }
        }
    }).await
}
