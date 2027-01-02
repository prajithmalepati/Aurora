//! Songs of a source Aurora brings along that are saved as files once they have played.

#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

mod common;

use std::path::PathBuf;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::yt_dlp::{Fixture, ID, Ranged, entry, fixture};
use common::{Answer, get, send};
use serde_json::{Value, json};
use wiremock::matchers::path;
use wiremock::{Mock, ResponseTemplate};

const SIZE: usize = 3 * 1024 * 1024;

fn id(song: usize) -> String {
    format!("aaaaaaaaaa{song}")
}

fn sound(song: usize) -> Vec<u8> {
    (0..SIZE).map(|i| (i ^ (i >> 8) ^ song) as u8).collect()
}

/// Three songs with covers; the listener wants to keep what has played.
async fn keeping() -> Fixture {
    let f = fixture(None).await;
    f.songs(&(0..3).map(|i| entry(&f.files, &id(i), &format!("Boats {i}"), "Mira Vale - Topic", 200)).collect::<Vec<_>>());
    for i in 0..3 {
        let file = Ranged { bytes: sound(i), kind: "audio/mp4", wait: Duration::ZERO };
        Mock::given(path(format!("/file/{}", id(i)))).respond_with(file).mount(&f.files).await;
    }
    let picture = ResponseTemplate::new(200).set_body_raw(vec![7; 100], "image/jpeg");
    Mock::given(path("/large.jpg")).respond_with(picture).mount(&f.files).await;
    assert_eq!(put(&f, "/api/kept/played", json!({"on": true})).await["on"], true);
    f
}

async fn put(f: &Fixture, uri: &str, body: Value) -> Value {
    let ask = Request::builder().method("PUT").uri(uri).header("content-type", "application/json");
    send(&f.app, ask.body(Body::from(body.to_string())).unwrap()).await.json()["data"].clone()
}

/// Into the library; the id it has there.
async fn save(f: &Fixture, song: usize) -> i64 {
    let cover = format!("{}/large.jpg", f.files.uri());
    let body = json!({"title": format!("Boats {song}"), "artist": "Mira Vale", "external_id": id(song), "artwork_url": cover});
    let ask = Request::builder().method("POST").uri(format!("/api/addons/{ID}/save")).header("content-type", "application/json");
    send(&f.app, ask.body(Body::from(body.to_string())).unwrap()).await.json()["data"]["id"].as_i64().unwrap()
}

async fn listen(f: &Fixture, song: usize) -> Answer {
    get(&f.app, &format!("/api/addons/{ID}/listen/{}", id(song))).await
}

async fn status(f: &Fixture) -> Value {
    get(&f.app, "/api/kept/played").await.json()["data"].clone()
}

async fn until_kept(f: &Fixture, songs: usize) {
    for _ in 0..200 {
        if status(f).await["songs"] == songs {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("never {songs} songs: {}", status(f).await);
}

fn files(f: &Fixture) -> Vec<PathBuf> {
    let Ok(all) = std::fs::read_dir(f.dir.path().join("played")) else { return vec![] };
    all.map(|file| file.unwrap().path()).collect()
}

/// Neither yt-dlp nor any host answers any more, and nothing is held in memory.
async fn cut_off(f: &Fixture) {
    f.files.reset().await;
    f.songs(&[]);
    f.mode("offline");
    forget_what_is_held(f).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_song_that_has_played_plays_again_without_a_connection() {
    let f = keeping().await;
    let song = save(&f, 0).await;
    assert_eq!(get(&f.app, &format!("/api/songs/{song}/remote-stream")).await.status, StatusCode::OK);
    until_kept(&f, 1).await;
    let kept = status(&f).await;
    assert_eq!((&kept["here"], kept["bytes"].as_u64()), (&json!([song]), Some(SIZE as u64)));
    cut_off(&f).await;
    let asked = f.asked().len();
    let again = get(&f.app, &format!("/api/songs/{song}/remote-stream")).await;
    assert_eq!((again.status, again.headers["content-type"].to_str().unwrap()), (StatusCode::OK, "audio/mp4"));
    assert!(again.body == sound(0));
    let ahead = Request::builder().method("POST").uri(format!("/api/addons/{ID}/ahead/{}", id(0)));
    assert_eq!(send(&f.app, ahead.body(Body::empty()).unwrap()).await.status, StatusCode::OK);
    let cover = get(&f.app, &format!("/api/addons/artwork?url={}/large.jpg&addon={ID}", f.files.uri())).await;
    assert_eq!((cover.status, cover.body.len()), (StatusCode::OK, 100));
    assert_eq!(f.asked().len(), asked, "yt-dlp was not started");
}

/// What a label wrote under its video says who sings it: in the library, in the file, and to the window.
#[tokio::test(flavor = "multi_thread")]
async fn a_labels_song_goes_to_its_singers_once_it_plays() {
    let f = keeping().await;
    let mut song = entry(&f.files, &id(0), "Boats 0", "Tide Music", 200);
    song["description"] = json!("Song: Boats\nSingers: Mira Vale & Oro Lind\nMusic: Fen Harker");
    f.songs(&[song]);
    let post = async |uri: String, body: Value| {
        let ask = Request::builder().method("POST").uri(uri).header("content-type", "application/json");
        send(&f.app, ask.body(Body::from(body.to_string())).unwrap()).await.json()["data"].clone()
    };
    let singers = || post(format!("/api/addons/{ID}/singers/{}", id(0)), json!({"artist": "Tide Music"}));
    assert_eq!(singers().await, Value::Null, "nobody is asked before it plays");
    let saved = post(format!("/api/addons/{ID}/save"), json!({"title": "Boats", "artist": "Tide Music", "external_id": id(0)})).await;
    assert_eq!(saved["artist"], "Tide Music");
    assert_eq!(get(&f.app, &format!("/api/songs/{}/remote-stream", saved["id"])).await.status, StatusCode::OK);
    until_kept(&f, 1).await;
    assert_eq!(singers().await, json!({"artist": "Mira Vale, Oro Lind"}));
    assert_eq!(get(&f.app, &format!("/api/songs/{}", saved["id"])).await.json()["data"]["artist"], "Mira Vale, Oro Lind");
    assert!(files(&f)[0].to_string_lossy().contains("Mira Vale, Oro Lind - Boats"), "{:?}", files(&f));
    let named = post(format!("/api/addons/{ID}/singers/{}", id(0)), json!({"artist": "Somebody Else"})).await;
    assert_eq!(named, Value::Null, "another name was given to it already");
}

#[tokio::test(flavor = "multi_thread")]
async fn only_a_song_of_the_library_or_a_playlist_stays() {
    let f = keeping().await;
    assert_eq!(listen(&f, 0).await.status, StatusCode::OK);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(files(&f), Vec::<PathBuf>::new());
    save(&f, 0).await;
    listen(&f, 0).await;
    until_kept(&f, 1).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn nothing_is_saved_unless_it_is_wanted_and_switched_off_the_files_stay() {
    let f = keeping().await;
    assert_eq!(put(&f, "/api/kept/limit", json!({"gb": 25})).await["limit"], 25_u64 << 30);
    assert_eq!(status(&f).await["on"], true, "the limit leaves the switch alone");
    save(&f, 0).await;
    save(&f, 1).await;
    listen(&f, 0).await;
    until_kept(&f, 1).await;
    let off = put(&f, "/api/kept/played", json!({"on": false})).await;
    assert_eq!((&off["on"], &off["songs"], files(&f).len()), (&json!(false), &json!(1), 1));
    listen(&f, 1).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(files(&f).len(), 1, "no more are saved");
    cut_off(&f).await;
    assert!(listen(&f, 0).await.body == sound(0), "what is there plays on from its file");
}

#[tokio::test(flavor = "multi_thread")]
async fn at_the_limit_no_more_are_saved_and_none_is_removed() {
    let f = keeping().await;
    put(&f, "/api/kept/limit", json!({"gb": 5})).await;
    save(&f, 0).await;
    save(&f, 1).await;
    listen(&f, 0).await;
    until_kept(&f, 1).await;
    assert_eq!(status(&f).await["full"], false);
    // as large as the limit, and empty: a file with a hole
    std::fs::File::options().write(true).open(&files(&f)[0]).unwrap().set_len(5 << 30).unwrap();
    assert_eq!(status(&f).await["full"], true);
    listen(&f, 1).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!((status(&f).await["songs"].clone(), files(&f).len()), (json!(1), 1));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_the_listener_took_away_is_not_saved_again_until_it_is_switched_anew() {
    let f = keeping().await;
    save(&f, 0).await;
    listen(&f, 0).await;
    until_kept(&f, 1).await;
    std::fs::remove_file(&files(&f)[0]).unwrap();
    forget_what_is_held(&f).await;
    assert!(listen(&f, 0).await.body == sound(0), "it comes from its source again");
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(files(&f).len(), 0);
    for on in [false, true] {
        put(&f, "/api/kept/played", json!({"on": on})).await;
    }
    forget_what_is_held(&f).await;
    listen(&f, 0).await;
    until_kept(&f, 1).await;
}

/// Three seconds as YouTube has them.
fn webm() -> Vec<u8> {
    let args = ["-v", "error", "-f", "lavfi", "-i", "sine=duration=3:sample_rate=48000", "-c:a", "libopus", "-f", "webm", "-"];
    std::process::Command::new("ffmpeg").args(args).output().unwrap().stdout
}

#[tokio::test(flavor = "multi_thread")]
async fn a_song_is_saved_as_a_file_any_player_knows() {
    let f = keeping().await;
    let mut song = entry(&f.files, &id(0), "Boats 0", "Mira Vale - Topic", 200);
    song["opus"] = json!(format!("{}/opus", f.files.uri()));
    f.songs(&[song]);
    let file = Ranged { bytes: webm(), kind: "audio/webm", wait: Duration::ZERO };
    Mock::given(path("/opus")).respond_with(file).mount(&f.files).await;
    let mut wide = std::io::Cursor::new(Vec::new());
    image::RgbImage::new(128, 72).write_to(&mut wide, image::ImageFormat::Jpeg).unwrap();
    Mock::given(path("/wide.jpg")).respond_with(ResponseTemplate::new(200).set_body_raw(wide.into_inner(), "image/jpeg")).mount(&f.files).await;
    let cover = format!("{}/wide.jpg", f.files.uri());
    let body = json!({"title": "Boats: 0?", "artist": "Mira Vale", "album": "Harbor", "external_id": id(0), "artwork_url": cover});
    let ask = Request::builder().method("POST").uri(format!("/api/addons/{ID}/save")).header("content-type", "application/json");
    assert!(send(&f.app, ask.body(Body::from(body.to_string())).unwrap()).await.status.is_success());

    assert_eq!(heard(&f, true).await.0, "audio/webm");
    until_kept(&f, 1).await;
    let folder = f.dir.path().join("played");
    assert_eq!(names(&folder), ["Mira Vale - Boats_ 0_.opus"]);
    let read = aurora_core::scanner::extract_metadata(folder.join("Mira Vale - Boats_ 0_.opus").to_str().unwrap()).unwrap();
    assert_eq!((read.title.as_str(), read.artist.as_str(), read.album.as_deref(), read.duration), ("Boats: 0?", "Mira Vale", Some("Harbor"), Some(3)));

    cut_off(&f).await;
    let again = heard(&f, true).await;
    assert!(again.0 == "audio/ogg" && again.1.starts_with(b"OggS"), "{}", again.0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_song_that_only_comes_next_is_not_kept_until_it_plays() {
    let f = keeping().await;
    let song = save(&f, 0).await;
    save(&f, 1).await;
    listen(&f, 0).await;
    let ahead = Request::builder().method("POST").uri(format!("/api/addons/{ID}/ahead/{}", id(1)));
    send(&f.app, ahead.body(Body::empty()).unwrap()).await;
    until_kept(&f, 1).await;
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(status(&f).await["here"], json!([song]));
    listen(&f, 1).await;
    until_kept(&f, 2).await;
}

async fn move_to(f: &Fixture, to: &std::path::Path) -> Answer {
    let ask = Request::builder().method("PUT").uri("/api/kept/played/place").header("content-type", "application/json");
    send(&f.app, ask.body(Body::from(json!({"path": to}).to_string())).unwrap()).await
}

fn names(folder: &std::path::Path) -> Vec<String> {
    let Ok(all) = std::fs::read_dir(folder) else { return vec![] };
    let mut names: Vec<_> = all.map(|file| file.unwrap().file_name().into_string().unwrap()).collect();
    names.sort();
    names
}

const FOLDER: &str = "Aurora kept songs";

#[tokio::test(flavor = "multi_thread")]
async fn kept_songs_lie_beside_the_music_and_move_with_the_folder() {
    let f = fixture(None).await;
    f.songs(&[entry(&f.files, &id(0), "Boats 0", "Mira Vale - Topic", 200)]);
    let file = Ranged { bytes: sound(0), kind: "audio/mp4", wait: Duration::ZERO };
    Mock::given(path(format!("/file/{}", id(0)))).respond_with(file).mount(&f.files).await;
    let music = tempfile::tempdir().unwrap();
    let watch = Request::builder().method("POST").uri("/api/watch").header("content-type", "application/json");
    let answer = send(&f.app, watch.body(Body::from(json!({"path": music.path()}).to_string())).unwrap()).await;
    assert!(answer.status.is_success(), "{}", answer.json());

    let on = put(&f, "/api/kept/played", json!({"on": true})).await;
    assert!(on["folder"].as_str().unwrap().ends_with(FOLDER) && on["reachable"] == true, "{on}");
    save(&f, 0).await;
    listen(&f, 0).await;
    until_kept(&f, 1).await;
    let there = names(&music.path().join(FOLDER));
    assert_eq!(there, ["Mira Vale - Boats 0.m4a"]);

    let other = tempfile::tempdir().unwrap();
    let moved = move_to(&f, other.path()).await.json()["data"].clone();
    assert_eq!((&moved["songs"], names(&other.path().join(FOLDER))), (&json!(1), there.clone()));
    assert_eq!(names(music.path()), [""; 0], "the old folder is gone");
    // the folder itself picked is the same place
    assert_eq!(move_to(&f, &other.path().join(FOLDER)).await.status, StatusCode::OK);
    assert_eq!(move_to(&f, &other.path().join("nowhere")).await.status, StatusCode::BAD_REQUEST);
    assert_eq!((status(&f).await["songs"].clone(), names(other.path())), (json!(1), vec![FOLDER.to_string()]));

    // where a file of the listener's has its name, it gets another one and plays on
    let third = tempfile::tempdir().unwrap();
    std::fs::create_dir(third.path().join(FOLDER)).unwrap();
    std::fs::write(third.path().join(FOLDER).join(&there[0]), "mine").unwrap();
    assert_eq!(move_to(&f, third.path()).await.status, StatusCode::OK);
    assert_eq!(names(&third.path().join(FOLDER)), ["Mira Vale - Boats 0 (2).m4a", "Mira Vale - Boats 0.m4a"]);
    assert_eq!(std::fs::read(third.path().join(FOLDER).join(&there[0])).unwrap(), b"mine");
    assert_eq!(status(&f).await["songs"], 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn songs_play_on_while_the_drive_of_the_folder_is_away() {
    let f = keeping().await;
    let drive = tempfile::tempdir().unwrap();
    assert_eq!(move_to(&f, drive.path()).await.status, StatusCode::OK);
    drop(drive);
    save(&f, 0).await;
    assert!(listen(&f, 0).await.body == sound(0));
    tokio::time::sleep(Duration::from_millis(300)).await;
    let away = status(&f).await;
    assert_eq!((&away["songs"], &away["reachable"], &away["on"]), (&json!(0), &json!(false), &json!(true)));
}

/// Its bytes, and what they are, for a window that plays Opus or one that does not.
async fn heard(f: &Fixture, opus: bool) -> (String, Vec<u8>) {
    let answer = get(&f.app, &format!("/api/addons/{ID}/listen/{}?opus={opus}", id(0))).await;
    assert_eq!(answer.status, StatusCode::OK);
    (answer.headers["content-type"].to_str().unwrap().to_string(), answer.body)
}

async fn forget_what_is_held(f: &Fixture) {
    for on in [false, true] {
        let ask = Request::builder().method("PATCH").uri(format!("/api/addons/{ID}")).header("content-type", "application/json");
        send(&f.app, ask.body(Body::from(json!({"enabled": on}).to_string())).unwrap()).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_saved_song_of_opus_is_fetched_for_a_window_that_cannot_play_it_and_saved_once() {
    let f = keeping().await;
    let mut song = entry(&f.files, &id(0), "Boats 0", "Mira Vale - Topic", 200);
    song["opus"] = json!(format!("{}/opus", f.files.uri()));
    f.songs(&[song]);
    let file = Ranged { bytes: sound(7), kind: "audio/webm", wait: Duration::ZERO };
    Mock::given(path("/opus")).respond_with(file).mount(&f.files).await;
    save(&f, 0).await;
    let opus = ("audio/webm".to_string(), sound(7));
    assert!(heard(&f, true).await == opus);
    until_kept(&f, 1).await;
    forget_what_is_held(&f).await;
    let asked = f.asked().len();
    assert!(heard(&f, true).await == opus);
    assert_eq!(f.asked().len(), asked, "it came from the disk");
    forget_what_is_held(&f).await;
    assert!(heard(&f, false).await == ("audio/mp4".to_string(), sound(0)));
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(names(&f.dir.path().join("played")), ["Mira Vale - Boats 0.webm"]);
}
