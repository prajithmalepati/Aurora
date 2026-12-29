//! Looking lyrics up at an address of the user's own. Only wiremock is contacted.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

mod common;

use aurora_core::db::lyrics;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use serde_json::{Value, json};
use tokio::sync::Mutex;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use common::{Answer, app_with, get, send};

// AURORA_LRCLIB_URL is process-global: the test that sets it runs alone.
static ENV_LOCK: Mutex<()> = Mutex::const_new(());

async fn put(app: &axum::Router, address: Value) -> Answer {
    let req = Request::builder().method("PUT").uri("/api/lyrics/address").header("content-type", "application/json");
    send(app, req.body(Body::from(json!({ "address": address }).to_string())).unwrap()).await
}

async fn library() -> (axum::Router, std::sync::Arc<aurora_server::AppState>, tempfile::TempDir) {
    let (app, state, dir) = app_with(None);
    state
        .conn
        .lock()
        .await
        .execute_batch(
            "INSERT INTO songs (id, title, artist, duration, source, created_at, updated_at) \
             VALUES (1, 'Paper Boats', 'The Harbor', 200, 'manual', '', '')",
        )
        .unwrap();
    (app, state, dir)
}

async fn words_at(server: &MockServer) {
    Mock::given(method("GET")).and(path("/own/api/get"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"syncedLyrics": "[00:01.00]hello"})))
        .mount(server).await;
}

#[tokio::test]
async fn an_own_address_is_asked_and_what_was_not_found_is_asked_again() {
    let _alone = ENV_LOCK.lock().await;
    let (app, state, _dir) = library().await;
    let usual = get(&app, "/api/lyrics/address").await.json();
    assert_eq!(usual["data"], json!({"address": null, "usual": "https://lrclib.net"}));

    let miss = lyrics::CachedLyrics { source: "none".into(), synced: None, plain: None, fetched_at: i64::from(u32::MAX) };
    lyrics::put_cached(&*state.conn.lock().await, 1, &miss).unwrap();
    let server = MockServer::start().await;
    words_at(&server).await;
    let address = format!("{}/own", server.uri());
    let set = put(&app, json!(format!("{address}/"))).await;
    assert_eq!((set.status, &set.json()["data"]["address"]), (StatusCode::OK, &json!(address)));
    let found = get(&app, "/api/songs/1/lyrics?online=1").await.json();
    assert_eq!(found["data"]["synced"][0]["line"], "hello");

    let back = put(&app, Value::Null).await;
    assert_eq!(back.json()["data"]["address"], Value::Null);
    assert_eq!(get(&app, "/api/lyrics/address").await.json()["data"]["address"], Value::Null);
}

#[tokio::test]
async fn an_address_that_cannot_be_used_changes_nothing() {
    let _alone = ENV_LOCK.lock().await;
    let (app, _state, _dir) = library().await;
    assert_eq!(put(&app, json!("http://nas:3300")).await.status, StatusCode::OK);
    for address in ["http://lyrics.example.com", "ftp://nas", "https://me:pw@example.com", "nonsense"] {
        assert_eq!(put(&app, json!(address)).await.status, StatusCode::BAD_REQUEST, "{address}");
    }
    assert_eq!(get(&app, "/api/lyrics/address").await.json()["data"]["address"], "http://nas:3300");
}

#[tokio::test]
async fn a_redirect_is_followed_on_the_same_server_only() {
    let _alone = ENV_LOCK.lock().await;
    let (app, state, _dir) = library().await;
    let (server, elsewhere) = (MockServer::start().await, MockServer::start().await);
    words_at(&server).await;
    let to = |at: String| ResponseTemplate::new(302).insert_header("location", at);
    Mock::given(path("/moved/api/get")).respond_with(to("/own/api/get".into())).mount(&server).await;
    Mock::given(path("/away/api/get")).respond_with(to(format!("{}/own/api/get", elsewhere.uri()))).mount(&server).await;

    put(&app, json!(format!("{}/moved", server.uri()))).await;
    let found = get(&app, "/api/songs/1/lyrics?online=1").await.json();
    assert_eq!(found["data"]["synced"][0]["line"], "hello");

    state.conn.lock().await.execute("DELETE FROM lyrics_cache", []).unwrap();
    put(&app, json!(format!("{}/away", server.uri()))).await;
    let found = get(&app, "/api/songs/1/lyrics?online=1").await.json();
    assert_eq!(found["data"]["failed"], true);
    assert!(elsewhere.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn the_environment_wins() {
    let _alone = ENV_LOCK.lock().await;
    let (app, _state, _dir) = library().await;
    let (own, given) = (MockServer::start().await, MockServer::start().await);
    words_at(&given).await;
    put(&app, json!(own.uri())).await;
    #[expect(clippy::disallowed_methods, reason = "the server reads it from there")]
    // SAFETY: Rust's reads of the environment are locked, and `ENV_LOCK` is held.
    unsafe { std::env::set_var("AURORA_LRCLIB_URL", format!("{}/own", given.uri())) };
    let found = get(&app, "/api/songs/1/lyrics?online=1").await.json();
    // SAFETY: as above
    unsafe { std::env::remove_var("AURORA_LRCLIB_URL") };
    assert_eq!(found["data"]["synced"][0]["line"], "hello");
    assert!(own.received_requests().await.unwrap().is_empty());
}
