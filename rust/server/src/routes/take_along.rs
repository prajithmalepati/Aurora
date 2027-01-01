//! The library file: everything the listener made in Aurora, for another device or to be safe.
//!
//! GET  /api/library/file           the file
//! POST /api/library/file?look=true what bringing a file in would add
//! POST /api/library/file           brings it in

use std::sync::Arc;

use aurora_core::db::take_along::{self, Document};
use axum::Json;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;

use super::envelope;
use crate::AppState;

/// Years of listening to a large library.
const LARGEST: usize = 256 * 1024 * 1024;

/// Routes owned by this module, merged into the API router.
pub(crate) fn router() -> axum::Router<Arc<AppState>> {
    use axum::routing::get;
    axum::Router::new().route("/api/library/file", get(save).post(open).layer(DefaultBodyLimit::max(LARGEST)))
}

async fn save(State(state): State<Arc<AppState>>) -> Response {
    state
        .read(|conn| match take_along::pack(conn) {
            Ok(doc) => Json(doc).into_response(),
            Err(e) => {
                eprintln!("the library file failed: {e}");
                (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": "The library could not be read"}))).into_response()
            }
        })
        .await
}

#[derive(Deserialize)]
struct How {
    #[serde(default)]
    look: bool,
}

async fn open(State(state): State<Arc<AppState>>, Query(how): Query<How>, body: Bytes) -> Response {
    let Ok(doc) = serde_json::from_slice::<Document>(&body) else {
        return envelope::bad_request("This is not a library file of Aurora").into_response();
    };
    let conn = state.conn.lock().await;
    match take_along::unpack(&conn, &doc, how.look) {
        Ok(added) => envelope::ok(serde_json::json!(added), "ok").into_response(),
        Err(e) if e.is::<take_along::Refused>() => envelope::bad_request(&e.to_string()).into_response(),
        Err(e) => {
            eprintln!("the library file did not come in: {e}");
            (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": "The file could not be brought in. Nothing was changed"}))).into_response()
        }
    }
}
