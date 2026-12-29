//! The files that lyrics are translated with: `/api/translator`.

use std::path::{Path as FsPath, PathBuf};
use std::sync::Arc;

use axum::Json;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde_json::json;
use tokio_util::io::ReaderStream;

use super::envelope;
use crate::AppState;
use crate::translator;

pub(crate) fn router() -> axum::Router<Arc<AppState>> {
    axum::Router::new()
        .route("/api/translator", get(show))
        .route("/api/translator/engine", get(engine))
        .route("/api/translator/{id}", post(load).delete(remove))
        .route("/api/translator/{id}/files/{kind}", get(file))
}

fn failed(what: &str) -> Response {
    (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"detail": what}))).into_response()
}

fn data_folder(state: &AppState) -> Option<&FsPath> {
    state.db_path.as_deref()?.parent()
}

const NO_FOLDER: &str = "There is no data folder";
const UNKNOWN: &str = "Aurora does not translate this language";
const NOT_HERE: &str = "This file is not here";

/// GET /api/translator — the languages, and how far each has come.
async fn show(State(state): State<Arc<AppState>>) -> Response {
    match data_folder(&state) {
        Some(data) => envelope::ok(json!(state.addon_state.translator.status(data)), "ok").into_response(),
        None => failed(NO_FOLDER),
    }
}

/// POST /api/translator/{id} — download a language. Answers at once.
async fn load(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> Response {
    let Some(data) = data_folder(&state) else { return failed(NO_FOLDER) };
    let Some(language) = state.addon_state.translator.language(&id) else {
        return envelope::not_found(UNKNOWN).into_response();
    };
    translator::start(&state.addon_state, data, language).await;
    show(State(state)).await
}

/// DELETE /api/translator/{id} — stop the download of a language, or remove its files.
async fn remove(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> Response {
    let Some(data) = data_folder(&state).map(FsPath::to_path_buf) else { return failed(NO_FOLDER) };
    let Some(language) = state.addon_state.translator.language(&id) else {
        return envelope::not_found(UNKNOWN).into_response();
    };
    let addons = state.addon_state.clone();
    // a task of its own: it goes to its end also when the window does not wait for the answer
    let removed = tokio::spawn(async move { translator::remove(&addons, &data, language).await }).await;
    match removed {
        Ok(Ok(())) => show(State(state)).await,
        _ => failed("The files could not be removed"),
    }
}

/// GET /api/translator/engine
async fn engine(State(state): State<Arc<AppState>>) -> Response {
    let path = data_folder(&state).and_then(|data| state.addon_state.translator.engine(data));
    send(path, "application/wasm").await
}

/// GET /api/translator/{id}/files/{kind}
async fn file(State(state): State<Arc<AppState>>, Path((id, kind)): Path<(String, String)>) -> Response {
    let path = data_folder(&state).and_then(|data| state.addon_state.translator.file(data, &id, &kind));
    send(path, "application/octet-stream").await
}

async fn send(path: Option<PathBuf>, content_type: &'static str) -> Response {
    let Some(path) = path else { return envelope::not_found(NOT_HERE).into_response() };
    let Ok(file) = tokio::fs::File::open(path).await else { return envelope::not_found(NOT_HERE).into_response() };
    let Ok(facts) = file.metadata().await else { return failed("The file could not be read") };
    let headers = [
        (header::CONTENT_TYPE, content_type.to_string()),
        (header::CONTENT_LENGTH, facts.len().to_string()),
        // a second copy in the browser's cache would stay when the language is removed
        (header::CACHE_CONTROL, "no-store".to_string()),
    ];
    (headers, Body::from_stream(ReaderStream::with_capacity(file, 256 * 1024))).into_response()
}
