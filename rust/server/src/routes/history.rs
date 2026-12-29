//! Play history routes.

use std::sync::Arc;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;

use super::envelope;
use crate::AppState;

#[derive(Deserialize)]
struct HistoryParams {
    before: Option<i64>,
    limit: Option<i64>,
}

/// GET /api/history — newest-first play events, keyset-paginated by started_at.
async fn get_history(
    State(state): State<Arc<AppState>>,
    Query(p): Query<HistoryParams>,
) -> Response {
    let limit = p.limit.unwrap_or(50);
    if !(1..=200).contains(&limit) {
        return envelope::bad_request("limit must be between 1 and 200").into_response();
    }
    let conn = state.conn.lock().await;
    match aurora_core::db::history::list_history(&conn, p.before, limit) {
        Ok(entries) => {
            let next_before = entries.last().map(|e| e.started_at);
            let data: Vec<_> = entries
                .into_iter()
                .map(|e| {
                    serde_json::json!({
                        "play_event_id": e.play_event_id,
                        "started_at": e.started_at,
                        "listened_ms": e.listened_ms,
                        "song": e.song,
                    })
                })
                .collect();
            envelope::ok_meta(
                serde_json::Value::Array(data),
                "ok",
                serde_json::json!({ "next_before": next_before }),
            )
            .into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"detail": e.to_string()})),
        )
            .into_response(),
    }
}

/// Routes owned by this module, merged into the API router.
pub(crate) fn router() -> axum::Router<Arc<AppState>> {
    axum::Router::new()
        .route("/api/history", axum::routing::get(get_history))
        .route(
            "/api/smart-playlists/starter",
            axum::routing::post(super::smart_playlists::create_starter_smart_playlists),
        )
}
