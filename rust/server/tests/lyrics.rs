//! GET /api/songs/{id}/lyrics: local sources, cache, and the opt-in LRCLIB lookup.
//! Only a local wiremock server is ever contacted.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::Value;
use std::sync::Arc;
use tokio::sync::Mutex;
use tower::ServiceExt;
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

use aurora_server::AppState;

// AURORA_LRCLIB_URL is process-global; tests that set it run one at a time.
static ENV_LOCK: Mutex<()> = Mutex::const_new(());

struct Fixture {
    app: axum::Router,
    state: Arc<AppState>,
    dir: tempfile::TempDir,
}

fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let conn = aurora_core::db::open_memory().unwrap();
    let audio = dir.path().join("song.mp3");
    std::fs::write(&audio, b"not real audio").unwrap();
    conn.execute(
        "INSERT INTO songs (id, title, artist, album, duration, file_path, file_format, source, created_at, updated_at) \
         VALUES (1,'My Title','My Artist','My Album',200.4,?1,'mp3','manual','2025','2025')",
        [audio.to_str().unwrap()],
    )
    .unwrap();
    let state = Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: None,
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    });
    Fixture { app: aurora_server::build_router(state.clone()), state, dir }
}

async fn get(app: &axum::Router, uri: &str) -> (StatusCode, Value) {
    let r = app
        .clone()
        .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let st = r.status();
    let b = r.into_body().collect().await.unwrap().to_bytes();
    (st, serde_json::from_slice(&b).unwrap_or(Value::Null))
}

#[tokio::test]
async fn unknown_song_is_404() {
    let f = fixture();
    assert_eq!(get(&f.app, "/api/songs/99/lyrics").await.0, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn nothing_found_offline_is_null_and_not_cached() {
    let f = fixture();
    let (st, v) = get(&f.app, "/api/songs/1/lyrics").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["data"]["source"], Value::Null);
    assert_eq!(v["data"]["synced"], Value::Null);
    assert_eq!(v["data"]["plain"], Value::Null);
    let conn = f.state.conn.lock().await;
    assert!(aurora_core::db::lyrics::get_cached(&conn, 1).unwrap().is_none());
}

#[tokio::test]
async fn lrc_file_hit_is_cached_and_invalidated_by_newer_mtime() {
    let f = fixture();
    let lrc = f.dir.path().join("song.lrc");
    std::fs::write(&lrc, "[00:02.00]two\n[00:01.00]one\n").unwrap();
    let (_, v) = get(&f.app, "/api/songs/1/lyrics").await;
    assert_eq!(v["data"]["source"], "lrc_file");
    assert_eq!(v["data"]["synced"][0]["t_ms"], 1000);
    assert_eq!(v["data"]["synced"][0]["line"], "one");
    assert_eq!(v["data"]["plain"], Value::Null);
    {
        let conn = f.state.conn.lock().await;
        let c = aurora_core::db::lyrics::get_cached(&conn, 1).unwrap().unwrap();
        assert_eq!(c.source, "lrc_file");
    }
    // Removing the file changes no mtime, so the cached copy still serves.
    std::fs::remove_file(&lrc).unwrap();
    let (_, v) = get(&f.app, "/api/songs/1/lyrics").await;
    assert_eq!(v["data"]["source"], "lrc_file");
    // A newer .lrc invalidates the entry.
    {
        let conn = f.state.conn.lock().await;
        conn.execute("UPDATE lyrics_cache SET fetched_at = 1 WHERE song_id = 1", []).unwrap();
    }
    std::fs::write(&lrc, "[00:05.00]fresh\n").unwrap();
    let (_, v) = get(&f.app, "/api/songs/1/lyrics").await;
    assert_eq!(v["data"]["synced"][0]["line"], "fresh");
}

#[tokio::test]
async fn plain_lrc_file_becomes_plain() {
    let f = fixture();
    std::fs::write(f.dir.path().join("song.LRC"), "hello\nworld").unwrap();
    let (_, v) = get(&f.app, "/api/songs/1/lyrics").await;
    assert_eq!(v["data"]["source"], "lrc_file");
    assert_eq!(v["data"]["synced"], Value::Null);
    assert_eq!(v["data"]["plain"], "hello\nworld");
}

#[tokio::test]
async fn online_flag_off_never_calls_lrclib() {
    let _g = ENV_LOCK.lock().await;
    let server = MockServer::start().await;
    Mock::given(method("GET")).respond_with(ResponseTemplate::new(200)).expect(0).mount(&server).await;
    unsafe { std::env::set_var("AURORA_LRCLIB_URL", server.uri()) };
    let f = fixture();
    let (_, v) = get(&f.app, "/api/songs/1/lyrics").await;
    assert_eq!(v["data"]["source"], Value::Null);
    let (_, _) = get(&f.app, "/api/songs/1/lyrics?online=0").await;
    drop(server); // verifies expect(0)
}

#[tokio::test]
async fn online_found_synced_then_served_from_cache() {
    let _g = ENV_LOCK.lock().await;
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/get"))
        .and(query_param("artist_name", "My Artist"))
        .and(query_param("track_name", "My Title"))
        .and(query_param("album_name", "My Album"))
        .and(query_param("duration", "200"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "instrumental": false,
            "plainLyrics": "one\ntwo",
            "syncedLyrics": "[00:01.00]one\n[00:02.00]two"
        })))
        .expect(1)
        .mount(&server)
        .await;
    unsafe { std::env::set_var("AURORA_LRCLIB_URL", server.uri()) };
    let f = fixture();
    let (_, v) = get(&f.app, "/api/songs/1/lyrics?online=1").await;
    assert_eq!(v["data"]["source"], "lrclib");
    assert_eq!(v["data"]["synced"][1]["t_ms"], 2000);
    assert_eq!(v["data"]["plain"], "one\ntwo");
    let (_, v) = get(&f.app, "/api/songs/1/lyrics?online=1").await;
    assert_eq!(v["data"]["source"], "lrclib");
    // The request carries an identifying, non-personal User-Agent.
    let reqs = server.received_requests().await.unwrap();
    let ua = reqs[0].headers.get("user-agent").unwrap().to_str().unwrap().to_string();
    assert!(ua.starts_with("Aurora/") && ua.contains("github.com/prajithmalepati/Aurora"));
    drop(server);
}

#[tokio::test]
async fn online_found_plain_only() {
    let _g = ENV_LOCK.lock().await;
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "instrumental": false, "plainLyrics": "just words", "syncedLyrics": null
        })))
        .mount(&server)
        .await;
    unsafe { std::env::set_var("AURORA_LRCLIB_URL", server.uri()) };
    let f = fixture();
    let (_, v) = get(&f.app, "/api/songs/1/lyrics?online=1").await;
    assert_eq!(v["data"]["source"], "lrclib");
    assert_eq!(v["data"]["synced"], Value::Null);
    assert_eq!(v["data"]["plain"], "just words");
}

#[tokio::test]
async fn online_404_cached_negative_for_seven_days() {
    let _g = ENV_LOCK.lock().await;
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(404).set_body_json(serde_json::json!({"name":"TrackNotFound"})))
        .mount(&server)
        .await;
    unsafe { std::env::set_var("AURORA_LRCLIB_URL", server.uri()) };
    let f = fixture();
    for _ in 0..2 {
        let (st, v) = get(&f.app, "/api/songs/1/lyrics?online=1").await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(v["data"]["source"], Value::Null);
    }
    assert_eq!(server.received_requests().await.unwrap().len(), 1);
    {
        let conn = f.state.conn.lock().await;
        let c = aurora_core::db::lyrics::get_cached(&conn, 1).unwrap().unwrap();
        assert_eq!(c.source, "none");
        // Age it past 7 days: the next online request asks again.
        conn.execute("UPDATE lyrics_cache SET fetched_at = fetched_at - ?1 WHERE song_id = 1", [8 * 24 * 3600]).unwrap();
    }
    // file mtime is "now", newer than the aged fetched_at, so the row is stale either way
    let _ = get(&f.app, "/api/songs/1/lyrics?online=1").await;
    assert_eq!(server.received_requests().await.unwrap().len(), 2);
    drop(server);
}

#[tokio::test]
async fn online_5xx_is_not_cached() {
    let _g = ENV_LOCK.lock().await;
    let server = MockServer::start().await;
    Mock::given(method("GET")).respond_with(ResponseTemplate::new(503)).expect(2).mount(&server).await;
    unsafe { std::env::set_var("AURORA_LRCLIB_URL", server.uri()) };
    let f = fixture();
    for _ in 0..2 {
        let (st, v) = get(&f.app, "/api/songs/1/lyrics?online=1").await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(v["data"]["source"], Value::Null);
    }
    let conn = f.state.conn.lock().await;
    assert!(aurora_core::db::lyrics::get_cached(&conn, 1).unwrap().is_none());
    drop(conn);
    drop(server);
}

#[tokio::test]
async fn local_lrc_beats_online() {
    let _g = ENV_LOCK.lock().await;
    let server = MockServer::start().await;
    Mock::given(method("GET")).respond_with(ResponseTemplate::new(200)).expect(0).mount(&server).await;
    unsafe { std::env::set_var("AURORA_LRCLIB_URL", server.uri()) };
    let f = fixture();
    std::fs::write(f.dir.path().join("song.lrc"), "[00:01.00]local\n").unwrap();
    let (_, v) = get(&f.app, "/api/songs/1/lyrics?online=1").await;
    assert_eq!(v["data"]["source"], "lrc_file");
    drop(server);
}

#[tokio::test]
async fn song_without_file_path_is_ok_offline_and_online_hits_lrclib_once() {
    let _g = ENV_LOCK.lock().await;
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/get"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "plainLyrics": "la la"
        })))
        .expect(1)
        .mount(&server)
        .await;
    unsafe { std::env::set_var("AURORA_LRCLIB_URL", server.uri()) };
    let f = fixture();
    {
        let conn = f.state.conn.lock().await;
        conn.execute(
            "INSERT INTO songs (id, title, artist, file_format, source, created_at, updated_at) \
             VALUES (2,'Addon','Someone','mp3','addon','2025','2025')",
            [],
        )
        .unwrap();
    }
    let (st, v) = get(&f.app, "/api/songs/2/lyrics").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["data"]["source"], Value::Null);
    let (st, v) = get(&f.app, "/api/songs/2/lyrics?online=1").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["data"]["source"], "lrclib");
    assert_eq!(v["data"]["plain"], "la la");
    drop(server);
}
