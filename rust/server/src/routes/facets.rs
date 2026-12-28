//! Facet (distinct value) routes.

use std::sync::Arc;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Json;
use serde::Deserialize;
use serde_json::Value;

use super::envelope;
use crate::AppState;

#[derive(Deserialize)]
pub(crate) struct FacetParams {
    pub field: Option<String>,
}

/// GET /api/facets?field=genre|artist|albumartist|album|format|year
/// Distinct values with song counts, most common first.
async fn facets(State(state): State<Arc<AppState>>, Query(params): Query<FacetParams>) -> Response {
    let field = params.field.unwrap_or_default();
    if !aurora_core::filter::facets::is_facet_field(&field) {
        return envelope::bad_request(
            "Unknown facet field: use genre, artist, albumartist, album, format or year",
        )
        .into_response();
    }
    let conn = state.conn.lock().await;
    match aurora_core::filter::facets::facet_values(&conn, &field) {
        Ok(rows) => Json(serde_json::json!({ "data": Value::Array(rows) })).into_response(),
        Err(e) => {
            eprintln!("facets failed: {e:#}");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"detail": "Facet query failed"})),
            )
                .into_response()
        }
    }
}

/// Routes owned by this module, merged into the API router.
pub(crate) fn router() -> axum::Router<Arc<AppState>> {
    axum::Router::new().route("/api/facets", get(facets))
}
