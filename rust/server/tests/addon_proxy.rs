//! What add-ons answer and how it is taken. Only stand-ins on this machine are contacted.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

mod common;

use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use aurora_core::db::queries;
use aurora_server::AppState;
use common::{Answer, app_with, get, send};

async fn register(state: &AppState, base_url: &str, manifest: Value) {
    queries::insert_addon(&*state.conn.lock().await, "x", base_url, None, None, &manifest.to_string()).unwrap();
}

async fn fail_count(app: &axum::Router) -> i64 {
    get(app, "/api/addons").await.json()["data"][0]["fail_count"].as_i64().unwrap()
}

async fn post(app: &axum::Router, uri: &str, body: Value) -> Answer {
    let request = Request::builder()
        .method("POST")
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    send(app, request).await
}

async fn answers(addon: &MockServer, at: &str, body: Value) {
    Mock::given(method("GET"))
        .and(path(at))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .mount(addon)
        .await;
}

/// An add-on that sends `head` and then keeps the line open.
async fn holding(head: &'static str) -> (String, tokio::sync::mpsc::Receiver<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let (sent, received) = tokio::sync::mpsc::channel(1);
    tokio::spawn(async move {
        let (mut line, _) = listener.accept().await.unwrap();
        let _ = line.read(&mut [0u8; 4096]).await;
        line.write_all(head.as_bytes()).await.unwrap();
        let _ = sent.send(()).await;
        tokio::time::sleep(Duration::from_secs(60)).await;
    });
    (base, received)
}

#[tokio::test]
async fn a_slow_answer_does_not_hold_up_the_library() {
    let (base, mut sent) = holding("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 50\r\n\r\n{").await;
    let (app, state, _dir) = app_with(None);
    register(&state, &base, json!({})).await;
    let search = tokio::spawn({
        let app = app.clone();
        async move { get(&app, "/api/addons/x/search?q=boats").await.status }
    });
    sent.recv().await.unwrap();
    // time for the headers to be read
    tokio::time::sleep(Duration::from_millis(200)).await;
    let songs = tokio::time::timeout(Duration::from_secs(1), get(&app, "/api/songs")).await;
    assert_eq!(songs.expect("the library waits for the add-on").status, StatusCode::OK);
    assert!(!search.is_finished());
    search.abort();
}

#[tokio::test]
async fn a_broken_answer_counts_as_a_failure_and_a_whole_one_clears_it() {
    let addon = MockServer::start().await;
    Mock::given(path("/search"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{"))
        .up_to_n_times(1)
        .mount(&addon)
        .await;
    answers(&addon, "/search", json!({"tracks": []})).await;
    let (app, state, _dir) = app_with(None);
    register(&state, &addon.uri(), json!({})).await;
    assert_eq!(get(&app, "/api/addons/x/search?q=a").await.status, StatusCode::BAD_GATEWAY);
    assert_eq!(fail_count(&app).await, 1);
    assert_eq!(get(&app, "/api/addons/x/search?q=a").await.status, StatusCode::OK);
    assert_eq!(fail_count(&app).await, 0);
}

#[tokio::test]
async fn an_error_never_holds_the_address_that_was_asked() {
    let (app, state, _dir) = app_with(None);
    // nobody is at home there any more
    let gone = {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        format!("http://{}/key-SECRET-9", listener.local_addr().unwrap())
    };
    register(&state, &gone, json!({})).await;
    let failed = get(&app, "/api/addons/x/search?q=boats").await;
    assert_eq!(failed.status, StatusCode::BAD_GATEWAY);
    assert!(!failed.text().contains("SECRET"), "{}", failed.text());
    let failed = post(&app, "/api/addons", json!({"base_url": format!("{gone}/other")})).await;
    assert_eq!(failed.status, StatusCode::BAD_GATEWAY);
    assert!(!failed.text().contains("SECRET"), "{}", failed.text());

    // the line breaks in the middle of an answer
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/key-SECRET-9", listener.local_addr().unwrap());
    tokio::spawn(async move {
        let (mut line, _) = listener.accept().await.unwrap();
        let _ = line.read(&mut [0u8; 4096]).await;
        line.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 50\r\n\r\n{").await.unwrap();
    });
    let failed = post(&app, "/api/addons", json!({"base_url": base})).await;
    assert_eq!(failed.status, StatusCode::BAD_GATEWAY);
    assert!(!failed.text().contains("SECRET"), "{}", failed.text());
}

async fn stored(state: &AppState, song: i64) -> (String, i64) {
    let conn = state.conn.lock().await;
    let (url, at): (String, String) = conn
        .query_row("SELECT stream_url, stream_url_expires_at FROM songs WHERE id = ?1", [song], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    (url, chrono::DateTime::parse_from_rfc3339(&at).unwrap().timestamp() - chrono::Utc::now().timestamp())
}

async fn save(app: &axum::Router) -> Answer {
    post(app, "/api/addons/x/save", json!({"title": "Paper boats", "artist": "A", "external_id": "t1"})).await
}

/// Song 7 of add-on `x`, whose address ran out long ago.
async fn old_song(state: &AppState) {
    let conn = state.conn.lock().await;
    conn.execute(
        "INSERT INTO songs (id, title, artist, source, external_id, stream_url, stream_url_expires_at, created_at, updated_at)
         VALUES (7, 't', 'a', 'addon:x', 't1', 'https://cdn.example/old', '2020-01-01T00:00:00.000+00:00', 'x', 'x')",
        [],
    )
    .unwrap();
}

#[tokio::test]
async fn an_address_is_kept_as_long_as_the_add_on_says() {
    let now = chrono::Utc::now().timestamp();
    // the manifest's 1800 seconds stand where the add-on names no time that can be one
    for (says, lasts) in [
        (json!(now + 60), 60),
        (json!(now - 60), -60),
        (json!(null), 1800),
        (json!("soon"), 1800),
        (json!(0), 1800),
        (json!(now * 1000), 1800),
        (json!(1e300), 1800),
    ] {
        let addon = MockServer::start().await;
        answers(&addon, "/stream/t1", json!({"url": "https://cdn.example/new", "expiresAt": says})).await;
        let (app, state, _dir) = app_with(None);
        register(&state, &addon.uri(), json!({"aurora": {"stream_ttl_seconds": 1800}})).await;
        let saved = save(&app).await;
        assert_eq!(saved.status, StatusCode::OK, "{}", saved.text());
        old_song(&state).await;
        assert_eq!(get(&app, "/api/songs/7/resolve").await.status, StatusCode::OK);
        for song in [saved.json()["data"]["id"].as_i64().unwrap(), 7] {
            let (url, left) = stored(&state, song).await;
            assert_eq!(url, "https://cdn.example/new");
            assert!((left - lasts).abs() <= 10, "{says}: {left}");
        }
    }
}

#[tokio::test]
async fn a_new_address_that_could_not_be_kept_is_an_error() {
    let addon = MockServer::start().await;
    answers(&addon, "/stream/t1", json!({"url": "https://cdn.example/key-SECRET-9"})).await;
    let (app, state, _dir) = app_with(None);
    register(&state, &addon.uri(), json!({})).await;
    old_song(&state).await;
    state
        .conn
        .lock()
        .await
        .execute_batch("CREATE TRIGGER full BEFORE UPDATE ON songs BEGIN SELECT RAISE(FAIL, 'disk full'); END;")
        .unwrap();
    let answer = get(&app, "/api/songs/7/resolve").await;
    assert_eq!(answer.status, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(!answer.text().contains("SECRET"), "{}", answer.text());
}

#[tokio::test]
async fn answers_are_read_with_and_without_the_data_around_them() {
    let search = json!({"tracks": [{"id": "t1", "title": "Paper boats", "artist": "A", "image": "https://a.example/c.jpg"}], "albums": [{"id": "al"}]});
    let stream = json!({"url": "https://cdn.example/a.mp3", "format": "mp3", "quality": "320kbps"});
    let lyrics = json!({"lyrics": "[00:01.00]go by"});
    let around = |inner: &Value| json!({"data": inner, "meta": {"addon_id": "x"}, "message": "ok"});
    // beside its own fields, a `data` of another kind is nothing to Aurora
    let beside = |inner: &Value| {
        let mut all = inner.clone();
        all["data"] = json!({"served_by": "node 3"});
        all
    };
    for shape in [&(|inner: &Value| inner.clone()) as &dyn Fn(&Value) -> Value, &around, &beside] {
        let addon = MockServer::start().await;
        answers(&addon, "/search", shape(&search)).await;
        answers(&addon, "/stream/t1", shape(&stream)).await;
        answers(&addon, "/lyrics", shape(&lyrics)).await;
        let (app, state, _dir) = app_with(None);
        register(&state, &addon.uri(), json!({})).await;

        let found = get(&app, "/api/addons/x/search?q=a").await.json();
        assert_eq!(found["data"]["tracks"][0]["title"], "Paper boats");
        assert_eq!(found["data"]["tracks"][0]["artworkURL"], "https://a.example/c.jpg");
        assert_eq!(found["data"]["albums"][0]["id"], "al");
        assert_eq!(get(&app, "/api/addons/x/stream/t1").await.json()["data"]["url"], "https://cdn.example/a.mp3");
        let words = get(&app, "/api/addons/x/lyrics?artist=A&title=T").await.json();
        assert_eq!(words["data"]["lyrics"], "[00:01.00]go by");
        assert_eq!(save(&app).await.status, StatusCode::OK);
        old_song(&state).await;
        assert_eq!(get(&app, "/api/songs/7/resolve").await.status, StatusCode::OK);
        assert_eq!(stored(&state, 7).await.0, "https://cdn.example/a.mp3");
    }
}

#[tokio::test]
async fn a_manifest_of_unsaid_length_is_read_up_to_its_limit() {
    for (padding, status) in [(1000, StatusCode::OK), (1024 * 1024, StatusCode::BAD_GATEWAY)] {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let (mut line, _) = listener.accept().await.unwrap();
            let _ = line.read(&mut [0u8; 4096]).await;
            let manifest = json!({"id": "x", "name": "X", "version": "1", "resources": ["search"]});
            let answer = format!("HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n{manifest}{}", " ".repeat(padding));
            let _ = line.write_all(answer.as_bytes()).await;
        });
        let (app, _state, _dir) = app_with(None);
        let added = post(&app, "/api/addons", json!({"base_url": base})).await;
        assert_eq!(added.status, status, "{}", added.text());
    }
}

#[tokio::test]
async fn songs_of_an_add_on_that_is_off_or_gone_do_not_play() {
    let (app, state, _dir) = app_with(None);
    register(&state, "https://addon.example", json!({})).await;
    {
        let conn = state.conn.lock().await;
        conn.execute(
            "INSERT INTO songs (id, title, artist, source, external_id, stream_url, stream_url_expires_at, created_at, updated_at)
             VALUES (7, 't', 'a', 'addon:x', 't1', 'https://192.0.2.1/a.mp3', '2999-01-01T00:00:00.000+00:00', 'x', 'x')",
            [],
        )
        .unwrap();
        queries::toggle_addon(&conn, "x", false).unwrap();
    }
    assert_eq!(get(&app, "/api/songs/7/resolve").await.status, StatusCode::FORBIDDEN);
    let stream = get(&app, "/api/songs/7/remote-stream").await;
    assert_eq!(stream.status, StatusCode::BAD_REQUEST);
    assert_eq!(stream.json()["detail"], "Addon is switched off or removed");

    queries::toggle_addon(&*state.conn.lock().await, "x", true).unwrap();
    assert_eq!(get(&app, "/api/songs/7/resolve").await.status, StatusCode::OK);

    queries::delete_addon(&*state.conn.lock().await, "x").unwrap();
    assert_eq!(get(&app, "/api/songs/7/resolve").await.status, StatusCode::NOT_FOUND);
    let stream = get(&app, "/api/songs/7/remote-stream").await;
    assert_eq!(stream.json()["detail"], "Addon is switched off or removed");
    // the song itself stays
    assert_eq!(get(&app, "/api/songs/7").await.status, StatusCode::OK);
}

#[tokio::test]
async fn a_manifest_needs_an_id() {
    for id in [json!(""), json!("  "), json!(5), json!(null), json!(["x"])] {
        let addon = MockServer::start().await;
        answers(&addon, "/manifest.json", json!({"id": id, "name": "X", "version": "1", "resources": ["search"]})).await;
        let (app, _state, _dir) = app_with(None);
        let added = post(&app, "/api/addons", json!({"base_url": addon.uri()})).await;
        assert_eq!(added.status, StatusCode::UNPROCESSABLE_ENTITY, "{id}");
        assert!(added.text().contains("id"), "{}", added.text());
        assert_eq!(get(&app, "/api/addons").await.json()["data"], json!([]));
    }
}

#[tokio::test]
async fn numbers_no_clock_can_hold_do_no_harm() {
    for (ttl, rpm) in [(json!(i64::MAX), json!(1u64 << 32)), (json!(-5), json!(0)), (json!("x"), json!("x"))] {
        let addon = MockServer::start().await;
        answers(&addon, "/stream/t1", json!({"url": "https://cdn.example/a.mp3"})).await;
        let (app, state, _dir) = app_with(None);
        register(&state, &addon.uri(), json!({"aurora": {"stream_ttl_seconds": ttl, "rate_limit_rpm": rpm}})).await;
        let saved = save(&app).await;
        assert_eq!(saved.status, StatusCode::OK, "{ttl} {rpm}: {}", saved.text());
    }
}

#[tokio::test]
async fn only_tracks_that_can_be_shown_and_added_reach_the_window() {
    let addon = MockServer::start().await;
    let whole = json!({"id": "t1", "title": "Paper boats", "artist": "A", "album": "B", "duration": 200, "artworkURL": "https://a.example/c.jpg",
        "streamURL": "https://a.example/s.mp3", "isrc": "X"});
    let odd = json!({"id": 5, "title": "Go by", "artist": "A", "album": {"name": "B"}, "duration": 200.4, "artworkURL": 1, "streamURL": ""});
    let tracks = json!([whole, odd, null, "t", {"title": "no id", "artist": "A"}, {"id": "", "title": "T", "artist": "A"},
        {"id": "t3", "title": {"en": "T"}, "artist": "A"}, {"id": "t4", "title": "no artist"}]);
    answers(&addon, "/search", json!({"tracks": tracks, "albums": {"a": 1}, "artists": null, "playlists": "none"})).await;
    let (app, state, _dir) = app_with(None);
    register(&state, &addon.uri(), json!({})).await;
    let data = &get(&app, "/api/addons/x/search?q=a").await.json()["data"];
    assert_eq!(data["tracks"], json!([whole, {"id": "5", "title": "Go by", "artist": "A", "album": null, "duration": 200, "artworkURL": null, "streamURL": null}]));
    for list in ["albums", "artists", "playlists"] {
        assert_eq!(data[list], json!([]), "{list}");
    }
}

#[tokio::test]
async fn tracks_that_are_no_list_are_none() {
    let addon = MockServer::start().await;
    answers(&addon, "/search", json!({"tracks": {"t1": {}}})).await;
    let (app, state, _dir) = app_with(None);
    register(&state, &addon.uri(), json!({})).await;
    assert_eq!(get(&app, "/api/addons/x/search?q=a").await.json()["data"]["tracks"], json!([]));
}
