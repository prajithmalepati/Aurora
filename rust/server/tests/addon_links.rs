//! What Aurora does for an add-on beyond passing requests on: the header the
//! user gave it, and a new link when one ends in the middle of a song.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

mod common;

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::{app_with, get, send};
use futures_util::StreamExt;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tower::ServiceExt;
use wiremock::matchers::path;
use wiremock::{Mock, MockServer, ResponseTemplate};

use aurora_server::AppState;

async fn register(state: &AppState, base_url: &str, song_url: &str) {
    let conn = state.conn.lock().await;
    aurora_core::db::queries::insert_addon(&conn, "x", base_url, None, None, "{}").unwrap();
    conn.execute(
        "INSERT INTO songs (id, title, artist, source, stream_url, stream_url_expires_at, external_id, created_at, updated_at) \
         VALUES (1, 'R', 'A', 'addon:x', ?1, '2999-01-01T00:00:00.000+00:00', 'ext1', 'x', 'x')",
        [song_url],
    )
    .unwrap();
}

fn with_body(method: &str, uri: &str, body: serde_json::Value) -> Request<Body> {
    let request = Request::builder().method(method).uri(uri).header("content-type", "application/json");
    request.body(Body::from(body.to_string())).unwrap()
}

// ── The user's header ────────────────────────────────────────────────

#[tokio::test]
async fn the_key_goes_to_the_add_on_only_and_is_never_shown() {
    let (addon, other) = (MockServer::start().await, MockServer::start().await);
    Mock::given(path("/search")).respond_with(ResponseTemplate::new(200).set_body_json(json!({"tracks": []}))).mount(&addon).await;
    Mock::given(path("/away"))
        .respond_with(ResponseTemplate::new(302).insert_header("location", format!("{}/a.mp3", other.uri())))
        .mount(&addon)
        .await;
    let (app, state, dir) = app_with(None);
    register(&state, &addon.uri(), &format!("{}/away", addon.uri())).await;

    let key = json!({"name": "X-Api-Key", "value": "key-SECRET-9"});
    let kept = send(&app, with_body("PUT", "/api/addons/x/key", key)).await;
    assert_eq!(kept.status, StatusCode::OK);
    let list = get(&app, "/api/addons").await;
    assert_eq!(list.json()["data"][0]["has_key"], true);
    assert_eq!(get(&app, "/api/addons/x/search?q=a").await.status, StatusCode::OK);
    let song = get(&app, "/api/songs/1/remote-stream").await;
    assert_eq!(song.status, StatusCode::BAD_REQUEST);
    for answer in [kept, list, song] {
        assert!(!answer.text().contains("SECRET") && !answer.text().contains("X-Api-Key"), "{}", answer.text());
    }
    let asked = addon.received_requests().await.unwrap();
    assert_eq!(asked.len(), 2);
    assert!(asked.iter().all(|r| r.headers.get("x-api-key").unwrap() == "key-SECRET-9"));
    assert!(other.received_requests().await.unwrap().is_empty());

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(dir.path().join("secrets.json")).unwrap().permissions().mode() & 0o777, 0o600);
    }
    // the same add-on at another address does not get it
    state.conn.lock().await.execute("UPDATE addons SET base_url = ?1", [other.uri()]).unwrap();
    get(&app, "/api/addons/x/search?q=a").await;
    let asked = other.received_requests().await.unwrap();
    assert!(asked.len() == 1 && !asked[0].headers.contains_key("x-api-key"));

    let secrets = || std::fs::read_to_string(dir.path().join("secrets.json")).unwrap();
    assert!(secrets().contains("SECRET"));
    let removed = Request::builder().method("DELETE").uri("/api/addons/x").body(Body::empty()).unwrap();
    assert_eq!(send(&app, removed).await.status, StatusCode::OK);
    assert!(!secrets().contains("SECRET"));
}

#[tokio::test]
async fn a_key_that_would_change_the_request_is_refused() {
    let (app, state, dir) = app_with(None);
    register(&state, "http://127.0.0.1:9", "http://127.0.0.1:9/a.mp3").await;
    for (name, value) in [("Host", "a"), ("Range", "bytes=0-"), ("Cookie", "a=b"), ("X-Api-Key", "a\r\nHost: b"), ("X-A\nB", "a")] {
        let answer = send(&app, with_body("PUT", "/api/addons/x/key", json!({"name": name, "value": value}))).await;
        assert_eq!(answer.status, StatusCode::UNPROCESSABLE_ENTITY, "{name:?}");
    }
    assert!(!dir.path().join("secrets.json").exists());
    let none = send(&app, with_body("PUT", "/api/addons/nobody/key", json!({"name": "X-Api-Key", "value": "a"}))).await;
    assert_eq!(none.status, StatusCode::NOT_FOUND);
}

// ── A link that ends in the middle of a song ─────────────────────────

const SIZE: usize = 1000;
const CUT: usize = 400;

fn song() -> Vec<u8> {
    (0..SIZE).map(|i| (i % 251) as u8).collect()
}

/// An add-on whose first link breaks off or ends, and what stands behind the new one.
struct Links {
    asked: AtomicUsize,
    /// The first link answers 403.
    over: AtomicBool,
    size: usize,
    etag: &'static str,
    /// The new link breaks off as well.
    breaks: bool,
    address: OnceLock<String>,
}

impl Links {
    fn answer(&self, path: &str, from: Option<usize>) -> Vec<u8> {
        let plain = |status: &str, kind: &str, body: String| {
            format!("HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())
                .into_bytes()
        };
        match path {
            "/stream/ext1" => {
                self.asked.fetch_add(1, Ordering::SeqCst);
                plain("200 OK", "application/json", json!({"url": format!("{}/new.mp3", self.address.get().unwrap())}).to_string())
            }
            "/old.mp3" if self.over.load(Ordering::SeqCst) => plain("403 Forbidden", "text/plain", "over".into()),
            "/old.mp3" => audio(SIZE, "\"one\"", from, Some(CUT)),
            _ => audio(self.size, self.etag, from, self.breaks.then_some(100)),
        }
    }
}

fn audio(size: usize, etag: &str, from: Option<usize>, cut: Option<usize>) -> Vec<u8> {
    let mut bytes = song();
    bytes.resize(size, 0);
    let start = from.unwrap_or(0);
    let status = match from {
        Some(from) => format!("206 Partial Content\r\nContent-Range: bytes {from}-{}/{size}", size - 1),
        None => "200 OK".to_string(),
    };
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: audio/mpeg\r\nETag: {etag}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        size - start
    );
    let end = cut.map_or(size, |cut| (start + cut).min(size));
    [head.as_bytes(), &bytes[start..end]].concat()
}

async fn links(size: usize, etag: &'static str, breaks: bool) -> (Arc<Links>, String) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let links = Arc::new(Links { asked: 0.into(), over: false.into(), size, etag, breaks, address: address.clone().into() });
    let served = links.clone();
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let mut asked = Vec::new();
            while !asked.ends_with(b"\r\n\r\n") {
                let mut some = [0; 1024];
                match socket.read(&mut some).await {
                    Ok(n) if n > 0 => asked.extend_from_slice(&some[..n]),
                    _ => break,
                }
            }
            let text = String::from_utf8_lossy(&asked).to_ascii_lowercase();
            let path = text.split(' ').nth(1).unwrap_or("").to_string();
            let from = text.lines().find_map(|l| l.strip_prefix("range: bytes=")?.split('-').next()?.parse().ok());
            let _ = socket.write_all(&served.answer(&path, from)).await;
            let _ = socket.shutdown().await;
        }
    });
    (links, address)
}

/// What a player gets: the status, the bytes, and whether they ended as they should.
async fn play(app: &axum::Router, range: Option<&str>) -> (StatusCode, Vec<u8>, bool) {
    let mut request = Request::builder().uri("/api/songs/1/remote-stream");
    if let Some(range) = range {
        request = request.header("range", range);
    }
    let answer = app.clone().oneshot(request.body(Body::empty()).unwrap()).await.unwrap();
    let status = answer.status();
    let (mut bytes, mut stream) = (Vec::new(), answer.into_body().into_data_stream());
    while let Some(chunk) = stream.next().await {
        match chunk {
            Ok(chunk) => bytes.extend_from_slice(&chunk),
            Err(_) => return (status, bytes, false),
        }
    }
    (status, bytes, true)
}

async fn link_of(state: &AppState) -> String {
    state.conn.lock().await.query_row("SELECT stream_url FROM songs WHERE id = 1", [], |r| r.get(0)).unwrap()
}

#[tokio::test]
async fn a_song_goes_on_at_the_same_byte_with_a_new_link() {
    let (links, address) = links(SIZE, "\"one\"", false).await;
    let (app, state, _dir) = app_with(None);
    register(&state, &address, &format!("{address}/old.mp3")).await;
    let (status, bytes, whole) = play(&app, None).await;
    assert_eq!((status, whole), (StatusCode::OK, true));
    assert!(bytes == song(), "{} bytes", bytes.len());
    assert_eq!(links.asked.load(Ordering::SeqCst), 1);
    assert_eq!(link_of(&state).await, format!("{address}/new.mp3"));
}

#[tokio::test]
async fn another_file_behind_the_new_link_is_not_played_on() {
    for (size, etag, breaks, got) in [(SIZE + 1, "\"one\"", false, CUT), (SIZE, "\"two\"", false, CUT), (SIZE, "\"one\"", true, CUT + 100)] {
        let (links, address) = links(size, etag, breaks).await;
        let (app, state, _dir) = app_with(None);
        register(&state, &address, &format!("{address}/old.mp3")).await;
        let (_, bytes, whole) = play(&app, None).await;
        assert!(!whole, "{size} {etag}");
        assert_eq!(bytes, song()[..got], "{size} {etag}");
        assert_eq!(links.asked.load(Ordering::SeqCst), 1, "asked once and no more");
        let kept = if breaks { "new" } else { "old" };
        assert_eq!(link_of(&state).await, format!("{address}/{kept}.mp3"));
    }
}

#[tokio::test]
async fn the_rest_of_a_song_whose_link_has_ended_comes_from_a_new_one() {
    let (links, address) = links(SIZE, "\"one\"", false).await;
    let (app, state, _dir) = app_with(None);
    register(&state, &address, &format!("{address}/old.mp3")).await;
    links.over.store(true, Ordering::SeqCst);
    // nothing is known of the file yet
    assert_eq!(play(&app, Some("bytes=700-")).await.0, StatusCode::BAD_GATEWAY);
    assert_eq!(links.asked.load(Ordering::SeqCst), 0);

    links.over.store(false, Ordering::SeqCst);
    assert_eq!(play(&app, Some("bytes=600-")).await.0, StatusCode::PARTIAL_CONTENT);
    links.over.store(true, Ordering::SeqCst);
    // from the beginning is not the middle
    assert_eq!(play(&app, Some("bytes=0-")).await.0, StatusCode::BAD_GATEWAY);
    assert_eq!(links.asked.load(Ordering::SeqCst), 0);
    let (status, bytes, whole) = play(&app, Some("bytes=700-")).await;
    assert_eq!((status, whole), (StatusCode::PARTIAL_CONTENT, true));
    assert_eq!(bytes, song()[700..]);
    assert_eq!(links.asked.load(Ordering::SeqCst), 1);
}
