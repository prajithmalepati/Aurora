//! Playing, covers and lyrics for songs of the user's server.

mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::*;
use serde_json::json;
use wiremock::matchers::{path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

#[tokio::test]
async fn resolve_hands_out_the_sidecar_address_only() {
    let f = fixture().await;
    let a = send(
        &f.app,
        Request::builder().uri("/api/songs/1/resolve").header("host", "127.0.0.1:8001").body(Body::empty()).unwrap(),
    )
    .await;
    assert_eq!(a.status, StatusCode::OK);
    let data = a.json()["data"].clone();
    assert_eq!(data["type"], "stream");
    assert_eq!(data["url"], "http://127.0.0.1:8001/api/songs/1/remote-stream");
    assert!(data["expires_at"].is_string());
    assert!(!a.text().contains(PASSWORD) && !a.text().contains(&f.server.uri()));
}

#[tokio::test]
async fn audio_is_passed_through_with_ranges() {
    let f = fixture().await;
    Mock::given(path("/rest/stream"))
        .and(query_param("id", "r1"))
        .and(query_param("format", "raw"))
        .respond_with(
            ResponseTemplate::new(206)
                .set_body_raw(vec![5u8; 4], "audio/flac")
                .insert_header("content-range", "bytes 2-5/100")
                .insert_header("accept-ranges", "bytes")
                .insert_header("set-cookie", "a=b"),
        )
        .mount(&f.server)
        .await;
    let a = send(
        &f.app,
        Request::builder().uri("/api/songs/1/remote-stream").header("range", "bytes=2-5").body(Body::empty()).unwrap(),
    )
    .await;
    assert_eq!(a.status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(a.body, vec![5u8; 4]);
    assert_eq!(a.header(header::CONTENT_TYPE), "audio/flac");
    assert_eq!(a.header(header::CONTENT_RANGE), "bytes 2-5/100");
    assert_eq!(a.header(header::CONTENT_LENGTH), "4");
    assert_eq!(a.header(header::SET_COOKIE), "");
    let sent = f.server.received_requests().await.unwrap();
    assert_eq!(sent[0].headers.get("range").unwrap(), "bytes=2-5");
}

#[tokio::test]
async fn a_refused_stream_says_nothing_secret() {
    let f = fixture().await;
    Mock::given(path("/rest/stream"))
        .respond_with(|req: &wiremock::Request| {
            ResponseTemplate::new(200).set_body_json(json!({"subsonic-response": {
                "status": "failed", "error": {"code": 40, "message": req.url.as_str()}}}))
        })
        .mount(&f.server)
        .await;
    let a = get(&f.app, "/api/songs/1/remote-stream").await;
    assert_eq!(a.status, StatusCode::BAD_GATEWAY, "401 would read as the window's own token");
    assert_eq!(a.json()["code"], "wrong_credentials");
    for secret in [PASSWORD, "t=", "s=", "rest/stream"] {
        assert!(!a.text().contains(secret), "{secret}: {}", a.text());
    }
}

#[tokio::test]
async fn a_sign_in_entered_for_another_address_is_not_used() {
    let f = fixture().await;
    let other = wiremock::MockServer::start().await;
    f.state
        .conn
        .lock()
        .await
        .execute("UPDATE servers SET base_url = ?1", [other.uri()])
        .unwrap();
    assert!(!get(&f.app, "/api/songs/1/remote-stream").await.status.is_success());
    assert!(other.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn covers_are_fetched_once_and_cached() {
    let f = fixture().await;
    let png = b"\x89PNG\r\n\x1a\nrest".to_vec();
    for size in ["160", "480"] {
        Mock::given(path("/rest/getCoverArt"))
            .and(query_param("id", "al-1"))
            .and(query_param("size", size))
            .respond_with(ResponseTemplate::new(200).set_body_raw(png.clone(), "image/png"))
            .expect(1)
            .mount(&f.server)
            .await;
    }
    for size in ["160", "160", "480"] {
        let a = get(&f.app, &format!("/api/servers/1/cover/al-1?size={size}")).await;
        assert_eq!((a.status, &a.body), (StatusCode::OK, &png));
        assert_eq!(a.header(header::CONTENT_TYPE), "image/png");
        assert_eq!(a.header(header::X_CONTENT_TYPE_OPTIONS), "nosniff");
    }
    assert_eq!(get(&f.app, "/api/servers/1/cover/al-1?size=9000").await.status, StatusCode::BAD_REQUEST);
    assert_eq!(get(&f.app, "/api/servers/9/cover/al-1").await.status, StatusCode::NOT_FOUND);
}

const PNG: &[u8] = b"\x89PNG\r\n\x1a\nrest";

#[tokio::test]
async fn a_cover_on_the_disk_asks_neither_the_library_nor_the_sign_ins() {
    let f = fixture().await;
    Mock::given(path("/rest/getCoverArt"))
        .respond_with(ResponseTemplate::new(200).set_body_raw(PNG, "image/png"))
        .expect(1)
        .mount(&f.server)
        .await;
    let uri = "/api/servers/1/cover/al-1?size=160";
    assert_eq!(get(&f.app, uri).await.status, StatusCode::OK);
    std::fs::remove_file(f.dir.path().join("secrets.json")).unwrap();
    let library = f.state.conn.lock().await;
    let a = tokio::time::timeout(std::time::Duration::from_secs(5), get(&f.app, uri)).await.expect("it waited for the library");
    assert_eq!((a.status, a.body.as_slice()), (StatusCode::OK, PNG));
    drop(library);
}

#[tokio::test]
async fn a_cover_that_arrives_after_its_server_was_removed_is_not_kept() {
    let f = fixture().await;
    Mock::given(path("/rest/getCoverArt"))
        .respond_with(
            ResponseTemplate::new(200).set_body_raw(PNG, "image/png").set_delay(std::time::Duration::from_secs(1)),
        )
        .mount(&f.server)
        .await;
    let uri = "/api/servers/1/cover/al-1?size=160";
    let removal = async {
        while f.server.received_requests().await.unwrap().is_empty() {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        let gone = Request::builder().method("DELETE").uri("/api/servers/1?confirm=true").body(Body::empty()).unwrap();
        send(&f.app, gone).await.status
    };
    let (_, removed) = tokio::join!(get(&f.app, uri), removal);
    assert_eq!(removed, StatusCode::OK);
    assert_eq!(get(&f.app, uri).await.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_cover_that_is_not_a_raster_picture_is_refused_and_not_cached() {
    let f = fixture().await;
    Mock::given(path("/rest/getCoverArt"))
        .respond_with(ResponseTemplate::new(200).set_body_raw("<script>", "image/png"))
        .expect(2)
        .mount(&f.server)
        .await;
    // An id that looks like a path stays a parameter and a cache key.
    for _ in 0..2 {
        let a = get(&f.app, "/api/servers/1/cover/..%2F..%2Fsecrets.json").await;
        assert_eq!(a.status, StatusCode::BAD_GATEWAY);
    }
}

#[tokio::test]
async fn lyrics_come_from_the_song_s_server_and_are_cached() {
    let f = fixture().await;
    Mock::given(path("/rest/getLyricsBySongId"))
        .and(query_param("id", "r1"))
        .respond_with(ok(json!({"lyricsList": {"structuredLyrics": [
            {"lang": "eng", "synced": true, "line": [{"start": 1000, "value": "one"}]}]}})))
        .expect(1)
        .mount(&f.server)
        .await;
    for _ in 0..2 {
        let a = get(&f.app, "/api/songs/1/lyrics").await;
        let data = a.json()["data"].clone();
        assert_eq!(data["source"], "server");
        assert_eq!(data["synced"][0]["line"], "one");
    }
    // Other songs never reach it.
    f.state
        .conn
        .lock()
        .await
        .execute_batch("INSERT INTO songs (id, title, artist, source, external_id, created_at, updated_at) VALUES (2, 't', 'a', 'addon:x', 'r1', 'x', 'x')")
        .unwrap();
    assert_eq!(get(&f.app, "/api/songs/2/lyrics").await.json()["data"]["source"], json!(null));
}

async fn server_words(f: &Fixture, synced: bool) {
    Mock::given(path("/rest/getLyricsBySongId"))
        .respond_with(ok(json!({"lyricsList": {"structuredLyrics": [
            {"lang": "eng", "synced": synced, "line": [{"start": 1000, "value": "theirs"}]}]}})))
        .mount(&f.server)
        .await;
}

/// One test for everything that asks LRCLIB: its address is process-global.
#[tokio::test]
async fn a_server_s_words_keep_their_place_among_the_others() {
    let lrclib = MockServer::start().await;
    #[expect(clippy::disallowed_methods, reason = "the server reads it from there")]
    // SAFETY: Rust's reads of the environment are locked, and only this test sets the variable.
    unsafe { std::env::set_var("AURORA_LRCLIB_URL", lrclib.uri()) };
    let lyrics = async |f: &Fixture, query: &str| get(&f.app, &format!("/api/songs/1/lyrics{query}")).await.json()["data"].clone();

    // words without times stay when the server stops answering
    let f = fixture().await;
    server_words(&f, false).await;
    assert_eq!(lyrics(&f, "").await["plain"], "theirs");
    f.server.reset().await;
    let kept = lyrics(&f, "").await;
    assert_eq!((&kept["source"], &kept["plain"]), (&json!("server"), &json!("theirs")));
    // and when LRCLIB has none either
    let none = lyrics(&f, "?online=1").await;
    assert_eq!(none["plain"], "theirs");

    // LRCLIB's timed words stand above the server's untimed ones
    let f = fixture().await;
    server_words(&f, false).await;
    Mock::given(path("/api/get"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"syncedLyrics": "[00:01.00] timed"})))
        .mount(&lrclib)
        .await;
    assert_eq!(lyrics(&f, "?online=1").await["source"], "lrclib");

    // nothing is remembered while the server is unheard
    lrclib.reset().await;
    let f = fixture().await;
    assert_eq!(lyrics(&f, "?online=1").await["source"], json!(null));
    server_words(&f, true).await;
    assert_eq!(lyrics(&f, "?online=1").await["source"], "server");
}

#[tokio::test]
async fn the_add_on_address_rules_are_the_same_with_a_server_registered() {
    let f = fixture().await;
    // The server's own address gives an add-on song nothing.
    f.state
        .conn
        .lock()
        .await
        .execute(
            "INSERT INTO songs (id, title, artist, source, external_id, stream_url, created_at, updated_at)
             VALUES (2, 't', 'a', 'addon:x', 'r1', ?1, 'x', 'x')",
            [format!("{}/rest/stream", f.server.uri())],
        )
        .unwrap();
    assert_eq!(get(&f.app, "/api/songs/2/remote-stream").await.status, StatusCode::BAD_REQUEST);
    for url in ["https://10.0.0.5", "http://192.168.1.5:4533"] {
        let req = Request::builder()
            .method("POST")
            .uri("/api/addons")
            .header("content-type", "application/json")
            .body(Body::from(json!({"base_url": url}).to_string()))
            .unwrap();
        assert_eq!(send(&f.app, req).await.status, StatusCode::BAD_REQUEST, "{url}");
    }
    assert!(f.server.received_requests().await.unwrap().is_empty());
}
