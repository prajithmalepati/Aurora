//! GET /api/songs: what search looks at, and the ids-only form of the list.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use std::sync::Arc;
use tokio::sync::Mutex;
use tower::ServiceExt;

use aurora_server::AppState;

fn app() -> axum::Router {
    let conn = aurora_core::db::open_memory().unwrap();
    conn.execute_batch(
        "INSERT INTO songs (id, title, artist, album, duration, source, created_at, updated_at)
         VALUES
           (1, 'delta', 'Ann', 'Harbour Lights', 200, 'local_scan', '2026-01-04', 'n'),
           (2, 'Alpha', 'bob', NULL, 100, 'manual', '2026-01-03', 'n'),
           (3, 'charlie', 'Cleo', '100% Pure', 300, 'addon:x', '2026-01-02', 'n'),
           (4, 'alpha', 'Dee', 'Harbour Lights', 100, 'local_scan', '2026-01-01', 'n'),
           (5, 'Gone', 'Eve', 'Harbour Lights', 50, 'local_scan', '2026-01-05', 'n');
         UPDATE songs SET missing_since = '2026' WHERE id = 5;
         INSERT INTO tags (id, name, created_at) VALUES (1, 'a', 'n'), (2, 'b', 'n');
         INSERT INTO song_tags (song_id, tag_id) VALUES (1, 1), (1, 2);",
    )
    .unwrap();
    aurora_server::build_router(Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: None,
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    }))
}

async fn get(query: &str) -> Value {
    let request = Request::get(format!("/api/songs?{query}")).body(Body::empty()).unwrap();
    let response = app().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap()
}

fn ids(body: &Value) -> Vec<i64> {
    body["data"].as_array().unwrap().iter().map(|s| s["id"].as_i64().unwrap()).collect()
}

#[tokio::test]
async fn search_looks_at_the_album() {
    let body = get("search=harbour").await;
    assert_eq!(ids(&body), [4, 1]);
    assert_eq!(body["meta"]["total"], 2);
    assert_eq!(ids(&get("search=100%25").await), [3], "a percent sign is only itself");
}

#[tokio::test]
async fn ids_only_gives_the_whole_list_in_the_order_of_the_pages() {
    for query in [
        "",
        "sort=title&order=desc",
        "sort=artist",
        "sort=album&order=desc",
        "sort=duration",
        "sort=created_at&order=desc",
        "sort=file_format",
        "sort=play_count",
        "sort=last_played_at",
        "source=offline&sort=artist",
        "source=addon:x",
        "search=a&sort=duration&order=desc",
    ] {
        let pages = get(&format!("{query}&limit=100")).await;
        // limit and offset do not cut the ids short
        let all = get(&format!("{query}&ids_only=true&limit=1&offset=1")).await;
        assert_eq!(all["data"], json!(ids(&pages)), "{query}");
        assert_eq!(all["meta"]["total"], pages["meta"]["total"], "{query}");
    }
}
