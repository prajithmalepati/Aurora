//! What `GET /api/watch` says about each folder.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::Arc;
use tokio::sync::Mutex;
use tower::ServiceExt;

use aurora_server::AppState;

fn app() -> (axum::Router, Arc<AppState>) {
    let state = Arc::new(AppState {
        conn: Mutex::new(aurora_core::db::open_memory().unwrap()),
        db_path: None,
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    });
    (aurora_server::build_router(state.clone()), state)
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

async fn import(app: &axum::Router, folder: &Path) {
    send(app, "POST", "/api/scan", json!({ "folder_path": folder.to_str().unwrap() })).await;
}

async fn watch(app: &axum::Router, folder: &Path) -> i64 {
    let added = send(app, "POST", "/api/watch", json!({ "path": folder.to_str().unwrap() })).await;
    added["data"]["id"].as_i64().unwrap()
}

async fn folder(app: &axum::Router, id: i64) -> Value {
    let list = send(app, "GET", "/api/watch", Value::Null).await;
    list["data"].as_array().unwrap().iter().find(|f| f["id"] == id).unwrap().clone()
}

/// Rows as they would be stored, for paths this machine cannot make on disk.
async fn stored(state: &AppState, folder: &str, files: &[&str]) -> i64 {
    let conn = state.conn.lock().await;
    for (n, file) in files.iter().enumerate() {
        conn.execute(
            "INSERT INTO songs (title, artist, created_at, updated_at, file_path) VALUES (?1, 'a', '', '', ?2)",
            aurora_core::rusqlite::params![format!("{folder}{n}"), file],
        )
        .unwrap();
    }
    aurora_core::db::queries::insert_watched_folder(&conn, folder).unwrap()
}

#[tokio::test]
async fn a_folder_counts_its_songs_and_those_below_it() {
    let (app, _) = app();
    let root = library(&["rock/a.wav", "rock/live/b.wav", "rock2/c.wav"]);
    import(&app, root.path()).await;
    let id = watch(&app, &root.path().join("rock")).await;

    let rock = folder(&app, id).await;

    assert_eq!(rock["exists"], true);
    assert_eq!(rock["song_count"], 2);
    assert_eq!(rock["last_scan_at"], Value::Null);
    assert_eq!(rock["is_active"], true);
}

#[tokio::test]
async fn the_time_of_the_last_import_is_given() {
    let (app, _) = app();
    let root = library(&["a.wav"]);
    let id = watch(&app, root.path()).await;
    import(&app, root.path()).await;

    let scanned = folder(&app, id).await;

    assert!(scanned["last_scan_at"].as_str().unwrap().ends_with("+00:00"));
    assert_eq!(scanned["song_count"], 1);
}

#[tokio::test]
async fn a_folder_without_songs_counts_none() {
    let (app, _) = app();
    let root = library(&[]);
    let id = watch(&app, root.path()).await;

    let empty = folder(&app, id).await;

    assert_eq!(empty["exists"], true);
    assert_eq!(empty["song_count"], 0);
}

#[tokio::test]
async fn a_missing_folder_does_not_exist_but_keeps_its_songs() {
    let (app, _) = app();
    let root = library(&["gone/a.wav"]);
    import(&app, root.path()).await;
    let id = watch(&app, &root.path().join("gone")).await;
    std::fs::remove_dir_all(root.path().join("gone")).unwrap();

    let gone = folder(&app, id).await;

    assert_eq!(gone["exists"], false);
    assert_eq!(gone["song_count"], 1);
}

#[tokio::test]
async fn percent_and_underscore_are_taken_literally() {
    let (app, _) = app();
    let root = library(&["50%_off/a.wav", "50 per_off/b.wav", "50%xoff/c.wav"]);
    import(&app, root.path()).await;
    let id = watch(&app, &root.path().join("50%_off")).await;

    assert_eq!(folder(&app, id).await["song_count"], 1);
}

#[tokio::test]
async fn case_tells_folders_apart_except_on_windows() {
    let (app, state) = app();
    let id = stored(&state, "/nowhere/Rock", &["/nowhere/Rock/a.mp3", "/nowhere/rock/b.mp3"]).await;

    assert_eq!(folder(&app, id).await["song_count"], if cfg!(windows) { 2 } else { 1 });
}

#[tokio::test]
async fn windows_paths_and_trailing_separators_count() {
    let (app, state) = app();
    let files = [r"D:\Music\rock\a.mp3", r"D:\Music\rock\live\b.mp3", r"D:\Music\rock2\c.mp3"];
    let windows = stored(&state, r"D:\Music\rock\", &files).await;
    let unix = stored(&state, "/nowhere/pop/", &["/nowhere/pop/a.mp3", "/nowhere/pop2/b.mp3"]).await;

    assert_eq!(folder(&app, windows).await["song_count"], 2);
    assert_eq!(folder(&app, unix).await["song_count"], 1);
}

#[tokio::test]
async fn songs_flagged_as_missing_are_not_counted() {
    let (app, state) = app();
    let id = stored(&state, "/nowhere/jazz", &["/nowhere/jazz/a.mp3", "/nowhere/jazz/b.mp3"]).await;
    state.conn.lock().await
        .execute("UPDATE songs SET missing_since = 'then' WHERE file_path LIKE '%b.mp3'", [])
        .unwrap();

    assert_eq!(folder(&app, id).await["song_count"], 1);
}
