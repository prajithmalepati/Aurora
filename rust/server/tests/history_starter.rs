//! GET /api/history and POST /api/smart-playlists/starter.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::Value;
use std::sync::Arc;
use tokio::sync::Mutex;
use tower::ServiceExt;

use aurora_server::AppState;

fn build_app() -> axum::Router {
    let conn = aurora_core::db::open_memory().expect("open_memory failed");
    for id in 1..=3 {
        conn.execute(
            "INSERT INTO songs (id, title, artist, album, duration, file_path, file_format, source, created_at, updated_at) \
             VALUES (?1,'Song ' || ?1,'A','B',200,'/missing/t' || ?1 || '.mp3','mp3','manual','2025-01-01T00:00:00Z','2025-01-01T00:00:00Z')",
            [id],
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
    aurora_server::build_router(state)
}

async fn call(app: &axum::Router, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut b = Request::builder().method(method).uri(uri);
    let req = match body {
        Some(v) => {
            b = b.header("content-type", "application/json");
            b.body(Body::from(v.to_string())).unwrap()
        }
        None => b.body(Body::empty()).unwrap(),
    };
    let res = app.clone().oneshot(req).await.unwrap();
    let st = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (st, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
}

async fn play(app: &axum::Router, id: i64, at: i64) {
    let (st, _) = call(
        app,
        "POST",
        &format!("/api/songs/{id}/played"),
        Some(serde_json::json!({"started_at": at, "listened_ms": 100_000})),
    )
    .await;
    assert_eq!(st, 200);
}

#[tokio::test]
async fn history_empty() {
    let app = build_app();
    let (st, v) = call(&app, "GET", "/api/history", None).await;
    assert_eq!(st, 200);
    assert_eq!(v["data"].as_array().unwrap().len(), 0);
    assert!(v["meta"]["next_before"].is_null());
}

#[tokio::test]
async fn history_newest_first_and_paginated() {
    let app = build_app();
    let t = now() - 1000;
    play(&app, 1, t).await;
    play(&app, 2, t + 100).await;
    play(&app, 3, t + 200).await;
    let (_, v) = call(&app, "GET", "/api/history", None).await;
    let ids: Vec<i64> = v["data"].as_array().unwrap().iter().map(|r| r["song"]["id"].as_i64().unwrap()).collect();
    assert_eq!(ids, vec![3, 2, 1]);
    assert_eq!(v["data"][0]["listened_ms"], 100_000);
    assert!(v["data"][0]["play_event_id"].is_i64());
    // the song payload matches GET /api/songs/{id}, but for the waveform, which no list carries
    let (_, mut s) = call(&app, "GET", "/api/songs/3", None).await;
    assert!(s["data"].as_object_mut().unwrap().remove("waveform_peaks").is_some());
    assert_eq!(v["data"][0]["song"], s["data"]);

    let (_, p1) = call(&app, "GET", "/api/history?limit=2", None).await;
    assert_eq!(p1["data"].as_array().unwrap().len(), 2);
    let nb = p1["meta"]["next_before"].as_i64().unwrap();
    assert_eq!(nb, t + 100);
    let (_, p2) = call(&app, "GET", &format!("/api/history?limit=2&before={nb}"), None).await;
    assert_eq!(p2["data"].as_array().unwrap().len(), 1);
    assert_eq!(p2["data"][0]["song"]["id"], 1);
    let (_, p3) = call(&app, "GET", &format!("/api/history?before={t}"), None).await;
    assert!(p3["data"].as_array().unwrap().is_empty());
    assert!(p3["meta"]["next_before"].is_null());

    let (st, _) = call(&app, "GET", "/api/history?limit=201", None).await;
    assert_eq!(st, 400);
}

#[tokio::test]
async fn starter_creates_four_then_nothing_twice() {
    let app = build_app();
    // a manual playlist already uses one of the names
    let (st, _) = call(&app, "POST", "/api/playlists", Some(serde_json::json!({"name": "Most played"}))).await;
    assert!(st.is_success(), "{st}");
    let (st, v) = call(&app, "POST", "/api/smart-playlists/starter", None).await;
    assert_eq!(st, 201);
    let names: Vec<&str> = v["data"].as_array().unwrap().iter().map(|p| p["name"].as_str().unwrap()).collect();
    assert_eq!(names, vec!["Recently added", "Never played", "Forgotten favourites"]);
    let (_, v) = call(&app, "POST", "/api/smart-playlists/starter", None).await;
    assert!(v["data"].as_array().unwrap().is_empty());
    let (_, all) = call(&app, "GET", "/api/smart-playlists", None).await;
    assert_eq!(all["data"].as_array().unwrap().len(), 3);
}
