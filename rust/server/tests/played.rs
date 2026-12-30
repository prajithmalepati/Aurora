//! Songs of a source Aurora brings along that stay on this computer once they have played.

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
    for on in [false, true] {
        let ask = Request::builder().method("PATCH").uri(format!("/api/addons/{ID}")).header("content-type", "application/json");
        send(&f.app, ask.body(Body::from(json!({"enabled": on}).to_string())).unwrap()).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_song_that_has_played_plays_again_without_a_connection() {
    let f = keeping().await;
    let song = save(&f, 0).await;
    assert_eq!(get(&f.app, &format!("/api/songs/{song}/remote-stream")).await.status, StatusCode::OK);
    until_kept(&f, 1).await;
    let kept = status(&f).await;
    assert_eq!((&kept["here"][ID], kept["bytes"].as_u64()), (&json!([id(0)]), Some(SIZE as u64 + 100)));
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
async fn nothing_stays_unless_it_is_wanted_and_switched_off_all_goes() {
    let f = keeping().await;
    assert_eq!(put(&f, "/api/kept/limit", json!({"gb": 25})).await["limit"], 25_u64 << 30);
    assert_eq!(status(&f).await["on"], true, "the limit leaves the switch alone");
    save(&f, 0).await;
    save(&f, 1).await;
    listen(&f, 0).await;
    until_kept(&f, 1).await;
    let off = put(&f, "/api/kept/played", json!({"on": false})).await;
    assert_eq!((&off["on"], &off["songs"], &off["bytes"], files(&f).len()), (&json!(false), &json!(0), &json!(0), 0));
    listen(&f, 1).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(files(&f).len(), 0);
    assert_eq!(status(&f).await["limit"], 25_u64 << 30);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_song_that_only_comes_next_is_not_kept_until_it_plays() {
    let f = keeping().await;
    save(&f, 0).await;
    save(&f, 1).await;
    listen(&f, 0).await;
    let ahead = Request::builder().method("POST").uri(format!("/api/addons/{ID}/ahead/{}", id(1)));
    send(&f.app, ahead.body(Body::empty()).unwrap()).await;
    until_kept(&f, 1).await;
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(status(&f).await["here"][ID], json!([id(0)]));
    listen(&f, 1).await;
    until_kept(&f, 2).await;
}
