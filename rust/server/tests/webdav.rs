//! Cloud storage over WebDAV: adding it, reading it and playing from it, against
//! a small WebDAV server of our own.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

mod common;
#[path = "common/cut.rs"]
mod cut;

use std::sync::Arc;
use std::time::Duration;

use aurora_core::db::servers::{self, Gone};
use aurora_server::AppState;
use aurora_server::webdav::{Loading, Step, Storage as Cloud, run};
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::*;
use serde_json::{Value, json};
use wiremock::matchers::{header as sent, method, path};
use wiremock::{Mock, MockServer, Request as Asked, Respond, ResponseTemplate};

const PASS: &str = "right horse";
/// base64 of `demo:right horse`
const AUTH: &str = "Basic ZGVtbzpyaWdodCBob3JzZQ==";
const PNG: &[u8] = b"\x89PNG\r\n\x1a\nnot a real picture";

/// One second of silence with a RIFF `INFO` list.
fn wav(title: &str, artist: &str) -> Vec<u8> {
    fn chunk(id: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut out = id.to_vec();
        out.extend((data.len() as u32).to_le_bytes());
        out.extend(data);
        if data.len() % 2 == 1 {
            out.push(0);
        }
        out
    }
    let mut format = Vec::new();
    for field in [1u16, 1] {
        format.extend(field.to_le_bytes());
    }
    format.extend(8000u32.to_le_bytes());
    format.extend(16000u32.to_le_bytes());
    for field in [2u16, 16] {
        format.extend(field.to_le_bytes());
    }
    let mut info = b"INFO".to_vec();
    info.extend(chunk(b"INAM", format!("{title}\0").as_bytes()));
    info.extend(chunk(b"IART", format!("{artist}\0").as_bytes()));
    let mut body = b"WAVE".to_vec();
    body.extend(chunk(b"fmt ", &format));
    body.extend(chunk(b"data", &[0; 16000]));
    body.extend(chunk(b"LIST", &info));
    chunk(b"RIFF", &body)
}

/// Folders and files by their encoded paths.
#[derive(Clone)]
struct Storage(Vec<(&'static str, Option<Vec<u8>>)>);

fn storage() -> Storage {
    Storage(vec![
        ("/Other/", None),
        ("/Music/", None),
        ("/Music/Band/", None),
        ("/Music/Band/Album/", None),
        ("/Music/Band/Album/01%20-%20Path%20name.wav", Some(wav("Tag title", "Tag artist"))),
        ("/Music/Band/Album/cover.png", Some(PNG.to_vec())),
        ("/Music/Band/Album/notes.txt", Some(b"no song".to_vec())),
        ("/Music/broken%20%231.flac", Some(b"not audio at all".to_vec())),
        ("/Other/elsewhere.wav", Some(wav("x", "y"))),
    ])
}

impl Respond for Storage {
    fn respond(&self, asked: &Asked) -> ResponseTemplate {
        let at = asked.url.path();
        if asked.method.as_str() == "PROPFIND" {
            let inside = |p: &str| {
                p.strip_prefix(at).is_some_and(|rest| !rest.is_empty() && !rest.trim_end_matches('/').contains('/'))
            };
            let mut body = String::from("<?xml version=\"1.0\"?><d:multistatus xmlns:d=\"DAV:\">");
            for (path, file) in self.0.iter().filter(|(p, _)| *p == at || inside(p)) {
                let kind = if file.is_none() { "<d:collection/>" } else { "" };
                let size = file.as_ref().map_or(0, Vec::len);
                body += &format!(
                    "<d:response><d:href>{path}</d:href><d:propstat><d:prop><d:resourcetype>{kind}</d:resourcetype>\
                     <d:getcontentlength>{size}</d:getcontentlength><d:getetag>\"{size}\"</d:getetag></d:prop>\
                     <d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>"
                );
            }
            body += "</d:multistatus>";
            return ResponseTemplate::new(207).set_body_raw(body, "application/xml");
        }
        let Some(Some(bytes)) = self.0.iter().find(|(p, _)| *p == at).map(|(_, f)| f) else {
            return ResponseTemplate::new(404);
        };
        let range = asked.headers.get("range").and_then(|v| v.to_str().ok()?.strip_prefix("bytes="));
        let Some((from, to)) = range.and_then(|r| r.split_once('-')) else {
            return ResponseTemplate::new(200).set_body_bytes(bytes.clone());
        };
        let from: usize = from.parse().unwrap();
        let to = to.parse::<usize>().map_or(bytes.len() - 1, |t| t.min(bytes.len() - 1));
        ResponseTemplate::new(206)
            .insert_header("Content-Range", format!("bytes {from}-{to}/{}", bytes.len()).as_str())
            .set_body_bytes(bytes[from..=to].to_vec())
    }
}

async fn serving(storage: Storage) -> MockServer {
    let server = MockServer::start().await;
    Mock::given(sent("Authorization", AUTH)).respond_with(storage).with_priority(1).mount(&server).await;
    Mock::given(method("PROPFIND")).respond_with(ResponseTemplate::new(401)).mount(&server).await;
    server
}

fn request(verb: &str, uri: &str, body: Value) -> Request<Body> {
    Request::builder()
        .method(verb)
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

fn form(server: &MockServer, password: &str) -> Value {
    json!({"kind": "webdav", "url": server.uri(), "username": "demo", "password": password})
}

/// The events of one pass.
async fn pass(app: &axum::Router) -> Vec<Value> {
    let answer = send(app, request("POST", "/api/servers/1/sync", json!({}))).await;
    assert_eq!(answer.status, StatusCode::OK, "{}", answer.text());
    String::from_utf8_lossy(&answer.body).lines().filter_map(|l| l.strip_prefix("data: ")).map(|l| serde_json::from_str(l).unwrap()).collect()
}

async fn gets(server: &MockServer) -> usize {
    server.received_requests().await.unwrap().iter().filter(|r| r.method.as_str() == "GET").count()
}

#[tokio::test]
async fn a_folder_is_added_read_played_and_removed() {
    let server = serving(storage()).await;
    let (app, _state, dir) = app_with(None);

    let wrong = send(&app, request("POST", "/api/servers/test", form(&server, "nope"))).await;
    assert_eq!((wrong.status, wrong.json()["code"].clone()), (StatusCode::BAD_REQUEST, json!("wrong_credentials")));
    assert!(!wrong.text().contains("nope"));
    let tested = send(&app, request("POST", "/api/servers/test", form(&server, PASS))).await;
    let folders = tested.json()["data"]["folders"].clone();
    assert_eq!(folders, json!([{"path": "Music", "name": "Music"}, {"path": "Other", "name": "Other"}]));

    let mut chosen = form(&server, PASS);
    chosen["folder"] = json!("Music");
    let added = send(&app, request("POST", "/api/servers", chosen)).await;
    assert_eq!(added.status, StatusCode::OK, "{}", added.text());
    let data = added.json()["data"].clone();
    assert_eq!((data["kind"].clone(), data["base_url"].clone()), (json!("webdav"), json!(format!("{}/Music", server.uri()))));

    let events = pass(&app).await;
    let done = events.last().unwrap();
    assert_eq!((done["type"].clone(), done["added"].clone(), done["complete"].clone()), (json!("done"), json!(2), json!(true)), "{events:?}");
    assert!(events.iter().any(|e| e["type"] == "listed"));
    assert!(events.iter().any(|e| e["read"] == 2 && e["of"] == 2), "{events:?}");

    let songs = get(&app, "/api/songs?source=server:1&sort=title").await;
    assert!(!songs.text().contains(PASS));
    let songs = songs.json()["data"].clone();
    let (broken, tagged) = (&songs[0], &songs[1]);
    assert_eq!((broken["title"].clone(), broken["artist"].clone()), (json!("broken #1"), json!("Unknown Artist")));
    assert_eq!(
        (tagged["title"].clone(), tagged["artist"].clone(), tagged["album"].clone(), tagged["duration"].clone()),
        (json!("Tag title"), json!("Tag artist"), json!("Album"), json!(1)),
        "{tagged}"
    );
    assert!(tagged["album_art_path"].as_str().is_some_and(|p| p.ends_with(".png")), "{tagged}");

    // unchanged files are not read again
    let before = gets(&server).await;
    let again = pass(&app).await;
    assert_eq!(again.last().unwrap()["unchanged"], 2, "{again:?}");
    assert_eq!(gets(&server).await, before);

    let uri = format!("/api/songs/{}/remote-stream", tagged["id"]);
    let part = send(&app, Request::builder().uri(uri.as_str()).header(header::RANGE, "bytes=0-3").body(Body::empty()).unwrap()).await;
    assert_eq!(part.status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(part.body, b"RIFF");

    for name in ["aurora.db", "aurora.db-wal"] {
        let bytes = std::fs::read(dir.path().join(name)).unwrap_or_default();
        assert!(!String::from_utf8_lossy(&bytes).contains(PASS), "{name}");
    }

    let removed = send(&app, request("DELETE", "/api/servers/1?confirm=true", json!({}))).await;
    assert_eq!(removed.status, StatusCode::OK, "{}", removed.text());
    assert_eq!(get(&app, "/api/songs").await.json()["data"], json!([]));
}

#[tokio::test]
async fn a_file_that_is_gone_is_marked_and_a_folder_cannot_climb_out() {
    let server = serving(storage()).await;
    let (app, _state, _dir) = app_with(None);
    let mut climbing = form(&server, PASS);
    climbing["folder"] = json!("Music/%2e%2e");
    let refused = send(&app, request("POST", "/api/servers", climbing)).await;
    assert_eq!(refused.status, StatusCode::BAD_REQUEST, "{}", refused.text());

    let added = send(&app, request("POST", "/api/servers", form(&server, PASS))).await;
    assert_eq!(added.status, StatusCode::OK, "{}", added.text());
    assert_eq!(pass(&app).await.last().unwrap()["added"], 3);
    server.reset().await;
    let mut fewer = storage();
    fewer.0.retain(|(p, _)| *p != "/Other/elsewhere.wav");
    Mock::given(sent("Authorization", AUTH)).respond_with(fewer).mount(&server).await;
    let last = pass(&app).await.pop().unwrap();
    assert_eq!((last["missing"].clone(), last["unchanged"].clone()), (json!(1), json!(2)), "{last}");
}

/// Six songs, and the pass over them that the tests drive themselves.
async fn six() -> (MockServer, Arc<AppState>, Cloud, tempfile::TempDir) {
    const PATHS: [&str; 6] = ["/a.wav", "/b.wav", "/c.wav", "/d.wav", "/e.wav", "/f.wav"];
    let files = PATHS.iter().map(|p| (*p, Some(wav(p, "Band"))));
    let server = serving(Storage(std::iter::once(("/", None)).chain(files).collect())).await;
    let (_, state, dir) = app_with(None);
    servers::insert(&*state.conn.lock().await, "webdav", "Cloud", &server.uri(), "demo").unwrap();
    let client = aurora_core::webdav::Client::new(&server.uri(), "demo", PASS).unwrap();
    let from = Cloud {
        client: Arc::new(client),
        addons: state.addon_state.clone(),
        key: (state.db_path.clone().unwrap(), 1),
    };
    (server, state, from, dir)
}

async fn asked_for(server: &MockServer) -> Vec<String> {
    let all = server.received_requests().await.unwrap();
    all.iter().filter(|r| r.method.as_str() == "GET").map(|r| r.url.path().to_string()).collect()
}

async fn unread(state: &AppState) -> Vec<String> {
    let rows = servers::unread(&*state.conn.lock().await, 1).unwrap();
    rows.into_iter().map(|r| format!("/{}", r.path)).collect()
}

#[tokio::test]
async fn a_stopped_reading_goes_on_with_what_is_left() {
    let (server, state, from, _dir) = six().await;
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let mut stop = Some(stop);
    let progress = move |step: Step| {
        if matches!(step, Step::Tags { read: 2, .. })
            && let Some(stop) = stop.take()
        {
            let _ = stop.send(());
        }
    };
    let cancel = async move {
        let _ = stopped.await;
    };
    assert!(run(&state.conn, &from, Gone::HoldBack, progress, cancel).await.is_err());
    // a request already under way may still arrive
    tokio::time::sleep(Duration::from_secs(1)).await;
    let left = unread(&state).await;
    assert!((1..=4).contains(&left.len()), "{left:?}");

    let before = asked_for(&server).await.len();
    run(&state.conn, &from, Gone::HoldBack, |_| {}, std::future::pending()).await.unwrap();
    let mut after = asked_for(&server).await.split_off(before);
    after.sort();
    assert_eq!(after, left, "only the rest is read");
    assert!(unread(&state).await.is_empty());
}

#[tokio::test]
async fn no_tags_are_asked_for_while_a_song_loads() {
    let (server, state, from, _dir) = six().await;
    let song = Loading::begin(from.key.clone());
    let pass = tokio::spawn({
        let (state, from) = (state.clone(), from.clone());
        async move { run(&state.conn, &from, Gone::HoldBack, |_| {}, std::future::pending()).await }
    });
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(unread(&state).await.len(), 6, "listed");
    assert!(asked_for(&server).await.is_empty());
    drop(song);
    pass.await.unwrap().unwrap();
    assert_eq!(asked_for(&server).await.len(), 6);
}

/// Three songs, all in the library, and the pass over them.
async fn folders() -> (MockServer, Arc<AppState>, Cloud, tempfile::TempDir) {
    let mut all = storage();
    all.0.insert(0, ("/", None));
    let server = serving(all).await;
    let (_, state, dir) = app_with(None);
    servers::insert(&*state.conn.lock().await, "webdav", "Cloud", &server.uri(), "demo").unwrap();
    let from = cloud(&server.uri(), &state);
    assert_eq!(run(&state.conn, &from, Gone::HoldBack, |_| {}, std::future::pending()).await.unwrap().counts.added, 3);
    (server, state, from, dir)
}

/// Asked without a pause between the requests: no test that uses it looks at the pace.
fn cloud(address: &str, state: &AppState) -> Cloud {
    let quick = aurora_core::webdav::Limits { gap: Duration::from_millis(1), ..Default::default() };
    let client = aurora_core::webdav::Client::with_limits(address, "demo", PASS, quick).unwrap();
    Cloud {
        client: Arc::new(client),
        addons: state.addon_state.clone(),
        key: (state.db_path.clone().unwrap(), 1),
    }
}

/// Songs in all, and those marked missing.
async fn marked(state: &AppState) -> (i64, i64) {
    let s = servers::get(&*state.conn.lock().await, 1).unwrap().unwrap();
    (s.song_count, s.song_count - s.present_count)
}

#[tokio::test]
async fn a_renamed_folder_is_neither_new_nor_missing() {
    let (server, state, from, _dir) = folders().await;
    const SONG: &str = "SELECT id || ' ' || title || ' ' || external_id FROM songs WHERE title = 'Tag title'";
    let song = async || state.conn.lock().await.query_row(SONG, [], |r| r.get::<_, String>(0)).unwrap();
    let was = song().await;
    let mut moved = storage();
    moved.0.insert(0, ("/", None));
    for (path, _) in &mut moved.0 {
        *path = match *path {
            "/Music/Band/Album/" => "/Music/Band/Renamed/",
            "/Music/Band/Album/01%20-%20Path%20name.wav" => "/Music/Band/Renamed/01%20-%20Path%20name.wav",
            "/Music/Band/Album/cover.png" => "/Music/Band/Renamed/cover.png",
            "/Music/Band/Album/notes.txt" => "/Music/Band/Renamed/notes.txt",
            other => other,
        };
    }
    server.reset().await;
    Mock::given(sent("Authorization", AUTH)).respond_with(moved).mount(&server).await;
    let out = run(&state.conn, &from, Gone::HoldBack, |_| {}, std::future::pending()).await.unwrap();
    assert_eq!((out.counts.added, out.missing, out.held_back, out.complete), (0, 0, 0, true));
    assert_eq!(marked(&state).await, (3, 0));
    assert_eq!(song().await, was.replace("/Album/", "/Renamed/"));
    assert_eq!(gets(&server).await, 0, "nothing is read again");
}

/// Whatever the storage answers for its first folder or for one inside, with the
/// user's yes or without: only a listing says that a song is gone.
#[tokio::test]
async fn no_refusal_empty_folder_or_strange_page_marks_a_song_missing() {
    let (server, state, from, _dir) = folders().await;
    let login = || ResponseTemplate::new(200).set_body_raw("<html><form>Sign in</form></html>", "text/html");
    let nothing = r#"<d:multistatus xmlns:d="DAV:"><d:response><d:href>/</d:href><d:propstat><d:prop><d:resourcetype>
        <d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>"#;
    let status = ResponseTemplate::new;
    let answers = [
        ("/", "401", status(401), Some("wrong_credentials")),
        ("/", "403", status(403), Some("server_error")),
        ("/", "404", status(404), Some("not_found")),
        ("/", "500", status(500), Some("server_error")),
        ("/", "a login page", login(), Some("not_webdav")),
        ("/", "an empty root", status(207).set_body_raw(nothing, "application/xml"), None),
        ("/Music/Band/", "401", status(401), Some("wrong_credentials")),
        ("/Music/Band/", "403", status(403), None),
        ("/Music/Band/", "404", status(404), None),
        ("/Music/Band/", "500", status(500), None),
        ("/Music/Band/", "a login page", login(), None),
    ];
    let mut all = storage();
    all.0.insert(0, ("/", None));
    for (at, name, answer, error) in answers {
        server.reset().await;
        Mock::given(method("PROPFIND")).and(path(at)).respond_with(answer).with_priority(1).mount(&server).await;
        Mock::given(sent("Authorization", AUTH)).respond_with(all.clone()).with_priority(2).mount(&server).await;
        for gone in [Gone::HoldBack, Gone::Mark] {
            let out = run(&state.conn, &from, gone, |_| {}, std::future::pending()).await;
            match (&out, error) {
                (Err(e), Some(kind)) => assert_eq!(e.kind(), kind, "{at}: {name}"),
                (Ok(o), None) => assert!(!o.complete, "{at}: {name}"),
                _ => panic!("{at}: {name}: {out:?}"),
            }
            assert_eq!(marked(&state).await, (3, 0), "{at}: {name}");
        }
    }
}

#[tokio::test]
async fn a_connection_cut_in_mid_pass_marks_no_song_missing() {
    let (_server, state, _from, _dir) = folders().await;
    let folder = |p: &str| format!("<d:response><d:href>{p}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/>\
        </d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>");
    let first = format!("<d:multistatus xmlns:d=\"DAV:\">{}{}</d:multistatus>", folder("/"), folder("/Music/"));
    let start = "<d:multistatus xmlns:d=\"DAV:\"><d:response><d:href>/Music/</d:href></d:response>";
    for sized in [true, false] {
        let from = cloud(&cut::cutting("207 Multi-Status", first.clone(), start, sized).await, &state);
        let out = run(&state.conn, &from, Gone::HoldBack, |_| {}, std::future::pending()).await.unwrap();
        assert!(!out.complete, "{out:?}");
        assert_eq!(marked(&state).await, (3, 0));
    }
}

#[tokio::test]
async fn files_that_cannot_be_read_do_not_cost_the_others() {
    let away = |at: &'static str| {
        Mock::given(method("GET")).and(path(at))
            .respond_with(ResponseTemplate::new(503).insert_header("Retry-After", "0")).with_priority(1)
    };
    let server = MockServer::start().await;
    // the first in line, a whole folder, and the cover of another one
    const OFF: [&str; 5] = ["/a.wav", "/off/1.wav", "/off/2.wav", "/off/3.wav", "/off/4.wav"];
    for at in OFF {
        away(at).mount(&server).await;
    }
    away("/on/cover.png").mount(&server).await;
    let mut files: Vec<_> = OFF.iter().chain(&["/on/b.wav", "/z.wav"]).map(|p| (*p, Some(wav(p, "Band")))).collect();
    files.extend([("/", None), ("/off/", None), ("/on/", None), ("/on/cover.png", Some(PNG.to_vec()))]);
    Mock::given(sent("Authorization", AUTH)).respond_with(Storage(files)).with_priority(2).mount(&server).await;

    let (_, state, _dir) = app_with(None);
    servers::insert(&*state.conn.lock().await, "webdav", "Cloud", &server.uri(), "demo").unwrap();
    let from = cloud(&server.uri(), &state);
    run(&state.conn, &from, Gone::HoldBack, |_| {}, std::future::pending()).await.unwrap();

    let mut left = unread(&state).await;
    left.sort();
    assert_eq!(left, OFF, "they stay for the next pass, and nothing else does");
}
