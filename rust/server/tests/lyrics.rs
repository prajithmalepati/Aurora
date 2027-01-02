//! GET /api/songs/{id}/lyrics: local sources, cache, and the opt-in LRCLIB lookup.
//! Only a local wiremock server is ever contacted.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::Value;
use std::sync::Arc;
use tokio::sync::Mutex;
use tower::ServiceExt;
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

use aurora_server::AppState;

// AURORA_LRCLIB_URL is process-global; tests that set it run one at a time.
static ENV_LOCK: Mutex<()> = Mutex::const_new(());

/// Only with `ENV_LOCK` held.
fn lrclib_at(server: &MockServer) {
    #[expect(clippy::disallowed_methods, reason = "the server reads it from there")]
    // SAFETY: Rust's reads of the environment are locked, and one test at a time sets this variable.
    unsafe { std::env::set_var("AURORA_LRCLIB_URL", server.uri()) };
}

struct Fixture {
    app: axum::Router,
    state: Arc<AppState>,
    dir: tempfile::TempDir,
}

fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let conn = aurora_core::db::open_memory().unwrap();
    let audio = dir.path().join("song.mp3");
    std::fs::write(&audio, b"not real audio").unwrap();
    conn.execute(
        "INSERT INTO songs (id, title, artist, album, duration, file_path, file_format, source, created_at, updated_at) \
         VALUES (1,'My Title','My Artist','My Album',200.4,?1,'mp3','manual','2025','2025')",
        [audio.to_str().unwrap()],
    )
    .unwrap();
    let state = Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: None,
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    });
    Fixture { app: aurora_server::build_router(state.clone()), state, dir }
}

async fn get(app: &axum::Router, uri: &str) -> (StatusCode, Value) {
    let r = app
        .clone()
        .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let st = r.status();
    let b = r.into_body().collect().await.unwrap().to_bytes();
    (st, serde_json::from_slice(&b).unwrap_or(Value::Null))
}

#[tokio::test]
async fn unknown_song_is_404() {
    let f = fixture();
    assert_eq!(get(&f.app, "/api/songs/99/lyrics").await.0, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn nothing_found_offline_is_null_and_not_cached() {
    let f = fixture();
    let (st, v) = get(&f.app, "/api/songs/1/lyrics").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["data"]["source"], Value::Null);
    assert_eq!(v["data"]["synced"], Value::Null);
    assert_eq!(v["data"]["plain"], Value::Null);
    let conn = f.state.conn.lock().await;
    assert!(aurora_core::db::lyrics::get_cached(&conn, 1).unwrap().is_none());
}

#[tokio::test]
async fn lrc_file_hit_is_cached_and_invalidated_by_newer_mtime() {
    let f = fixture();
    let lrc = f.dir.path().join("song.lrc");
    std::fs::write(&lrc, "[00:02.00]two\n[00:01.00]one\n").unwrap();
    let (_, v) = get(&f.app, "/api/songs/1/lyrics").await;
    assert_eq!(v["data"]["source"], "lrc_file");
    assert_eq!(v["data"]["synced"][0]["t_ms"], 1000);
    assert_eq!(v["data"]["synced"][0]["line"], "one");
    assert_eq!(v["data"]["plain"], Value::Null);
    {
        let conn = f.state.conn.lock().await;
        let c = aurora_core::db::lyrics::get_cached(&conn, 1).unwrap().unwrap();
        assert_eq!(c.source, "lrc_file");
    }
    // Removing the file changes no mtime, so the cached copy still serves.
    std::fs::remove_file(&lrc).unwrap();
    let (_, v) = get(&f.app, "/api/songs/1/lyrics").await;
    assert_eq!(v["data"]["source"], "lrc_file");
    // A newer .lrc invalidates the entry.
    {
        let conn = f.state.conn.lock().await;
        conn.execute("UPDATE lyrics_cache SET fetched_at = 1 WHERE song_id = 1", []).unwrap();
    }
    std::fs::write(&lrc, "[00:05.00]fresh\n").unwrap();
    let (_, v) = get(&f.app, "/api/songs/1/lyrics").await;
    assert_eq!(v["data"]["synced"][0]["line"], "fresh");
}

#[tokio::test]
async fn plain_lrc_file_becomes_plain() {
    let f = fixture();
    std::fs::write(f.dir.path().join("song.LRC"), "hello\nworld").unwrap();
    let (_, v) = get(&f.app, "/api/songs/1/lyrics").await;
    assert_eq!(v["data"]["source"], "lrc_file");
    assert_eq!(v["data"]["synced"], Value::Null);
    assert_eq!(v["data"]["plain"], "hello\nworld");
}

#[tokio::test]
async fn online_flag_off_never_calls_lrclib() {
    let _g = ENV_LOCK.lock().await;
    let server = MockServer::start().await;
    Mock::given(method("GET")).respond_with(ResponseTemplate::new(200)).expect(0).mount(&server).await;
    lrclib_at(&server);
    let f = fixture();
    let (_, v) = get(&f.app, "/api/songs/1/lyrics").await;
    assert_eq!(v["data"]["source"], Value::Null);
    let (_, _) = get(&f.app, "/api/songs/1/lyrics?online=0").await;
    drop(server); // verifies expect(0)
}

#[tokio::test]
async fn online_found_synced_then_served_from_cache() {
    let _g = ENV_LOCK.lock().await;
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/get"))
        .and(query_param("artist_name", "My Artist"))
        .and(query_param("track_name", "My Title"))
        .and(query_param("album_name", "My Album"))
        .and(query_param("duration", "200"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "instrumental": false,
            "plainLyrics": "one\ntwo",
            "syncedLyrics": "[00:01.00]one\n[00:02.00]two"
        })))
        .expect(1)
        .mount(&server)
        .await;
    lrclib_at(&server);
    let f = fixture();
    let (_, v) = get(&f.app, "/api/songs/1/lyrics?online=1").await;
    assert_eq!(v["data"]["source"], "lrclib");
    assert_eq!(v["data"]["synced"][1]["t_ms"], 2000);
    assert_eq!(v["data"]["plain"], "one\ntwo");
    let (_, v) = get(&f.app, "/api/songs/1/lyrics?online=1").await;
    assert_eq!(v["data"]["source"], "lrclib");
    // The request carries an identifying, non-personal User-Agent.
    let reqs = server.received_requests().await.unwrap();
    let ua = reqs[0].headers.get("user-agent").unwrap().to_str().unwrap().to_string();
    assert!(ua.starts_with("Aurora/") && ua.contains("github.com/prajithmalepati/Aurora"));
    drop(server);
}

#[tokio::test]
async fn online_found_plain_only() {
    let _g = ENV_LOCK.lock().await;
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "instrumental": false, "plainLyrics": "just words", "syncedLyrics": null
        })))
        .mount(&server)
        .await;
    lrclib_at(&server);
    let f = fixture();
    let (_, v) = get(&f.app, "/api/songs/1/lyrics?online=1").await;
    assert_eq!(v["data"]["source"], "lrclib");
    assert_eq!(v["data"]["synced"], Value::Null);
    assert_eq!(v["data"]["plain"], "just words");
}

#[tokio::test]
async fn online_404_cached_negative_for_seven_days() {
    let _g = ENV_LOCK.lock().await;
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(404).set_body_json(serde_json::json!({"name":"TrackNotFound"})))
        .mount(&server)
        .await;
    lrclib_at(&server);
    let f = fixture();
    for _ in 0..2 {
        let (st, v) = get(&f.app, "/api/songs/1/lyrics?online=1").await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(v["data"]["source"], Value::Null);
    }
    // one /api/get and, finding nothing, one /api/search
    assert_eq!(asked(&server).await, ["/api/get", "/api/search"]);
    {
        let conn = f.state.conn.lock().await;
        let c = aurora_core::db::lyrics::get_cached(&conn, 1).unwrap().unwrap();
        assert_eq!(c.source, "none");
        // Age it past 7 days: the next online request asks again.
        conn.execute("UPDATE lyrics_cache SET fetched_at = fetched_at - ?1 WHERE song_id = 1", [8 * 24 * 3600]).unwrap();
    }
    // file mtime is "now", newer than the aged fetched_at, so the row is stale either way
    let _ = get(&f.app, "/api/songs/1/lyrics?online=1").await;
    assert_eq!(asked(&server).await.len(), 4);
    drop(server);
}

#[tokio::test]
async fn online_5xx_is_not_cached() {
    let _g = ENV_LOCK.lock().await;
    let server = MockServer::start().await;
    Mock::given(method("GET")).respond_with(ResponseTemplate::new(503)).expect(2).mount(&server).await;
    lrclib_at(&server);
    let f = fixture();
    for _ in 0..2 {
        let (st, v) = get(&f.app, "/api/songs/1/lyrics?online=1").await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(v["data"]["source"], Value::Null);
    }
    let conn = f.state.conn.lock().await;
    assert!(aurora_core::db::lyrics::get_cached(&conn, 1).unwrap().is_none());
    drop(conn);
    drop(server);
}

#[tokio::test]
async fn local_lrc_beats_online() {
    let _g = ENV_LOCK.lock().await;
    let server = MockServer::start().await;
    Mock::given(method("GET")).respond_with(ResponseTemplate::new(200)).expect(0).mount(&server).await;
    lrclib_at(&server);
    let f = fixture();
    std::fs::write(f.dir.path().join("song.lrc"), "[00:01.00]local\n").unwrap();
    let (_, v) = get(&f.app, "/api/songs/1/lyrics?online=1").await;
    assert_eq!(v["data"]["source"], "lrc_file");
    drop(server);
}

#[tokio::test]
async fn song_without_file_path_is_ok_offline_and_online_hits_lrclib_once() {
    let _g = ENV_LOCK.lock().await;
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/get"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "plainLyrics": "la la"
        })))
        .expect(1)
        .mount(&server)
        .await;
    lrclib_at(&server);
    let f = fixture();
    {
        let conn = f.state.conn.lock().await;
        conn.execute(
            "INSERT INTO songs (id, title, artist, file_format, source, created_at, updated_at) \
             VALUES (2,'Addon','Someone','mp3','addon','2025','2025')",
            [],
        )
        .unwrap();
    }
    let (st, v) = get(&f.app, "/api/songs/2/lyrics").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["data"]["source"], Value::Null);
    let (st, v) = get(&f.app, "/api/songs/2/lyrics?online=1").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["data"]["source"], "lrclib");
    assert_eq!(v["data"]["plain"], "la la");
    drop(server);
}

// Every line below is made up for these tests.
const TIMED: &str = "[00:01.00]paper boats\n[00:02.00]go by";

async fn lrclib() -> MockServer {
    let server = MockServer::start().await;
    lrclib_at(&server);
    server
}

async fn answers(server: &MockServer, at: &str, body: Value) {
    Mock::given(method("GET"))
        .and(path(at))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .mount(server)
        .await;
}

fn hit(title: &str, artist: &str, duration: f64, synced: &str) -> Value {
    serde_json::json!({ "trackName": title, "artistName": artist, "duration": duration,
        "plainLyrics": "their words", "syncedLyrics": synced })
}

async fn asked(server: &MockServer) -> Vec<String> {
    server.received_requests().await.unwrap().iter().map(|r| r.url.path().to_string()).collect()
}

/// Make the stored answer `days` old, and the files older still.
async fn age(f: &Fixture, days: i64) {
    let then = std::time::SystemTime::now() - std::time::Duration::from_secs(30 * 24 * 3600);
    for name in ["song.mp3", "song.lrc"] {
        if let Ok(file) = std::fs::File::options().write(true).open(f.dir.path().join(name)) {
            file.set_modified(then).unwrap();
        }
    }
    let conn = f.state.conn.lock().await;
    conn.execute("UPDATE lyrics_cache SET fetched_at = fetched_at - ?1", [days * 24 * 3600]).unwrap();
}

fn with_own_words() -> Fixture {
    let f = fixture();
    std::fs::write(f.dir.path().join("song.lrc"), "my own words").unwrap();
    f
}

const URI: &str = "/api/songs/1/lyrics";
const ONLINE: &str = "/api/songs/1/lyrics?online=1";

#[tokio::test]
async fn timed_words_from_lrclib_stand_above_own_words_without_times() {
    let _g = ENV_LOCK.lock().await;
    let server = lrclib().await;
    answers(&server, "/api/get", serde_json::json!({ "syncedLyrics": TIMED })).await;
    let f = with_own_words();
    let (_, v) = get(&f.app, URI).await;
    assert_eq!(v["data"]["plain"], "my own words");
    assert_eq!(asked(&server).await, Vec::<String>::new());
    let (_, v) = get(&f.app, ONLINE).await;
    assert_eq!(v["data"]["source"], "lrclib");
    assert_eq!(v["data"]["synced"][0]["line"], "paper boats");
    // the lookup off again: the words of the user's own file, and nothing is sent
    let (_, v) = get(&f.app, URI).await;
    assert_eq!(v["data"]["source"], "lrc_file");
    assert_eq!(v["data"]["plain"], "my own words");
    // and on again: what was fetched is still there
    let (_, v) = get(&f.app, ONLINE).await;
    assert_eq!(v["data"]["source"], "lrclib");
    assert_eq!(asked(&server).await, ["/api/get"]);
    assert_eq!(std::fs::read_to_string(f.dir.path().join("song.lrc")).unwrap(), "my own words");
}

#[tokio::test]
async fn fetched_words_are_still_shown_with_the_lookup_off() {
    let _g = ENV_LOCK.lock().await;
    let server = lrclib().await;
    answers(&server, "/api/get", serde_json::json!({ "syncedLyrics": TIMED })).await;
    let f = fixture();
    get(&f.app, ONLINE).await;
    let (_, v) = get(&f.app, URI).await;
    assert_eq!(v["data"]["source"], "lrclib");
    assert_eq!(v["data"]["synced"][1]["line"], "go by");
    assert_eq!(asked(&server).await.len(), 1);
}

#[tokio::test]
async fn search_takes_only_this_song_within_two_seconds() {
    let _g = ENV_LOCK.lock().await;
    let server = lrclib().await;
    let line = |s: &str| format!("[00:01.00]{s}");
    answers(&server, "/api/search", serde_json::json!([
        hit("My Title", "My Artist", 202.5, &line("too long")),
        hit("My Title", "My Artist", 198.3, &line("too short")),
        hit("My Title (Remix)", "My Artist", 200.4, &line("another title")),
        hit("My Title", "Another Artist", 200.4, &line("another artist")),
        hit("My Title", "My Artist", 200.4, ""),
        hit("My Title", "My Artist", 202.0, &line("near enough")),
        hit("my title!", "MY ARTIST", 201.0, &line("nearest")),
    ]))
    .await;
    let f = fixture();
    let (_, v) = get(&f.app, ONLINE).await;
    assert_eq!(v["data"]["source"], "lrclib");
    assert_eq!(v["data"]["synced"][0]["line"], "nearest");
    assert_eq!(asked(&server).await, ["/api/get", "/api/search"]);
    let reqs = server.received_requests().await.unwrap();
    let sent: Vec<String> = reqs[1].url.query_pairs().map(|(k, _)| k.into_owned()).collect();
    assert_eq!(sent, ["artist_name", "track_name"]);
}

#[tokio::test]
async fn a_song_with_guests_is_found_where_they_are_named_otherwise() {
    let _g = ENV_LOCK.lock().await;
    let server = lrclib().await;
    answers(&server, "/api/search", serde_json::json!([hit("My Title", "AC/DC, Ben", 200.4, TIMED)])).await;
    let f = fixture();
    f.state.conn.lock().await.execute("UPDATE songs SET artist = 'AC/DC feat. Ben'", []).unwrap();
    let (_, v) = get(&f.app, ONLINE).await;
    assert_eq!(v["data"]["source"], "lrclib");
    let reqs = server.received_requests().await.unwrap();
    let sent: Vec<String> = reqs.iter().filter_map(|r| r.url.query_pairs().find(|(k, _)| k == "artist_name").map(|(_, v)| v.into_owned())).collect();
    assert_eq!(sent, ["AC/DC feat. Ben", "AC/DC"]);
}

#[tokio::test]
async fn words_without_times_are_asked_about_once_and_again_later() {
    let _g = ENV_LOCK.lock().await;
    let server = lrclib().await;
    answers(&server, "/api/get", serde_json::json!({ "plainLyrics": "their words" })).await;
    answers(&server, "/api/search", serde_json::json!([])).await;
    let f = with_own_words();
    for uri in [ONLINE, ONLINE, URI, ONLINE] {
        let (_, v) = get(&f.app, uri).await;
        assert_eq!(v["data"]["source"], "lrc_file", "own words stand above LRCLIB's");
        assert_eq!(v["data"]["plain"], "my own words");
        assert_eq!(v["data"]["synced"], Value::Null);
    }
    assert_eq!(asked(&server).await, ["/api/get", "/api/search"]);
    age(&f, 8).await;
    get(&f.app, URI).await;
    assert_eq!(asked(&server).await.len(), 2, "lookup off sends nothing, however old the answer");
    get(&f.app, ONLINE).await;
    assert_eq!(asked(&server).await.len(), 4);
}

#[tokio::test]
async fn lrclibs_words_without_times_where_the_files_hold_none() {
    let _g = ENV_LOCK.lock().await;
    let server = lrclib().await;
    answers(&server, "/api/get", serde_json::json!({ "plainLyrics": "their words" })).await;
    answers(&server, "/api/search", serde_json::json!([])).await;
    let f = fixture();
    for _ in 0..2 {
        let (_, v) = get(&f.app, ONLINE).await;
        assert_eq!(v["data"]["source"], "lrclib");
        assert_eq!(v["data"]["plain"], "their words");
    }
    assert_eq!(asked(&server).await.len(), 2);
}

#[tokio::test]
async fn a_lookup_that_fails_is_said_and_not_remembered() {
    let _g = ENV_LOCK.lock().await;
    let server = lrclib().await;
    answers(&server, "/api/get", serde_json::json!({ "plainLyrics": "their words" })).await;
    Mock::given(path("/api/search")).respond_with(ResponseTemplate::new(503)).mount(&server).await;
    let f = with_own_words();
    for _ in 0..2 {
        let (_, v) = get(&f.app, ONLINE).await;
        assert_eq!(v["data"]["failed"], true);
        assert_eq!(v["data"]["plain"], "my own words");
    }
    assert_eq!(asked(&server).await.len(), 4);
}

#[tokio::test]
async fn words_in_other_letters_come_with_how_they_sound() {
    let f = fixture();
    std::fs::write(f.dir.path().join("song.lrc"), "[00:01.00]это бумага\n[00:02.00]paper boats").unwrap();
    let (_, body) = get(&f.app, "/api/songs/1/lyrics").await;
    assert_eq!(body["data"]["latin"], serde_json::json!(["eto bumaga", null]));
    assert_eq!(body["data"]["latin_plain"], Value::Null);
}

#[tokio::test]
async fn words_in_latin_letters_come_with_nothing_more() {
    let f = fixture();
    std::fs::write(f.dir.path().join("song.lrc"), "paper boats").unwrap();
    let (_, body) = get(&f.app, "/api/songs/1/lyrics").await;
    assert_eq!(body["data"]["plain"], "paper boats");
    assert_eq!(body["data"]["latin"], Value::Null);
    assert_eq!(body["data"]["latin_plain"], Value::Null);
}

#[tokio::test]
async fn an_answer_from_lrclib_without_end_is_not_read_to_the_end() {
    let _g = ENV_LOCK.lock().await;
    let server = lrclib().await;
    let long = format!("{}{}", serde_json::json!({ "syncedLyrics": TIMED }), " ".repeat(5 * 1024 * 1024));
    Mock::given(path("/api/get")).respond_with(ResponseTemplate::new(200).set_body_string(long)).mount(&server).await;
    let f = fixture();
    let (_, v) = get(&f.app, ONLINE).await;
    assert_eq!(v["data"]["failed"], true);
    assert_eq!(v["data"]["synced"], Value::Null);
}

/// Put a file beside the song that is older than anything Aurora has kept.
fn copy_in(f: &Fixture, words: &str) {
    let lrc = f.dir.path().join("song.lrc");
    std::fs::write(&lrc, words).unwrap();
    let then = std::time::SystemTime::now() - std::time::Duration::from_secs(30 * 24 * 3600);
    std::fs::File::options().write(true).open(&lrc).unwrap().set_modified(then).unwrap();
}

#[tokio::test]
async fn an_old_file_copied_in_stands_above_words_from_the_internet() {
    let _g = ENV_LOCK.lock().await;
    let server = lrclib().await;
    answers(&server, "/api/get", serde_json::json!({ "syncedLyrics": TIMED })).await;
    let f = fixture();
    assert_eq!(get(&f.app, ONLINE).await.1["data"]["source"], "lrclib");
    copy_in(&f, "[00:01.00]my own");
    for uri in [ONLINE, URI] {
        let (_, v) = get(&f.app, uri).await;
        assert_eq!(v["data"]["source"], "lrc_file", "{uri}");
        assert_eq!(v["data"]["synced"][0]["line"], "my own");
    }
    assert_eq!(asked(&server).await, ["/api/get"]);
}

#[tokio::test]
async fn an_old_file_without_times_is_seen_where_nothing_was_found() {
    let _g = ENV_LOCK.lock().await;
    let server = lrclib().await;
    let f = fixture();
    assert_eq!(get(&f.app, ONLINE).await.1["data"]["source"], Value::Null);
    copy_in(&f, "my own words");
    for _ in 0..3 {
        assert_eq!(get(&f.app, ONLINE).await.1["data"]["plain"], "my own words");
    }
    // asked once more for words with times, then not again
    assert_eq!(asked(&server).await.len(), 4);
}

#[tokio::test]
async fn an_old_file_that_takes_the_place_of_another_is_seen() {
    let f = fixture();
    copy_in(&f, "[00:01.00]first");
    assert_eq!(get(&f.app, URI).await.1["data"]["synced"][0]["line"], "first");
    copy_in(&f, "[00:01.00]second");
    assert_eq!(get(&f.app, URI).await.1["data"]["synced"][0]["line"], "second");
}

#[tokio::test]
async fn words_aurora_did_not_take_by_itself_are_never_replaced() {
    let _g = ENV_LOCK.lock().await;
    let server = lrclib().await;
    answers(&server, "/api/get", serde_json::json!({ "syncedLyrics": TIMED })).await;
    let f = fixture();
    // a kind this version does not know, older than every file
    f.state
        .conn
        .lock()
        .await
        .execute("INSERT INTO lyrics_cache (song_id, source, plain, fetched_at) VALUES (1, 'typed', 'as I hear it', 1)", [])
        .unwrap();
    std::fs::write(f.dir.path().join("song.lrc"), "[00:01.00]from a file").unwrap();
    for uri in [URI, ONLINE, URI] {
        let (_, v) = get(&f.app, uri).await;
        assert_eq!(v["data"]["plain"], "as I hear it", "{uri}");
    }
    assert!(asked(&server).await.is_empty());
}

/// One hit of a search, with times.
fn hit_of(title: &str, artist: &str, album: &str, seconds: f64) -> Value {
    serde_json::json!({
        "trackName": title, "artistName": artist, "albumName": album, "duration": seconds,
        "syncedLyrics": format!("[00:01.00] la {title}"), "plainLyrics": "la",
    })
}

fn searched(words: &str) -> wiremock::MockBuilder {
    Mock::given(method("GET")).and(path("/api/search")).and(query_param("q", words))
}

#[tokio::test]
async fn a_song_from_youtube_is_looked_up_by_what_it_is_called_and_not_the_video() {
    let _guard = ENV_LOCK.lock().await;
    let server = MockServer::start().await;
    lrclib_at(&server);
    let hits = [hit_of("Paper Planes", "Ines", "Glass Harbor", 200.0), hit_of("Paper Boats", "Ines", "Glass Harbor", 201.0)];
    searched("paper boats glass harbor").respond_with(ResponseTemplate::new(200).set_body_json(hits)).expect(2).mount(&server).await;
    let f = fixture();
    let video = "Paper Boats Full Video Song | Glass Harbor | Ines";
    let conn = f.state.conn.lock().await;
    conn.execute(
        "INSERT INTO songs (id, title, artist, duration, source, external_id, created_at, updated_at) \
         VALUES (2, ?1, 'Tide Music', 200, 'addon:aurora.youtube', 'aaaaaaaaaa1', 'x', 'x')",
        [video],
    )
    .unwrap();
    drop(conn);
    let ask = async |uri: String| get(&f.app, &uri).await.1["data"].clone();
    assert_eq!(ask("/api/songs/2/lyrics?online=1".into()).await["synced"][0]["line"], "la Paper Boats");

    // and one that is not in the library
    let title: String = url::form_urlencoded::byte_serialize(video.as_bytes()).collect();
    let outside = format!("/api/lyrics/outside?title={title}&artist=Tide+Music&duration=200");
    assert_eq!(ask(outside.clone()).await["synced"], Value::Null, "the lookup is off");
    for _ in 0..2 {
        assert_eq!(ask(format!("{outside}&online=1")).await["synced"][0]["line"], "la Paper Boats");
    }
}

#[tokio::test]
async fn a_video_longer_than_its_song_gets_the_words_without_their_times() {
    let _guard = ENV_LOCK.lock().await;
    let server = MockServer::start().await;
    lrclib_at(&server);
    let hits = [hit_of("Paper Boats", "Ines", "Glass Harbor", 260.0), hit_of("Paper Boats", "Ines", "Glass Harbor", 200.0)];
    searched("paper boats glass harbor").respond_with(ResponseTemplate::new(200).set_body_json(hits)).mount(&server).await;
    Mock::given(method("GET")).and(path("/api/search")).respond_with(ResponseTemplate::new(200).set_body_json(Value::Array(vec![]))).mount(&server).await;
    let f = fixture();
    let uri = |seconds: u32| format!("/api/lyrics/outside?title=Paper%20Boats%20Full%20Video%20|%20Glass%20Harbor%20|%20Ines&artist=Tide&duration={seconds}&online=1");
    let found = get(&f.app, &uri(204)).await.1["data"].clone();
    assert_eq!((&found["synced"], &found["plain"]), (&Value::Null, &Value::from("la")));
    assert_eq!(get(&f.app, &uri(230)).await.1["data"]["plain"], Value::Null, "another version");
}

#[tokio::test]
async fn a_gray_row_is_looked_up_with_the_names_the_playlist_has() {
    let _guard = ENV_LOCK.lock().await;
    let server = MockServer::start().await;
    lrclib_at(&server);
    let none: [Value; 0] = [];
    searched("paper boats glass harbor").respond_with(ResponseTemplate::new(200).set_body_json(none)).expect(1).mount(&server).await;
    Mock::given(method("GET"))
        .and(path("/api/search"))
        .and(query_param("track_name", "paper boats"))
        .and(query_param("artist_name", "Mira Vale"))
        .respond_with(ResponseTemplate::new(200).set_body_json([hit_of("Paper Boats", "Mira Vale & Ines", "Hits", 199.0)]))
        .expect(1)
        .mount(&server)
        .await;
    let f = fixture();
    let title = "Paper%20Boats%20(From%20%22Glass%20Harbor%22)";
    let uri = format!("/api/lyrics/outside?title={title}&artist=Mira%20Vale,%20Ines&duration=200&online=1");
    assert_eq!(get(&f.app, &uri).await.1["data"]["synced"][0]["line"], "la Paper Boats");
}
