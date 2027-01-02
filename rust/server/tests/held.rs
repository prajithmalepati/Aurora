//! Songs of a source Aurora brings along, held in memory while they play.

#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

mod common;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, Response, StatusCode};
use base64::Engine;
use common::yt_dlp::{Fixture, ID, PAUSE, Ranged, entry, fixture, fixture_from};
use common::{get, send};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;
use wiremock::matchers::path;
use wiremock::{Mock, ResponseTemplate};

const MB: usize = 1024 * 1024;
const SLOW: Duration = Duration::from_millis(250);

fn id(song: usize) -> String {
    format!("aaaaaaaaaa{song}")
}

/// Different at every place, so that a mistaken one is seen.
fn bytes(size: usize) -> Vec<u8> {
    (0..size).map(|i| (i ^ (i >> 8) ^ (i >> 16)) as u8).collect()
}

/// Songs 0, 1, ..., each of this many bytes.
async fn with(sizes: &[usize], wait: Duration) -> Fixture {
    let f = fixture(None).await;
    let songs: Vec<Value> = (0..sizes.len()).map(|i| entry(&f.files, &id(i), "Paper Boats", "Mira Vale - Topic", 200)).collect();
    f.songs(&songs);
    for (i, size) in sizes.iter().enumerate() {
        serve(&f, i, Ranged { bytes: bytes(*size), kind: "audio/mp4", wait }).await;
    }
    f
}

async fn serve(f: &Fixture, song: usize, file: Ranged) {
    Mock::given(path(format!("/file/{}", id(song)))).respond_with(file).with_priority(5).mount(&f.files).await;
}

/// The player's request; its sound comes as the body is read, and it is left when that is dropped.
async fn play(f: &Fixture, song: usize, range: &str) -> Response<Body> {
    let ask = Request::builder().uri(format!("/api/addons/{ID}/listen/{}", id(song))).header("range", range);
    f.app.clone().oneshot(ask.body(Body::empty()).unwrap()).await.unwrap()
}

async fn all_of(answer: Response<Body>) -> Vec<u8> {
    answer.into_body().collect().await.unwrap().to_bytes().to_vec()
}

async fn ahead(f: &Fixture, song: usize) {
    let ask = Request::builder().method("POST").uri(format!("/api/addons/{ID}/ahead/{}", id(song)));
    assert_eq!(send(&f.app, ask.body(Body::empty()).unwrap()).await.status, StatusCode::OK);
}

/// The first byte of every part the host was asked for, in megabytes, one after the other.
async fn fetched(f: &Fixture, song: usize) -> Vec<f64> {
    let asked = f.files.received_requests().await.unwrap();
    let of_song = asked.iter().filter(|r| r.url.path().ends_with(&id(song)));
    let first = |r: &wiremock::Request| r.headers["range"].to_str().unwrap()[6..].split('-').next().unwrap().parse::<f64>().unwrap();
    of_song.map(|r| first(r) / MB as f64).collect()
}

async fn until(what: &str, mut done: impl AsyncFnMut() -> bool) {
    for _ in 0..400 {
        if done().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("never: {what}");
}

#[tokio::test]
async fn a_song_is_fetched_once_in_parts_and_every_range_comes_from_memory() {
    let f = with(&[5 * MB], Duration::ZERO).await;
    let song = bytes(5 * MB);
    let answer = play(&f, 0, "bytes=0-").await;
    assert_eq!((answer.status(), answer.headers()["cache-control"].to_str().unwrap()), (StatusCode::PARTIAL_CONTENT, "no-store"));
    assert!(all_of(answer).await == song);
    for (range, part) in [("bytes=4000000-", &song[4_000_000..]), ("bytes=10-1000", &song[10..=1000]), ("bytes=-5", &song[song.len() - 5..])] {
        assert!(all_of(play(&f, 0, range).await).await == part, "{range}");
    }
    assert_eq!(play(&f, 0, "bytes=9999999-").await.status(), StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(fetched(&f, 0).await, [0.0, 0.5, 2.5, 4.5]);
}

#[tokio::test]
async fn a_jump_is_fetched_first_and_what_lies_before_it_afterwards() {
    let f = with(&[12 * MB], SLOW).await;
    let song = bytes(12 * MB);
    let mut begins = play(&f, 0, "bytes=0-").await.into_body();
    begins.frame().await.unwrap().unwrap();
    let jump = play(&f, 0, &format!("bytes={}-", 9 * MB)).await;
    drop(begins);
    assert!(all_of(jump).await == song[9 * MB..]);
    until("the rest", async || fetched(&f, 0).await.len() >= 6).await;
    // what came at the moment of the jump may be cut anywhere
    let order = fetched(&f, 0).await;
    let at = order.iter().position(|start| *start == 9.0).unwrap();
    assert!(at <= 2 && order[at + 1] == 11.0, "{order:?}");
    assert!(order[at + 2..].is_sorted() && order[at + 2..].iter().all(|start| *start < 9.0), "{order:?}");
    assert!(all_of(play(&f, 0, "bytes=0-").await).await == song);
}

#[tokio::test]
async fn the_next_song_comes_once_the_one_that_plays_is_there() {
    let f = with(&[6 * MB, 3 * MB], SLOW).await;
    ahead(&f, 1).await;
    let answer = play(&f, 0, "bytes=0-").await;
    ahead(&f, 1).await;
    assert_eq!(fetched(&f, 1).await, [0.0; 0]);
    all_of(answer).await;
    until("the next one", async || fetched(&f, 1).await.len() == 3).await;
    let order: Vec<String> = f.files.received_requests().await.unwrap().iter().map(|r| r.url.path().to_string()).collect();
    assert!(order[..4].iter().all(|p| p.ends_with(&id(0))) && order[4..].iter().all(|p| p.ends_with(&id(1))), "{order:?}");
    tokio::time::sleep(SLOW * 2).await;
    assert!(all_of(play(&f, 1, "bytes=0-").await).await == bytes(3 * MB));
    assert_eq!(fetched(&f, 1).await.len(), 3);
}

/// A song of 12 MB whose host sends it in small pieces, and what was asked for with how much of it went out.
async fn trickling() -> (Fixture, Arc<Mutex<Vec<(usize, usize)>>>) {
    let sent: Arc<Mutex<Vec<(usize, usize)>>> = Arc::default();
    let (told, song) = (sent.clone(), Arc::new(bytes(12 * MB)));
    let sends = axum::Router::new().fallback(async move |headers: axum::http::HeaderMap| {
        let (from, last) = headers["range"].to_str().unwrap()[6..].split_once('-').unwrap();
        let (from, end) = (from.parse::<usize>().unwrap(), last.parse::<usize>().unwrap() + 1);
        let at = told.lock().unwrap().len();
        told.lock().unwrap().push((from, 0));
        let song = song.clone();
        let body = Body::from_stream(async_stream::stream! {
            for start in (from..end).step_by(MB / 16) {
                tokio::time::sleep(Duration::from_millis(20)).await;
                let piece = song[start..end.min(start + MB / 16)].to_vec();
                told.lock().unwrap()[at].1 += piece.len();
                yield Ok::<_, std::io::Error>(piece);
            }
        });
        let answer = Response::builder().status(206).header("content-type", "audio/mp4").header("content-length", end - from);
        answer.header("content-range", format!("bytes {from}-{}/{}", end - 1, 12 * MB)).body(body).unwrap()
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let host = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async { axum::serve(listener, sends).await });
    let f = fixture_from(Some(host.clone()), None, PAUSE).await;
    let mut song = entry(&f.files, &id(0), "Paper Boats", "Mira Vale - Topic", 200);
    song["url"] = json!(format!("{host}/song"));
    f.songs(&[song]);
    (f, sent)
}

#[tokio::test]
async fn a_jump_breaks_off_what_comes_and_a_song_that_is_left_stops_coming() {
    let (f, sent) = trickling().await;
    let mut begins = play(&f, 0, "bytes=0-").await.into_body();
    begins.frame().await.unwrap().unwrap();
    let mut jump = play(&f, 0, &format!("bytes={}-", 9 * MB)).await.into_body();
    let first = jump.frame().await.unwrap().unwrap().into_data().unwrap();
    assert!(first == bytes(12 * MB)[9 * MB..9 * MB + first.len()]);
    let so_far = sent.lock().unwrap().clone();
    assert!(so_far.len() == 2 && so_far[0].1 < MB && so_far[1].0 == 9 * MB, "{so_far:?}");
    drop((begins, jump));
    let _ = play(&f, 1, "bytes=0-").await;
    tokio::time::sleep(SLOW).await;
    let left = sent.lock().unwrap().clone();
    tokio::time::sleep(SLOW * 2).await;
    assert_eq!(*sent.lock().unwrap(), left);
}

#[tokio::test]
async fn a_song_that_is_left_is_not_fetched_to_its_end() {
    let f = with(&[12 * MB, 3 * MB], SLOW).await;
    let mut left = play(&f, 0, "bytes=0-").await.into_body();
    left.frame().await.unwrap().unwrap();
    drop(left);
    all_of(play(&f, 1, "bytes=0-").await).await;
    tokio::time::sleep(SLOW * 3).await;
    assert!(fetched(&f, 0).await.len() <= 2, "{:?}", fetched(&f, 0).await);
}

#[tokio::test]
async fn three_songs_are_held_and_the_oldest_goes() {
    let f = with(&[MB; 4], Duration::ZERO).await;
    for song in [0, 1, 2, 0, 3] {
        all_of(play(&f, song, "bytes=0-").await).await;
    }
    all_of(play(&f, 0, "bytes=0-").await).await;
    assert_eq!(fetched(&f, 0).await.len(), 2, "in two parts, once");
    all_of(play(&f, 1, "bytes=0-").await).await;
    assert_eq!(fetched(&f, 1).await.len(), 4);
}

#[tokio::test]
async fn an_address_that_ends_in_the_middle_is_asked_for_anew_and_the_song_goes_on() {
    let f = with(&[5 * MB], Duration::ZERO).await;
    f.files.reset().await;
    let file = || Ranged { bytes: bytes(5 * MB), kind: "audio/mp4", wait: Duration::ZERO };
    let at = || Mock::given(path(format!("/file/{}", id(0))));
    at().respond_with(file()).up_to_n_times(1).with_priority(1).mount(&f.files).await;
    at().respond_with(ResponseTemplate::new(403)).up_to_n_times(1).with_priority(2).mount(&f.files).await;
    serve(&f, 0, file()).await;
    assert!(all_of(play(&f, 0, "bytes=0-").await).await == bytes(5 * MB));
    assert_eq!((fetched(&f, 0).await, f.asked().len()), (vec![0.0, 0.5, 0.5, 2.5, 4.5], 2));
}

/// Every address answers for the beginning; so many in a row refuse the rest.
async fn with_bad_addresses(refusing: u64) -> Fixture {
    let f = with(&[5 * MB], Duration::ZERO).await;
    f.files.reset().await;
    let file = || Ranged { bytes: bytes(5 * MB), kind: "audio/mp4", wait: Duration::ZERO };
    let at = || Mock::given(path(format!("/file/{}", id(0))));
    at().respond_with(file()).up_to_n_times(1).with_priority(1).mount(&f.files).await;
    at().respond_with(ResponseTemplate::new(403)).up_to_n_times(refusing).with_priority(2).mount(&f.files).await;
    serve(&f, 0, file()).await;
    f
}

#[tokio::test]
async fn a_song_begins_while_one_address_after_the_other_refuses_the_rest() {
    let f = with_bad_addresses(5).await;
    assert!(all_of(play(&f, 0, "bytes=0-").await).await == bytes(5 * MB));
    assert_eq!((fetched(&f, 0).await.len(), f.asked().len()), (9, 6));
}

#[tokio::test]
async fn a_song_whose_addresses_all_refuse_is_given_up() {
    let f = with_bad_addresses(100).await;
    assert!(play(&f, 0, "bytes=0-").await.into_body().collect().await.is_err());
    assert_eq!(f.asked().len(), 6);
}

#[tokio::test]
async fn a_song_that_is_another_file_now_breaks_off() {
    let f = with(&[5 * MB], Duration::ZERO).await;
    f.files.reset().await;
    let at = || Mock::given(path(format!("/file/{}", id(0))));
    let file = |size| Ranged { bytes: bytes(size), kind: "audio/mp4", wait: Duration::ZERO };
    at().respond_with(file(5 * MB)).up_to_n_times(1).with_priority(1).mount(&f.files).await;
    serve(&f, 0, file(4 * MB)).await;
    assert!(play(&f, 0, "bytes=0-").await.into_body().collect().await.is_err());
}

#[tokio::test]
async fn switched_off_nothing_of_it_is_fetched_or_held() {
    let f = with(&[12 * MB], SLOW).await;
    let mut body = play(&f, 0, "bytes=0-").await.into_body();
    body.frame().await.unwrap().unwrap();
    let off = Request::builder().method("PATCH").uri(format!("/api/addons/{ID}")).header("content-type", "application/json");
    send(&f.app, off.body(Body::from(json!({"enabled": false}).to_string())).unwrap()).await;
    assert!(body.collect().await.is_err());
    let asked = fetched(&f, 0).await.len();
    tokio::time::sleep(SLOW * 2).await;
    assert_eq!(fetched(&f, 0).await.len(), asked);
}

#[tokio::test]
async fn switched_off_and_on_it_is_fetched_anew_and_another_file_does_not_go_on_from_the_old_one() {
    let f = with(&[MB], Duration::ZERO).await;
    let switch = async |on: bool| {
        let ask = Request::builder().method("PATCH").uri(format!("/api/addons/{ID}")).header("content-type", "application/json");
        send(&f.app, ask.body(Body::from(json!({"enabled": on}).to_string())).unwrap()).await;
    };
    let again = async || {
        switch(false).await;
        switch(true).await;
    };
    all_of(play(&f, 0, "bytes=0-").await).await;
    again().await;
    assert!(all_of(play(&f, 0, "bytes=100-").await).await == bytes(MB)[100..]);
    assert_eq!(fetched(&f, 0).await.len(), 4);
    again().await;
    f.files.reset().await;
    serve(&f, 0, Ranged { bytes: bytes(MB / 2), kind: "audio/mp4", wait: Duration::ZERO }).await;
    assert_eq!(play(&f, 0, "bytes=100-").await.status(), StatusCode::BAD_GATEWAY);
}

/// Mono, 16 bits, 44100 a second, quieter and louder in turn.
fn wav(seconds: u32) -> Vec<u8> {
    let samples = 44100 * seconds;
    let mut out = b"RIFF".to_vec();
    out.extend((36 + samples * 2).to_le_bytes());
    out.extend(b"WAVEfmt ");
    for v in [16u32, 0x0001_0001, 44100, 88200, 0x0010_0002] {
        out.extend(v.to_le_bytes());
    }
    out.extend(b"data");
    out.extend((samples * 2).to_le_bytes());
    for i in 0..samples {
        let loud = if (i / 22050).is_multiple_of(2) { 16000.0 } else { 2000.0 };
        let v = (std::f64::consts::TAU * 80.0 * f64::from(i) / 44100.0).sin() * loud;
        out.extend((v as i16).to_le_bytes());
    }
    out
}

fn levels_in(answer: &Value) -> (Vec<u8>, bool) {
    let levels = base64::engine::general_purpose::STANDARD.decode(answer["data"]["levels"].as_str().unwrap()).unwrap();
    assert_eq!((levels.len() as u64 / 3, &answer["data"]["hz"]), (answer["data"]["frames"].as_u64().unwrap(), &json!(25)));
    (levels, answer["data"]["whole"].as_bool().unwrap())
}

#[tokio::test(flavor = "multi_thread")]
async fn its_levels_are_there_while_it_comes_and_what_was_given_stays() {
    let f = with(&[1], Duration::ZERO).await;
    f.files.reset().await;
    serve(&f, 0, Ranged { bytes: wav(60), kind: "audio/wav", wait: Duration::from_millis(900) }).await;
    let uri = format!("/api/addons/{ID}/levels/{}", id(0));
    let ask = async || levels_in(&get(&f.app, &uri).await.json());
    assert_eq!(ask().await, (vec![], false));
    let _listening = play(&f, 0, "bytes=0-").await;
    let mut given = vec![ask().await];
    until("all of them", async || {
        given.push(ask().await);
        given.last().unwrap().1
    })
    .await;
    let (whole, _) = given.last().unwrap();
    assert_eq!(whole.len(), 60 * 25 * 3);
    assert!(given.iter().any(|(part, done)| !done && part.len() >= 5 * 25 * 3), "none before the end");
    assert!(given.iter().all(|(part, _)| whole.starts_with(part)));
    assert!(whole[6 * 3] > 200 && whole[18 * 3] < 80, "{} {}", whole[6 * 3], whole[18 * 3]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_song_in_the_library_has_levels_and_bars_as_its_file_would() {
    let dir = tempfile::tempdir().unwrap();
    let [from, opus] = ["a.wav", "a.webm"].map(|name| dir.path().join(name));
    std::fs::write(&from, wav(20)).unwrap();
    let made = std::process::Command::new("ffmpeg").args(["-v", "error", "-i"]).arg(&from).args(["-c:a", "libopus"]).arg(&opus).status();
    assert!(made.unwrap().success());
    for (file, kind) in [(from, "audio/wav"), (opus, "audio/webm")] {
        has_levels_and_bars(&file, kind).await;
    }
}

async fn has_levels_and_bars(file: &std::path::Path, kind: &'static str) {
    let f = with(&[1], Duration::ZERO).await;
    f.files.reset().await;
    serve(&f, 0, Ranged { bytes: std::fs::read(file).unwrap(), kind, wait: Duration::ZERO }).await;
    let save = json!({"title": "Paper Boats", "artist": "Mira Vale", "external_id": id(0)});
    let save = Request::builder().method("POST").uri(format!("/api/addons/{ID}/save")).header("content-type", "application/json").body(Body::from(save.to_string()));
    let song = send(&f.app, save.unwrap()).await.json()["data"]["id"].clone();
    let bars = async || get(&f.app, &format!("/api/songs/{song}/waveform")).await.json()["data"].as_array().unwrap().len();
    assert_eq!(bars().await, 0);
    get(&f.app, &format!("/api/songs/{song}/remote-stream")).await;
    until("all of them", async || levels_in(&get(&f.app, &format!("/api/songs/{song}/levels")).await.json()).1).await;
    let (levels, _) = levels_in(&get(&f.app, &format!("/api/songs/{song}/levels")).await.json());
    let whole = aurora_core::scanner::levels::extract_levels(file).unwrap();
    // the scale of a song that is still coming is a little off
    assert!(levels.len() == whole.len() && levels.iter().zip(&whole).all(|(a, b)| a.abs_diff(*b) < 8), "{kind}");
    assert_eq!(bars().await, 1000);
}

#[tokio::test]
async fn a_song_whose_host_does_not_say_how_long_it_is_plays_as_it_comes() {
    let f = with(&[1], Duration::ZERO).await;
    f.files.reset().await;
    let odd = ResponseTemplate::new(200).insert_header("content-encoding", "identity").set_body_raw(bytes(MB), "audio/mp4");
    Mock::given(path(format!("/file/{}", id(0)))).respond_with(odd).mount(&f.files).await;
    let answer = play(&f, 0, "bytes=0-").await;
    assert_eq!(answer.status(), StatusCode::OK);
    assert!(all_of(answer).await == bytes(MB));
}

#[tokio::test(flavor = "multi_thread")]
async fn what_is_no_sound_has_no_levels() {
    let f = with(&[MB], Duration::ZERO).await;
    all_of(play(&f, 0, "bytes=0-").await).await;
    until("no levels", async || get(&f.app, &format!("/api/addons/{ID}/levels/{}", id(0))).await.status == StatusCode::NOT_FOUND).await;
    assert_eq!(get(&f.app, "/api/addons/x/levels/abc").await.status, StatusCode::NOT_FOUND);
}
