//! YouTube through a stand-in for the listener's yt-dlp.

#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

mod common;

use std::time::{Duration, Instant};

use aurora_core::db::queries::{ImportSong, import_playlist};
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::yt_dlp::{Fixture, ID, entry, fixture};
use common::{Answer, get, send};
use serde_json::{Value, json};
use wiremock::matchers::path;
use wiremock::{Mock, ResponseTemplate};

const ONE: &str = "aaaaaaaaaa1";

async fn search(f: &Fixture, words: &str) -> Answer {
    let words: String = url::form_urlencoded::byte_serialize(words.as_bytes()).collect();
    get(&f.app, &format!("/api/addons/{ID}/search?q={words}")).await
}

async fn listen(f: &Fixture, id: &str, range: Option<&str>) -> Answer {
    let mut ask = Request::builder().uri(format!("/api/addons/{ID}/listen/{id}"));
    if let Some(range) = range {
        ask = ask.header("range", range);
    }
    send(&f.app, ask.body(Body::empty()).unwrap()).await
}

async fn post(f: &Fixture, uri: &str, body: Value) -> Answer {
    let ask = Request::builder().method("POST").uri(uri).header("content-type", "application/json");
    send(&f.app, ask.body(Body::from(body.to_string())).unwrap()).await
}

/// `abcde`, as a host gives it that is asked for all of it by a range.
fn sound() -> ResponseTemplate {
    ResponseTemplate::new(206).insert_header("content-range", "bytes 0-4/5").set_body_raw(b"abcde".to_vec(), "audio/mp4")
}

async fn with_one_song() -> Fixture {
    let f = fixture(None).await;
    f.songs(&[entry(&f.files, ONE, "Paper Boats", "Mira Vale - Topic", 200)]);
    f
}

fn is(answer: &Answer, status: u16, words: &str) {
    assert_eq!((answer.status.as_u16(), answer.json()["detail"].as_str().unwrap_or_default()), (status, words));
}

#[tokio::test]
async fn it_is_off_until_it_is_switched_on_and_starts_nothing_before() {
    let f = with_one_song().await;
    let conn = f.state.conn.lock().await;
    aurora_core::db::queries::delete_addon(&conn, ID).unwrap();
    f.state.addon_state.sources.settle(&conn).unwrap();
    drop(conn);
    let row = &get(&f.app, "/api/addons").await.json()["data"][0];
    assert_eq!((&row["name"], &row["enabled"], &row["ready"]), (&json!("YouTube"), &json!(false), &json!(true)));
    assert_eq!(search(&f, "boats").await.status, StatusCode::FORBIDDEN);
    assert_eq!(listen(&f, ONE, None).await.status, StatusCode::FORBIDDEN);
    assert_eq!(post(&f, &format!("/api/addons/{ID}/ahead/{ONE}"), json!({})).await.status, StatusCode::FORBIDDEN);
    assert_eq!(f.asked(), [Value::Null; 0]);
}

#[tokio::test]
async fn without_yt_dlp_it_says_so_and_finds_it_once_it_is_there() {
    let f = with_one_song().await;
    let program = f.dir.path().join(format!("stand_in_yt_dlp{}", std::env::consts::EXE_SUFFIX));
    let away = f.dir.path().join("away");
    std::fs::rename(&program, &away).unwrap();
    assert_eq!(get(&f.app, "/api/addons").await.json()["data"][0]["ready"], false);
    is(&search(&f, "boats").await, 501, "yt-dlp was not found on this computer.");
    std::fs::rename(&away, &program).unwrap();
    assert_eq!(get(&f.app, "/api/addons").await.json()["data"][0]["ready"], true);
    assert_eq!(search(&f, "boats").await.status, StatusCode::OK);
}

#[tokio::test]
async fn songs_of_checked_and_artists_channels_come_first_and_no_streams() {
    let f = fixture(None).await;
    let song = |id: &str, title: &str, channel: &str, seconds| entry(&f.files, id, title, channel, seconds);
    let mut checked = song("aaaaaaaaaa3", "Mira Vale - Boats", "Mira Vale", 201);
    checked["channel_is_verified"] = json!(true);
    let mut live = song("aaaaaaaaaa5", "Boats all day", "Mira Vale - Topic", 100);
    live["live_status"] = json!("is_live");
    f.songs(&[
        song("aaaaaaaaaa1", "Boats by somebody", "Some Fan", 199),
        song("aaaaaaaaaa2", "An hour of boats", "Some Fan", 3600),
        checked,
        song("aaaaaaaaaa4", "Boats", "Mira Vale - Topic", 200),
        live,
    ]);
    let answer = search(&f, "boats").await.json();
    let tracks = answer["data"]["tracks"].as_array().unwrap();
    let named: Vec<_> = tracks.iter().map(|t| [&t["id"], &t["title"], &t["artist"]].map(|v| v.as_str().unwrap())).collect();
    assert_eq!(named, [
        ["aaaaaaaaaa3", "Boats", "Mira Vale"],
        ["aaaaaaaaaa4", "Boats", "Mira Vale"],
        ["aaaaaaaaaa1", "Boats by somebody", "Some Fan"],
    ]);
    assert_eq!(tracks[0]["artworkURL"], format!("{}/large.jpg", f.files.uri()));
    assert_eq!(tracks[0]["duration"], 201);
}

#[tokio::test]
async fn what_is_typed_is_one_part_of_one_argument() {
    let f = fixture(None).await;
    for words in ["--exec calc", "a\nb\" & echo %PATH% $(id) `id`", "ytsearch99:x"] {
        assert_eq!(search(&f, words).await.status, StatusCode::OK, "{words}");
    }
    let asked = f.asked();
    let last: Vec<&Value> = asked.iter().map(|a| a["args"].as_array().unwrap().last().unwrap()).collect();
    assert_eq!(last, ["ytsearch20:--exec calc", "ytsearch20:a b\" & echo %PATH% $(id) `id`", "ytsearch20:ytsearch99:x"]);
    let args = asked[0]["args"].as_array().unwrap();
    assert_eq!(args[..args.len() - 1], ["--ignore-config", "--no-exec", "--socket-timeout", "10", "--flat-playlist", "-J", "--"]);
    assert_eq!(asked[0]["secrets"], 0);

    for id in ["--exec%20calc", "aaaaaaaaaa", "..%2F..%2Fabcde", "aaaaaaaaaaaa"] {
        assert_eq!(listen(&f, id, None).await.status, StatusCode::BAD_REQUEST, "{id}");
        let save = json!({"title": "T", "artist": "A", "external_id": id});
        assert_eq!(post(&f, &format!("/api/addons/{ID}/save"), save).await.status, StatusCode::BAD_REQUEST, "{id}");
    }
    assert_eq!(f.asked().len(), 3);
}

#[tokio::test]
async fn a_song_plays_and_its_address_is_asked_for_once() {
    let f = with_one_song().await;
    Mock::given(path(format!("/file/{ONE}"))).respond_with(sound()).mount(&f.files).await;
    assert_eq!(post(&f, &format!("/api/addons/{ID}/ahead/{ONE}"), json!({})).await.status, StatusCode::OK);
    assert!(f.files.received_requests().await.unwrap().is_empty());

    let heard = listen(&f, ONE, None).await;
    assert_eq!((heard.status, heard.body.as_slice()), (StatusCode::OK, b"abcde".as_slice()));
    assert!(!heard.headers.contains_key(header::CONTENT_RANGE));
    // a host that is asked for a file without a range sends it slower than it plays
    assert_eq!(f.files.received_requests().await.unwrap()[0].headers["range"], "bytes=0-");
    assert_eq!(listen(&f, ONE, Some("bytes=0-")).await.status, StatusCode::PARTIAL_CONTENT);

    let save = json!({"title": "Paper Boats", "artist": "Mira Vale", "external_id": ONE});
    let id = post(&f, &format!("/api/addons/{ID}/save"), save).await.json()["data"]["id"].clone();
    assert_eq!(get(&f.app, &format!("/api/songs/{id}/resolve")).await.json()["data"]["type"], "stream");
    assert_eq!(get(&f.app, &format!("/api/songs/{id}/remote-stream")).await.body, b"abcde");
    let asked = f.asked();
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0]["args"].as_array().unwrap().last().unwrap(), &format!("https://www.youtube.com/watch?v={ONE}"));
}

#[tokio::test]
async fn an_address_that_has_ended_is_asked_for_anew_once() {
    let f = with_one_song().await;
    let file = || Mock::given(path(format!("/file/{ONE}")));
    file().respond_with(ResponseTemplate::new(403)).up_to_n_times(1).with_priority(1).mount(&f.files).await;
    file().respond_with(sound()).mount(&f.files).await;
    assert_eq!(listen(&f, ONE, None).await.body, b"abcde");
    assert_eq!(f.asked().len(), 2);

    f.files.reset().await;
    file().respond_with(ResponseTemplate::new(403)).mount(&f.files).await;
    is(&listen(&f, ONE, None).await, 424, "YouTube refused yt-dlp, which probably has to be updated.");
    assert_eq!(f.asked().len(), 3);
}

#[tokio::test]
async fn why_it_does_not_play_is_said_and_not_asked_again_at_once() {
    let f = with_one_song().await;
    f.mode("offline");
    is(&search(&f, "boats").await, 502, "YouTube cannot be reached.");
    f.mode("old");
    is(&search(&f, "boats").await, 424, "YouTube refused yt-dlp, which probably has to be updated.");
    f.mode("");
    for _ in 0..2 {
        is(&listen(&f, "bbbbbbbbbbb", None).await, 404, "YouTube does not have this song any more, or not here.");
    }
    assert_eq!(f.asked().len(), 3);
}

#[tokio::test]
async fn after_the_time_limit_yt_dlp_and_what_it_started_are_ended() {
    let f = fixture(Some(Duration::from_secs(2))).await;
    f.mode("stuck");
    is(&search(&f, "boats").await, 504, "YouTube took too long to answer.");
    let alive = || std::fs::metadata(f.dir.path().join("alive")).unwrap().len();
    tokio::time::sleep(Duration::from_millis(100)).await;
    let then = alive();
    assert!(then > 0);
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(alive(), then);
}

#[tokio::test]
async fn an_answer_without_an_end_is_not_read_to_its_end() {
    let f = fixture(Some(Duration::from_secs(20))).await;
    f.mode("long");
    let from = Instant::now();
    assert_eq!(search(&f, "boats").await.status, StatusCode::FAILED_DEPENDENCY);
    assert!(from.elapsed() < Duration::from_secs(15));
}

#[tokio::test]
async fn no_more_than_two_run_at_once() {
    let f = with_one_song().await;
    f.mode("slow");
    let from = Instant::now();
    let (a, b, c) = tokio::join!(search(&f, "a"), search(&f, "b"), search(&f, "c"));
    assert_eq!([a.status, b.status, c.status], [StatusCode::OK; 3]);
    assert!(from.elapsed() >= Duration::from_secs(2), "{:?}", from.elapsed());
}

fn searches(f: &Fixture) -> Vec<String> {
    let asked = f.asked();
    let last = asked.iter().map(|a| a["args"].as_array().unwrap().last().unwrap().as_str().unwrap().to_string());
    last.filter(|what| what.starts_with("ytsearch")).collect()
}

/// The rows of a list of waiting songs that is brought in.
async fn waiting(f: &Fixture, lines: &[ImportSong]) -> (i64, Vec<i64>) {
    let conn = f.state.conn.lock().await;
    let list = import_playlist(&conn, "P", None, None, None, None, None, lines).unwrap().playlist_id;
    drop(conn);
    let waiting = get(&f.app, &format!("/api/playlists/{list}")).await.json()["data"]["waiting"].clone();
    (list, waiting.as_array().unwrap().iter().map(|r| r["id"].as_i64().unwrap()).collect())
}

#[tokio::test]
async fn a_waiting_song_is_looked_for_by_its_code_then_its_names_then_its_film() {
    let f = fixture(None).await;
    let mut coded = entry(&f.files, "aaaaaaaaaa1", "Paper Boats", "Release - Topic", 201);
    coded["isrc"] = json!("USABC1100001");
    let mut other = entry(&f.files, "aaaaaaaaaa4", "Another Song", "Release - Topic", 300);
    other["isrc"] = json!("USABC1100002");
    f.songs(&[
        coded,
        other,
        entry(&f.files, "aaaaaaaaaa2", "Mira Vale - Second Floor", "Some Fan", 100),
        entry(&f.files, "aaaaaaaaaa3", "Rain Check Video Song | Glass Harbor | Ines", "Tide Music", 122),
    ]);
    let line = |title: &str, code: Option<&str>, duration| ImportSong {
        title: title.into(),
        artist: "Mira Vale".into(),
        album: Some("Glass Harbor (Original Motion Picture Soundtrack)".into()),
        isrc: code.map(Into::into),
        duration: Some(duration),
        ..Default::default()
    };
    let lines = [
        line("Paper Boats", Some("USABC1100001"), 200.0),
        line("Second Floor", Some("USABC1100002"), 101.0),
        line("Rain Check (From \"Glass Harbor\")", None, 120.0),
    ];
    let (list, rows) = waiting(&f, &lines).await;
    for row in &rows {
        // it has no sound here; what is found for it is kept all the same
        listen(&f, &format!("row:{row}"), None).await;
    }
    assert_eq!(searches(&f), [
        "ytsearch5:\"USABC1100001\"",
        "ytsearch5:\"USABC1100002\"",
        "ytsearch10:Mira Vale Second Floor",
        "ytsearch10:Mira Vale Rain Check (From \"Glass Harbor\")",
        "ytsearch10:rain check glass harbor",
    ]);
    let shown = get(&f.app, &format!("/api/playlists/{list}")).await.json()["data"]["waiting"].clone();
    let found: Vec<&str> = (0..3).map(|at| shown[at]["outside"]["id"].as_str().unwrap()).collect();
    assert_eq!(found, ["aaaaaaaaaa1", "aaaaaaaaaa2", "aaaaaaaaaa3"]);
}

/// A list of three waiting songs, all by one artist, and their rows. The last is not on YouTube.
async fn with_waiting_songs() -> (Fixture, i64, Vec<i64>) {
    let f = fixture(None).await;
    f.songs(&[
        entry(&f.files, "aaaaaaaaaa9", "Mira Vale - Paper Boats (Live)", "Mira Vale - Topic", 200),
        entry(&f.files, ONE, "Mira Vale - Paper Boats (Official Video)", "MiraValeVEVO", 204),
        entry(&f.files, "aaaaaaaaaa2", "Mira Vale - Second Floor", "Some Fan", 100),
        entry(&f.files, "aaaaaaaaaa3", "Mira Vale - Rain Check", "Some Fan", 120),
    ]);
    let line = |title: &str, duration| ImportSong {
        title: title.into(),
        artist: "Mira Vale".into(),
        duration: Some(duration),
        ..Default::default()
    };
    let lines = [line("Paper Boats", 200.0), line("Second Floor", 101.0), line("Rain Check", 200.0)];
    let (list, rows) = waiting(&f, &lines).await;
    (f, list, rows)
}

#[tokio::test]
async fn a_waiting_song_plays_and_is_searched_for_once() {
    let (f, list, rows) = with_waiting_songs().await;
    Mock::given(path(format!("/file/{ONE}"))).respond_with(sound()).mount(&f.files).await;
    let row = format!("row:{}", rows[0]);
    let (one, two) = tokio::join!(listen(&f, &row, None), listen(&f, &row, Some("bytes=0-")));
    assert_eq!((one.body.as_slice(), two.status), (b"abcde".as_slice(), StatusCode::PARTIAL_CONTENT));
    let last: Vec<String> = f.asked().iter().map(|a| a["args"].as_array().unwrap().last().unwrap().as_str().unwrap().to_string()).collect();
    assert_eq!(last, ["ytsearch10:Mira Vale Paper Boats".to_string(), format!("https://www.youtube.com/watch?v={ONE}")]);

    let ahead = post(&f, &format!("/api/addons/{ID}/ahead/{row}"), json!({})).await;
    assert_eq!(ahead.json()["data"]["cover"], format!("{}/large.jpg", f.files.uri()));
    let shown = get(&f.app, &format!("/api/playlists/{list}")).await.json()["data"]["waiting"].clone();
    assert_eq!((&shown[0]["outside"]["id"], &shown[1]["outside"]), (&json!(ONE), &Value::Null));
    assert_eq!(f.asked().len(), 2);
}

#[tokio::test]
async fn a_waiting_song_youtube_does_not_have_is_said_to_be_missing_and_not_searched_for_again() {
    let (f, _, rows) = with_waiting_songs().await;
    let row = format!("row:{}", rows[2]);
    for _ in 0..2 {
        is(&listen(&f, &row, None).await, 404, "YouTube has nothing that surely is this song.");
        assert_eq!(post(&f, &format!("/api/addons/{ID}/ahead/{row}"), json!({})).await.status, StatusCode::NOT_FOUND);
    }
    assert_eq!(f.asked().len(), 1);
    is(&listen(&f, "row:999", None).await, 404, "The playlist does not wait for this song any more.");
    assert_eq!(listen(&f, "row:x", None).await.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn a_song_that_is_gone_is_not_kept_with_its_row() {
    let (f, list, rows) = with_waiting_songs().await;
    let mut gone = entry(&f.files, "aaaaaaaaaa2", "Mira Vale - Second Floor", "Some Fan", 100);
    gone["url"] = Value::Null;
    f.songs(&[gone]);
    assert_eq!(listen(&f, &format!("row:{}", rows[1]), None).await.status, StatusCode::NOT_FOUND);
    let shown = get(&f.app, &format!("/api/playlists/{list}")).await.json()["data"]["waiting"].clone();
    assert_eq!(shown[1]["outside"], Value::Null);
}

#[tokio::test]
async fn a_waiting_song_added_to_the_library_takes_its_place() {
    let (f, list, rows) = with_waiting_songs().await;
    let body = json!({"title": "Second Floor", "artist": "Mira Vale", "duration": 101, "external_id": format!("row:{}", rows[1])});
    let saved = post(&f, &format!("/api/addons/{ID}/save"), body).await.json()["data"].clone();
    assert_eq!(saved["artwork_url"], format!("{}/large.jpg", f.files.uri()));
    let known_as = "SELECT external_id FROM songs";
    let known_as: String = f.state.conn.lock().await.query_row(known_as, [], |r| r.get(0)).unwrap();
    assert_eq!(known_as, "aaaaaaaaaa2");
    let now = get(&f.app, &format!("/api/playlists/{list}")).await.json()["data"].clone();
    assert_eq!((&now["songs"][0]["id"], &now["songs"][0]["position"]), (&saved["id"], &json!(1)));
    assert_eq!(now["waiting"].as_array().unwrap().len(), 2);
}
