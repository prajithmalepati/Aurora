//! Filter router — ported from backend/app/routers/filter.py.

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::Value;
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
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::filter_songs(&conn, &body.query) {
        Ok(results) => {
            let total = results.len();
            let meta = serde_json::json!({
                "total": total,
                "query": body.query,
            });
            envelope::ok_meta(Value::Array(results), "ok", meta).into_response()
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
}
