//! The routes behind "Playlists from folders".
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::Arc;
use tokio::sync::Mutex;
use tower::ServiceExt;

use aurora_server::AppState;

fn app() -> axum::Router {
    aurora_server::build_router(Arc::new(AppState {
        conn: Mutex::new(aurora_core::db::open_memory().unwrap()),
        db_path: None,
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    }))
}

async fn send(app: &axum::Router, method: &str, uri: &str, body: Value) -> Value {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(status, StatusCode::OK, "{uri}: {}", String::from_utf8_lossy(&bytes));
    serde_json::from_slice(&bytes).unwrap()
}

fn library(files: &[&str]) -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    for file in files {
        let path = root.path().join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, aurora_core::scanner::db::create_minimal_wav()).unwrap();
    }
    root
}

async fn names(app: &axum::Router) -> Vec<String> {
    let list = send(app, "GET", "/api/playlists", Value::Null).await;
    list["data"].as_array().unwrap().iter().map(|p| p["name"].as_str().unwrap().into()).collect()
}

/// The one watched folder, as the window hears of it.
async fn watched_folder(app: &axum::Router) -> Value {
    send(app, "GET", "/api/watch", Value::Null).await["data"][0].take()
}

fn text(path: &Path) -> &str {
    path.to_str().unwrap()
}

#[tokio::test]
async fn the_song_folders_are_counted_and_scanned_into_playlists() {
    let app = app();
    let root = library(&["A/a.wav", "B/b.wav", "B/c.wav", "empty/readme.txt"]);
    let folder = text(root.path());

    let count = send(&app, "POST", "/api/scan/folders", json!({ "folder_path": folder })).await;
    assert_eq!(count["data"]["folders"], 2);
    assert!(names(&app).await.is_empty(), "counting imports nothing");

    let body = json!({ "folder_path": folder, "folder_playlists": true });
    send(&app, "POST", "/api/scan", body).await;
    assert_eq!(names(&app).await, ["A", "B"]);
}

#[tokio::test]
async fn an_imported_folder_is_made_into_playlists() {
    let app = app();
    let root = library(&["A/a.wav", "B/b.wav"]);
    send(&app, "POST", "/api/scan", json!({ "folder_path": text(root.path()) })).await;
    let tree = root.path().canonicalize().unwrap().join("A");
    let path = aurora_core::paths::normalize_path(text(&tree));

    let made = send(&app, "POST", "/api/folders/playlists", json!({ "path": path })).await;

    assert_eq!(made["data"]["created"], 1);
    assert_eq!(names(&app).await, ["A"]);
}

#[tokio::test]
async fn a_watched_folder_remembers_that_it_wants_folder_playlists() {
    let app = app();
    let root = library(&["Old/o.wav"]);
    let folder = text(root.path());
    send(&app, "POST", "/api/scan", json!({ "folder_path": folder })).await;
    // watched first without, then asked for again with
    let watched = send(&app, "POST", "/api/watch", json!({ "path": folder })).await;
    assert_eq!(watched_folder(&app).await["folder_playlists"], json!(false));
    send(&app, "POST", "/api/watch", json!({ "path": folder, "folder_playlists": true })).await;
    assert_eq!(watched_folder(&app).await["folder_playlists"], json!(true));
    let id = watched["data"]["id"].as_i64().unwrap();

    std::fs::create_dir(root.path().join("New")).unwrap();
    std::fs::write(root.path().join("New/n.wav"), aurora_core::scanner::db::create_minimal_wav()).unwrap();
    send(&app, "POST", &format!("/api/watch/{id}/scan"), json!({})).await;

    assert_eq!(names(&app).await, ["New"]);
}

#[tokio::test]
async fn the_wish_of_a_watched_folder_is_turned_on_with_its_playlists_and_off_without_them() {
    let app = app();
    let root = library(&["A/a.wav"]);
    let folder = text(root.path());
    send(&app, "POST", "/api/scan", json!({ "folder_path": folder })).await;
    send(&app, "POST", "/api/watch", json!({ "path": folder })).await;
    let stored = watched_folder(&app).await["folder_path"].as_str().unwrap().to_string();

    // the window writes a Windows path with forward slashes
    let made = send(&app, "POST", "/api/folders/playlists", json!({ "path": stored.replace('\\', "/") })).await;
    assert_eq!(made["data"]["created"], 1);
    assert_eq!(watched_folder(&app).await["folder_playlists"], json!(true));

    send(&app, "POST", "/api/watch", json!({ "path": stored, "folder_playlists": false })).await;
    assert_eq!(watched_folder(&app).await["folder_playlists"], json!(false));
    assert_eq!(names(&app).await, ["A"]);
}
