//! /api/servers: add, test, sync, remove.

mod common;

use std::time::Duration;

use aurora_core::scrobble::secrets;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::*;
use serde_json::{Value, json};
use tower::ServiceExt;
use wiremock::matchers::{path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

fn request(method: &str, uri: &str, body: impl Into<String>) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.into()))
        .unwrap()
}

async fn post(app: &axum::Router, uri: &str, body: Value) -> Answer {
    send(app, request("POST", uri, body.to_string())).await
}

async fn answering(endpoint: &str, answer: ResponseTemplate, server: &MockServer) {
    Mock::given(path(format!("/rest/{endpoint}"))).respond_with(answer).mount(server).await;
}

/// Every byte of the database, the write-ahead log included.
fn database_bytes(dir: &std::path::Path) -> String {
    let mut all = String::new();
    for name in ["aurora.db", "aurora.db-wal"] {
        all.push_str(&String::from_utf8_lossy(&std::fs::read(dir.join(name)).unwrap_or_default()));
    }
    all
}

fn login(server: &MockServer) -> Value {
    json!({"url": format!("{}/", server.uri()), "username": "demo", "password": PASSWORD})
}

#[tokio::test]
async fn adding_keeps_the_secret_out_of_the_database_and_every_answer() {
    let server = MockServer::start().await;
    answering("ping", ok(json!({})), &server).await;
    let (app, state, dir) = app_with(None);

    let tested = post(&app, "/api/servers/test", login(&server)).await;
    assert_eq!(tested.status, StatusCode::OK, "{}", tested.text());
    assert_eq!(tested.json()["data"]["kind"], "navidrome");
    assert_eq!(get(&app, "/api/servers").await.json()["data"], json!([]), "a test stores nothing");

    let added = post(&app, "/api/servers", login(&server)).await;
    assert_eq!(added.status, StatusCode::OK, "{}", added.text());
    let data = added.json()["data"].clone();
    assert_eq!(data["base_url"], server.uri());
    assert_eq!(data["name"], "127.0.0.1");
    let listed = get(&app, "/api/servers").await;
    assert_eq!(listed.json()["data"][0]["username"], "demo");
    assert_eq!(listed.json()["data"][0]["syncing"], false);
    for a in [&tested, &added, &listed] {
        assert!(!a.text().contains(PASSWORD), "{}", a.text());
    }
    assert!(!database_bytes(dir.path()).contains(PASSWORD));
    let store = secrets::load(&secrets::path_for(state.db_path.as_deref().unwrap()));
    assert_eq!(store.servers["1"].secret, PASSWORD);

    assert_eq!(post(&app, "/api/servers", login(&server)).await.status, StatusCode::CONFLICT);
}

#[tokio::test]
async fn an_api_key_is_stored_without_a_user_name() {
    let server = MockServer::start().await;
    answering("ping", ok(json!({})), &server).await;
    answering(
        "getOpenSubsonicExtensions",
        ok(json!({"openSubsonicExtensions": [{"name": "apiKeyAuthentication", "versions": [1]}]})),
        &server,
    )
    .await;
    let (app, state, dir) = app_with(None);
    let body = json!({"url": server.uri(), "api_key": "KEY-very-secret", "name": " Attic "});
    let added = post(&app, "/api/servers", body).await;
    assert_eq!(added.status, StatusCode::OK, "{}", added.text());
    assert_eq!(added.json()["data"]["name"], "Attic");
    assert_eq!(added.json()["data"]["username"], "");
    assert!(!added.text().contains("KEY-very-secret"));
    assert!(!database_bytes(dir.path()).contains("KEY-very-secret"));
    let store = secrets::load(&secrets::path_for(state.db_path.as_deref().unwrap()));
    assert!(store.servers["1"].api_key);
}

#[tokio::test]
async fn refused_sign_ins_and_bad_requests_store_and_repeat_nothing() {
    let server = MockServer::start().await;
    answering("ping", ok(json!({"status": "failed", "error": {"code": 40, "message": PASSWORD}})), &server).await;
    let (app, _state, dir) = app_with(None);
    for uri in ["/api/servers", "/api/servers/test"] {
        let a = post(&app, uri, login(&server)).await;
        assert_eq!(a.status, StatusCode::BAD_REQUEST, "{}", a.text());
        assert_eq!(a.json()["code"], "wrong_credentials");
        assert!(!a.text().contains(PASSWORD));

        // serde's own messages repeat the value they could not read.
        for body in [
            format!("\"{PASSWORD}\""),
            format!(r#"{{"url": "http://h", "username": "u", "password": ["{PASSWORD}"]}}"#),
            format!(r#"{{"url": "http://h", "username": "u", "api_key": {{"{PASSWORD}": 1}}}}"#),
            format!("{{{PASSWORD}"),
        ] {
            let a = send(&app, request("POST", uri, body)).await;
            assert_eq!(a.status, StatusCode::BAD_REQUEST);
            assert!(!a.text().contains(PASSWORD), "{}", a.text());
        }
        for body in [
            json!({"url": format!("http://demo:{PASSWORD}@127.0.0.1"), "username": "demo", "password": PASSWORD}),
            json!({"url": server.uri()}),
            json!({"url": server.uri(), "password": PASSWORD}),
            json!({"url": server.uri(), "username": "demo", "password": PASSWORD, "api_key": "k"}),
        ] {
            let a = post(&app, uri, body).await;
            assert_eq!(a.status, StatusCode::BAD_REQUEST, "{}", a.text());
            assert!(!a.text().contains(PASSWORD), "{}", a.text());
        }
    }
    assert_eq!(get(&app, "/api/servers").await.json()["data"], json!([]));
    assert!(!dir.path().join("secrets.json").exists());
}

#[tokio::test]
async fn a_server_whose_sign_in_cannot_be_saved_is_not_added() {
    let server = MockServer::start().await;
    answering("ping", ok(json!({})), &server).await;
    let (app, _state, dir) = app_with(None);
    std::fs::write(dir.path().join("secrets.json"), "{ not json").unwrap();
    let a = post(&app, "/api/servers", login(&server)).await;
    assert_eq!(a.status, StatusCode::INTERNAL_SERVER_ERROR, "{}", a.text());
    assert!(!a.text().contains(PASSWORD));
    assert_eq!(get(&app, "/api/servers").await.json()["data"], json!([]));
}

async fn search(server: &MockServer, offset: &str, answer: ResponseTemplate) {
    Mock::given(path("/rest/search3"))
        .and(query_param("songOffset", offset))
        .respond_with(answer)
        .mount(server)
        .await;
}

fn one_song() -> ResponseTemplate {
    ok(json!({"searchResult3": {"song": [{"id": "r1", "title": "Trigger", "artist": "A"}]}}))
}

fn events(a: &Answer) -> Vec<Value> {
    String::from_utf8_lossy(&a.body)
        .lines()
        .filter_map(|l| l.strip_prefix("data: "))
        .map(|l| serde_json::from_str(l).unwrap())
        .collect()
}

#[tokio::test]
async fn sync_reports_progress_and_the_outcome() {
    let f = fixture().await;
    search(&f.server, "0", one_song()).await;
    search(&f.server, "1", ok(json!({"searchResult3": {}}))).await;
    let a = send(&f.app, request("POST", "/api/servers/1/sync", "")).await;
    assert_eq!(a.status, StatusCode::OK);
    assert_eq!(a.header(header::CONTENT_TYPE), "text/event-stream");
    let seen = events(&a);
    assert_eq!(seen[0], json!({"type": "progress", "done": 1}));
    let done = seen.last().unwrap();
    // The stored cover is gone from the server, so the song changed.
    assert_eq!((&done["type"], &done["updated"], &done["complete"]), (&json!("done"), &json!(1), &json!(true)));
    assert!(!a.text().contains(PASSWORD));
    assert!(get(&f.app, "/api/servers").await.json()["data"][0]["last_sync_at"].is_string());

    assert_eq!(send(&f.app, request("POST", "/api/servers/9/sync", "")).await.status, StatusCode::NOT_FOUND);

    f.server.reset().await;
    search(&f.server, "0", ResponseTemplate::new(200).set_body_string("<html>")).await;
    let failed = send(&f.app, request("POST", "/api/servers/1/sync", "")).await;
    let last = events(&failed).pop().unwrap();
    assert_eq!((&last["type"], &last["code"]), (&json!("error"), &json!("not_subsonic")));
}

#[tokio::test]
async fn one_sync_at_a_time_no_removal_meanwhile_and_disconnecting_cancels() {
    let f = fixture().await;
    search(&f.server, "0", one_song().set_delay(Duration::from_secs(20))).await;
    let running = f.app.clone().oneshot(request("POST", "/api/servers/1/sync", "")).await.unwrap();
    assert_eq!(running.status(), StatusCode::OK);
    assert_eq!(send(&f.app, request("POST", "/api/servers/1/sync", "")).await.status, StatusCode::CONFLICT);
    assert_eq!(get(&f.app, "/api/servers").await.json()["data"][0]["syncing"], true);
    let removal = send(&f.app, request("DELETE", "/api/servers/1?confirm=true", "")).await;
    assert_eq!(removal.status, StatusCode::CONFLICT);

    drop(running);
    let mut server = Value::Null;
    for _ in 0..100 {
        tokio::time::sleep(Duration::from_millis(20)).await;
        server = get(&f.app, "/api/servers").await.json()["data"][0].clone();
        if server["syncing"] == false {
            break;
        }
    }
    assert_eq!(server["syncing"], false);
    assert_eq!(server["last_error"], "The sync was cancelled");
}

#[tokio::test]
async fn removing_says_what_goes_and_needs_confirmation() {
    let f = fixture().await;
    f.state
        .conn
        .lock()
        .await
        .execute_batch(
            "INSERT INTO tags (name, created_at) VALUES ('t', 'x');
             INSERT INTO song_tags (song_id, tag_id) VALUES (1, 1);
             INSERT INTO playlists (name, created_at, updated_at) VALUES ('P', 'x', 'x');
             INSERT INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (1, 1, 0, 'x');",
        )
        .unwrap();
    let cache = f.dir.path().join("cache/server-covers/1");
    std::fs::create_dir_all(&cache).unwrap();

    for uri in ["/api/servers/1", "/api/servers/1?confirm=false"] {
        let a = send(&f.app, request("DELETE", uri, "")).await;
        assert_eq!(a.status, StatusCode::CONFLICT);
        assert_eq!(a.json()["data"], json!({"songs": 1, "tags": 1, "playlist_entries": 1}));
    }
    assert_eq!(get(&f.app, "/api/songs/1").await.status, StatusCode::OK);
    assert!(cache.exists());

    let a = send(&f.app, request("DELETE", "/api/servers/1?confirm=true", "")).await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.text());
    assert_eq!(a.json()["data"]["songs"], 1);
    assert_eq!(get(&f.app, "/api/songs/1").await.status, StatusCode::NOT_FOUND);
    assert_eq!(get(&f.app, "/api/servers").await.json()["data"], json!([]));
    assert!(!cache.exists());
    let stored = std::fs::read_to_string(f.dir.path().join("secrets.json")).unwrap();
    assert!(!stored.contains(PASSWORD));
    let again = send(&f.app, request("DELETE", "/api/servers/1?confirm=true", "")).await;
    assert_eq!(again.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn the_write_routes_have_the_usual_guards() {
    let writes = [
        ("POST", "/api/servers"),
        ("POST", "/api/servers/test"),
        ("POST", "/api/servers/1/sync"),
        ("DELETE", "/api/servers/1?confirm=true"),
    ];
    let (with_token, _s, _d) = app_with(Some("sidecar-token"));
    let (without, _s2, _d2) = app_with(None);
    for (method, uri) in writes {
        let a = send(&with_token, request(method, uri, "{}")).await;
        assert_eq!(a.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
        let mut foreign = request(method, uri, "{}");
        foreign.headers_mut().insert(header::ORIGIN, "https://evil.example".parse().unwrap());
        assert_eq!(send(&without, foreign).await.status, StatusCode::FORBIDDEN, "{method} {uri}");
    }
    let listed = send(&with_token, request("GET", "/api/servers", "")).await;
    assert_eq!(listed.status, StatusCode::UNAUTHORIZED);
}
