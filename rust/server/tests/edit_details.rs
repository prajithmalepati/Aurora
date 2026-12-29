//! PUT /api/songs/details, its Undo, and POST /api/songs/{id}/details/file.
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

fn app() -> axum::Router {
    let conn = aurora_core::db::open_memory().unwrap();
    conn.execute_batch(
        "INSERT INTO songs (id, title, artist, artists, album, year, file_path, source, created_at, updated_at) VALUES
           (1, 'One', 'A', '[\"A\",\"B\"]', 'First', 1990, '/nowhere/1.mp3', 'local_scan', '', ''),
           (2, 'Two', 'A', NULL, 'Second', NULL, '/nowhere/2.mp3', 'local_scan', '', ''),
           (3, 'Three', 'C', NULL, NULL, 2001, NULL, 'manual', '', '');",
    )
    .unwrap();
    serve(conn)
}

fn serve(conn: aurora_core::rusqlite::Connection) -> axum::Router {
    aurora_server::build_router(Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: None,
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    }))
}

async fn songs(app: &axum::Router) -> Value {
    let (_, body) = call(app, "POST", "/api/songs/by-ids", json!({"ids": [1, 2, 3]})).await;
    let keys = ["title", "artist", "artists", "album", "album_artist", "year", "genre", "track_number", "disc_number"];
    body["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|song| Value::from(keys.map(|k| song[k].clone()).to_vec()))
        .collect()
}

async fn edit(app: &axum::Router, ids: Value, fields: Value) -> (StatusCode, Value) {
    call(app, "PUT", "/api/songs/details", json!({"ids": ids, "fields": fields})).await
}

#[tokio::test]
async fn several_songs_at_once_and_undo() {
    let app = app();
    let was = songs(&app).await;
    let fields = json!({"artist": " New ", "album": "Both", "album_artist": "Them", "year": 1984, "genre": "Pop"});
    let (status, body) = edit(&app, json!([1, 2, 3]), fields).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["data"]["songs"].as_array().unwrap().len(), 3);
    for song in songs(&app).await.as_array().unwrap() {
        assert_eq!((&song[1], &song[3], &song[4]), (&json!("New"), &json!("Both"), &json!("Them")));
        assert_eq!((&song[5], &song[6]), (&json!(1984), &json!("Pop")));
        assert_ne!(song[2], json!(["A", "B"]), "the list must not go on saying the old artist");
    }

    let (status, body) = call(&app, "POST", "/api/songs/details/restore", json!({"before": body["data"]["before"]})).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(songs(&app).await, was);
}

#[tokio::test]
async fn undo_takes_back_5000_songs_with_long_names() {
    let conn = aurora_core::db::open_memory().unwrap();
    conn.execute_batch(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000)
         INSERT INTO songs (id, title, artist, album, album_artist, genre, source, created_at, updated_at)
         SELECT i, printf('%.300c', 't') || i, printf('%.200c', 'a'), printf('%.200c', 'b'), printf('%.200c', 'c'),
                printf('%.100c', 'g'), 'manual', '', '' FROM n;",
    )
    .unwrap();
    let app = serve(conn);
    let ids: Vec<i64> = (1..=5000).collect();
    let fields = json!({"artist": "X", "album": "Y", "album_artist": "Z", "genre": "W"});
    let (status, body) = edit(&app, json!(ids), fields).await;
    assert_eq!(status, StatusCode::OK);
    let undo = json!({"before": body["data"]["before"]});
    assert!(undo.to_string().len() > 2 * 1024 * 1024, "larger than a request is by default");

    let (status, body) = call(&app, "POST", "/api/songs/details/restore", undo).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["data"]["songs"].as_array().unwrap().len(), 5000);
    assert_eq!(body["data"]["songs"][4999]["artist"].as_str().map(str::len), Some(200));
}

#[tokio::test]
async fn a_song_says_that_something_was_typed_for_it() {
    let app = app();
    let flag = async |app: &axum::Router| call(app, "GET", "/api/songs/1", Value::Null).await.1["data"]["edited"].clone();
    assert_eq!(flag(&app).await, Value::Null);
    edit(&app, json!([1]), json!({"title": "Typed"})).await;
    assert_eq!(flag(&app).await, json!(true));
    let (_, list) = call(&app, "GET", "/api/songs?limit=10", Value::Null).await;
    let marked = list["data"].as_array().unwrap().iter().filter(|s| s["edited"] == true).count();
    assert_eq!(marked, 1);
}

#[tokio::test]
async fn one_song_that_does_not_exist_changes_nothing() {
    let app = app();
    let was = songs(&app).await;
    let (status, _) = edit(&app, json!([1, 99, 2]), json!({"album": "Lost"})).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(songs(&app).await, was);
}

#[tokio::test]
async fn each_field_is_set_and_emptied_but_not_title_or_artist() {
    let app = app();
    for (field, at, value) in [
        ("title", 0, json!("T")),
        ("artist", 1, json!("Ar")),
        ("album", 3, json!("Al")),
        ("album_artist", 4, json!("AA")),
        ("year", 5, json!(1999)),
        ("genre", 6, json!("G")),
        ("track_number", 7, json!(4)),
        ("disc_number", 8, json!(2)),
    ] {
        let (status, _) = edit(&app, json!([1]), json!({field: value})).await;
        assert_eq!(status, StatusCode::OK, "{field}");
        assert_eq!(songs(&app).await[0][at], value, "{field}");
        let (status, _) = edit(&app, json!([1]), json!({field: ""})).await;
        if at < 2 {
            assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{field}");
        } else {
            assert_eq!(songs(&app).await[0][at], Value::Null, "{field}");
        }
    }
    for fields in [json!({"year": 0}), json!({"track_number": "x"}), json!({"duration": 3}), json!({"genre": 4})] {
        let (status, _) = edit(&app, json!([1]), fields.clone()).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{fields}");
    }
}

#[tokio::test]
async fn a_file_that_cannot_be_read_keeps_what_was_typed() {
    let app = app();
    edit(&app, json!([1]), json!({"title": "Typed"})).await;
    let (status, body) = call(&app, "POST", "/api/songs/1/details/file", Value::Null).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(songs(&app).await[0][0], "Typed");
    let (status, _) = call(&app, "POST", "/api/songs/3/details/file", Value::Null).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = call(&app, "POST", "/api/songs/99/details/file", Value::Null).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}
