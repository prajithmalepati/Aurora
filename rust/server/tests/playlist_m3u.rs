//! HTTP tests for bringing in playlists, and for the lines of them that wait for their song.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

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
        readers: Default::default(),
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
    let (status, answer) = import(&app, "none.csv", b"artist,album\na,b\n").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(answer["detail"], "Aurora found no column with the song titles in this list.");
}

async fn get(app: &axum::Router, uri: &str) -> Value {
    let (status, answer) = call(app, "GET", uri, "application/json", Vec::new()).await;
    assert_eq!(status, 200, "{answer}");
    serde_json::from_str(&answer).unwrap()
}

async fn send(app: &axum::Router, method: &str, uri: &str, body: Value) -> (StatusCode, Value) {
    let (status, answer) = call(app, method, uri, "application/json", body.to_string().into_bytes()).await;
    (status, serde_json::from_str(&answer).unwrap_or(Value::String(answer)))
}

const TABLE: &str = "Title,Artist,Album,Length,ISRC\nCafé - Live,Art,Alb,1:41,\nFar Away,Art,Alb,3:00,USABC1100001\n\
                     Intro (Remastered),Art,Alb,1:40,\nNowhere,Art,,,\n";

#[tokio::test]
async fn a_table_makes_a_list_whose_missing_songs_wait_at_their_places() {
    let app = build_app();
    let (status, done) = import(&app, "Trip.csv", TABLE.as_bytes()).await;
    assert_eq!(status, 200, "{done}");
    let done = &done["data"];
    assert_eq!((&done["name"], &done["matched_count"], &done["unsure_count"]), (&json!("Trip"), &json!(1), &json!(1)));
    let uri = format!("/api/playlists/{}", done["playlist_id"]);

    let list = get(&app, &uri).await["data"].clone();
    let waiting: Vec<Value> = list["waiting"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| json!([w["position"], w["title"], w["duration"], w["maybe"]["id"]]))
        .collect();
    assert_eq!(waiting, [json!([1, "Far Away", 180, null]), json!([2, "Intro (Remastered)", 100, 1]), json!([3, "Nowhere", null, null])]);
    let all = get(&app, "/api/playlists").await;
    assert_eq!((&all["data"][0]["song_count"], &all["data"][0]["waiting_count"]), (&json!(1), &json!(3)));

    // an answer, a removal and a move
    let row = |i: usize| format!("{uri}/waiting/{}", list["waiting"][i]["id"]);
    let (status, after) = send(&app, "POST", &row(1), json!({"song_id": 1, "same": true})).await;
    assert_eq!((status, after["data"]["waiting"].as_array().unwrap().len()), (StatusCode::OK, 2), "{after}");
    let (status, _) = send(&app, "POST", &row(1), json!({"song_id": 1, "same": false})).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = send(&app, "DELETE", &row(2), Value::Null).await;
    assert_eq!(status, 200);
    let order = json!({"song_ids": [1, 3], "waiting": [[list["waiting"][0]["id"], 0]]});
    let (status, after) = send(&app, "PUT", &format!("{uri}/songs/reorder"), order).await;
    assert_eq!((status, &after["data"]["waiting"][0]["position"]), (StatusCode::OK, &json!(0)), "{after}");
    assert_eq!(songs_of(&app, &done["playlist_id"]).await, [1, 3]);

    // a song made by hand is one that comes in
    let (status, made) = send(&app, "POST", "/api/songs", json!({"title": "Far Away", "artist": "Art", "duration": 181})).await;
    assert_eq!(status, StatusCode::CREATED, "{made}");
    let new = made["data"]["id"].as_i64().unwrap();
    assert_eq!(songs_of(&app, &done["playlist_id"]).await, [new, 1, 3]);
    let list = get(&app, &uri).await;
    assert!(list["data"].get("waiting").is_none(), "{list}");
}

#[tokio::test]
async fn a_removed_row_is_handed_out_and_can_be_put_back() {
    let app = build_app();
    let (_, done) = import(&app, "Trip.csv", TABLE.as_bytes()).await;
    let uri = format!("/api/playlists/{}", done["data"]["playlist_id"]);
    let titles = |list: &Value| -> Vec<Value> {
        list["data"]["waiting"].as_array().unwrap().iter().map(|w| json!([w["position"], w["title"]])).collect()
    };
    let before = get(&app, &uri).await;
    let (status, gone) = send(&app, "DELETE", &format!("{uri}/waiting/{}", before["data"]["waiting"][0]["id"]), Value::Null).await;
    assert_eq!((status, gone["data"]["waiting"].as_array().unwrap().len()), (StatusCode::OK, 2), "{gone}");
    let row = gone["meta"]["removed"].clone();
    assert_eq!((&row["position"], &row["title"], &row["isrc"]), (&json!(1), &json!("Far Away"), &json!("USABC1100001")));

    let back = format!("{uri}/waiting");
    for (key, wrong, expected) in [
        ("position", json!(-1), StatusCode::BAD_REQUEST),
        ("title", json!(""), StatusCode::BAD_REQUEST),
        ("title", Value::Null, StatusCode::UNPROCESSABLE_ENTITY),
    ] {
        let mut bad = row.clone();
        bad[key] = wrong;
        assert_eq!(send(&app, "POST", &back, bad).await.0, expected, "{key}");
    }
    assert_eq!(send(&app, "POST", "/api/playlists/999/waiting", row.clone()).await.0, StatusCode::NOT_FOUND);
    assert_eq!(titles(&get(&app, &uri).await), titles(&gone), "nothing was written");

    let (status, after) = send(&app, "POST", &back, row).await;
    assert_eq!((status, titles(&after)), (StatusCode::OK, titles(&before)), "{after}");
    assert_eq!(after["meta"]["id"], after["data"]["waiting"][0]["id"]);
}

#[tokio::test]
async fn missing_songs_are_saved_as_a_list_and_come_back() {
    let app = build_app();
    let (_, done) = import(&app, "Trip.csv", TABLE.as_bytes()).await;
    let export = |format: &str| format!("/api/playlists/{}/export?format={format}", done["data"]["playlist_id"]);

    let (status, table) = call(&app, "GET", &export("missing"), "application/json", Vec::new()).await;
    assert_eq!(status, 200);
    assert_eq!(
        table,
        "\u{FEFF}Title,Artist,Album,Length,ISRC,MusicBrainz ID\r\n\"Far Away\",\"Art\",\"Alb\",3:00,USABC1100001,\r\n\
         \"Intro (Remastered)\",\"Art\",\"Alb\",1:40,,\r\n\"Nowhere\",\"Art\",\"\",,,\r\n"
    );
    let (_, m3u) = call(&app, "GET", &export("m3u8"), "application/json", Vec::new()).await;
    assert!(m3u.contains("02 Café.flac") && !m3u.contains("Far Away"), "{m3u}");

    let (_, file) = call(&app, "GET", &export("json"), "application/json", Vec::new()).await;
    let (status, again) = import(&app, "Trip.aurora.json", file.as_bytes()).await;
    assert_eq!(status, 200, "{again}");
    let list = get(&app, &format!("/api/playlists/{}", again["data"]["playlist_id"])).await;
    let places: Vec<&Value> = list["data"]["waiting"].as_array().unwrap().iter().map(|w| &w["position"]).collect();
    assert_eq!(places, [1, 2, 3]);

    let (_, whole) = import(&app, "whole.m3u", b"Art/First/01 Intro.flac\n").await;
    let uri = format!("/api/playlists/{}/export?format=missing", whole["data"]["playlist_id"]);
    assert_eq!(call(&app, "GET", &uri, "application/json", Vec::new()).await.0, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_list_of_which_nothing_is_there_is_still_made() {
    let app = build_app();
    let (status, done) = import(&app, "none.m3u", b"Old/nowhere.mp3\n").await;
    assert_eq!((status, &done["data"]["matched_count"]), (StatusCode::OK, &json!(0)), "{done}");
    let list = get(&app, &format!("/api/playlists/{}", done["data"]["playlist_id"])).await;
    assert_eq!(list["data"]["waiting"][0]["title"], "nowhere");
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
        song(4, "Art/Third/not here.flac", json!(700), json!(800)),
    ]});
    let (status, done) = import(&app, "j.aurora.json", file.to_string().as_bytes()).await;
    assert_eq!(status, 200, "{done}");
    let uri = format!("/api/playlists/{}", done["data"]["playlist_id"]);
    let (_, answer) = call(&app, "GET", &uri, "application/json", Vec::new()).await;
    let answer: Value = serde_json::from_str(&answer).unwrap();
    let trims: Vec<_> = answer["data"]["songs"].as_array().unwrap().iter()
        .map(|s| (s["start_time_ms"].as_i64().unwrap(), s["end_time_ms"].as_i64().unwrap())).collect();
    assert_eq!(trims, [(1500, 9000), (0, 0), (0, 0)], "one that cannot be is none");
    let (_, saved) = call(&app, "GET", &format!("{uri}/export?format=json"), "application/json", Vec::new()).await;
    let saved: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!((&saved["songs"][3]["start_time_ms"], &saved["songs"][3]["end_time_ms"]), (&json!(700), &json!(800)));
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
