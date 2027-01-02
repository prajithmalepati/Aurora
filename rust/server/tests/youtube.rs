//! YouTube through a stand-in for the listener's yt-dlp.

#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

mod common;

use std::time::{Duration, Instant};

use aurora_core::db::queries::{ImportSong, import_playlist};
use aurora_server::routes::sources::YouTube;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::yt_dlp::{Fixture, ID, PAUSE, entry, fixture, fixture_pausing, fixture_with};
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

/// The same song in both formats, as a host has it.
async fn in_both() -> Fixture {
    let f = with_one_song().await;
    let mut song = entry(&f.files, ONE, "Paper Boats", "Mira Vale - Topic", 200);
    song["opus"] = json!(format!("{}/opus", f.files.uri()));
    f.songs(&[song]);
    Mock::given(path(format!("/file/{ONE}"))).respond_with(sound()).mount(&f.files).await;
    let opus = ResponseTemplate::new(206).insert_header("content-range", "bytes 0-5/6").set_body_raw(b"opuses".to_vec(), "audio/webm");
    Mock::given(path("/opus")).respond_with(opus).mount(&f.files).await;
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
async fn an_address_that_opens_later_is_waited_for_and_no_longer_than_it_has_to_be() {
    tokio::join!(opening(8), opening(0));
}

/// The host refuses three times, whatever yt-dlp says about when it opens.
async fn opening(opens_in: u64) {
    let f = with_one_song().await;
    let mut song = entry(&f.files, ONE, "Paper Boats", "Mira Vale - Topic", 200);
    song["opens_in"] = json!(opens_in);
    f.songs(&[song]);
    let at = || Mock::given(path(format!("/file/{ONE}")));
    at().respond_with(ResponseTemplate::new(403)).up_to_n_times(3).with_priority(1).mount(&f.files).await;
    at().respond_with(sound()).mount(&f.files).await;
    let start = Instant::now();
    let answer = listen(&f, ONE, None).await;
    assert!(answer.status.is_success(), "{}", answer.text());
    assert!(start.elapsed() < Duration::from_secs(5), "{:?}", start.elapsed());
    assert_eq!(f.asked().len(), 1, "yt-dlp is not asked again");
}

/// Without yt-dlp, on a computer whose winget can install it.
async fn to_install() -> Fixture {
    let f = fixture_with(|program, files| {
        let winget = program.with_file_name(format!("winget{}", std::env::consts::EXE_SUFFIX));
        std::fs::rename(&program, &winget).unwrap();
        YouTube::with(Some(program), Some(files.uri()), None).installed_by(winget)
    })
    .await;
    f.songs(&[entry(&f.files, ONE, "Paper Boats", "Mira Vale - Topic", 200)]);
    f
}

fn installed(f: &Fixture) -> Vec<String> {
    std::fs::read_to_string(f.dir.path().join("installed")).unwrap_or_default().lines().map(str::to_string).collect()
}

#[tokio::test]
async fn windows_installs_yt_dlp_once_and_only_when_it_is_asked_to() {
    let f = to_install().await;
    let row = &get(&f.app, "/api/addons").await.json()["data"][0];
    assert_eq!((&row["ready"], &row["can_install"], &row["deno"]), (&json!(false), &json!(true), &json!(false)));
    is(&search(&f, "boats").await, 501, "yt-dlp was not found on this computer.");
    assert!(installed(&f).is_empty());

    let press = || post(&f, "/api/addons/aurora.youtube/install", Value::Null);
    let (one, other) = tokio::join!(press(), press());
    assert_eq!((one.status, other.status), (StatusCode::OK, StatusCode::OK));
    let how = "--exact --source winget --silent --disable-interactivity --accept-package-agreements --accept-source-agreements --skip-dependencies";
    assert_eq!(installed(&f), ["DenoLand.Deno", "yt-dlp.yt-dlp"].map(|id| format!("install --id {id} {how}")));
    assert_eq!(search(&f, "boats").await.json()["data"]["tracks"][0]["title"], "Paper Boats");
}

#[tokio::test]
async fn whoever_has_yt_dlp_already_gets_only_deno() {
    let f = to_install().await;
    let exe = std::env::consts::EXE_SUFFIX;
    std::fs::copy(f.dir.path().join(format!("winget{exe}")), f.dir.path().join(format!("stand_in_yt_dlp{exe}"))).unwrap();
    let row = async || get(&f.app, "/api/addons").await.json()["data"][0].clone();
    assert_eq!((&row().await["ready"], &row().await["deno"]), (&json!(true), &json!(false)));
    let press = || post(&f, "/api/addons/aurora.youtube/install", Value::Null);
    f.mode("refused");
    is(&press().await, 502, "Windows could not install it. Is this computer online?");
    f.mode("");
    assert_eq!(press().await.json()["data"], json!({"deno": true}));
    assert_eq!(row().await["deno"], true);
    assert!(installed(&f).iter().all(|line| line.contains("DenoLand.Deno")), "{:?}", installed(&f));
}

#[tokio::test]
async fn an_install_that_fails_says_so_and_can_be_tried_again() {
    let f = to_install().await;
    f.mode("refused");
    let press = || post(&f, "/api/addons/aurora.youtube/install", Value::Null);
    is(&press().await, 502, "Windows could not install it. Is this computer online?");
    f.mode("");
    assert_eq!(press().await.status, StatusCode::OK);

    let other = with_one_song().await;
    assert_eq!(get(&other.app, "/api/addons").await.json()["data"][0]["can_install"], false);
    assert_eq!(post(&other, "/api/addons/aurora.youtube/install", Value::Null).await.status, StatusCode::NOT_IMPLEMENTED);
}

/// A ZIP that packs nothing.
fn zip(files: &[(&str, &str)]) -> Vec<u8> {
    let (mut out, mut directory) = (Vec::new(), Vec::new());
    for (name, text) in files {
        let mut sum = flate2::Crc::new();
        sum.update(text.as_bytes());
        let length = (text.len() as u32).to_le_bytes();
        let about = [&[20u8, 0, 0, 0, 0, 0, 0, 0, 0, 0][..], &sum.sum().to_le_bytes(), &length, &length, &(name.len() as u32).to_le_bytes()].concat();
        directory.push([&b"PK\x01\x02\x14\0"[..], &about, &[0; 10], &(out.len() as u32).to_le_bytes(), name.as_bytes()].concat());
        out.extend([&b"PK\x03\x04"[..], &about, name.as_bytes(), text.as_bytes()].concat());
    }
    let (start, count, directory) = (out.len() as u32, (files.len() as u16).to_le_bytes(), directory.concat());
    out.extend([&directory[..], b"PK\x05\x06\0\0\0\0", &count, &count, &(directory.len() as u32).to_le_bytes(), &start.to_le_bytes(), &[0, 0]].concat());
    out
}

#[tokio::test]
async fn where_no_program_can_be_installed_the_listener_hands_it_over() {
    let f = fixture_with(|starter, _| {
        std::fs::write(starter.with_file_name("libaurora_python_library.so"), zip(&[("lib/os.py", "")])).unwrap();
        let folder = starter.with_file_name("python");
        YouTube::handed_over(starter, folder)
    })
    .await;
    f.songs(&[entry(&f.files, ONE, "Paper Boats", "Mira Vale - Topic", 200)]);
    let row = async || get(&f.app, "/api/addons").await.json()["data"][0].clone();
    let hand_over = async |file: Vec<u8>| {
        let ask = Request::builder().method("PUT").uri(format!("/api/addons/{ID}/file"));
        send(&f.app, ask.body(Body::from(file)).unwrap()).await
    };
    assert_eq!((&row().await["ready"], &row().await["file"]), (&json!(false), &json!({"version": null})));
    is(&search(&f, "boats").await, 501, "The yt-dlp file is not chosen yet.");
    is(&hand_over(b"MZ".to_vec()).await, 400, "This is not the file Aurora needs. It is called “yt-dlp”, without an ending.");

    let file = zip(&[("__main__.py", "import yt_dlp"), ("yt_dlp/version.py", "__version__ = '2026.12.12'")]);
    assert_eq!(hand_over(file).await.json()["data"], json!({"version": "2026.12.12"}));
    assert_eq!((&row().await["ready"], &row().await["file"]), (&json!(true), &json!({"version": "2026.12.12"})));
    assert_eq!(search(&f, "boats").await.json()["data"]["tracks"][0]["title"], "Paper Boats");
    let asked = &f.asked()[0]["args"];
    let python = f.dir.path().join("python");
    assert_eq!((&asked[0], &asked[1]), (&json!(python.join("home")), &json!(python.join("yt-dlp"))));
}

#[tokio::test]
async fn on_a_computer_nothing_is_handed_over() {
    let f = with_one_song().await;
    assert_eq!(get(&f.app, "/api/addons").await.json()["data"][0]["file"], Value::Null);
    let ask = Request::builder().method("PUT").uri(format!("/api/addons/{ID}/file")).body(Body::from("anything")).unwrap();
    is(&send(&f.app, ask).await, 409, "On this computer yt-dlp is installed.");
    assert_eq!(f.asked(), [Value::Null; 0]);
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
    let f = fixture(None).await;
    const TWO: &str = "aaaaaaaaaa2";
    f.songs(&[ONE, TWO].map(|id| entry(&f.files, id, "Paper Boats", "Mira Vale - Topic", 200)));
    let file = || Mock::given(path(format!("/file/{ONE}")));
    file().respond_with(ResponseTemplate::new(403)).up_to_n_times(1).with_priority(1).mount(&f.files).await;
    file().respond_with(sound()).mount(&f.files).await;
    assert_eq!(listen(&f, ONE, None).await.body, b"abcde");
    assert_eq!(f.asked().len(), 2);

    Mock::given(path(format!("/file/{TWO}"))).respond_with(ResponseTemplate::new(403)).mount(&f.files).await;
    is(&listen(&f, TWO, None).await, 424, "YouTube refused yt-dlp, which probably has to be updated.");
    assert_eq!(f.asked().len(), 4);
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

/// The songs of a list that is brought in.
async fn brought_in(f: &Fixture, lines: &[ImportSong]) -> (i64, Vec<i64>) {
    let conn = f.state.conn.lock().await;
    let list = import_playlist(&conn, "P", None, None, None, None, None, lines).unwrap().playlist_id;
    drop(conn);
    (list, songs_of(f, list).await.as_array().unwrap().iter().map(|s| s["id"].as_i64().unwrap()).collect())
}

async fn songs_of(f: &Fixture, list: i64) -> Value {
    get(&f.app, &format!("/api/playlists/{list}")).await.json()["data"]["songs"].clone()
}

async fn play(f: &Fixture, song: i64, range: Option<&str>) -> Answer {
    let ask = Request::builder().uri(format!("/api/songs/{song}/remote-stream"));
    let ask = if let Some(range) = range { ask.header("range", range) } else { ask };
    send(&f.app, ask.body(Body::empty()).unwrap()).await
}

async fn similar(f: &Fixture, to: &str) -> Answer {
    get(&f.app, &format!("/api/addons/{ID}/similar?{to}")).await
}

fn titles(answer: &Answer) -> Vec<Value> {
    answer.json()["data"]["tracks"].as_array().unwrap().iter().map(|t| t["title"].clone()).collect()
}

#[tokio::test]
async fn similar_songs_follow_one_of_youtube_and_one_of_the_library() {
    let f = fixture(None).await;
    f.songs(&[
        entry(&f.files, "aaaaaaaaaa2", "Ines - Second Floor (Official Video) [4K]", "Ines", 100),
        entry(&f.files, ONE, "Paper Boats", "Mira Vale - Topic", 200),
        entry(&f.files, "aaaaaaaaaa3", "Rain Check Full Video Song | Glass Harbor | Fen", "Tide Music", 122),
        entry(&f.files, "aaaaaaaaaa4", "One Hour of Rain", "Fen", 3600),
    ]);
    let after = similar(&f, &format!("id={ONE}")).await;
    assert_eq!(titles(&after), ["Second Floor", "Rain Check"], "neither itself nor what is no song");
    assert_eq!(after.json()["data"]["tracks"][1]["album"], "Glass Harbor");
    assert_eq!(f.asked().len(), 1);

    // a file is looked for first, and stays what it is
    f.state.conn.lock().await.execute(
        "INSERT INTO songs (id, title, artist, duration, file_path, created_at, updated_at) VALUES (7, 'Paper Boats', 'Mira Vale', 201, '/a.flac', 'x', 'x')",
        [],
    ).unwrap();
    assert_eq!(titles(&similar(&f, "song=7").await), ["Second Floor", "Rain Check"]);
    assert_eq!(known_as(&f, 7).await, None);

    assert_eq!(similar(&f, "song=8").await.status, StatusCode::NOT_FOUND);
    assert_eq!(similar(&f, "id=--exec=abcd").await.status, StatusCode::BAD_REQUEST);
    assert_eq!(similar(&f, "").await.status, StatusCode::BAD_REQUEST);
    assert_eq!(titles(&similar(&f, "id=nobodyknows").await), [Value::Null; 0], "a video without a mix");
    f.mode("offline");
    is(&similar(&f, &format!("id={ONE}")).await, 502, "YouTube cannot be reached.");
}

#[tokio::test]
async fn a_song_that_is_only_heard_is_in_the_history_and_in_no_list_until_it_is_added() {
    let f = with_one_song().await;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
    let song = json!({"external_id": ONE, "title": "Paper Boats", "artist": "Mira Vale, Fen", "duration": 200});
    let heard = |at: u64, ms: u64| json!({"song": song, "started_at": at, "listened_ms": ms});
    let uri = format!("/api/addons/{ID}/heard");
    assert_eq!(post(&f, &uri, heard(now - 900, 150_000)).await.status, StatusCode::OK);
    // told again with more of it, then another time
    assert_eq!(post(&f, &uri, heard(now - 900, 190_000)).await.status, StatusCode::OK);
    assert_eq!(post(&f, &uri, heard(now - 500, 5_000)).await.status, StatusCode::OK);
    assert_eq!(post(&f, &uri, heard(now - 100, 500)).await.status, StatusCode::UNPROCESSABLE_ENTITY);

    let history = get(&f.app, "/api/history").await.json();
    let plays: Vec<_> = history["data"].as_array().unwrap().iter().map(|play| (&play["listened_ms"], &play["song"]["title"], &play["song"]["guest"])).collect();
    assert_eq!(plays, [(&json!(5_000), &json!("Paper Boats"), &json!(true)), (&json!(190_000), &json!("Paper Boats"), &json!(true))]);
    // it plays from there by what its source calls it
    assert_eq!(history["data"][0]["song"]["external_id"], ONE);
    let id = &history["data"][0]["song"]["id"];
    assert_eq!(post(&f, "/api/songs/by-ids", json!({"ids": [id]})).await.json()["data"][0]["external_id"], ONE);
    for list in ["/api/songs", "/api/songs?search=paper", "/api/albums"] {
        assert_eq!(get(&f.app, list).await.json()["data"], json!([]), "{list}");
    }
    let back = get(&f.app, "/api/history/looking-back?from=0&to=99999999999&step=year").await.json();
    assert_eq!((&back["data"]["plays"], &back["data"]["credits"][0]["here"]), (&json!(1), &json!(false)));
    // a list that comes in later has a song of its own, not one that is in no library
    let line = ImportSong { title: "Paper Boats".into(), artist: "Mira Vale".into(), duration: Some(200.0), ..ImportSong::default() };
    let (list, _) = brought_in(&f, &[line]).await;
    assert_eq!(songs_of(&f, list).await[0]["guest"], Value::Null);

    assert_eq!(known_in_search(&f).await, Value::Null);

    // added, it is a song of the library with the plays it had
    let added = post(&f, &format!("/api/addons/{ID}/save"), song.clone()).await.json();
    assert_eq!((&added["data"]["play_count"], &added["data"]["guest"]), (&json!(1), &Value::Null));
    assert_eq!(post(&f, &format!("/api/addons/{ID}/save"), song.clone()).await.status, StatusCode::CONFLICT);
    assert_eq!(get(&f.app, "/api/history").await.json()["data"].as_array().unwrap().len(), 2);
    assert_eq!(known_in_search(&f).await, added["data"]["id"]);

    let mut wrong = heard(now, 9_000);
    wrong["song"]["external_id"] = json!("--exec=abcd");
    assert_eq!(post(&f, &uri, wrong).await.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn words_chosen_for_a_song_outside_the_library_stay_with_it_and_come_along() {
    let f = with_one_song().await;
    let song = json!({"external_id": ONE, "title": "Paper Boats", "artist": "Mira Vale", "duration": 200});
    let words = async || {
        let uri = format!("/api/lyrics/outside?title=Paper%20Boats&artist=Mira%20Vale&source=addon:{ID}&external_id={ONE}");
        get(&f.app, &uri).await.json()["data"].take()
    };
    assert_eq!(words().await["plain"], Value::Null);
    let known = post(&f, &format!("/api/addons/{ID}/known"), song.clone()).await.json();
    let id = known["data"]["id"].as_i64().unwrap();
    assert_eq!(words().await["plain"], Value::Null, "known, and nothing chosen");
    assert_eq!(get(&f.app, "/api/songs").await.json()["data"], json!([]));
    assert_eq!(get(&f.app, "/api/history").await.json()["data"], json!([]));

    let choice = Request::builder().method("PUT").uri(format!("/api/songs/{id}/lyrics/choice")).header("content-type", "application/json");
    assert_eq!(send(&f.app, choice.body(Body::from(r#"{"text": "la boats"}"#)).unwrap()).await.status, StatusCode::OK);
    assert_eq!(words().await["plain"], "la boats");
    let shift = Request::builder().method("PUT").uri(format!("/api/songs/{id}/lyrics/shift")).header("content-type", "application/json");
    assert_eq!(send(&f.app, shift.body(Body::from(r#"{"ms": 4000}"#)).unwrap()).await.status, StatusCode::OK);
    assert_eq!(words().await["shift_ms"], 4000);
    let added = post(&f, &format!("/api/addons/{ID}/save"), song).await.json();
    assert_eq!(added["data"]["id"], id);
    assert_eq!(get(&f.app, &format!("/api/songs/{id}/lyrics")).await.json()["data"]["plain"], "la boats");
    let wrong = json!({"external_id": "--exec=abcd", "title": "a", "artist": "b"});
    assert_eq!(post(&f, &format!("/api/addons/{ID}/known"), wrong).await.status, StatusCode::BAD_REQUEST);
}

/// The song of the library that the first one found is, by its id.
async fn known_in_search(f: &Fixture) -> Value {
    search(f, "paper").await.json()["data"]["tracks"][0]["song_id"].take()
}

/// What YouTube calls a song, once it was found there.
async fn known_as(f: &Fixture, song: i64) -> Option<String> {
    f.state.conn.lock().await.query_row("SELECT external_id FROM songs WHERE id = ?1", [song], |r| r.get(0)).unwrap()
}

#[tokio::test]
async fn a_song_of_a_list_is_looked_for_by_its_code_then_its_names_then_its_film() {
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
    let (_, songs) = brought_in(&f, &lines).await;
    // they have no sound here
    find_all(&f, 1).await;
    until(&f, "ended").await;
    assert_eq!(searches(&f), [
        "ytsearch5:\"USABC1100001\"",
        "ytsearch5:\"USABC1100002\"",
        "ytsearch10:Mira Vale Second Floor",
        "ytsearch10:Mira Vale Rain Check (From \"Glass Harbor\")",
        "ytsearch10:rain check glass harbor",
    ]);
    for (song, there) in songs.iter().zip(["aaaaaaaaaa1", "aaaaaaaaaa2", "aaaaaaaaaa3"]) {
        assert_eq!(known_as(&f, *song).await.as_deref(), Some(there));
    }
}

/// A list of three songs, all by one artist, that are in no file. The last is not on YouTube.
async fn with_a_list() -> (Fixture, i64, Vec<i64>) {
    with_a_list_pausing(PAUSE).await
}

async fn with_a_list_pausing(pause: Duration) -> (Fixture, i64, Vec<i64>) {
    let f = fixture_pausing(None, pause).await;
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
    let (list, songs) = brought_in(&f, &lines).await;
    (f, list, songs)
}

#[tokio::test]
async fn songs_of_a_list_are_in_the_library_and_take_tags_before_anything_is_looked_for() {
    let (f, list, songs) = with_a_list().await;
    let tagged = post(&f, "/api/tags/songs", json!({"song_ids": [songs[0]], "tag_names": ["rain"]})).await;
    assert_eq!(tagged.status, StatusCode::OK, "{}", tagged.json());
    let all = get(&f.app, "/api/songs?limit=10").await.json()["data"].clone();
    assert_eq!(all.as_array().unwrap().len(), 3);
    let shown = songs_of(&f, list).await;
    assert_eq!((&shown[0]["tags"], &shown[0]["duration"], &shown[0]["source"]), (&json!(["rain"]), &json!(200), &json!(format!("addon:{ID}"))));
    assert!(f.asked().is_empty());
    let one = get(&f.app, "/api/playlists").await.json()["data"][0].clone();
    assert_eq!((&one["song_count"], &one["sought_count"], &one["waiting_count"]), (&json!(3), &json!(3), &Value::Null));
}

#[tokio::test]
async fn rows_that_wait_become_songs_when_it_is_switched_on() {
    let f = fixture(None).await;
    let switch = async |on: bool| {
        let ask = Request::builder().method("PATCH").uri(format!("/api/addons/{ID}")).header("content-type", "application/json");
        send(&f.app, ask.body(Body::from(json!({"enabled": on}).to_string())).unwrap()).await
    };
    switch(false).await;
    let line = ImportSong { title: "Low Tide".into(), artist: "Mira Vale".into(), ..Default::default() };
    let (list, songs) = brought_in(&f, &[line]).await;
    assert_eq!(songs, [0; 0]);
    switch(true).await;
    assert_eq!(songs_of(&f, list).await[0]["title"], "Low Tide");
}

#[tokio::test]
async fn a_song_of_a_list_plays_and_is_searched_for_once() {
    let (f, list, songs) = with_a_list().await;
    Mock::given(path(format!("/file/{ONE}"))).respond_with(sound()).mount(&f.files).await;
    let still = get(&f.app, &format!("/api/songs/{}/levels", songs[0])).await;
    assert_eq!(still.status, StatusCode::OK, "they may still come");
    let (one, two) = tokio::join!(play(&f, songs[0], None), play(&f, songs[0], Some("bytes=0-")));
    assert_eq!((one.body.as_slice(), two.status), (b"abcde".as_slice(), StatusCode::PARTIAL_CONTENT));
    let last: Vec<String> = f.asked().iter().map(|a| a["args"].as_array().unwrap().last().unwrap().as_str().unwrap().to_string()).collect();
    assert_eq!(last, ["ytsearch10:Mira Vale Paper Boats".to_string(), format!("https://www.youtube.com/watch?v={ONE}")]);

    let cover = format!("{}/large.jpg", f.files.uri());
    let ahead = post(&f, &format!("/api/songs/{}/ahead", songs[0]), json!({})).await;
    assert_eq!(ahead.json()["data"]["cover"], cover);
    let shown = songs_of(&f, list).await;
    assert_eq!((&shown[0]["artwork_url"], &shown[1]["artwork_url"]), (&json!(cover), &Value::Null));
    assert_eq!(f.asked().len(), 2);
}

#[tokio::test]
async fn a_song_youtube_does_not_have_is_said_to_be_missing_and_not_searched_for_again() {
    let (f, list, songs) = with_a_list().await;
    for _ in 0..2 {
        is(&play(&f, songs[2], None).await, 404, "YouTube has nothing that surely is this song.");
        assert_eq!(post(&f, &format!("/api/songs/{}/ahead", songs[2]), json!({})).await.status, StatusCode::NOT_FOUND);
    }
    assert_eq!(f.asked().len(), 1);
    let shown = songs_of(&f, list).await;
    assert_eq!([0, 2].map(|at| shown[at]["missing"].clone()), [Value::Null, json!(true)]);
    assert_eq!(play(&f, 999, None).await.status, StatusCode::NOT_FOUND);
    assert_eq!(post(&f, "/api/songs/999/ahead", json!({})).await.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn where_a_song_was_is_forgotten_once_it_is_gone() {
    let (f, _, songs) = with_a_list().await;
    let mut gone = entry(&f.files, "aaaaaaaaaa2", "Mira Vale - Second Floor", "Some Fan", 100);
    gone["url"] = Value::Null;
    f.songs(&[gone]);
    assert_eq!(play(&f, songs[1], None).await.status, StatusCode::NOT_FOUND);
    assert_eq!(known_as(&f, songs[1]).await, None);
}

async fn find_all(f: &Fixture, list: i64) -> Answer {
    post(f, &format!("/api/playlists/{list}/finding"), json!({"addon_id": ID})).await
}

/// How far the search is, as soon as it is `stage`.
async fn until(f: &Fixture, stage: &str) -> Value {
    for _ in 0..200 {
        let now = get(&f.app, "/api/playlists/finding").await.json()["data"].clone();
        if now["stage"] == stage {
            return now;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("it is never {stage}");
}

fn counts(now: &Value) -> [i64; 3] {
    ["done", "total", "found"].map(|key| now[key].as_i64().unwrap())
}

#[tokio::test]
async fn all_songs_of_a_list_are_found_one_after_the_other_without_a_window() {
    let (f, list, songs) = with_a_list().await;
    assert_eq!(get(&f.app, "/api/playlists/finding").await.json()["data"], Value::Null);
    let begun = find_all(&f, list).await.json()["data"].clone();
    assert_eq!((&begun["stage"], counts(&begun)), (&json!("running"), [0, 3, 0]));
    let now = until(&f, "ended").await;
    assert_eq!((&now["said"], counts(&now)), (&Value::Null, [3, 3, 2]));
    assert_eq!(now["news"][0], json!({"song": songs[0], "there": {"cover": format!("{}/large.jpg", f.files.uri())}}));
    assert_eq!(now["news"][2], json!({"song": songs[2], "there": null}));
    assert_eq!(get(&f.app, "/api/playlists/finding?since=2").await.json()["data"]["news"].as_array().unwrap().len(), 1);
    assert_eq!(searches(&f).len(), 3);

    // again: only for what was not found, though it was asked for a moment ago
    f.songs(&[entry(&f.files, "aaaaaaaaaa3", "Mira Vale - Rain Check", "Some Fan", 200)]);
    assert_eq!(counts(&find_all(&f, list).await.json()["data"]), [2, 3, 2]);
    assert_eq!(counts(&until(&f, "ended").await), [3, 3, 3]);
    assert_eq!(searches(&f).len(), 4);
}

#[tokio::test]
async fn there_is_a_pause_between_the_searches() {
    let (f, list, _) = with_a_list_pausing(Duration::from_secs(60)).await;
    find_all(&f, list).await;
    while get(&f.app, "/api/playlists/finding").await.json()["data"]["done"] == 0 {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert_eq!(searches(&f).len(), 1);
}

#[tokio::test]
async fn the_search_can_be_stopped_and_goes_on_where_it_was() {
    let (f, list, songs) = with_a_list().await;
    let (other, _) = brought_in(&f, &[ImportSong { title: "Low Tide".into(), artist: "Mira Vale".into(), ..Default::default() }]).await;
    f.mode("slow");
    find_all(&f, list).await;
    is(&find_all(&f, other).await, 409, "Aurora is still looking for the songs of “P”. Stop that first.");
    while get(&f.app, "/api/playlists/finding").await.json()["data"]["done"] == 0 {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let stop = Request::builder().method("DELETE").uri("/api/playlists/finding").body(Body::empty()).unwrap();
    assert_eq!(send(&f.app, stop).await.json()["data"]["stage"], "stopped");
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let asked = searches(&f).len();
    assert!(asked < 3, "{asked}");
    f.mode("");
    find_all(&f, list).await;
    assert_eq!(counts(&until(&f, "ended").await), [3, 3, 2]);
    let again = searches(&f).iter().filter(|what| what.contains("Paper Boats")).count();
    assert_eq!((again, songs.len()), (1, 3));
}

#[tokio::test]
async fn a_search_aurora_was_closed_in_goes_on_at_the_next_start() {
    let (f, list, _) = with_a_list().await;
    let note = f.state.db_path.as_deref().unwrap().with_file_name("finding.json");
    find_all(&f, list).await;
    let begun = std::fs::read(&note).unwrap();
    until(&f, "ended").await;
    assert!(!note.exists(), "it is at its end");

    let (f, list, _) = with_a_list().await;
    let note = f.state.db_path.as_deref().unwrap().with_file_name("finding.json");
    std::fs::write(&note, begun).unwrap();
    aurora_server::routes::go_on_finding(f.state.clone(), Duration::ZERO);
    let now = until(&f, "ended").await;
    assert_eq!((counts(&now), &now["playlist_id"], note.exists()), ([3, 3, 2], &json!(list), false));
}

#[tokio::test]
async fn a_refusal_ends_the_searching_until_an_hour_is_over_or_it_is_asked_to_go_on() {
    let (f, list, _) = with_a_list().await;
    f.mode("refused");
    find_all(&f, list).await;
    let now = until(&f, "resting").await;
    let left = now["until"].as_i64().unwrap() - chrono::Utc::now().timestamp();
    assert!((3500..=3600).contains(&left), "{left}");
    tokio::time::sleep(PAUSE * 4).await;
    assert_eq!((searches(&f).len(), counts(&now)), (1, [0, 3, 0]));
    is(&search(&f, "boats").await, 429, "YouTube refuses more requests from here for now.");
    f.mode("");
    find_all(&f, list).await;
    assert_eq!(counts(&until(&f, "ended").await), [3, 3, 2]);
}

#[tokio::test]
async fn it_gives_up_where_nothing_answers_and_marks_no_song_as_missing() {
    let (f, list, _) = with_a_list().await;
    f.mode("offline");
    find_all(&f, list).await;
    let now = until(&f, "ended").await;
    assert_eq!((&now["said"], counts(&now)), (&json!("YouTube cannot be reached."), [0, 3, 0]));
    assert_eq!(searches(&f).len(), 3);
    let shown = songs_of(&f, list).await;
    assert!((0..3).all(|at| shown[at]["missing"].is_null()));
}

#[tokio::test]
async fn a_song_that_is_asked_for_now_does_not_wait_for_the_search_of_all() {
    let (f, list, songs) = with_a_list().await;
    Mock::given(path(format!("/file/{ONE}"))).respond_with(sound()).mount(&f.files).await;
    f.mode("slower");
    find_all(&f, list).await;
    // the same song is being searched for, which takes longer than all of this
    while searches(&f).is_empty() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    f.mode("");
    assert_eq!(play(&f, songs[0], None).await.status, StatusCode::OK);
    let now = get(&f.app, "/api/playlists/finding").await.json()["data"].clone();
    assert_eq!(counts(&now), [0, 3, 0], "it did not wait for the slow search");
}

#[tokio::test]
async fn the_song_the_listener_chose_plays_and_stays() {
    let (f, list, songs) = with_a_list().await;
    let chosen = entry(&f.files, "aaaaaaaaaa7", "Something else", "Some Fan", 100);
    f.songs(std::slice::from_ref(&chosen));
    Mock::given(path("/file/aaaaaaaaaa7")).respond_with(sound()).mount(&f.files).await;
    let choose = async |song: i64, id: &str| {
        let ask = Request::builder().method("PUT").uri(format!("/api/songs/{song}/outside"));
        let body = json!({"addon_id": ID, "id": id, "cover": "https://pictures.example/7.jpg"}).to_string();
        send(&f.app, ask.header("content-type", "application/json").body(Body::from(body)).unwrap()).await
    };
    assert_eq!(play(&f, songs[2], None).await.status, StatusCode::NOT_FOUND);
    assert_eq!(choose(songs[2], "../../../abc").await.status, StatusCode::BAD_REQUEST);
    assert_eq!(choose(999, "aaaaaaaaaa7").await.status, StatusCode::NOT_FOUND);
    let shown = choose(songs[2], "aaaaaaaaaa7").await.json()["data"].clone();
    assert_eq!((&shown["artwork_url"], &shown["missing"]), (&json!("https://pictures.example/7.jpg"), &Value::Null));
    assert_eq!(play(&f, songs[2], None).await.body, b"abcde");
    // also when YouTube does not have it any more
    f.songs(&[]);
    f.files.reset().await;
    play(&f, songs[2], None).await;
    find_all(&f, list).await;
    until(&f, "ended").await;
    assert_eq!(known_as(&f, songs[2]).await.as_deref(), Some("aaaaaaaaaa7"));
}

#[tokio::test]
async fn opus_goes_only_to_a_window_that_plays_it() {
    let f = in_both().await;
    let kind = |answer: &Answer| (answer.headers["content-type"].to_str().unwrap().to_string(), answer.body.clone());
    let (opus, aac) = (("audio/webm".to_string(), b"opuses".to_vec()), ("audio/mp4".to_string(), b"abcde".to_vec()));
    let from = |place: &str, opus: bool| format!("{place}?opus={opus}");
    let listen = format!("/api/addons/{ID}/listen/{ONE}");
    // one after the other, and each goes on where it was
    for (wants, gets) in [(true, &opus), (false, &aac), (true, &opus)] {
        assert_eq!(kind(&get(&f.app, &from(&listen, wants)).await), *gets);
        let ask = Request::builder().uri(from(&listen, wants)).header("range", "bytes=2-");
        assert_eq!(send(&f.app, ask.body(Body::empty()).unwrap()).await.body, gets.1[2..]);
    }
    assert_eq!(kind(&get(&f.app, &listen).await), aac, "a player that says nothing");
    assert_eq!(f.asked().len(), 2);

    let save = json!({"title": "Paper Boats", "artist": "Mira Vale", "external_id": ONE});
    let id = post(&f, &format!("/api/addons/{ID}/save"), save).await.json()["data"]["id"].clone();
    let stream = format!("/api/songs/{id}/remote-stream");
    assert_eq!(kind(&get(&f.app, &from(&stream, true)).await), opus);
    assert_eq!(kind(&get(&f.app, &from(&stream, false)).await), aac);
}

#[tokio::test]
async fn a_song_without_opus_plays_as_it_did() {
    let f = with_one_song().await;
    Mock::given(path(format!("/file/{ONE}"))).respond_with(sound()).mount(&f.files).await;
    assert_eq!(post(&f, &format!("/api/addons/{ID}/ahead/{ONE}?opus=true"), json!({})).await.status, StatusCode::OK);
    let heard = get(&f.app, &format!("/api/addons/{ID}/listen/{ONE}?opus=true")).await;
    assert_eq!((heard.headers["content-type"].to_str().unwrap(), heard.body.as_slice()), ("audio/mp4", b"abcde".as_slice()));
    assert_eq!(f.asked().len(), 1);
}

#[tokio::test]
async fn a_new_address_is_one_of_the_same_file() {
    let f = with_one_song().await;
    let half = ResponseTemplate::new(206).insert_header("content-range", "bytes 0-1/5").set_body_raw(b"ab".to_vec(), "audio/mp4");
    let rest = ResponseTemplate::new(206).insert_header("content-range", "bytes 2-4/5").set_body_raw(b"cde".to_vec(), "audio/mp4");
    let file = || Mock::given(path(format!("/file/{ONE}")));
    file().respond_with(half).up_to_n_times(1).with_priority(1).mount(&f.files).await;
    file().respond_with(ResponseTemplate::new(403).set_delay(Duration::from_millis(300))).up_to_n_times(1).with_priority(2).mount(&f.files).await;
    file().respond_with(rest).with_priority(3).mount(&f.files).await;
    let uri = format!("/api/addons/{ID}/listen/{ONE}?opus=true");
    let (heard, ()) = tokio::join!(get(&f.app, &uri), async {
        // YouTube names Opus only now
        while f.files.received_requests().await.unwrap().len() < 2 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let mut song = entry(&f.files, ONE, "Paper Boats", "Mira Vale - Topic", 200);
        song["opus"] = json!(format!("{}/opus", f.files.uri()));
        f.songs(&[song]);
    });
    assert_eq!((heard.status, heard.body.as_slice()), (StatusCode::OK, b"abcde".as_slice()));
    assert_eq!(f.asked().len(), 2);
}
