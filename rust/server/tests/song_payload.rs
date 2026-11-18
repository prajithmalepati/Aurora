//! v2.1 song payload: tag metadata and play stats appear on every song.

use std::sync::Arc;

use aurora_server::AppState;
use axum::body::Body;
use axum::http::Request;
use http_body_util::BodyExt;
use serde_json::Value;
use tokio::sync::Mutex;
use tower::ServiceExt;

fn app() -> axum::Router {
    let conn = aurora_core::db::open_memory().unwrap();
    conn.execute_batch(
        "INSERT INTO songs (id, title, artist, duration, file_path, source, created_at, updated_at,
                            year, genre, track_number, disc_number, album_artist)
         VALUES (1, 'T', 'A', 200, '/m/t.flac', 'local_scan', 'x', 'x', 1999, 'Jazz', 3, 1, 'AA');",
    )
    .unwrap();
    aurora_server::build_router(Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: None,
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    }))
}

async fn call(app: &axum::Router, req: Request<Body>) -> Value {
    let res = app.clone().oneshot(req).await.unwrap();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn song_payload_carries_tag_fields_and_play_stats() {
    let app = app();
    let get = || Request::builder().uri("/api/songs/1").body(Body::empty()).unwrap();
    let before = call(&app, get()).await;
    let d = &before["data"];
    assert_eq!(d["year"], 1999);
    assert_eq!(d["genre"], "Jazz");
    assert_eq!(d["track_number"], 3);
    assert_eq!(d["disc_number"], 1);
    assert_eq!(d["album_artist"], "AA");
    assert_eq!(d["play_count"], 0);
    assert!(d["last_played_at"].is_null());

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    let body = serde_json::json!({"started_at": now - 120, "listened_ms": 100_000}).to_string();
    let post = Request::builder()
        .method("POST")
        .uri("/api/songs/1/played")
        .header("content-type", "application/json")
        .body(Body::from(body))
        .unwrap();
    call(&app, post).await;

    let after = call(&app, get()).await;
    assert_eq!(after["data"]["play_count"], 1);
    assert!(after["data"]["last_played_at"].is_string());
    let list = call(&app, Request::builder().uri("/api/songs?sort=play_count&order=desc").body(Body::empty()).unwrap()).await;
    assert_eq!(list["data"][0]["play_count"], 1);
}
