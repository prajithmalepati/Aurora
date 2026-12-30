//! Smart-playlist integrity and POST /api/songs/by-ids.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::Value;
use std::sync::Arc;
use tokio::sync::Mutex;
use tower::ServiceExt;

use aurora_server::AppState;

fn build_state(token: Option<&str>) -> Arc<AppState> {
    let conn = aurora_core::db::open_memory().expect("open_memory failed");
    Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: None,
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: token.map(|t| t.to_string()),
    })
}

fn build_app() -> (axum::Router, Arc<AppState>) {
    let state = build_state(None);
    (aurora_server::build_router(Arc::clone(&state)), state)
}

async fn send(app: &axum::Router, req: Request<Body>) -> (StatusCode, String) {
    let response = app.clone().oneshot(req).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, String::from_utf8_lossy(&bytes).to_string())
}

fn json_req(method: &str, uri: &str, json: &Value) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(serde_json::to_vec(json).unwrap()))
        .unwrap()
}

fn plain(method: &str, uri: &str) -> Request<Body> {
    Request::builder().method(method).uri(uri).body(Body::empty()).unwrap()
}

async fn create_smart(app: &axum::Router, name: &str) -> i64 {
    let body = serde_json::json!({ "name": name, "query": "rock" });
    let (s, r) = send(app, json_req("POST", "/api/smart-playlists", &body)).await;
    assert_eq!(s, 201, "{r}");
    serde_json::from_str::<Value>(&r).unwrap()["data"]["id"].as_i64().unwrap()
}

async fn create_manual(app: &axum::Router, name: &str) -> i64 {
    let (s, r) = send(app, json_req("POST", "/api/playlists", &serde_json::json!({ "name": name }))).await;
    assert_eq!(s, 201, "{r}");
    serde_json::from_str::<Value>(&r).unwrap()["data"]["id"].as_i64().unwrap()
}

fn seed_songs(conn: &aurora_core::rusqlite::Connection, n: i64) {
    for i in 1..=n {
        conn.execute(
            "INSERT INTO songs (id, title, artist, album, duration, file_path, file_format, \
             source, created_at, updated_at) \
             VALUES (?1, ?2, 'Artist', 'Album', 200, ?3, 'mp3', 'manual', \
             '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z')",
            aurora_core::rusqlite::params![i, format!("Song {i}"), format!("/tmp/song{i}.mp3")],
        )
        .unwrap();
    }
}

// ── Manual list excludes smart playlists; rename/delete guarded ───────

#[tokio::test]
async fn manual_list_excludes_smart_playlists() {
    let (app, _) = build_app();
    create_smart(&app, "Smart One").await;
    let manual = create_manual(&app, "Manual One").await;
    let (s, r) = send(&app, plain("GET", "/api/playlists")).await;
    assert_eq!(s, 200);
    let v: Value = serde_json::from_str(&r).unwrap();
    let list = v["data"].as_array().unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0]["id"], manual);
    assert_eq!(v["meta"]["total"], 1);
}

#[tokio::test]
async fn put_and_delete_smart_via_manual_api_return_409() {
    let (app, state) = build_app();
    let id = create_smart(&app, "Smart One").await;

    let (s, r) = send(&app, json_req("PUT", &format!("/api/playlists/{id}"), &serde_json::json!({"name": "Hacked"}))).await;
    assert_eq!(s, 409, "{r}");
    let (s, r) = send(&app, plain("DELETE", &format!("/api/playlists/{id}"))).await;
    assert_eq!(s, 409, "{r}");

    let conn = state.conn.lock().await;
    let name: String = conn
        .query_row("SELECT name FROM playlists WHERE id = ?1", [id], |r| r.get(0))
        .expect("row must still exist");
    assert_eq!(name, "Smart One");
    let defs: i64 = conn
        .query_row("SELECT COUNT(*) FROM smart_playlist_definitions WHERE playlist_id = ?1", [id], |r| r.get(0))
        .unwrap();
    assert_eq!(defs, 1);
    drop(conn);

    // GET by id for a smart playlist is unchanged
    let (s, _) = send(&app, plain("GET", &format!("/api/playlists/{id}"))).await;
    assert_eq!(s, 200);
}

// ── update_smart_playlist validation ──────────────────────────────────

#[tokio::test]
async fn update_smart_empty_or_blank_name_returns_400() {
    let (app, _) = build_app();
    let id = create_smart(&app, "Smart One").await;
    for name in ["", "   "] {
        let (s, r) = send(&app, json_req("PUT", &format!("/api/smart-playlists/{id}"), &serde_json::json!({"name": name}))).await;
        assert_eq!(s, 400, "{r}");
    }
    let (_, r) = send(&app, plain("GET", &format!("/api/smart-playlists/{id}"))).await;
    assert_eq!(serde_json::from_str::<Value>(&r).unwrap()["data"]["name"], "Smart One");
}

#[tokio::test]
async fn update_smart_duplicate_name_returns_409_without_sql_text() {
    let (app, _) = build_app();
    let id = create_smart(&app, "Smart One").await;
    create_manual(&app, "Taken").await;
    let (s, r) = send(&app, json_req("PUT", &format!("/api/smart-playlists/{id}"), &serde_json::json!({"name": "Taken"}))).await;
    assert_eq!(s, 409, "{r}");
    let lower = r.to_lowercase();
    assert!(!lower.contains("unique") && !lower.contains("constraint"), "{r}");

    // Also against another smart playlist
    let other = create_smart(&app, "Smart Two").await;
    let (s, r) = send(&app, json_req("PUT", &format!("/api/smart-playlists/{other}"), &serde_json::json!({"name": "Smart One"}))).await;
    assert_eq!(s, 409, "{r}");

    // No dangling transaction: unrelated writes still succeed
    create_manual(&app, "After Conflict").await;
    let (s, r) = send(&app, json_req("POST", "/api/tags", &serde_json::json!({"name": "t1"}))).await;
    assert!(s.is_success(), "{s} {r}");
}

// ── POST /api/playlists/{id}/songs/batch ──────────────────────────────

#[tokio::test]
async fn many_songs_are_added_in_one_request() {
    let (app, state) = build_app();
    seed_songs(&*state.conn.lock().await, 3);
    let id = create_manual(&app, "Road, Trip").await;
    let add = |id: i64, ids: &[i64]| json_req("POST", &format!("/api/playlists/{id}/songs/batch"), &serde_json::json!({"song_ids": ids}));
    send(&app, add(id, &[2])).await;
    let (s, r) = send(&app, add(id, &[3, 2, 99, 1])).await;
    assert_eq!(s, 200, "{r}");
    let v: Value = serde_json::from_str(&r).unwrap();
    assert_eq!(v["data"], serde_json::json!({"added": 2, "already_there": [2], "not_found": [99]}));
    let (_, r) = send(&app, plain("GET", &format!("/api/playlists/{id}"))).await;
    let v: Value = serde_json::from_str(&r).unwrap();
    let ids: Vec<i64> = v["data"]["songs"].as_array().unwrap().iter().map(|x| x["id"].as_i64().unwrap()).collect();
    assert_eq!((ids, &v["data"]["name"]), (vec![2, 3, 1], &serde_json::json!("Road, Trip")));

    assert_eq!(send(&app, add(999, &[1])).await.0, 404);
    let smart = create_smart(&app, "Smart One").await;
    assert_eq!(send(&app, add(smart, &[1])).await.0, 409);
}

// ── POST /api/songs/by-ids ────────────────────────────────────────────

#[tokio::test]
async fn by_ids_preserves_order_and_skips_unknown() {
    let (app, state) = build_app();
    seed_songs(&*state.conn.lock().await, 3);
    let (s, r) = send(&app, json_req("POST", "/api/songs/by-ids", &serde_json::json!({"ids": [3, 1, 2]}))).await;
    assert_eq!(s, 200, "{r}");
    let v: Value = serde_json::from_str(&r).unwrap();
    let ids: Vec<i64> = v["data"].as_array().unwrap().iter().map(|x| x["id"].as_i64().unwrap()).collect();
    assert_eq!(ids, vec![3, 1, 2]);

    let (_, r) = send(&app, json_req("POST", "/api/songs/by-ids", &serde_json::json!({"ids": [2, 999, 1, 2]}))).await;
    let v: Value = serde_json::from_str(&r).unwrap();
    let ids: Vec<i64> = v["data"].as_array().unwrap().iter().map(|x| x["id"].as_i64().unwrap()).collect();
    assert_eq!(ids, vec![2, 1, 2]);

    // Serialized like list_songs
    let (_, lr) = send(&app, plain("GET", "/api/songs?sort=created_at&limit=100")).await;
    let lv: Value = serde_json::from_str(&lr).unwrap();
    let from_list = lv["data"].as_array().unwrap().iter().find(|x| x["id"] == 1).unwrap().clone();
    let (_, r) = send(&app, json_req("POST", "/api/songs/by-ids", &serde_json::json!({"ids": [1]}))).await;
    let v: Value = serde_json::from_str(&r).unwrap();
    assert_eq!(v["data"][0], from_list);
}

#[tokio::test]
async fn by_ids_empty_returns_empty_array() {
    let (app, _) = build_app();
    let (s, r) = send(&app, json_req("POST", "/api/songs/by-ids", &serde_json::json!({"ids": []}))).await;
    assert_eq!(s, 200);
    assert_eq!(serde_json::from_str::<Value>(&r).unwrap()["data"], serde_json::json!([]));
}

#[tokio::test]
async fn by_ids_over_limit_returns_400() {
    let (app, _) = build_app();
    let ids: Vec<i64> = (1..=5001).collect();
    let (s, r) = send(&app, json_req("POST", "/api/songs/by-ids", &serde_json::json!({"ids": ids}))).await;
    assert_eq!(s, 400);
    assert!(r.contains("Too many ids (max 5000)"), "{r}");
    let ids: Vec<i64> = (1..=5000).collect();
    let (s, _) = send(&app, json_req("POST", "/api/songs/by-ids", &serde_json::json!({"ids": ids}))).await;
    assert_eq!(s, 200);
}

#[tokio::test]
async fn by_ids_invalid_body_returns_4xx() {
    let (app, _) = build_app();
    let (s, _) = send(&app, json_req("POST", "/api/songs/by-ids", &serde_json::json!({"nope": 1}))).await;
    assert!(s.is_client_error());
}

#[tokio::test]
async fn by_ids_requires_token_when_configured() {
    let state = build_state(Some("tok-12345678901234567890123456789012"));
    let app = aurora_server::build_router(state);
    let (s, _) = send(&app, json_req("POST", "/api/songs/by-ids", &serde_json::json!({"ids": []}))).await;
    assert_eq!(s, 401);
    let mut req = json_req("POST", "/api/songs/by-ids", &serde_json::json!({"ids": []}));
    req.headers_mut().insert("X-Aurora-Token", "tok-12345678901234567890123456789012".parse().unwrap());
    let (s, _) = send(&app, req).await;
    assert_eq!(s, 200);
}

#[tokio::test]
async fn rename_manual_playlist_to_existing_name_returns_409() {
    let (app, _) = build_app();
    create_manual(&app, "Taken").await;
    let id = create_manual(&app, "Other").await;
    let (s, r) = send(&app, json_req("PUT", &format!("/api/playlists/{id}"), &serde_json::json!({"name": "Taken"}))).await;
    assert_eq!(s, 409, "{r}");
    let lower = r.to_lowercase();
    assert!(!lower.contains("unique") && !lower.contains("constraint"), "{r}");
    assert_eq!(serde_json::from_str::<Value>(&r).unwrap()["detail"], "playlist with this name already exists");
    create_manual(&app, "After Conflict").await;
}

// ── Many songs at once ────────────────────────────────────────────────

#[tokio::test]
async fn many_songs_leave_a_playlist_at_once() {
    let (app, state) = build_app();
    seed_songs(&*state.conn.lock().await, 6);
    let id = create_manual(&app, "Long").await;
    let uri = |what: &str| format!("/api/playlists/{id}/songs/{what}");
    send(&app, json_req("POST", &uri("batch"), &serde_json::json!({ "song_ids": [1, 2, 3, 4, 5] }))).await;

    // one that is not in it is passed over
    let (s, r) = send(&app, json_req("POST", &uri("remove"), &serde_json::json!({ "song_ids": [4, 6, 1, 99] }))).await;
    assert_eq!(s, 200, "{r}");
    assert_eq!(serde_json::from_str::<Value>(&r).unwrap()["data"]["removed"], serde_json::json!([1, 4]));
    let (_, r) = send(&app, plain("GET", &format!("/api/playlists/{id}"))).await;
    let left = serde_json::from_str::<Value>(&r).unwrap()["data"]["songs"].clone();
    let places: Vec<_> = left.as_array().unwrap().iter().map(|s| (s["id"].as_i64(), s["position"].as_i64())).collect();
    assert_eq!(places, [(Some(2), Some(0)), (Some(3), Some(1)), (Some(5), Some(2))]);

    let smart = create_smart(&app, "Smart").await;
    let body = serde_json::json!({ "song_ids": [2] });
    assert_eq!(send(&app, json_req("POST", &format!("/api/playlists/{smart}/songs/remove"), &body)).await.0, 409);
    assert_eq!(send(&app, json_req("POST", "/api/playlists/999/songs/remove", &body)).await.0, 404);
}

// ── The covers for the side bar ───────────────────────────────────────

#[tokio::test]
async fn covers_are_the_first_that_differ() {
    let (app, state) = build_app();
    {
        let conn = state.conn.lock().await;
        seed_songs(&conn, 6);
        // titles in the other direction than ids; two of one album, one without a cover
        conn.execute_batch(
            "UPDATE songs SET title = 'T' || (9 - id), album = 'Album ' || id, album_art_path = id || '.jpg';
             UPDATE songs SET album = 'Album 1' WHERE id = 2;
             UPDATE songs SET album_art_path = NULL WHERE id = 3;",
        )
        .unwrap();
    }
    let ids = |r: &str| -> Vec<i64> {
        let answer: Value = serde_json::from_str(r).unwrap();
        answer["data"].as_array().unwrap().iter().map(|s| s["id"].as_i64().unwrap()).collect()
    };
    let id = create_manual(&app, "By hand").await;
    let all = serde_json::json!({ "song_ids": [2, 1, 3, 5, 4] });
    send(&app, json_req("POST", &format!("/api/playlists/{id}/songs/batch"), &all)).await;
    let (s, r) = send(&app, plain("GET", &format!("/api/playlists/{id}/covers"))).await;
    assert_eq!((s, ids(&r)), (StatusCode::OK, vec![2, 5, 4]));

    // after them those a source has for songs it waits for, while the source is switched on
    let of_list = || async { ids(&send(&app, plain("GET", &format!("/api/playlists/{id}/covers"))).await.1) };
    let change = async |sql: &str| state.conn.lock().await.execute_batch(sql).unwrap();
    change(&format!(
        "INSERT OR REPLACE INTO addons (id, base_url, manifest_json, enabled) VALUES ('films', 'builtin:films', '{{}}', 1);
         INSERT INTO playlist_missing (id, playlist_id, position, title, artist, added_at, outside) VALUES
           (70, {id}, 9, 'Found', 'A', 'x', '{{\"id\":\"v\",\"cover\":\"https://pictures.example/v.jpg\"}}'), (71, {id}, 10, 'Not found', 'A', 'x', NULL);"
    ))
    .await;
    assert_eq!(of_list().await, [2, 5, 4, -70]);
    change("UPDATE addons SET enabled = 0").await;
    assert_eq!(of_list().await, [2, 5, 4]);

    let rule = serde_json::json!({ "name": "By rule", "query": "added:>1d" });
    let (_, r) = send(&app, json_req("POST", "/api/smart-playlists", &rule)).await;
    let id = serde_json::from_str::<Value>(&r).unwrap()["data"]["id"].as_i64().unwrap();
    let (s, r) = send(&app, plain("GET", &format!("/api/smart-playlists/{id}/covers"))).await;
    assert_eq!((s, ids(&r)), (StatusCode::OK, vec![6, 5, 4, 2]));
    assert_eq!(send(&app, plain("GET", "/api/smart-playlists/999/covers")).await.0, 404);
}
