//! Integration tests for POST /api/songs/{id}/played (G3/A2).
//!
//! TDD: tests written before implementation.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::Value;
use std::sync::Arc;
use tokio::sync::Mutex;
use tower::ServiceExt;

use aurora_server::AppState;

// ── Helpers ───────────────────────────────────────────────────────────

fn build_app() -> axum::Router {
    let conn = aurora_core::db::open_memory().expect("open_memory failed");
    seed_songs(&conn);
    let state = Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: None,
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    });
    aurora_server::build_router(state)
}

fn seed_songs(conn: &aurora_core::rusqlite::Connection) {
    // (id, duration): 1 = 200 s, 2 = 45 s, 3 = 20 s, 4 = 600 s, 5 = unknown, 6 = 300 s
    for (id, dur) in [
        (1, Some(200)),
        (2, Some(45)),
        (3, Some(20)),
        (4, Some(600)),
        (5, None),
        (6, Some(300)),
    ] {
        conn.execute(
            "INSERT INTO songs (id, title, artist, album, duration, file_path, file_format, \
             album_art_path, source, created_at, updated_at) \
             VALUES (?1,'Test Song','Test Artist','Test Album',?2,'/tmp/t' || ?1 || '.mp3','mp3',NULL,'manual', \
             '2025-01-01T00:00:00Z','2025-01-01T00:00:00Z')",
            aurora_core::rusqlite::params![id, dur],
        )
        .unwrap();
    }
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64
}

async fn send(app: &axum::Router, req: Request<Body>) -> (StatusCode, String) {
    let response = app.clone().oneshot(req).await.unwrap();
    let status = response.status();
    let body_bytes = response.into_body().collect().await.unwrap().to_bytes();
    let body = String::from_utf8_lossy(&body_bytes).to_string();
    (status, body)
}

fn post(uri: &str) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .body(Body::empty())
        .unwrap()
}

fn post_json(uri: &str, body: Value) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

async fn play(app: &axum::Router, id: i64, started_at: i64, listened_ms: i64) -> (StatusCode, Value) {
    let (st, body) = send(
        app,
        post_json(
            &format!("/api/songs/{id}/played"),
            serde_json::json!({"started_at": started_at, "listened_ms": listened_ms}),
        ),
    )
    .await;
    (st, serde_json::from_str(&body).unwrap_or(Value::Null))
}

#[allow(dead_code)]
fn get(uri: &str) -> Request<Body> {
    Request::builder().uri(uri).body(Body::empty()).unwrap()
}

// ── Tests ─────────────────────────────────────────────────────────────

#[tokio::test]
async fn mark_played_increments_from_zero() {
    let app = build_app();
    let (status, v) = play(&app, 2, now() - 60, 22_500).await;
    assert_eq!(status, 200);
    let song = &v["data"];
    assert_eq!(song["play_count"], 1, "play_count must be 1 after first call");
    assert_eq!(song["counted"], true);
    assert!(
        song["last_played_at"].as_str().is_some_and(|s| !s.is_empty()),
        "last_played_at must be a non-empty ISO timestamp"
    );
}

#[tokio::test]
async fn mark_played_three_calls_equals_three() {
    let app = build_app();
    let t = now() - 1000;
    let mut last = Value::Null;
    for i in 0..3 {
        let (status, v) = play(&app, 2, t + i * 100, 30_000).await;
        assert_eq!(status, 200);
        last = v;
    }
    assert_eq!(last["data"]["play_count"], 3, "play_count must be 3 after three plays");
}

#[tokio::test]
async fn mark_played_nonexistent_returns_404() {
    let app = build_app();
    let (status, v) = play(&app, 999, now() - 60, 240_000).await;
    assert_eq!(status, 404, "POST /songs/999/played must return 404");
    assert_eq!(v["detail"], "Song not found");
}

#[tokio::test]
async fn empty_body_is_rejected_and_count_unchanged() {
    let app = build_app();
    let (status, _) = send(&app, post("/api/songs/2/played")).await;
    assert_eq!(status, 400);
    let (status, _) = send(&app, post_json("/api/songs/2/played", serde_json::json!({"x": 1}))).await;
    assert_eq!(status, 400);
    // a later valid play is the first one
    let (_, v) = play(&app, 2, now() - 60, 22_500).await;
    assert_eq!(v["data"]["play_count"], 1);
}

#[tokio::test]
async fn short_track_never_counts() {
    let app = build_app();
    let (status, v) = play(&app, 3, now() - 60, 20_000).await;
    assert_eq!(status, 200);
    assert_eq!(v["data"]["counted"], false);
    assert_eq!(v["data"]["play_count"], 0);
}

#[tokio::test]
async fn under_three_seconds_is_not_written_down() {
    let app = build_app();
    let (status, v) = play(&app, 2, now() - 60, 2_999).await;
    assert_eq!(status, 422);
    assert_eq!(v["detail"], "Listen below the play threshold");
}

#[tokio::test]
async fn half_of_45s_track_is_the_boundary() {
    let app = build_app();
    let t = now() - 60;
    assert_eq!(play(&app, 2, t, 22_000).await.1["data"]["counted"], false);
    let (status, v) = play(&app, 2, t, 22_500).await;
    assert_eq!(status, 200);
    assert_eq!(v["data"]["counted"], true);
}

#[tokio::test]
async fn long_track_caps_at_four_minutes() {
    let app = build_app();
    let t = now() - 60;
    assert_eq!(play(&app, 4, t, 239_999).await.1["data"]["counted"], false);
    assert_eq!(play(&app, 4, t, 240_000).await.1["data"]["counted"], true);
}

#[tokio::test]
async fn unknown_duration_counts_at_four_minutes() {
    let app = build_app();
    let t = now() - 60;
    assert_eq!(play(&app, 5, t, 239_999).await.1["data"]["counted"], false);
    assert_eq!(play(&app, 5, t, 240_000).await.1["data"]["counted"], true);
}

#[tokio::test]
async fn trimmed_span_uses_span_for_threshold() {
    let app = build_app();
    let (status, _) = send(
        &app,
        post_json(
            "/api/songs/6/played",
            serde_json::json!({"started_at": now() - 60, "listened_ms": 20_000, "span_s": 40, "source": "playlist"}),
        ),
    )
    .await;
    assert_eq!(status, 200);
}

#[tokio::test]
async fn oversized_span_is_ignored() {
    let app = build_app();
    // 300 s song: span 400 > duration + 1 is ignored, so 20 s listened is below 150 s
    let (_, body) = send(
        &app,
        post_json(
            "/api/songs/6/played",
            serde_json::json!({"started_at": now() - 60, "listened_ms": 20_000, "span_s": 400}),
        ),
    )
    .await;
    assert!(body.contains(r#""counted":false"#), "{body}");
}

#[tokio::test]
async fn duplicate_started_at_is_not_counted_twice() {
    let app = build_app();
    let t = now() - 60;
    let (s1, v1) = play(&app, 2, t, 30_000).await;
    assert_eq!(s1, 200);
    assert_eq!(v1["data"]["counted"], true);
    let (s2, v2) = play(&app, 2, t, 30_000).await;
    assert_eq!(s2, 200);
    assert_eq!(v2["data"]["counted"], false);
    assert_eq!(v2["data"]["play_count"], 1);
}

#[tokio::test]
async fn distinct_started_at_make_distinct_events() {
    let conn = aurora_core::db::open_memory().unwrap();
    seed_songs(&conn);
    let state = Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: None,
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    });
    let app = aurora_server::build_router(state.clone());
    let t = now() - 1000;
    for i in 0..3 {
        assert_eq!(play(&app, 2, t + i, 30_000).await.0, 200);
    }
    let n: i64 = state
        .conn
        .lock()
        .await
        .query_row("SELECT COUNT(*) FROM play_events WHERE song_id = 2", [], |r| r.get(0))
        .unwrap();
    assert_eq!(n, 3);
    let (_, v) = play(&app, 2, t + 3, 30_000).await;
    assert_eq!(v["data"]["play_count"], 4);
}

#[tokio::test]
async fn started_at_out_of_range_is_400() {
    let app = build_app();
    let (status, _) = play(&app, 2, now() - 40 * 86_400, 30_000).await;
    assert_eq!(status, 400);
}

/// The 30 s minimum applies to the track, not the trimmed span: a 300 s song
/// trimmed to 20 s counts after 10 s (half the span).
#[tokio::test]
async fn short_trim_of_a_long_track_counts_at_half_the_span() {
    let app = build_app();
    let (_, body) = send(&app, post_json("/api/songs/6/played",
        serde_json::json!({"started_at": now() - 60, "listened_ms": 9_000, "span_s": 20}))).await;
    assert!(body.contains(r#""counted":false"#), "{body}");
    let (s2, body) = send(&app, post_json("/api/songs/6/played",
        serde_json::json!({"started_at": now() - 30, "listened_ms": 10_000, "span_s": 20}))).await;
    assert_eq!(s2, 200, "{body}");
}
