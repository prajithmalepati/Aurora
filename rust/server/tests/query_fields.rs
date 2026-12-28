//! HTTP-level tests for field predicates, smart-playlist paging and facets.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::sync::Mutex;
use tower::ServiceExt;

use aurora_server::AppState;

fn build() -> (axum::Router, Arc<AppState>) {
    let conn = aurora_core::db::open_memory().expect("open_memory failed");
    let state = Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: None,
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    });
    (aurora_server::build_router(Arc::clone(&state)), state)
}

async fn send(app: &axum::Router, req: Request<Body>) -> (StatusCode, String) {
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    (status, String::from_utf8_lossy(&bytes).to_string())
}

fn post_json(uri: &str, body: &Value) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(serde_json::to_vec(body).unwrap()))
        .unwrap()
}

fn get(uri: &str) -> Request<Body> {
    Request::builder().uri(uri).body(Body::empty()).unwrap()
}

/// (title, artist, genre, year, format, plays)
type Row = (&'static str, &'static str, Option<&'static str>, Option<i64>, &'static str, i64);
const ROWS: &[Row] = &[
    ("Alpha", "Aphex Twin", Some("Electronic"), Some(1994), "flac", 9),
    ("Bravo", "Aphex Twin", Some("electronic"), Some(1994), "flac", 2),
    ("Charlie", "Drake", Some("Hip Hop"), Some(2016), "mp3", 7),
    ("Delta", "Drake", None, None, "mp3", 0),
    ("Echo", "Ghost", Some("Electronic"), Some(2001), "ogg", 50),
];

async fn seed(state: &Arc<AppState>) {
    let conn = state.conn.lock().await;
    for (i, (title, artist, genre, year, fmt, plays)) in ROWS.iter().enumerate() {
        let id = i as i64 + 1;
        conn.execute(
            "INSERT INTO songs (id, title, artist, genre, year, file_format, file_path, source,
                                created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'manual', '2024-01-01T00:00:00Z', '2024-01-01T00:00:00Z')",
            aurora_core::rusqlite::params![id, title, artist, genre, year, fmt, format!("/m/{title}.x")],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO aurora_ext (song_id, play_count) VALUES (?1, ?2)",
            [id, *plays],
        )
        .unwrap();
    }
    // Echo is gone from disk.
    conn.execute("UPDATE songs SET missing_since = '2026-01-01T00:00:00Z' WHERE title = 'Echo'", [])
        .unwrap();
}

fn titles(body: &str) -> Vec<String> {
    let v: Value = serde_json::from_str(body).unwrap();
    v["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["title"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
async fn filter_endpoint_runs_field_queries() {
    let (app, state) = build();
    seed(&state).await;
    let (st, body) = send(&app, post_json("/api/filter", &json!({"query": "played:>5"}))).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(titles(&body), ["Alpha", "Charlie"]);
    let (_, body) = send(
        &app,
        post_json("/api/filter", &json!({"query": "artist:\"aphex twin\" AND year:1990..1999"})),
    )
    .await;
    assert_eq!(titles(&body), ["Alpha", "Bravo"]);
}

#[tokio::test]
async fn filter_parse_error_is_400_with_engine_message() {
    let (app, _s) = build();
    let (st, body) = send(&app, post_json("/api/filter", &json!({"query": "played:>abc"}))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert_eq!(
        body,
        r#"{"detail":"Invalid query syntax: Invalid value '>abc' for field 'played'"}"#
    );
}

#[tokio::test]
async fn filter_internal_failure_is_500_with_fixed_copy() {
    let (app, state) = build();
    state
        .conn
        .lock()
        .await
        .execute_batch("DROP TABLE aurora_ext")
        .unwrap();
    let (st, body) = send(&app, post_json("/api/filter", &json!({"query": "rock"}))).await;
    assert_eq!(st, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(body, r#"{"detail":"Filter failed"}"#);
}

async fn make_smart(app: &axum::Router, query: &str) -> i64 {
    let (st, body) = send(
        app,
        post_json("/api/smart-playlists", &json!({"name": "SP", "query": query})),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED, "{body}");
    let v: Value = serde_json::from_str(&body).unwrap();
    v["data"]["id"].as_i64().unwrap()
}

#[tokio::test]
async fn smart_playlist_unpaged_response_is_unchanged() {
    let (app, state) = build();
    seed(&state).await;
    let id = make_smart(&app, "genre:electro").await;
    let (st, body) = send(&app, get(&format!("/api/smart-playlists/{id}/songs"))).await;
    assert_eq!(st, StatusCode::OK);
    let v: Value = serde_json::from_str(&body).unwrap();
    // Exactly today's envelope: data/message/meta{total}, nothing else.
    assert_eq!(v["meta"], json!({"total": 2}));
    assert_eq!(v["message"], "ok");
    assert_eq!(v.as_object().unwrap().len(), 3);
    assert_eq!(titles(&body), ["Alpha", "Bravo"]);
    // Same bytes as the filter endpoint's data for the same query.
    let (_, fbody) = send(&app, post_json("/api/filter", &json!({"query": "genre:electro"}))).await;
    let f: Value = serde_json::from_str(&fbody).unwrap();
    assert_eq!(v["data"], f["data"]);
}

#[tokio::test]
async fn smart_playlist_paging_reports_total() {
    let (app, state) = build();
    seed(&state).await;
    let id = make_smart(&app, "played:>=0").await; // Alpha Bravo Charlie Delta
    let (st, body) = send(
        &app,
        get(&format!("/api/smart-playlists/{id}/songs?limit=2&offset=1&sort=title&order=desc")),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let v: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["meta"]["total"], 4);
    assert_eq!(titles(&body), ["Charlie", "Bravo"]);
    let (_, body) = send(&app, get(&format!("/api/smart-playlists/{id}/songs?limit=2"))).await;
    assert_eq!(titles(&body), ["Alpha", "Bravo"]);
}

#[tokio::test]
async fn facets_count_sort_and_exclude() {
    let (app, state) = build();
    seed(&state).await;
    let (st, body) = send(&app, get("/api/facets?field=artist")).await;
    assert_eq!(st, StatusCode::OK);
    let v: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(
        v,
        json!({"data": [
            {"value": "Aphex Twin", "count": 2},
            {"value": "Drake", "count": 2}
        ]})
    );
    // Ghost (Echo) is missing; Delta's NULL genre is excluded.
    let (_, body) = send(&app, get("/api/facets?field=genre")).await;
    let v: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(
        v["data"],
        json!([
            {"value": "Electronic", "count": 1},
            {"value": "Hip Hop", "count": 1},
            {"value": "electronic", "count": 1}
        ])
    );
    let (_, body) = send(&app, get("/api/facets?field=year")).await;
    let v: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["data"][0], json!({"value": 1994, "count": 2}));
    let (_, body) = send(&app, get("/api/facets?field=format")).await;
    let v: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["data"][0], json!({"value": "flac", "count": 2}));
}

#[tokio::test]
async fn facets_unknown_field_is_400() {
    let (app, _s) = build();
    for uri in ["/api/facets?field=bogus", "/api/facets", "/api/facets?field=title"] {
        let (st, _) = send(&app, get(uri)).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "{uri}");
    }
}
