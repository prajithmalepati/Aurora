//! Server hardening tests.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use std::sync::Arc;
use tokio::sync::Mutex;
use tower::ServiceExt;

use aurora_server::AppState;

fn app_with(token: Option<&str>) -> (axum::Router, Arc<AppState>) {
    let conn = aurora_core::db::open_memory().expect("open_memory failed");
    let state = Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: None,
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: token.map(str::to_string),
    });
    (aurora_server::build_router(state.clone()), state)
}

async fn send(app: &axum::Router, req: Request<Body>) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let headers = resp.headers().clone();
    let body = resp.into_body().collect().await.unwrap().to_bytes().to_vec();
    (status, headers, body)
}

fn get(uri: &str) -> Request<Body> {
    Request::builder().uri(uri).body(Body::empty()).unwrap()
}

fn post_json(uri: &str, body: &str) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

async fn insert_song(state: &AppState, id: i64, path: &str) {
    let conn = state.conn.lock().await;
    conn.execute(
        "INSERT INTO songs (id, title, artist, source, file_path, file_format, created_at, updated_at) \
         VALUES (?1, 'T', 'A', 'manual', ?2, 'mp3', '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z')",
        aurora_core::rusqlite::params![id, path],
    )
    .unwrap();
}

// ── Item 1: stream hole ───────────────────────────────────────────────

#[tokio::test]
async fn stream_refuses_non_audio_file() {
    let (app, state) = app_with(None);
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("secret.txt");
    std::fs::write(&p, b"secret").unwrap();
    insert_song(&state, 1, p.to_str().unwrap()).await;
    let (s, _, _) = send(&app, get("/api/songs/1/stream")).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn stream_refuses_mp3_symlink_to_non_audio_target() {
    let (app, state) = app_with(None);
    let d = tempfile::tempdir().unwrap();
    let target = d.path().join("id_ed25519");
    std::fs::write(&target, b"private key").unwrap();
    let link = d.path().join("evil.mp3");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&target, &link).unwrap();
    #[cfg(windows)]
    std::os::windows::fs::symlink_file(&target, &link).unwrap();
    insert_song(&state, 1, link.to_str().unwrap()).await;
    let (s, _, _) = send(&app, get("/api/songs/1/stream")).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn stream_refuses_directory() {
    let (app, state) = app_with(None);
    let d = tempfile::tempdir().unwrap();
    let dir = d.path().join("album.mp3");
    std::fs::create_dir(&dir).unwrap();
    insert_song(&state, 1, dir.to_str().unwrap()).await;
    let (s, _, _) = send(&app, get("/api/songs/1/stream")).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn create_song_rejects_bad_file_paths() {
    let (app, _) = app_with(None);
    let root = if cfg!(windows) { "C:" } else { "" };
    let (passwd, key) = (format!("{root}/etc/passwd"), format!("{root}/home/x/.ssh/id_ed25519"));
    for path in [passwd.as_str(), "relative/a.mp3", &key, ""] {
        let body = serde_json::json!({"title": "t", "artist": "a", "file_path": path}).to_string();
        let (s, _, _) = send(&app, post_json("/api/songs", &body)).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "path {path:?}");
    }
    let body = serde_json::json!({"title": "t", "artist": "a", "file_path": format!("{root}/nonexistent/ok.MP3")}).to_string();
    let (s, _, _) = send(&app, post_json("/api/songs", &body)).await;
    assert_eq!(s, StatusCode::CREATED);
    let body = r#"{"title":"t2","artist":"a"}"#;
    let (s, _, _) = send(&app, post_json("/api/songs", body)).await;
    assert_eq!(s, StatusCode::CREATED);
}

// ── Item 4: remote stream + artwork proxies ──────────────────────────

use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

async fn insert_remote_song(state: &AppState, id: i64, url: &str) {
    let conn = state.conn.lock().await;
    conn.execute(
        "INSERT INTO songs (id, title, artist, source, stream_url, stream_url_expires_at, external_id, created_at, updated_at) \
         VALUES (?1, 'R', 'A', 'addon:x', ?2, '2999-01-01T00:00:00.000+00:00', 'ext1', '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z')",
        aurora_core::rusqlite::params![id, url],
    )
    .unwrap();
}

async fn register_addon(state: &AppState, id: &str, base_url: &str) {
    let conn = state.conn.lock().await;
    aurora_core::db::queries::insert_addon(&conn, id, base_url, None, None, "{}").unwrap();
}

#[tokio::test]
async fn resolve_returns_sidecar_url_for_remote_streams() {
    let (app, state) = app_with(Some("tok"));
    register_addon(&state, "x", "https://addon.example").await;
    insert_remote_song(&state, 7, "https://cdn.example/a.mp3").await;
    let req = Request::builder()
        .uri("/api/songs/7/resolve")
        .header("x-aurora-token", "tok")
        .header("host", "127.0.0.1:8033")
        .body(Body::empty())
        .unwrap();
    let (s, _, b) = send(&app, req).await;
    assert_eq!(s, StatusCode::OK);
    let v: serde_json::Value = serde_json::from_slice(&b).unwrap();
    assert_eq!(v["data"]["type"], "stream");
    assert_eq!(v["data"]["url"], "http://127.0.0.1:8033/api/songs/7/remote-stream?token=tok");
}

#[tokio::test]
async fn remote_stream_proxies_with_range() {
    let upstream = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/a.mp3"))
        .and(header("range", "bytes=0-9"))
        .respond_with(
            ResponseTemplate::new(206)
                .insert_header("content-type", "audio/mpeg")
                .insert_header("content-range", "bytes 0-9/100")
                .set_body_bytes(vec![7u8; 10]),
        )
        .mount(&upstream)
        .await;
    let (app, state) = app_with(None);
    register_addon(&state, "x", &upstream.uri()).await;
    insert_remote_song(&state, 7, &format!("{}/a.mp3", upstream.uri())).await;
    let req = Request::builder()
        .uri("/api/songs/7/remote-stream")
        .header("range", "bytes=0-9")
        .body(Body::empty())
        .unwrap();
    let (s, h, b) = send(&app, req).await;
    assert_eq!(s, StatusCode::PARTIAL_CONTENT);
    assert_eq!(h["content-range"], "bytes 0-9/100");
    assert_eq!(h["content-type"], "audio/mpeg");
    assert_eq!(b, vec![7u8; 10]);
}

#[tokio::test]
async fn remote_stream_blocks_private_upstream_and_html() {
    let (app, state) = app_with(None);
    insert_remote_song(&state, 1, "https://192.0.2.1/a.mp3").await;
    insert_remote_song(&state, 2, "https://10.0.0.5/a.mp3").await;
    for id in [1, 2] {
        let (s, _, _) = send(&app, get(&format!("/api/songs/{id}/remote-stream"))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "song {id}");
    }
    let upstream = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(200).insert_header("content-type", "text/html").set_body_string("<script>"))
        .mount(&upstream)
        .await;
    register_addon(&state, "x", &upstream.uri()).await;
    insert_remote_song(&state, 3, &format!("{}/x", upstream.uri())).await;
    let (s, _, _) = send(&app, get("/api/songs/3/remote-stream")).await;
    assert_eq!(s, StatusCode::BAD_GATEWAY);
}

fn enc(u: &str) -> String {
    url::form_urlencoded::byte_serialize(u.as_bytes()).collect()
}

#[tokio::test]
async fn artwork_proxy_serves_images_only() {
    let upstream = MockServer::start().await;
    Mock::given(method("GET")).and(path("/ok.png"))
        .respond_with(ResponseTemplate::new(200).insert_header("content-type", "image/png").set_body_bytes(vec![1u8; 64]))
        .mount(&upstream).await;
    Mock::given(method("GET")).and(path("/page.html"))
        .respond_with(ResponseTemplate::new(200).insert_header("content-type", "text/html").set_body_string("hi"))
        .mount(&upstream).await;
    Mock::given(method("GET")).and(path("/a.svg"))
        .respond_with(ResponseTemplate::new(200).insert_header("content-type", "image/svg+xml").set_body_string("<svg/>"))
        .mount(&upstream).await;
    Mock::given(method("GET")).and(path("/big.jpg"))
        .respond_with(ResponseTemplate::new(200).insert_header("content-type", "image/jpeg").set_body_bytes(vec![0u8; 5 * 1024 * 1024 + 1]))
        .mount(&upstream).await;
    let (app, state) = app_with(None);
    let u = upstream.uri();
    register_addon(&state, "local", &u).await;

    let (s, h, b) = send(&app, get(&format!("/api/addons/artwork?addon=local&url={}", enc(&format!("{u}/ok.png"))))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(h["content-type"], "image/png");
    assert!(h["cache-control"].to_str().unwrap().contains("max-age"));
    assert_eq!(b.len(), 64);

    for p in ["page.html", "a.svg", "big.jpg"] {
        let (s, _, _) = send(&app, get(&format!("/api/addons/artwork?addon=local&url={}", enc(&format!("{u}/{p}"))))).await;
        assert_eq!(s, StatusCode::BAD_GATEWAY, "{p}");
    }
    for bad in ["ftp://example.com/a.png", "https://10.1.1.1/a.png", "https://198.18.0.9/a.png", "file:///etc/passwd", "http://example.com/a.png"] {
        let (s, _, _) = send(&app, get(&format!("/api/addons/artwork?url={}", enc(bad)))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{bad}");
    }
}

// ── Loopback is only for the local addon that owns the request ───────

async fn image_server() -> MockServer {
    let server = MockServer::start().await;
    Mock::given(method("GET")).and(path("/ok.png"))
        .respond_with(ResponseTemplate::new(200).insert_header("content-type", "image/png").set_body_bytes(vec![1u8; 8]))
        .mount(&server).await;
    server
}

async fn redirect(server: &MockServer, from: &str, to: &str) {
    Mock::given(method("GET")).and(path(from))
        .respond_with(ResponseTemplate::new(302).insert_header("location", to))
        .mount(server).await;
}

async fn artwork_status(app: &axum::Router, url: &str) -> StatusCode {
    artwork_status_as(app, "local", url).await
}

async fn artwork_status_as(app: &axum::Router, addon: &str, url: &str) -> StatusCode {
    send(app, get(&format!("/api/addons/artwork?addon={addon}&url={}", enc(url)))).await.0
}

#[tokio::test]
async fn loopback_artwork_needs_the_addon_that_supplied_it() {
    let addon = image_server().await;
    let (app, state) = app_with(None);
    register_addon(&state, "local", &addon.uri()).await;
    register_addon(&state, "other", "http://127.0.0.1:9").await;
    register_addon(&state, "remote", "https://addon.example").await;
    let url = format!("{}/ok.png", addon.uri());

    for id in ["other", "remote", "missing"] {
        assert_eq!(artwork_status_as(&app, id, &url).await, StatusCode::BAD_REQUEST, "{id}");
    }
    let (s, _, _) = send(&app, get(&format!("/api/addons/artwork?url={}", enc(&url)))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "no addon named");
    assert!(addon.received_requests().await.unwrap().is_empty());
    assert_eq!(artwork_status(&app, &url).await, StatusCode::OK);
}

#[tokio::test]
async fn a_disabled_addon_loses_its_loopback_origin() {
    let addon = MockServer::start().await;
    Mock::given(method("GET")).and(path("/ok.png"))
        .respond_with(ResponseTemplate::new(200).insert_header("content-type", "image/png").set_body_bytes(vec![1u8; 8]))
        .mount(&addon).await;
    Mock::given(method("GET")).and(path("/a.mp3"))
        .respond_with(ResponseTemplate::new(200).insert_header("content-type", "audio/mpeg").set_body_bytes(vec![7u8; 8]))
        .mount(&addon).await;
    let (app, state) = app_with(None);
    register_addon(&state, "x", &addon.uri()).await;
    insert_remote_song(&state, 7, &format!("{}/a.mp3", addon.uri())).await;
    let art = format!("{}/ok.png", addon.uri());
    let set = |on: bool| {
        let state = state.clone();
        async move {
            let conn = state.conn.lock().await;
            aurora_core::db::queries::toggle_addon(&conn, "x", on).unwrap();
        }
    };

    set(false).await;
    assert_eq!(artwork_status_as(&app, "x", &art).await, StatusCode::BAD_REQUEST);
    assert_eq!(send(&app, get("/api/songs/7/remote-stream")).await.0, StatusCode::BAD_REQUEST);
    assert!(addon.received_requests().await.unwrap().is_empty());

    set(true).await;
    assert_eq!(artwork_status_as(&app, "x", &art).await, StatusCode::OK);
    assert_eq!(send(&app, get("/api/songs/7/remote-stream")).await.0, StatusCode::OK);
}

#[tokio::test]
async fn artwork_proxy_reaches_loopback_only_for_a_registered_addon_origin() {
    let addon = image_server().await;
    let victim = image_server().await;
    let (app, state) = app_with(None);
    let url = format!("{}/ok.png", addon.uri());
    let port = addon.address().port();
    assert_eq!(artwork_status(&app, &url).await, StatusCode::BAD_REQUEST, "nothing registered");

    register_addon(&state, "local", &addon.uri()).await;
    assert_eq!(artwork_status(&app, &url).await, StatusCode::OK);
    for other in [
        format!("{}/ok.png", victim.uri()),
        format!("http://localhost:{port}/ok.png"),
        format!("https://localhost:{}/x", victim.address().port()),
    ] {
        assert_eq!(artwork_status(&app, &other).await, StatusCode::BAD_REQUEST, "{other}");
    }
    assert!(victim.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn redirects_cannot_leave_the_owning_loopback_origin() {
    let addon = image_server().await;
    let victim = image_server().await;
    redirect(&addon, "/same", "/ok.png").await;
    redirect(&addon, "/away", &format!("{}/ok.png", victim.uri())).await;
    let (app, state) = app_with(None);
    register_addon(&state, "local", &addon.uri()).await;
    register_addon(&state, "x", "https://addon.example").await;

    assert_eq!(artwork_status(&app, &format!("{}/same", addon.uri())).await, StatusCode::OK);
    assert_eq!(artwork_status(&app, &format!("{}/away", addon.uri())).await, StatusCode::BAD_REQUEST);
    assert!(victim.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn remote_stream_reaches_loopback_only_for_its_own_addon() {
    let addon = MockServer::start().await;
    let victim = MockServer::start().await;
    for server in [&addon, &victim] {
        Mock::given(method("GET")).and(path("/a.mp3"))
            .respond_with(ResponseTemplate::new(200).set_body_raw(vec![7u8; 4], "audio/mpeg"))
            .mount(server).await;
    }
    redirect(&addon, "/away", &format!("{}/a.mp3", victim.uri())).await;
    let (app, state) = app_with(None);
    let stream = |id: i64| get(&format!("/api/songs/{id}/remote-stream"));

    // The song's addon is remote: none of its URLs may point at this machine.
    register_addon(&state, "x", "https://addon.example").await;
    insert_remote_song(&state, 1, &format!("{}/a.mp3", victim.uri())).await;
    assert_eq!(send(&app, stream(1)).await.0, StatusCode::BAD_REQUEST);
    // A different local addon being registered does not change that.
    register_addon(&state, "local", &victim.uri()).await;
    assert_eq!(send(&app, stream(1)).await.0, StatusCode::BAD_REQUEST);

    {
        let conn = state.conn.lock().await;
        aurora_core::db::queries::delete_addon(&conn, "x").unwrap();
    }
    register_addon(&state, "x", &addon.uri()).await;
    insert_remote_song(&state, 2, &format!("{}/away", addon.uri())).await;
    assert_eq!(send(&app, stream(2)).await.0, StatusCode::BAD_REQUEST);
    insert_remote_song(&state, 3, &format!("{}/a.mp3", addon.uri())).await;
    assert_eq!(send(&app, stream(3)).await.0, StatusCode::OK);
    assert!(victim.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn local_addon_requests_stay_on_its_own_origin() {
    let addon = MockServer::start().await;
    let victim = MockServer::start().await;
    redirect(&addon, "/manifest.json", &format!("{}/manifest.json", victim.uri())).await;
    redirect(&addon, "/search", &format!("{}/search", victim.uri())).await;
    let (app, state) = app_with(None);

    let body = serde_json::json!({"base_url": addon.uri()}).to_string();
    assert_eq!(send(&app, post_json("/api/addons", &body)).await.0, StatusCode::BAD_REQUEST);
    register_addon(&state, "local", &addon.uri()).await;
    assert_eq!(send(&app, get("/api/addons/local/search?q=a")).await.0, StatusCode::BAD_REQUEST);
    assert!(victim.received_requests().await.unwrap().is_empty());
}

// ── Item 5: CORS ─────────────────────────────────────────────────────

async fn cors_origin(app: &axum::Router, origin: &str) -> Option<String> {
    let req = Request::builder()
        .method("OPTIONS")
        .uri("/api/songs")
        .header("origin", origin)
        .header("access-control-request-method", "GET")
        .body(Body::empty())
        .unwrap();
    let (_, h, _) = send(app, req).await;
    h.get("access-control-allow-origin").map(|v| v.to_str().unwrap().to_string())
}

#[tokio::test]
async fn cors_without_token_allows_only_local_origins() {
    let (app, _) = app_with(None);
    for o in ["http://localhost:5173", "http://127.0.0.1:8000", "tauri://localhost", "https://tauri.localhost", "http://tauri.localhost"] {
        assert_eq!(cors_origin(&app, o).await.as_deref(), Some(o), "{o}");
    }
    for o in ["https://evil.example", "http://localhost.evil.example", "http://127.0.0.1.evil.example", "null", "tauri://evil"] {
        assert_eq!(cors_origin(&app, o).await, None, "{o}");
    }
}

#[tokio::test]
async fn cors_with_token_is_unchanged() {
    let (app, _) = app_with(Some("tok"));
    assert_eq!(cors_origin(&app, "https://anything.example").await.as_deref(), Some("https://anything.example"));
}

// ── Item 6: search escaping, albums ──────────────────────────────────

async fn make_song(app: &axum::Router, title: &str, artist: &str) {
    let body = serde_json::json!({"title": title, "artist": artist}).to_string();
    let (s, _, _) = send(app, post_json("/api/songs", &body)).await;
    assert_eq!(s, StatusCode::CREATED);
}

async fn search_titles(app: &axum::Router, q: &str) -> Vec<String> {
    let (s, _, b) = send(app, get(&format!("/api/songs?search={}", enc(q)))).await;
    assert_eq!(s, StatusCode::OK);
    let v: serde_json::Value = serde_json::from_slice(&b).unwrap();
    v["data"].as_array().unwrap().iter().map(|x| x["title"].as_str().unwrap().to_string()).collect()
}

#[tokio::test]
async fn song_search_escapes_like_wildcards() {
    let (app, _) = app_with(None);
    for t in ["100% Pure", "1000 Pure", "a_b", "axb", "back\\slash"] {
        make_song(&app, t, "Art").await;
    }
    // with a letter or a digit in it a sign does not count, and a word may go on
    assert_eq!(search_titles(&app, "100%").await, vec!["100% Pure", "1000 Pure"]);
    assert_eq!(search_titles(&app, "_").await, vec!["a_b"]);
    assert_eq!(search_titles(&app, "\\").await, vec!["back\\slash"]);
    assert_eq!(search_titles(&app, "%").await, vec!["100% Pure"]);
}

#[tokio::test]
async fn albums_group_by_album_artist() {
    let (app, state) = app_with(None);
    {
        let conn = state.conn.lock().await;
        for (i, (artist, album_artist, album)) in [
            ("A1", Some("Various"), "Comp"),
            ("A2", Some("Various"), "Comp"),
            ("X", None, "Greatest"),
            ("Y", None, "Greatest"),
        ].iter().enumerate() {
            conn.execute(
                "INSERT INTO songs (id, title, artist, album, album_artist, file_path, source, created_at, updated_at) \
                 VALUES (?1, 't', ?2, ?3, ?4, ?5, 'local', '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z')",
                aurora_core::rusqlite::params![i as i64 + 1, artist, album, album_artist, format!("/m/{artist}/{i}.flac")],
            ).unwrap();
        }
    }
    let (_, _, b) = send(&app, get("/api/albums")).await;
    let v: serde_json::Value = serde_json::from_slice(&b).unwrap();
    let rows = v["data"].as_array().unwrap();
    let comp: Vec<_> = rows.iter().filter(|r| r["album_name"] == "Comp").collect();
    assert_eq!(comp.len(), 1);
    assert_eq!(comp[0]["album_artist"], "Various");
    assert_eq!(comp[0]["song_count"], 2);
    // same-named albums by different artists (no album_artist) stay separate
    assert_eq!(rows.iter().filter(|r| r["album_name"] == "Greatest").count(), 2);
}

// ── Which songs are one album ─────────────────────────────────────────

/// (title, artist, album_artist, album, file_path, source)
type Filed<'a> = (&'a str, &'a str, Option<&'a str>, &'a str, Option<&'a str>, &'a str);

async fn app_with_filed(songs: &[Filed<'_>]) -> axum::Router {
    let (app, state) = app_with(None);
    let conn = state.conn.lock().await;
    for (title, artist, album_artist, album, file_path, source) in songs {
        conn.execute(
            "INSERT INTO songs (title, artist, album_artist, album, file_path, source, duration, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 60, '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z')",
            aurora_core::rusqlite::params![title, artist, album_artist, album, file_path, source],
        )
        .unwrap();
    }
    app
}

/// The wall: (album, artist, how many songs).
async fn wall(app: &axum::Router) -> Vec<(String, String, i64)> {
    let (_, _, b) = send(app, get("/api/albums")).await;
    let v: serde_json::Value = serde_json::from_slice(&b).unwrap();
    v["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| {
            let text = |key: &str| a[key].as_str().unwrap().to_string();
            (text("album_name"), text("album_artist"), a["song_count"].as_i64().unwrap())
        })
        .collect()
}

fn tile(album: &str, artist: &str, songs: i64) -> (String, String, i64) {
    (album.to_string(), artist.to_string(), songs)
}

/// The titles of an album and the artist the wall names it with.
async fn opened(app: &axum::Router, album: &str, artist: &str) -> (Vec<String>, String) {
    let uri = format!("/api/albums/{}?artist={}", enc(album), enc(artist));
    let (s, _, b) = send(app, get(&uri)).await;
    assert_eq!(s, StatusCode::OK, "{uri}");
    let v: serde_json::Value = serde_json::from_slice(&b).unwrap();
    let titles = v["data"]["songs"].as_array().unwrap().iter().map(|x| x["title"].as_str().unwrap().to_string()).collect();
    (titles, v["data"]["album_artist"].as_str().unwrap().to_string())
}

#[tokio::test]
async fn a_compilation_in_one_folder_is_one_album() {
    let app = app_with_filed(&[
        ("a", "Ann", None, "Hits", Some("/m/hits/a.flac"), "local"),
        ("b", "Ben", None, "Hits", Some("/m/hits/b.flac"), "local"),
        ("c", "Cy", Some(""), "Hits", Some("/m/hits/c.flac"), "local"),
    ])
    .await;
    assert_eq!(wall(&app).await, [tile("Hits", "Various Artists", 3)]);
    // asked by the wall's name for it, or by the artist of one of its songs
    for by in ["Various Artists", "Ben"] {
        let (titles, artist) = opened(&app, "Hits", by).await;
        assert_eq!((titles.join(""), artist.as_str()), ("abc".to_string(), "Various Artists"));
    }
}

#[tokio::test]
async fn featured_artists_do_not_make_a_compilation() {
    let app = app_with_filed(&[
        ("a", "Ann", None, "Solo", Some("/m/solo/a.flac"), "local"),
        ("b", "Ann feat. Ben", None, "Solo", Some("/m/solo/b.flac"), "local"),
        ("c", "Ann (FT. Cy)", None, "Solo", Some("/m/solo/c.flac"), "local"),
        ("d", "Ann [Featuring Di] & Ed", None, "Solo", Some("/m/solo/d.flac"), "local"),
        ("e", "Daft. Punk", None, "Other", Some("/m/other/e.flac"), "local"),
    ])
    .await;
    assert_eq!(wall(&app).await, [tile("Other", "Daft. Punk", 1), tile("Solo", "Ann", 4)]);
    assert_eq!(opened(&app, "Solo", "Ann feat. Ben").await.1, "Ann");
}

#[tokio::test]
async fn folders_of_one_album_name_by_different_artists_stay_apart() {
    let app = app_with_filed(&[
        ("a", "Ann", None, "Live", Some("/m/ann/a.flac"), "local"),
        ("b", "Ben", None, "Live", Some("/m/ben/b.flac"), "local"),
        ("c", "Ann", None, "Live", Some("/m/ann 2/c.flac"), "local"),
    ])
    .await;
    // two folders of one artist are one album, as they were
    assert_eq!(wall(&app).await, [tile("Live", "Ann", 2), tile("Live", "Ben", 1)]);
    assert_eq!(opened(&app, "Live", "Ben").await.0, ["b"]);
}

#[tokio::test]
async fn songs_without_an_album_artist_join_the_folders_only_one() {
    let app = app_with_filed(&[
        ("a", "Ann", Some("The Band"), "Mixed", Some("/m/x/a.flac"), "local"),
        ("b", "Ben", None, "Mixed", Some("/m/x/b.flac"), "local"),
        ("c", "Cy", Some("One"), "Two", Some("/m/y/c.flac"), "local"),
        ("d", "Di", Some("Other"), "Two", Some("/m/y/d.flac"), "local"),
        ("e", "Ed", None, "Two", Some("/m/y/e.flac"), "local"),
    ])
    .await;
    assert_eq!(
        wall(&app).await,
        [tile("Mixed", "The Band", 2), tile("Two", "Ed", 1), tile("Two", "One", 1), tile("Two", "Other", 1)]
    );
    assert_eq!(opened(&app, "Mixed", "Ben").await, (vec!["a".to_string(), "b".to_string()], "The Band".to_string()));
}

#[tokio::test]
async fn an_album_is_by_whom_every_song_names_first() {
    let app = app_with_filed(&[
        ("a", "Ann", None, "Duets", Some("/m/duets/a.flac"), "local"),
        ("b", "Ann, Ben", None, "Duets", Some("/m/duets/b.flac"), "local"),
        ("c", "Ann & Cy feat. Ed", None, "Duets", Some("/m/duets/c.flac"), "local"),
        ("d", "Ann & Cy", None, "Pair", Some("/m/pair/d.flac"), "local"),
        ("e", "Ann & Cy feat. Ed", None, "Pair", Some("/m/pair/e.flac"), "local"),
    ])
    .await;
    assert_eq!(wall(&app).await, [tile("Duets", "Ann", 3), tile("Pair", "Ann & Cy", 2)]);
}

#[tokio::test]
async fn folders_with_backslashes_are_folders() {
    let app = app_with_filed(&[
        ("a", "Ann", None, "Hits", Some(r"C:\Music\hits\a.flac"), "local"),
        ("b", "Ben", None, "Hits", Some(r"C:\Music\hits\b.flac"), "local"),
        ("c", "Cy", None, "Hits", Some(r"C:\Music\more\c.flac"), "local"),
    ])
    .await;
    assert_eq!(wall(&app).await, [tile("Hits", "Cy", 1), tile("Hits", "Various Artists", 2)]);
}

#[tokio::test]
async fn songs_without_a_file_are_an_album_by_their_source() {
    let app = app_with_filed(&[
        ("a", "Ann", None, "Far", None, "addon:one"),
        ("b", "Ben", None, "Far", None, "addon:one"),
        ("c", "Cy", None, "Far", None, "server:2"),
        ("d", "Cy", None, "Far", None, "server:2"),
    ])
    .await;
    assert_eq!(wall(&app).await, [tile("Far", "Cy", 2), tile("Far", "Various Artists", 2)]);
}

#[tokio::test]
async fn songs_of_cloud_storage_are_an_album_by_their_folder() {
    let (app, state) = app_with(None);
    {
        let conn = state.conn.lock().await;
        for (title, artist, path) in [("a", "Ann", "Hits/a.mp3"), ("b", "Ben", "Hits/b.mp3"), ("c", "Cy", "More/Hits/c.mp3")] {
            conn.execute(
                "INSERT INTO songs (title, artist, album, source, external_id, artwork_url, created_at, updated_at) \
                 VALUES (?1, ?2, 'Hits', 'server:3', ?3, ?1, '2025', '2025')",
                aurora_core::rusqlite::params![title, artist, path],
            )
            .unwrap();
        }
    }
    assert_eq!(wall(&app).await, [tile("Hits", "Cy", 1), tile("Hits", "Various Artists", 2)]);
    let (_, _, b) = send(&app, get("/api/albums")).await;
    let v: serde_json::Value = serde_json::from_slice(&b).unwrap();
    // their covers are the server's
    assert_eq!((v["data"][1]["source"].as_str(), v["data"][1]["artwork_url"].as_str()), (Some("server:3"), Some("a")));
}

/// Prints what the wall of a big library costs. Written past the test harness, which keeps `println!` to itself.
#[tokio::test]
async fn the_wall_of_twenty_thousand_songs() {
    use std::io::Write;
    let (_, state) = app_with(None);
    let conn = state.conn.lock().await;
    conn.execute_batch("BEGIN").unwrap();
    for i in 0..20_000 {
        // 2,000 albums of ten songs, every fourth without an album artist
        conn.execute(
            "INSERT INTO songs (title, artist, album, album_artist, file_path, source, created_at, updated_at) \
             VALUES ('t', ?1, ?2, ?3, ?4, 'local', '2025', '2025')",
            aurora_core::rusqlite::params![
                format!("artist {}", i % 700),
                format!("album {}", i / 10),
                (i % 4 != 0).then(|| format!("artist {}", (i / 10) % 700)),
                format!("/music/{}/{i}.flac", i / 10),
            ],
        )
        .unwrap();
    }
    conn.execute_batch("COMMIT").unwrap();

    let start = std::time::Instant::now();
    let before: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM (SELECT COALESCE(album, 'Unknown Album'), COALESCE(NULLIF(album_artist, ''), artist), \
             COUNT(*), SUM(duration), album_art_path, dominant_color FROM songs WHERE missing_since IS NULL \
             GROUP BY 1, 2 ORDER BY 1 COLLATE NOCASE)",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let took_before = start.elapsed();
    let start = std::time::Instant::now();
    let (albums, total) = aurora_core::db::queries::list_albums(&conn).unwrap();
    let took = start.elapsed();
    writeln!(std::io::stderr(), "list_albums, 20000 songs: before {before} tiles in {took_before:?}, now {total} in {took:?}").unwrap();
    assert_eq!(albums.len(), 2000);
}

// ── Cross-site writes without a token ────────────────────────────────

fn recent_play(seconds_ago: i64) -> String {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap();
    format!(r#"{{"started_at":{},"listened_ms":600000}}"#, now.as_secs() as i64 - seconds_ago)
}

fn from_origin(method: &str, uri: &str, origin: Option<&str>, body: &str) -> Request<Body> {
    let mut req = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "text/plain");
    if let Some(origin) = origin {
        req = req.header("origin", origin);
    }
    req.body(Body::from(body.to_string())).unwrap()
}

#[tokio::test]
async fn cross_site_writes_are_refused_without_a_token() {
    let (app, state) = app_with(None);
    insert_song(&state, 1, "/nonexistent/a.mp3").await;
    let tags = r#"{"version":1,"tags":[{"name":"planted"}],"songs":[]}"#;
    let play = recent_play(60);
    for origin in ["https://evil.example", "null"] {
        for (method, uri, body) in [
            ("POST", "/api/tags/import", tags),
            ("POST", "/api/songs/1/played", play.as_str()),
            ("PUT", "/api/songs/1", "{}"),
            ("PATCH", "/api/addons/x", "{}"),
            ("DELETE", "/api/songs/1", ""),
        ] {
            let (s, _, _) = send(&app, from_origin(method, uri, Some(origin), body)).await;
            assert_eq!(s, StatusCode::FORBIDDEN, "{method} {uri} from {origin}");
        }
    }
    let conn = state.conn.lock().await;
    let count = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!(count("SELECT COUNT(*) FROM tags"), 0);
    assert_eq!(count("SELECT COUNT(*) FROM play_events"), 0);
    assert_eq!(count("SELECT COUNT(*) FROM songs"), 1);
}

#[tokio::test]
async fn local_and_originless_writes_still_work_without_a_token() {
    let (app, state) = app_with(None);
    insert_song(&state, 1, "/nonexistent/a.mp3").await;
    for (i, origin) in [None, Some("http://localhost:5173"), Some("tauri://localhost")].into_iter().enumerate() {
        let body = recent_play(3600 - i as i64 * 1000);
        let (s, _, _) = send(&app, from_origin("POST", "/api/songs/1/played", origin, &body)).await;
        assert_eq!(s, StatusCode::OK, "{origin:?}");
    }
    // Reads stay open; CORS already stops the page from seeing the answer.
    let (s, _, _) = send(&app, from_origin("GET", "/api/songs", Some("https://evil.example"), "")).await;
    assert_eq!(s, StatusCode::OK);
}

#[tokio::test]
async fn a_configured_token_is_the_only_write_guard() {
    let (app, state) = app_with(Some("tok"));
    insert_song(&state, 1, "/nonexistent/a.mp3").await;
    let req = Request::builder()
        .method("DELETE")
        .uri("/api/songs/1?token=tok")
        .header("origin", "https://anything.example")
        .body(Body::empty())
        .unwrap();
    assert!(send(&app, req).await.0.is_success());
}

// ── One album: by name and artist, in track order ─────────────────────

/// (title, artist, album_artist, album, disc, track)
type Placed<'a> = (&'a str, &'a str, Option<&'a str>, &'a str, Option<i64>, Option<i64>);

async fn app_with_placed(songs: &[Placed<'_>]) -> axum::Router {
    let (app, state) = app_with(None);
    let conn = state.conn.lock().await;
    for (i, (title, artist, album_artist, album, disc, track)) in songs.iter().enumerate() {
        conn.execute(
            "INSERT INTO songs (id, title, artist, album_artist, album, disc_number, track_number, file_path, source, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'local', '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z')",
            aurora_core::rusqlite::params![
                i as i64 + 1, title, artist, album_artist, album, disc, track,
                format!("/m/{}/{i}.flac", album_artist.filter(|a| !a.is_empty()).unwrap_or(artist)),
            ],
        )
        .unwrap();
    }
    app
}

async fn album_titles(app: &axum::Router, uri: &str) -> Vec<String> {
    let (s, _, b) = send(app, get(uri)).await;
    assert_eq!(s, StatusCode::OK, "{uri}");
    let v: serde_json::Value = serde_json::from_slice(&b).unwrap();
    v["data"]["songs"].as_array().unwrap().iter().map(|x| x["title"].as_str().unwrap().to_string()).collect()
}

#[tokio::test]
async fn an_album_is_listed_by_disc_then_track_then_title() {
    let app = app_with_placed(&[
        ("Coda", "Q", None, "Suite", None, None),
        ("aria", "Q", None, "Suite", Some(1), None),
        ("Bells", "Q", None, "Suite", Some(1), Some(0)),
        ("Zebra", "Q", None, "Suite", Some(1), Some(1)),
        ("Yarn", "Q", None, "Suite", Some(1), Some(10)),
        ("Xylem", "Q", None, "Suite", Some(1), Some(2)),
        ("Apple", "Q", None, "Suite", Some(2), Some(1)),
    ])
    .await;
    assert_eq!(
        album_titles(&app, "/api/albums/Suite?artist=Q").await,
        ["Zebra", "Xylem", "Yarn", "aria", "Bells", "Apple", "Coda"]
    );
}

#[tokio::test]
async fn the_wall_knows_the_year_of_an_album_and_when_its_newest_song_came() {
    let (app, state) = app_with(None);
    state
        .conn
        .lock()
        .await
        .execute_batch(
            "INSERT INTO songs (title, artist, album, album_artist, year, source, created_at, updated_at) VALUES
               ('a', 'Q', 'Suite', 'Q', 1999, 'local', '2025-03-01T00:00:00Z', 'x'),
               ('b', 'Q', 'Suite', 'Q', 2001, 'local', '2025-01-01T00:00:00Z', 'x'),
               ('c', 'Q', 'Suite', 'Q', NULL, 'local', '2025-02-01T00:00:00Z', 'x'),
               ('d', 'Q', 'Waltz', 'Q', 0, 'local', '2025-02-01T00:00:00Z', 'x');",
        )
        .unwrap();
    let (_, _, b) = send(&app, get("/api/albums")).await;
    let v: serde_json::Value = serde_json::from_slice(&b).unwrap();
    assert_eq!((v["data"][0]["year"].as_i64(), v["data"][0]["added"].as_str()), (Some(2001), Some("2025-03-01T00:00:00Z")));
    assert!(v["data"][1]["year"].is_null());
}

#[tokio::test]
async fn the_songs_of_all_albums_come_at_once_each_in_its_albums_order() {
    let app = app_with_placed(&[
        ("aria", "Q", None, "Suite", Some(1), None),
        ("Yarn", "Q", None, "Suite", Some(1), Some(10)),
        ("Xylem", "Q", None, "Suite", Some(1), Some(2)),
        ("Apple", "Q", None, "Suite", Some(2), Some(1)),
        ("Solo", "R", Some("R"), "Etudes", None, None),
    ])
    .await;
    let (s, _, b) = send(&app, get("/api/albums?song_ids=true")).await;
    assert_eq!(s, StatusCode::OK);
    let v: serde_json::Value = serde_json::from_slice(&b).unwrap();
    assert_eq!(
        v["data"],
        serde_json::json!([
            { "album_name": "Etudes", "album_artist": "R", "song_ids": [5] },
            { "album_name": "Suite", "album_artist": "Q", "song_ids": [3, 2, 1, 4] },
        ])
    );
}

#[tokio::test]
async fn albums_of_one_name_stay_apart_when_asked_by_artist() {
    let app = app_with_placed(&[
        ("m1", "Orchestra", Some("Mahler"), "Symphony No. 5", None, Some(1)),
        ("b1", "Beethoven", Some(""), "Symphony No. 5", None, Some(1)),
        ("m2", "Soloist", Some("Mahler"), "Symphony No. 5", None, Some(2)),
        ("low", "beethoven", None, "Symphony No. 5", None, Some(1)),
        ("spaced", "Beethoven ", None, "Symphony No. 5", None, Some(1)),
    ])
    .await;
    let of = |artist: &str| format!("/api/albums/Symphony%20No.%205?artist={}", enc(artist));
    assert_eq!(album_titles(&app, &of("Mahler")).await, ["m1", "m2"]);
    assert_eq!(album_titles(&app, &of("Beethoven")).await, ["b1"]);
    assert_eq!(album_titles(&app, &of("beethoven")).await, ["low"]);
    assert_eq!(album_titles(&app, &of("Beethoven ")).await, ["spaced"]);
    // the old address, without an artist, still lists every song of the name
    assert_eq!(album_titles(&app, "/api/albums/Symphony%20No.%205").await.len(), 5);
    let (s, _, _) = send(&app, get(&of("Nobody"))).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}
