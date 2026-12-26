//! HTTP tests for bringing in M3U playlists.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::sync::Mutex;
use tower::ServiceExt;

use aurora_server::AppState;

fn build_app() -> axum::Router {
    let conn = aurora_core::db::open_memory().expect("open_memory failed");
    for (id, title, path) in [
        (1, "Intro", "/m/Art/First/01 Intro.flac"),
        (2, "Intro", "/m/Art/Second/01 Intro.flac"),
        (3, "Café - Live", "/m/Art/Second/02 Café.flac"),
    ] {
        conn.execute(
            "INSERT INTO songs (id, title, artist, album, duration, file_path, file_format, \
             source, created_at, updated_at) \
             VALUES (?1,?2,'Art','Alb',100,?3,'flac','manual','2025-01-01T00:00:00Z','2025-01-01T00:00:00Z')",
            aurora_core::rusqlite::params![id, title, path],
        )
        .unwrap();
    }
    aurora_server::build_router(Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: None,
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    }))
}

async fn call(app: &axum::Router, method: &str, uri: &str, kind: &str, body: Vec<u8>) -> (StatusCode, String) {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", kind)
        .body(Body::from(body))
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, String::from_utf8_lossy(&bytes).to_string())
}

async fn import(app: &axum::Router, filename: &str, file: &[u8]) -> (StatusCode, Value) {
    let mut body = format!("--b\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\n\r\n")
        .into_bytes();
    body.extend_from_slice(file);
    body.extend_from_slice(b"\r\n--b--\r\n");
    let (status, answer) = call(app, "POST", "/api/playlists/import", "multipart/form-data; boundary=b", body).await;
    (status, serde_json::from_str(&answer).unwrap_or(Value::String(answer)))
}

async fn songs_of(app: &axum::Router, playlist: &Value) -> Vec<i64> {
    let (_, answer) = call(app, "GET", &format!("/api/playlists/{playlist}"), "application/json", Vec::new()).await;
    let answer: Value = serde_json::from_str(&answer).unwrap();
    answer["data"]["songs"].as_array().unwrap().iter().map(|s| s["id"].as_i64().unwrap()).collect()
}

#[tokio::test]
async fn a_list_that_was_exported_comes_back_in_the_same_order() {
    let app = build_app();
    let json_body = |v: Value| v.to_string().into_bytes();
    let (_, made) = call(&app, "POST", "/api/playlists", "application/json", json_body(json!({"name": "Mine"}))).await;
    let id = serde_json::from_str::<Value>(&made).unwrap()["data"]["id"].clone();
    for song in [3, 2, 1] {
        let uri = format!("/api/playlists/{id}/songs");
        let (status, b) = call(&app, "POST", &uri, "application/json", json_body(json!({"song_id": song}))).await;
        assert!(status.is_success(), "{b}");
    }
    let uri = format!("/api/playlists/{id}/export?format=m3u8");
    let (_, file) = call(&app, "GET", &uri, "application/json", Vec::new()).await;

    let (status, done) = import(&app, "Road.m3u8", file.as_bytes()).await;
    assert_eq!(status, 200, "{done}");
    assert_eq!(done["data"]["name"], "Road");
    assert_eq!(done["data"]["matched_count"], 3);
    assert_eq!(done["data"]["unmatched_paths"], json!([]));
    assert_eq!(songs_of(&app, &done["data"]["playlist_id"]).await, [3, 2, 1]);
}

#[tokio::test]
async fn a_windows_list_in_1252_with_a_name_and_lines_not_found() {
    let app = build_app();
    let file = b"#EXTM3U\r\n#PLAYLIST:Trip\r\nD:\\Old\\Art\\Second\\02 Caf\xE9.flac\r\n01 Intro.flac\r\nhttp://radio.example/live\r\nArt\\First\\01 Intro.flac\r\nArt\\First\\01 Intro.flac\r\n";
    let (status, done) = import(&app, "x.M3U", file).await;
    assert_eq!(status, 200, "{done}");
    assert_eq!(done["data"]["name"], "Trip");
    assert_eq!(done["data"]["unmatched_paths"], json!(["01 Intro.flac", "http://radio.example/live"]));
    assert_eq!(songs_of(&app, &done["data"]["playlist_id"]).await, [3, 1]);
}

#[tokio::test]
async fn json_takes_the_right_one_of_two_files_of_one_name() {
    let app = build_app();
    let file = json!({"playlist": {"name": "J"}, "songs": [
        {"title": "Intro", "artist": "Art", "file_path": "/elsewhere/Art/Second/01 Intro.flac"},
        {"title": "Intro", "artist": "Art", "file_path": "01 Intro.flac"},
    ]});
    let (status, done) = import(&app, "j.aurora.json", file.to_string().as_bytes()).await;
    assert_eq!(status, 200, "{done}");
    assert_eq!(done["data"]["unmatched_paths"], json!(["01 Intro.flac"]));
    assert_eq!(songs_of(&app, &done["data"]["playlist_id"]).await, [2]);
}

#[tokio::test]
async fn what_cannot_be_read_gets_a_plain_answer() {
    let app = build_app();
    let unreadable = "This is not a playlist Aurora can read.";
    for (filename, file, detail) in [
        ("song.mp3", &b"ID3\x04\0\0"[..], unreadable),
        ("notes.txt", b"hello", unreadable),
        ("song.m3u", b"ID3\x04\0\0", unreadable),
        ("other.json", b"{\"a\": 1}", unreadable),
        ("empty.m3u", b"#EXTM3U\n", "This playlist has no songs."),
    ] {
        let (status, answer) = import(&app, filename, file).await;
        assert_eq!((status, answer["detail"].as_str()), (StatusCode::BAD_REQUEST, Some(detail)), "{filename}");
    }
    let (status, _) = import(&app, "none.m3u", b"nowhere.mp3\n").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_list_over_two_megabytes_is_read() {
    let app = build_app();
    let mut file = "#".repeat(3 * 1024 * 1024).into_bytes();
    file.extend_from_slice(b"\nArt/First/01 Intro.flac\n");
    let (status, done) = import(&app, "long.m3u8", &file).await;
    assert_eq!(status, 200, "{done}");
}

#[tokio::test]
async fn json_brings_the_trims_back() {
    let app = build_app();
    let song = |id: i64, path: &str, start: Value, end: Value| {
        json!({"title": format!("{id}"), "artist": "Art", "file_path": path, "start_time_ms": start, "end_time_ms": end})
    };
    let file = json!({"playlist": {"name": "J"}, "songs": [
        song(1, "Art/First/01 Intro.flac", json!(1500), json!(9000)),
        song(2, "Art/Second/01 Intro.flac", json!(9000), json!(1500)),
        song(3, "Art/Second/02 Caf\u{e9}.flac", json!(-5), json!("x")),
    ]});
    let (status, done) = import(&app, "j.aurora.json", file.to_string().as_bytes()).await;
    assert_eq!(status, 200, "{done}");
    let uri = format!("/api/playlists/{}", done["data"]["playlist_id"]);
    let (_, answer) = call(&app, "GET", &uri, "application/json", Vec::new()).await;
    let answer: Value = serde_json::from_str(&answer).unwrap();
    let trims: Vec<_> = answer["data"]["songs"].as_array().unwrap().iter()
        .map(|s| (s["start_time_ms"].as_i64().unwrap(), s["end_time_ms"].as_i64().unwrap())).collect();
    assert_eq!(trims, [(1500, 9000), (0, 0), (0, 0)], "one that cannot be is none");
}

/// The songs of this library are 100 s long.
#[tokio::test]
async fn json_trims_are_held_to_the_length_of_the_song_here() {
    let app = build_app();
    let song = |path: &str, start: i64, end: i64| {
        json!({"title": "x", "artist": "Art", "file_path": path, "start_time_ms": start, "end_time_ms": end})
    };
    let file = json!({"playlist": {"name": "J"}, "songs": [
        song("Art/First/01 Intro.flac", 120_000, 130_000),
        song("Art/Second/01 Intro.flac", 20_000, 130_000),
        song("Art/Second/02 Caf\u{e9}.flac", 120_000, 0),
    ]});
    let (status, done) = import(&app, "j.aurora.json", file.to_string().as_bytes()).await;
    assert_eq!(status, 200, "{done}");
    let uri = format!("/api/playlists/{}", done["data"]["playlist_id"]);
    let (_, answer) = call(&app, "GET", &uri, "application/json", Vec::new()).await;
    let answer: Value = serde_json::from_str(&answer).unwrap();
    let trims: Vec<_> = answer["data"]["songs"].as_array().unwrap().iter()
        .map(|s| (s["start_time_ms"].as_i64().unwrap(), s["end_time_ms"].as_i64().unwrap())).collect();
    assert_eq!(trims, [(0, 0), (20_000, 100_000), (0, 0)]);
}
