//! v2.1 song payload: tag metadata and play stats appear on every song.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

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
    app_of(conn)
}

fn app_of(conn: rusqlite::Connection) -> axum::Router {
    aurora_server::build_router(Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: None,
        readers: Default::default(),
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

#[tokio::test]
async fn a_song_that_is_gone_says_so_in_a_playlist_and_by_its_id() {
    let conn = aurora_core::db::open_memory().unwrap();
    conn.execute_batch(
        "INSERT INTO songs (id, title, artist, file_path, source, created_at, updated_at, missing_since)
         VALUES (1, 'Here', 'A', '/m/1.flac', 'local_scan', 'x', 'x', NULL),
                (2, 'Gone', 'A', '/m/2.flac', 'local_scan', 'x', 'x', '2026-01-01');
         INSERT INTO playlists (id, name, created_at, updated_at) VALUES (1, 'P', 'x', 'x');
         INSERT INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (1, 1, 0, 'x'), (1, 2, 1, 'x');",
    )
    .unwrap();
    let app = app_of(conn);
    let playlist = call(&app, Request::builder().uri("/api/playlists/1").body(Body::empty()).unwrap()).await;
    let by_ids = Request::builder()
        .method("POST")
        .uri("/api/songs/by-ids")
        .header("content-type", "application/json")
        .body(Body::from(r#"{"ids":[1,2]}"#))
        .unwrap();
    let by_ids = call(&app, by_ids).await;
    for songs in [&playlist["data"]["songs"], &by_ids["data"]] {
        assert!(songs[0].get("missing").is_none(), "{songs}");
        assert_eq!(songs[1]["missing"], true, "{songs}");
    }
}
