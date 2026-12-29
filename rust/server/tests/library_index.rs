//! GET /api/library/index: the columnar index behind the Mix wall.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use std::sync::Arc;
use tokio::sync::Mutex;
use tower::ServiceExt;

use aurora_core::rusqlite::Connection;
use aurora_server::AppState;

const COLUMNS: [&str; 16] = [
    "id", "title", "artist", "album", "album_artist", "year", "genre", "duration", "art",
    "artwork_url", "source", "color", "disc", "track", "tags", "playlists",
];

async fn index(conn: Connection) -> Value {
    ask(conn, "/api/library/index").await
}

async fn ask(conn: Connection, address: &str) -> Value {
    let app = aurora_server::build_router(Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: None,
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    }));
    let request = Request::get(address).body(Body::empty()).unwrap();
    let response = app.oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap()
}

fn run(conn: &Connection, sql: &str) {
    conn.execute_batch(sql).unwrap();
}

fn library() -> Connection {
    let conn = aurora_core::db::open_memory().unwrap();
    run(
        &conn,
        "INSERT INTO songs (id, title, artist, album, album_artist, year, genre, duration,
             album_art_path, artwork_url, source, dominant_color, created_at, updated_at)
         VALUES
           (7, 'Full', 'A', 'Alb', 'Band', 1999, 'Rock; Pop', 200, 'x.jpg', NULL, 'local_scan',
            'oklch(0.5000 0.2000 30.0)', 'n', 'n'),
           (3, 'Bare', '', '', '', 0, '', NULL, '', 'http://art', 'addon', '', 'n', 'n'),
           (5, 'Gone', 'A', 'Alb', NULL, 2001, 'Rock', 100, NULL, NULL, 'local_scan', NULL, 'n', 'n');
         UPDATE songs SET disc_number = 2, track_number = 5 WHERE id = 7;
         UPDATE songs SET disc_number = 0, track_number = 0 WHERE id = 3;
         UPDATE songs SET missing_since = '2026' WHERE id = 5;
         INSERT INTO tags (id, name, created_at) VALUES (2, 'gym', 'n'), (1, 'late night', 'n');
         INSERT INTO song_tags (song_id, tag_id) VALUES (7, 2), (7, 1), (5, 1), (3, 2);
         INSERT INTO playlists (id, name, created_at, updated_at)
           VALUES (4, 'Road', 'n', 'n'), (9, 'Empty', 'n', 'n');
         INSERT INTO playlist_songs (playlist_id, song_id, added_at) VALUES (4, 7, 'n'), (4, 5, 'n');",
    );
    conn
}

#[tokio::test]
async fn columns_are_ordered_by_id_without_missing_songs() {
    let body = index(library()).await;
    assert_eq!(body["message"], "ok");
    let songs = &body["data"]["songs"];
    let keys: Vec<&String> = songs.as_object().unwrap().keys().collect();
    assert_eq!(keys.len(), COLUMNS.len());
    for name in COLUMNS {
        assert_eq!(songs[name].as_array().unwrap().len(), 2, "column {name}");
    }
    assert_eq!(songs["id"], json!([3, 7]));
    assert_eq!(songs["title"], json!(["Bare", "Full"]));
    assert_eq!(songs["tags"], json!([[2], [1, 2]]));
    assert_eq!(songs["playlists"], json!([[], [4]]));
}

#[tokio::test]
async fn unknown_values_are_null_and_known_ones_pass_through() {
    let body = index(library()).await;
    let songs = &body["data"]["songs"];
    for name in ["artist", "album", "album_artist", "year", "genre", "duration", "art", "color", "disc", "track"] {
        assert_eq!(songs[name][0], Value::Null, "column {name}");
    }
    assert_eq!(songs["artwork_url"], json!(["http://art", null]));
    assert_eq!(songs["source"], json!(["addon", "local_scan"]));
    assert_eq!(songs["album_artist"][1], "Band");
    assert_eq!(songs["year"][1], 1999);
    assert_eq!(songs["genre"][1], "Rock; Pop");
    assert_eq!(songs["duration"][1], 200);
    assert_eq!(songs["disc"][1], 2);
    assert_eq!(songs["track"][1], 5);
    assert_eq!(songs["art"][1], "x.jpg");
    assert_eq!(songs["color"][1], "oklch(0.5000 0.2000 30.0)");
}

#[tokio::test]
async fn every_tag_and_playlist_is_named() {
    let body = index(library()).await;
    assert_eq!(body["data"]["tags"], json!([{"id": 2, "name": "gym"}, {"id": 1, "name": "late night"}]));
    assert_eq!(
        body["data"]["playlists"],
        json!([{"id": 9, "name": "Empty"}, {"id": 4, "name": "Road"}])
    );
}

#[tokio::test]
async fn an_empty_library_has_empty_columns() {
    let body = index(aurora_core::db::open_memory().unwrap()).await;
    for name in COLUMNS {
        assert_eq!(body["data"]["songs"][name], json!([]), "column {name}");
    }
    assert_eq!(body["data"]["tags"], json!([]));
    assert_eq!(body["data"]["playlists"], json!([]));
}

#[tokio::test]
async fn the_ground_gets_each_cover_once_from_all_over_the_library() {
    let conn = library();
    run(
        &conn,
        "INSERT INTO songs (id, title, artist, album_art_path, source, created_at, updated_at)
           VALUES (8, 'Same cover', 'A', 'x.jpg', 'local_scan', 'n', 'n'), (9, 'No cover', 'A', NULL, 'local_scan', 'n', 'n');
         WITH RECURSIVE n(i) AS (SELECT 100 UNION ALL SELECT i + 1 FROM n WHERE i < 1099)
           INSERT INTO songs (id, title, artist, album_art_path, source, created_at, updated_at)
             SELECT i, 'Song', 'B', i || '.jpg', 'local_scan', 'n', 'n' FROM n;",
    );
    let ids = |answer: &Value| answer["data"].as_array().unwrap().iter().map(|s| s["id"].as_i64().unwrap()).collect::<Vec<_>>();
    let all = ids(&ask(conn, "/api/library/covers").await);
    assert_eq!(all.len(), 256);
    // not the first ones of one corner
    assert!(all.iter().filter(|id| **id >= 600).count() > 80, "{all:?}");

    let mut few = ids(&ask(library(), "/api/library/covers").await);
    few.sort_unstable();
    assert_eq!(few, [3, 7], "a missing song has no cover on the ground");
}
