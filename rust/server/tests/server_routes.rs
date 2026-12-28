//! /api/servers: add, test, sync, remove.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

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

/// The server has these many songs, all in one answer.
async fn having(server: &MockServer, songs: usize) {
    let list: Vec<Value> =
        (0..songs).map(|n| json!({"id": format!("n{n}"), "title": format!("Song {n}"), "artist": "A"})).collect();
    server.reset().await;
    search(server, "0", ok(json!({"searchResult3": {"song": list}}))).await;
    search(server, &songs.to_string(), ok(json!({"searchResult3": {}}))).await;
}

#[tokio::test]
async fn a_large_part_that_is_gone_waits_for_the_user_s_yes() {
    let f = fixture().await;
    let look = async |uri: &str| events(&send(&f.app, request("POST", uri, "")).await).pop().unwrap();
    let record = async || {
        let s = get(&f.app, "/api/servers").await.json()["data"][0].clone();
        (s["present_count"].as_i64().unwrap(), s["held_back"].as_i64().unwrap())
    };
    having(&f.server, 100).await;
    // the fixture's own song is not among them
    assert_eq!(look("/api/servers/1/sync").await["missing"], 1);

    having(&f.server, 60).await;
    let held = look("/api/servers/1/sync").await;
    assert_eq!((&held["missing"], &held["held_back"], &held["complete"]), (&json!(0), &json!(40), &json!(true)));
    assert_eq!(record().await, (100, 40));

    f.server.reset().await;
    search(&f.server, "0", ResponseTemplate::new(500)).await;
    assert_eq!(look("/api/servers/1/sync?mark_gone=true").await["type"], "error");
    assert_eq!(record().await, (100, 40), "a failed look settles nothing, even with a yes");

    having(&f.server, 100).await;
    look("/api/servers/1/sync").await;
    assert_eq!(record().await, (100, 0), "they are back");

    having(&f.server, 60).await;
    look("/api/servers/1/sync").await;
    having(&f.server, 70).await;
    let marked = look("/api/servers/1/sync?mark_gone=true").await;
    assert_eq!((&marked["missing"], &marked["held_back"]), (&json!(30), &json!(0)), "what is gone now");
    assert_eq!(record().await, (70, 0));
}

#[tokio::test]
async fn how_often_a_server_is_looked_at_is_kept() {
    let f = fixture().await;
    let every = async || get(&f.app, "/api/servers").await.json()["data"][0]["look_every"].clone();
    assert_eq!(every().await, Value::Null);
    for minutes in [15, 60, 0] {
        let a = send(&f.app, request("PUT", "/api/servers/1/look-every", json!({"minutes": minutes}).to_string())).await;
        assert_eq!(a.status, StatusCode::OK, "{}", a.text());
        assert_eq!(every().await, minutes);
    }
    for body in [r#"{"minutes": 1}"#, r#"{"minutes": -5}"#, r#"{"minutes": "x"}"#, "{}"] {
        let a = send(&f.app, request("PUT", "/api/servers/1/look-every", body)).await;
        assert_eq!(a.status, StatusCode::BAD_REQUEST, "{body}");
    }
    assert_eq!(every().await, 0);
    let none = send(&f.app, request("PUT", "/api/servers/9/look-every", r#"{"minutes": 15}"#)).await;
    assert_eq!(none.status, StatusCode::NOT_FOUND);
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
             INSERT INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (1, 1, 0, 'x');
             INSERT INTO play_events (song_id, started_at, listened_ms) VALUES (1, 100, 60000);",
        )
        .unwrap();
    let cache = f.dir.path().join("cache/server-covers/1");
    std::fs::create_dir_all(&cache).unwrap();

    for uri in ["/api/servers/1", "/api/servers/1?confirm=false"] {
        let a = send(&f.app, request("DELETE", uri, "")).await;
        assert_eq!(a.status, StatusCode::CONFLICT);
        assert_eq!(a.json()["data"], json!({"songs": 1, "tags": 1, "playlist_entries": 1, "plays": 1}));
    }
    assert_eq!(get(&f.app, "/api/songs/1").await.status, StatusCode::OK);
    assert!(cache.exists());

    let a = send(&f.app, request("DELETE", "/api/servers/1?confirm=true", "")).await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.text());
    assert_eq!(a.json()["data"]["songs"], 1);
    // its tag waits for the server to come back, and is counted nowhere
    assert_eq!(get(&f.app, "/api/songs/1").await.json()["data"]["tags"], json!(["t"]));
    assert_eq!(get(&f.app, "/api/songs").await.json()["data"], json!([]));
    assert_eq!(get(&f.app, "/api/tags").await.json()["data"][0]["song_count"], 0);
    assert_eq!(get(&f.app, "/api/health").await.json()["song_count"], 0);
    assert_eq!(get(&f.app, "/api/servers").await.json()["data"], json!([]));
    assert!(!cache.exists());
    let stored = std::fs::read_to_string(f.dir.path().join("secrets.json")).unwrap();
    assert!(!stored.contains(PASSWORD));
    let again = send(&f.app, request("DELETE", "/api/servers/1?confirm=true", "")).await;
    assert_eq!(again.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_server_whose_sign_in_cannot_be_erased_stays_as_it_was() {
    let f = fixture().await;
    let cache = f.dir.path().join("cache/server-covers/1");
    std::fs::create_dir_all(&cache).unwrap();
    // nothing can be written to the sign-ins, which can still be read
    let in_the_way = f.dir.path().join("secrets.json.tmp");
    std::fs::create_dir(&in_the_way).unwrap();

    let a = send(&f.app, request("DELETE", "/api/servers/1?confirm=true", "")).await;
    assert_eq!(a.status, StatusCode::INTERNAL_SERVER_ERROR, "{}", a.text());
    assert!(a.text().contains("was not removed") && !a.text().contains(PASSWORD), "{}", a.text());
    assert_eq!(get(&f.app, "/api/servers").await.json()["data"][0]["sign_in_again"], false);
    assert_eq!(get(&f.app, "/api/songs/1").await.status, StatusCode::OK);
    assert!(cache.exists());

    std::fs::remove_dir(in_the_way).unwrap();
    let a = send(&f.app, request("DELETE", "/api/servers/1?confirm=true", "")).await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.text());
}

#[tokio::test]
async fn the_write_routes_have_the_usual_guards() {
    let writes = [
        ("POST", "/api/servers"),
        ("POST", "/api/servers/test"),
        ("PUT", "/api/servers/1"),
        ("POST", "/api/servers/1/sync"),
        ("PUT", "/api/servers/1/look-every"),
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

// ── Changing a server ────────────────────────────────────────────────

const NEW_PASSWORD: &str = "pw-CHANGED-31";

/// Everything logged by this test binary.
struct Capture(std::sync::Mutex<Vec<String>>);

impl log::Log for Capture {
    fn enabled(&self, _: &log::Metadata) -> bool {
        true
    }
    fn log(&self, r: &log::Record) {
        // wiremock logs what it receives; only Aurora's side matters.
        if !r.target().starts_with("wiremock") {
            self.0.lock().unwrap().push(r.args().to_string());
        }
    }
    fn flush(&self) {}
}

static CAPTURE: Capture = Capture(std::sync::Mutex::new(Vec::new()));

async fn put(app: &axum::Router, id: i64, body: Value) -> Answer {
    send(app, request("PUT", &format!("/api/servers/{id}"), body.to_string())).await
}

/// Server 1 of the fixture with a tag and a playlist entry on its song.
async fn tagged_fixture() -> Fixture {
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
    f
}

/// The row, what hangs on its songs, and the sign-in file.
async fn snapshot(f: &Fixture) -> (Value, i64, String) {
    let row = get(&f.app, "/api/servers").await.json()["data"].clone();
    let kept = f
        .state
        .conn
        .lock()
        .await
        .query_row(
            "SELECT (SELECT COUNT(*) FROM songs WHERE id = 1) * 100
                  + (SELECT COUNT(*) FROM song_tags) * 10 + (SELECT COUNT(*) FROM playlist_songs)",
            [],
            |r| r.get(0),
        )
        .unwrap();
    (row, kept, std::fs::read_to_string(f.dir.path().join("secrets.json")).unwrap())
}

#[tokio::test]
async fn a_new_password_and_address_keep_the_songs_and_leak_nowhere() {
    let _ = log::set_logger(&CAPTURE);
    log::set_max_level(log::LevelFilter::Trace);
    let f = tagged_fixture().await;
    let moved = MockServer::start().await;
    answering("ping", ok(json!({})), &moved).await;
    let cache = f.dir.path().join("cache/server-covers/1");
    std::fs::create_dir_all(&cache).unwrap();

    let body = json!({"url": moved.uri(), "username": "demo2", "password": NEW_PASSWORD, "name": "Moved"});
    let a = put(&f.app, 1, body).await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.text());
    let (row, kept, stored) = snapshot(&f).await;
    assert_eq!(row[0]["id"], 1);
    assert_eq!((&row[0]["name"], &row[0]["username"]), (&json!("Moved"), &json!("demo2")));
    assert_eq!(row[0]["base_url"], moved.uri());
    assert_eq!(kept, 111, "song, tag and playlist entry stay");
    let store = secrets::load(&secrets::path_for(f.state.db_path.as_deref().unwrap()));
    assert_eq!((store.servers["1"].secret.as_str(), &store.servers["1"].base_url), (NEW_PASSWORD, &moved.uri()));
    assert!(!stored.contains(PASSWORD));
    assert!(!cache.exists(), "covers of the old address are dropped");
    for secret in [PASSWORD, NEW_PASSWORD] {
        assert!(!a.text().contains(secret) && !row.to_string().contains(secret));
        assert!(!database_bytes(f.dir.path()).contains(secret));
    }
    let tokens: Vec<String> = moved
        .received_requests()
        .await
        .unwrap()
        .iter()
        .flat_map(|r| r.url.query_pairs().filter(|(k, _)| k == "t").map(|(_, v)| v.into_owned()).collect::<Vec<_>>())
        .collect();
    assert!(!tokens.is_empty());
    for line in CAPTURE.0.lock().unwrap().iter() {
        for secret in tokens.iter().map(String::as_str).chain([NEW_PASSWORD]) {
            assert!(!line.contains(secret), "secret in log line: {line}");
        }
    }
}

#[tokio::test]
async fn a_change_that_cannot_be_made_changes_nothing() {
    let f = tagged_fixture().await;
    let url = f.server.uri();
    let before = snapshot(&f).await;
    let new = |u: &str| json!({"url": u, "username": "demo", "password": NEW_PASSWORD});

    // The server refuses the new sign-in.
    answering("ping", ok(json!({"status": "failed", "error": {"code": 40}})), &f.server).await;
    let a = put(&f.app, 1, new(&url)).await;
    assert_eq!((a.status, &a.json()["code"]), (StatusCode::BAD_REQUEST, &json!("wrong_credentials")));
    assert!(!a.text().contains(NEW_PASSWORD));
    assert_eq!(snapshot(&f).await, before);

    f.server.reset().await;
    answering("ping", ok(json!({})), &f.server).await;
    assert_eq!(put(&f.app, 9, new(&url)).await.status, StatusCode::NOT_FOUND);

    // Another server already has this address and user name.
    let other = MockServer::start().await;
    answering("ping", ok(json!({})), &other).await;
    let added = post(&f.app, "/api/servers", json!({"url": other.uri(), "username": "demo", "password": "x"})).await;
    assert_eq!(added.status, StatusCode::OK, "{}", added.text());
    let before = snapshot(&f).await;
    assert_eq!(put(&f.app, 1, new(&other.uri())).await.status, StatusCode::CONFLICT);
    assert_eq!(snapshot(&f).await, before);

    let claim = aurora_server::server_sync::Claim::take(f.state.db_path.as_deref().unwrap(), 1).unwrap();
    assert_eq!(put(&f.app, 1, new(&url)).await.status, StatusCode::CONFLICT);
    drop(claim);
    assert_eq!(snapshot(&f).await, before);

    let a = send(&f.app, request("PUT", "/api/servers/1", format!("\"{NEW_PASSWORD}\""))).await;
    assert_eq!(a.status, StatusCode::BAD_REQUEST);
    assert!(!a.text().contains(NEW_PASSWORD));
}

#[tokio::test]
async fn the_row_goes_back_when_the_sign_in_cannot_be_saved() {
    let f = tagged_fixture().await;
    let moved = MockServer::start().await;
    answering("ping", ok(json!({})), &moved).await;
    let mut row = get(&f.app, "/api/servers").await.json()["data"].clone();
    std::fs::write(f.dir.path().join("secrets.json"), "{ not json").unwrap();
    // no sign-in can be read from the broken file
    row[0]["sign_in_again"] = true.into();
    let a = put(&f.app, 1, json!({"url": moved.uri(), "username": "u2", "password": NEW_PASSWORD, "name": "n"})).await;
    assert_eq!(a.status, StatusCode::INTERNAL_SERVER_ERROR, "{}", a.text());
    assert!(!a.text().contains(NEW_PASSWORD));
    assert_eq!(get(&f.app, "/api/servers").await.json()["data"], row);
}

#[tokio::test]
async fn without_a_password_or_key_only_the_name_changes() {
    let f = tagged_fixture().await;
    let url = f.server.uri();
    let before = snapshot(&f).await;
    for body in [
        json!({"url": "http://192.0.2.1", "username": "demo", "name": "n"}),
        json!({"url": url, "username": "someone", "name": "n"}),
        json!({"url": url, "name": "n"}),
    ] {
        assert_eq!(put(&f.app, 1, body.clone()).await.status, StatusCode::BAD_REQUEST, "{body}");
    }
    assert_eq!(snapshot(&f).await, before);

    let a = put(&f.app, 1, json!({"url": format!("{url}/"), "username": "demo", "name": "Cellar", "password": ""})).await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.text());
    assert_eq!(a.json()["data"]["name"], "Cellar");
    let after = snapshot(&f).await;
    assert_eq!((after.1, &after.2), (before.1, &before.2));
    assert!(f.server.received_requests().await.unwrap().is_empty(), "no sign-in for a rename");
}

#[tokio::test]
async fn the_song_list_and_the_library_index_name_the_server() {
    let f = fixture().await;
    {
        let conn = f.state.conn.lock().await;
        conn.execute(
            "INSERT INTO songs (title, artist, source, created_at, updated_at) VALUES ('local', 'A', 'manual', 'x', 'x')",
            [],
        )
        .unwrap();
    }

    let own = get(&f.app, "/api/songs?source=server:1").await;
    assert_eq!(own.status, StatusCode::OK, "{}", own.text());
    assert_eq!(own.json()["meta"]["total"], 1, "{}", own.text());
    assert_eq!(own.json()["data"][0]["title"], "Trigger");

    for unknown in ["server:99", "server:x"] {
        let none = get(&f.app, &format!("/api/songs?source={unknown}")).await;
        assert_eq!(none.status, StatusCode::OK, "{}", none.text());
        assert_eq!((none.json()["meta"]["total"].clone(), none.json()["data"].clone()), (json!(0), json!([])));
    }

    let index = get(&f.app, "/api/library/index").await.json();
    assert_eq!(index["data"]["songs"]["source"], json!(["server:1", "manual"]));
}

#[tokio::test]
async fn a_server_that_no_longer_takes_the_sign_in_asks_for_it_again() {
    let server = MockServer::start().await;
    answering("ping", ok(json!({})), &server).await;
    let (app, state, _dir) = app_with(None);
    post(&app, "/api/servers", login(&server)).await;
    let asks = async || get(&app, "/api/servers").await.json()["data"][0]["sign_in_again"].clone();
    assert_eq!(asks().await, false);

    let refused = json!({"subsonic-response": {"status": "failed", "error": {"code": 40}}});
    answering("search3", ResponseTemplate::new(200).set_body_json(refused), &server).await;
    send(&app, request("POST", "/api/servers/1/sync", "")).await;
    assert_eq!(asks().await, true);

    secrets::update(&secrets::path_for(state.db_path.as_deref().unwrap()), |s| s.servers.clear()).unwrap();
    aurora_core::db::servers::finish_sync(&*state.conn.lock().await, 1, None).unwrap();
    assert_eq!(asks().await, true, "no sign-in is kept");
}

#[tokio::test]
async fn an_album_without_a_file_s_cover_names_the_server_s() {
    let f = fixture().await;
    f.state
        .conn
        .lock()
        .await
        .execute_batch(
            "UPDATE songs SET album = 'Theirs' WHERE id = 1;
             INSERT INTO songs (title, artist, album, source, album_art_path, created_at, updated_at) VALUES
               ('b', 'A', 'Mine', 'manual', 'm.jpg', 'x', 'x');
             INSERT INTO songs (title, artist, album, source, artwork_url, created_at, updated_at) VALUES
               ('c', 'A', 'Mine', 'server:1', '/api/servers/1/cover/al-9', 'x', 'x');",
        )
        .unwrap();
    let albums = get(&f.app, "/api/albums").await.json()["data"].clone();
    let of = |name: &str| albums.as_array().unwrap().iter().find(|a| a["album_name"] == name).unwrap().clone();
    assert_eq!(of("Theirs")["artwork_url"], "/api/servers/1/cover/al-1");
    assert_eq!(of("Theirs")["source"], "server:1");
    // a file's own cover comes first, and nothing is added beside it
    assert_eq!(of("Mine")["cover_art_path"], "m.jpg");
    assert_eq!(of("Mine").get("artwork_url"), None);
}
