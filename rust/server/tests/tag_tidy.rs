//! GET /api/tags/tidy, POST /api/tags/remove and /api/tags/restore; tags on many songs at once.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use std::sync::Arc;
use tokio::sync::Mutex;
use tower::ServiceExt;

use aurora_server::AppState;

async fn call(app: &axum::Router, method: &str, uri: &str, body: Value) -> (StatusCode, Value) {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(if body.is_null() { String::new() } else { body.to_string() }))
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

#[tokio::test]
async fn tidy_remove_and_undo() {
    let conn = aurora_core::db::open_memory().unwrap();
    conn.execute_batch(
        "INSERT INTO songs (id, title, artist, genre, file_path, file_format, source, created_at, updated_at)
           VALUES (1, 't', 'a', 'Jazz', '/tmp/1.mp3', 'mp3', 'manual', '', '');",
    )
    .unwrap();
    aurora_core::db::queries::assign_tags(&conn, 1, &["jazz".into(), "evening".into()]).unwrap();
    let app = aurora_server::build_router(Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: None,
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    }));

    let (status, tidy) = call(&app, "GET", "/api/tags/tidy", Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    let tags = tidy["data"].as_array().unwrap();
    assert_eq!(tags.len(), 2);
    assert_eq!((&tags[0]["name"], &tags[0]["repeats_genre"]), (&json!("evening"), &json!(false)));
    assert_eq!((&tags[1]["name"], &tags[1]["repeats_genre"]), (&json!("jazz"), &json!(true)));

    let (status, removed) = call(&app, "POST", "/api/tags/remove", json!({"ids": [tags[1]["id"]]})).await;
    assert_eq!(status, StatusCode::OK);
    let (_, after) = call(&app, "GET", "/api/tags/tidy", Value::Null).await;
    assert_eq!(after["data"].as_array().unwrap().len(), 1);

    let (status, _) = call(&app, "POST", "/api/tags/restore", json!({"tags": removed["data"]})).await;
    assert_eq!(status, StatusCode::OK);
    let (_, again) = call(&app, "GET", "/api/tags/tidy", Value::Null).await;
    assert_eq!(again, tidy);
}

#[tokio::test]
async fn many_songs_are_tagged_and_undone_exactly() {
    let conn = aurora_core::db::open_memory().unwrap();
    for id in 1..=4 {
        conn.execute(
            "INSERT INTO songs (id, title, artist, file_path, file_format, source, created_at, updated_at)
               VALUES (?1, 't', 'a', '/tmp/' || ?1, 'mp3', 'manual', '', '')",
            [id],
        )
        .unwrap();
    }
    // half of them have it
    for id in [1, 3] {
        aurora_core::db::queries::assign_tags(&conn, id, &["calm".into()]).unwrap();
    }
    let app = aurora_server::build_router(Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: None,
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    }));
    let tags = || async {
        let (_, all) = call(&app, "POST", "/api/songs/by-ids", json!({"ids": [1, 2, 3, 4]})).await;
        all["data"].as_array().unwrap().iter().map(|s| s["tags"].clone()).collect::<Vec<_>>()
    };
    let before = tags().await;
    assert_eq!(before, [json!(["calm"]), json!([]), json!(["calm"]), json!([])]);

    let (status, put) = call(&app, "POST", "/api/tags/songs", json!({"song_ids": [1, 2, 3, 4, 99], "tag_names": ["Calm"]})).await;
    assert_eq!(status, StatusCode::OK, "{put}");
    assert_eq!((&put["data"][0]["song_ids"], &put["data"][0]["made"]), (&json!([2, 4]), &json!(false)));
    assert_eq!(tags().await, vec![json!(["calm"]); 4]);
    let (status, _) = call(&app, "POST", "/api/tags/untag", json!({"tags": put["data"]})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(tags().await, before);

    let id = &put["data"][0]["id"];
    let (status, taken) = call(&app, "POST", "/api/tags/songs/remove", json!({"song_ids": [1, 2, 3], "tag_ids": [id]})).await;
    assert_eq!(status, StatusCode::OK, "{taken}");
    assert_eq!(taken["data"][0]["song_ids"], json!([1, 3]));
    assert_eq!(tags().await, vec![json!([]); 4]);
    call(&app, "POST", "/api/tags/restore", json!({"tags": taken["data"]})).await;
    assert_eq!(tags().await, before);

    // a comma ends a name
    let (_, put) = call(&app, "POST", "/api/tags/songs", json!({"song_ids": [2], "tag_names": ["a, b"]})).await;
    assert_eq!(tags().await[1], json!(["a", "b"]));
    call(&app, "POST", "/api/tags/untag", json!({"tags": put["data"]})).await;
    assert_eq!(tags().await, before);
}
