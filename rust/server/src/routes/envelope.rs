//! Response envelope helpers.
//!
//! Success: `{ "data": <...>, "message": "ok", "meta": {...} }`
//! Error:   `{ "detail": <...> }`

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::Value;

/// Success envelope with data + message. No meta.
pub fn ok(data: Value, message: &str) -> Json<Value> {
    Json(wrapped(data, message))
}

/// `json!` would copy all of `data`: with a long list that took as long as reading it.
fn wrapped(data: Value, message: &str) -> Value {
    let mut answer = serde_json::Map::new();
    answer.insert("data".into(), data);
    answer.insert("message".into(), message.into());
    Value::Object(answer)
}

/// The same for data that is JSON already.
pub fn written(data: &[u8], meta: Option<&Value>) -> Response {
    let mut body = Vec::with_capacity(data.len() + 256);
    body.extend_from_slice(b"{\"data\":");
    body.extend_from_slice(data);
    body.extend_from_slice(b",\"message\":\"ok\"");
    if let Some(meta) = meta {
        body.extend_from_slice(format!(",\"meta\":{meta}").as_bytes());
    }
    body.push(b'}');
    ([(axum::http::header::CONTENT_TYPE, "application/json")], body).into_response()
}

/// Success envelope with data + message + meta.
pub fn ok_meta(data: Value, message: &str, meta: Value) -> Json<Value> {
    let mut answer = wrapped(data, message);
    answer["meta"] = meta;
    Json(answer)
}

/// 404 JSON response.
pub fn not_found(detail: &str) -> (StatusCode, Json<Value>) {
    (StatusCode::NOT_FOUND, Json(serde_json::json!({"detail": detail})))
}

/// 409 JSON response.
pub fn conflict(detail: &str) -> (StatusCode, Json<Value>) {
    (StatusCode::CONFLICT, Json(serde_json::json!({"detail": detail})))
}

/// 422 JSON response — Rust's own validation format (not Pydantic's).
/// Documented as a Gate-2 exception: status matches, body format differs.
pub fn unprocessable(detail: &str) -> (StatusCode, Json<Value>) {
    (
        StatusCode::UNPROCESSABLE_ENTITY,
        Json(serde_json::json!({"detail": detail})),
    )
}

/// 400 JSON response.
pub fn bad_request(detail: &str) -> (StatusCode, Json<Value>) {
    (StatusCode::BAD_REQUEST, Json(serde_json::json!({"detail": detail})))
}

/// 403 JSON response.
pub fn forbidden(detail: &str) -> (StatusCode, Json<Value>) {
    (StatusCode::FORBIDDEN, Json(serde_json::json!({"detail": detail})))
}

/// 502 JSON response.
#[allow(dead_code)]
pub fn bad_gateway(detail: &str) -> (StatusCode, Json<Value>) {
    (StatusCode::BAD_GATEWAY, Json(serde_json::json!({"detail": detail})))
}

/// Generic error response — maps anyhow errors to 500.
#[allow(dead_code)]
pub struct AppError(pub anyhow::Error);

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let body = serde_json::json!({"detail": self.0.to_string()});
        (StatusCode::INTERNAL_SERVER_ERROR, Json(body)).into_response()
    }
}

impl<E> From<E> for AppError
where
    E: Into<anyhow::Error>,
{
    fn from(err: E) -> Self {
        Self(err.into())
    }
}
