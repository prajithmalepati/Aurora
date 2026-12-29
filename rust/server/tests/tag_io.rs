//! HTTP tests for tag export / import (portable tags).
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
    build_state().1
}

fn build_state() -> (Arc<AppState>, axum::Router) {
    let conn = aurora_core::db::open_memory().expect("open_memory failed");
    for (id, title, dur, path) in [
        (1, "One", 100, "/m/1.mp3"),
        (2, "Two", 200, "/m/2.mp3"),
        (3, "Three", 300, "/m/3.mp3"),
    ] {
        conn.execute(
            "INSERT INTO songs (id, title, artist, album, duration, file_path, file_format, \
             source, created_at, updated_at) \
             VALUES (?1,?2,'Art','Alb',?3,?4,'mp3','manual','2025-01-01T00:00:00Z','2025-01-01T00:00:00Z')",
            aurora_core::rusqlite::params![id, title, dur, path],
        )
        .unwrap();
    }
    let state = Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: None,
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    });
    (state.clone(), aurora_server::build_router(state))
}

/// A song without a file, as a server or an add-on gives them.
async fn unfiled(state: &AppState, id: i64, title: &str, album: &str, source: &str) {
    state
        .conn
        .lock()
        .await
        .execute(
            "INSERT INTO songs (id, title, artist, album, duration, source, external_id, created_at, updated_at) \
             VALUES (?1,?2,'Art',?3,150,?4,'x' || ?1,'2025-01-01T00:00:00Z','2025-01-01T00:00:00Z')",
            aurora_core::rusqlite::params![id, title, album, source],
        )
        .unwrap();
}

async fn call(app: &axum::Router, req: Request<Body>) -> (StatusCode, axum::http::HeaderMap, String) {
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let headers = resp.headers().clone();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    (status, headers, String::from_utf8_lossy(&bytes).to_string())
}

fn req(method: &str, uri: &str, body: Option<String>) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(body.map(Body::from).unwrap_or_else(Body::empty))
        .unwrap()
}

async fn tag(app: &axum::Router, song: i64, names: &[&str]) {
    let (st, _, b) = call(
        app,
        req("POST", &format!("/api/songs/{song}/tags"), Some(json!({"tag_names": names}).to_string())),
    )
    .await;
    assert!(st.is_success(), "{b}");
}

async fn export(app: &axum::Router) -> (axum::http::HeaderMap, Value) {
    let (st, h, b) = call(app, req("GET", "/api/tags/export", None)).await;
    assert_eq!(st, 200, "{b}");
    (h, serde_json::from_str(&b).unwrap())
}

async fn import(app: &axum::Router, doc: &Value, dry: bool) -> (StatusCode, Value) {
    let uri = if dry { "/api/tags/import?dry_run=1" } else { "/api/tags/import" };
    let (st, _, b) = call(app, req("POST", uri, Some(doc.to_string()))).await;
    (st, serde_json::from_str(&b).unwrap_or(Value::Null))
}

async fn wipe(app: &axum::Router) {
    let (_, _, b) = call(app, req("GET", "/api/tags", None)).await;
    let v: Value = serde_json::from_str(&b).unwrap();
    for t in v["data"].as_array().unwrap() {
        call(app, req("DELETE", &format!("/api/tags/{}", t["id"]), None)).await;
    }
}

#[tokio::test]
async fn export_shape_headers_and_sorting() {
    let app = build_app();
    tag(&app, 2, &["b", "a"]).await;
    tag(&app, 1, &["x"]).await;
    let (h, doc) = export(&app).await;
    assert_eq!(doc["format"], "aurora-tags");
    assert_eq!(doc["version"], 1);
    assert!(doc["exported_at"].as_str().unwrap().len() >= 10);
    let disp = h.get("content-disposition").unwrap().to_str().unwrap();
    assert!(disp.starts_with("attachment; filename=\"aurora-tags-") && disp.ends_with(".json\""));
    let songs = doc["songs"].as_array().unwrap();
    assert_eq!(songs.len(), 2);
    assert_eq!(songs[0]["path"], "/m/1.mp3");
    assert_eq!(songs[1]["tags"], json!(["a", "b"]));
    assert_eq!(songs[1]["title"], "Two");
    assert_eq!(songs[1]["duration"], 200);
}

#[tokio::test]
async fn round_trip_dry_run_then_apply_then_idempotent() {
    let app = build_app();
    tag(&app, 1, &["rock", "chill"]).await;
    tag(&app, 3, &["rock"]).await;
    let (_, before) = export(&app).await;
    wipe(&app).await;
    assert_eq!(export(&app).await.1["songs"].as_array().unwrap().len(), 0);

    let (st, preview) = import(&app, &before, true).await;
    assert_eq!(st, 200);
    assert_eq!(preview["adds"], 3);
    assert_eq!(preview["already_present"], 0);
    assert_eq!(preview["new_tags"], json!(["chill", "rock"]));
    assert_eq!(preview["matched_by"], json!({"path": 2, "title_artist_duration": 0}));
    // dry run wrote nothing
    assert_eq!(export(&app).await.1["songs"].as_array().unwrap().len(), 0);

    let (st, applied) = import(&app, &before, false).await;
    assert_eq!(st, 200);
    assert_eq!(applied["adds"], 3);
    let (_, after) = export(&app).await;
    assert_eq!(after["songs"], before["songs"]);

    let (_, again) = import(&app, &before, false).await;
    assert_eq!(again["adds"], 0);
    assert_eq!(again["already_present"], 3);
}

#[tokio::test]
async fn fallback_ambiguous_and_unmatched() {
    let app = build_app();
    let doc = json!({"format":"aurora-tags","version":1,"exported_at":"x","songs":[
        {"path":"/old/1.mp3","title":"one","artist":"ART","duration":101,"tags":["fb"]},
        {"path":"/old/9.mp3","title":"Nope","artist":"Art","duration":5,"tags":["lost"]},
    ]});
    let (st, p) = import(&app, &doc, true).await;
    assert_eq!(st, 200);
    assert_eq!(p["adds"], 1);
    assert_eq!(p["matched_by"], json!({"path": 0, "title_artist_duration": 1}));
    assert_eq!(p["unmatched"], json!([{"path":"/old/9.mp3","title":"Nope","artist":"Art"}]));
}

#[tokio::test]
async fn fallback_respects_duration_tolerance() {
    let app = build_app();
    // give the fallback two candidates: song 1 (100 s) and song 2 retitled to match
    let doc = json!({"format":"aurora-tags","version":1,"exported_at":"x","songs":[
        {"path":"/old/x.mp3","title":"Two","artist":"Art","duration":200,"tags":["t"]},
    ]});
    let (_, p) = import(&app, &doc, true).await;
    assert_eq!(p["adds"], 1, "unique title/artist/duration matches");
    // Duration outside tolerance is unmatched
    let doc = json!({"format":"aurora-tags","version":1,"exported_at":"x","songs":[
        {"path":"/old/x.mp3","title":"Two","artist":"Art","duration":210,"tags":["t"]},
    ]});
    let (_, p) = import(&app, &doc, true).await;
    assert_eq!(p["adds"], 0);
    assert_eq!(p["unmatched"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn bad_format_and_version_are_400() {
    let app = build_app();
    for doc in [
        json!({"format":"other","version":1,"songs":[]}),
        json!({"format":"aurora-tags","version":99,"songs":[]}),
    ] {
        let (st, _, body) = call(&app, req("POST", "/api/tags/import?dry_run=1", Some(doc.to_string()))).await;
        assert_eq!(st, 400);
        assert!(body.contains("Unsupported"), "{body}");
    }
    let (st, _, _) = call(&app, req("POST", "/api/tags/import", Some("not json".into()))).await;
    assert_eq!(st, 400);
}

/// The same library read again elsewhere: other ids, no paths to go by.
async fn read_again(state: &AppState) {
    state.conn.lock().await.execute_batch("DELETE FROM songs WHERE file_path IS NULL").unwrap();
    unfiled(state, 20, "Far", "Alb", "server:2").await;
    unfiled(state, 21, "Far", "Other", "server:2").await;
    // a file of the same song does not stand in the way
    state
        .conn
        .lock()
        .await
        .execute_batch(
            "INSERT INTO songs (id, title, artist, album, duration, file_path, source, created_at, updated_at) \
             VALUES (22,'Far','Art','Alb',150,'/m/far.mp3','manual','2025-01-01T00:00:00Z','2025-01-01T00:00:00Z')",
        )
        .unwrap();
}

#[tokio::test]
async fn tags_of_songs_without_a_file_are_found_again_by_what_they_are() {
    let (state, app) = build_state();
    unfiled(&state, 10, "Far", "Alb", "server:1").await;
    unfiled(&state, 11, "Far", "Other", "server:1").await;
    tag(&app, 10, &["one"]).await;
    tag(&app, 11, &["two"]).await;
    tag(&app, 1, &["filed"]).await;
    let (_, doc) = export(&app).await;
    let songs = doc["songs"].as_array().unwrap();
    assert_eq!(songs.len(), 3, "{doc}");
    assert_eq!(songs[0], json!({"path": "", "title": "Far", "artist": "Art", "album": "Alb", "duration": 150, "tags": ["one"]}));
    assert_eq!(songs[1]["album"], "Other");
    // a file's entry is as it was
    assert!(songs[2].get("album").is_none());
    assert!(!doc.to_string().contains("server:"));

    wipe(&app).await;
    read_again(&state).await;
    let (st, done) = import(&app, &doc, false).await;
    assert_eq!(st, 200, "{done}");
    assert_eq!(done["unmatched"], json!([]));
    let (_, after) = export(&app).await;
    let tags: Vec<Value> = after["songs"].as_array().unwrap().iter().map(|s| json!([s["path"], s["album"], s["tags"]])).collect();
    assert_eq!(tags, [json!(["", "Alb", ["one"]]), json!(["", "Other", ["two"]]), json!(["/m/1.mp3", null, ["filed"]])]);
}

#[tokio::test]
async fn a_line_break_in_a_title_or_a_path_makes_no_line_of_its_own_in_m3u() {
    let (state, app) = build_state();
    state
        .conn
        .lock()
        .await
        .execute_batch(
            "UPDATE songs SET title = 'One' || char(13) || char(10) || 'more' WHERE id = 1; \
             UPDATE songs SET file_path = '/m/2' || char(10) || '.mp3' WHERE id = 2;",
        )
        .unwrap();
    let (st, _, b) = call(&app, req("POST", "/api/playlists", Some(json!({"name": "Both"}).to_string()))).await;
    assert!(st.is_success(), "{b}");
    let id = serde_json::from_str::<Value>(&b).unwrap()["data"]["id"].as_i64().unwrap();
    for song in [1, 2] {
        let body = json!({"song_id": song}).to_string();
        let (st, _, b) = call(&app, req("POST", &format!("/api/playlists/{id}/songs"), Some(body))).await;
        assert!(st.is_success(), "{b}");
    }
    let (_, _, m3u) = call(&app, req("GET", &format!("/api/playlists/{id}/export?format=m3u8"), None)).await;
    assert_eq!(m3u, "#EXTM3U\n#EXTINF:100,Art - One  more\n/m/1.mp3\n");
}

#[tokio::test]
async fn a_playlist_keeps_its_songs_without_a_file_through_json_and_leaves_them_out_of_m3u() {
    let (state, app) = build_state();
    unfiled(&state, 10, "Far", "Other", "server:1").await;
    let (st, _, b) = call(&app, req("POST", "/api/playlists", Some(json!({"name": "Both"}).to_string()))).await;
    assert!(st.is_success(), "{b}");
    let id = serde_json::from_str::<Value>(&b).unwrap()["data"]["id"].as_i64().unwrap();
    for song in [10, 1] {
        let body = json!({"song_id": song}).to_string();
        let (st, _, b) = call(&app, req("POST", &format!("/api/playlists/{id}/songs"), Some(body))).await;
        assert!(st.is_success(), "{b}");
    }
    let export = |format: &'static str| req("GET", &format!("/api/playlists/{id}/export?format={format}"), None);

    let (_, _, m3u) = call(&app, export("m3u8")).await;
    assert_eq!(m3u, "#EXTM3U\n#EXTINF:100,Art - One\n/m/1.mp3\n");

    let (_, _, file) = call(&app, export("json")).await;
    assert!(!file.contains("server:") && !file.contains("http"), "{file}");
    read_again(&state).await;
    let boundary = "----b";
    let body = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"p.aurora.json\"\r\n\r\n{file}\r\n--{boundary}--\r\n"
    );
    let request = Request::builder()
        .method("POST")
        .uri("/api/playlists/import")
        .header("content-type", format!("multipart/form-data; boundary={boundary}"))
        .body(Body::from(body))
        .unwrap();
    let (st, _, b) = call(&app, request).await;
    assert_eq!(st, 200, "{b}");
    let done: Value = serde_json::from_str(&b).unwrap();
    assert_eq!(done["data"]["matched_count"], 2, "{b}");
    let new = done["data"]["playlist_id"].as_i64().unwrap();
    let (_, _, b) = call(&app, req("GET", &format!("/api/playlists/{new}"), None)).await;
    let songs = serde_json::from_str::<Value>(&b).unwrap();
    let ids: Vec<i64> = songs["data"]["songs"].as_array().unwrap().iter().map(|s| s["id"].as_i64().unwrap()).collect();
    assert_eq!(ids, [21, 1], "{b}");
}
