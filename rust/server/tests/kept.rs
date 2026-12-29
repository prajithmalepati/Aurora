//! Songs kept on this computer, fetched from a small server of our own that breaks off, changes its files, refuses
//! and lies as told.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

mod common;

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use aurora_core::db::kept as db;
use aurora_core::db::servers::{self, FileSong, stamp_of};
use aurora_core::scrobble::secrets::{self, ServerSecret};
use aurora_core::subsonic::RemoteSong;
use aurora_core::webdav::names::from_path;
use aurora_server::AppState;
use aurora_server::kept;
use aurora_server::webdav::Loading;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::*;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

// ── The pretend server ───────────────────────────────────────────────

/// One request for a file.
#[derive(Debug, Clone, PartialEq)]
struct Asked {
    file: String,
    range: Option<String>,
    if_range: Option<String>,
}

#[derive(Default)]
struct Behaviour {
    /// By path or song id: the bytes and the ETag.
    files: HashMap<String, (Vec<u8>, String)>,
    /// Answers `Range` with a part, when the `If-Range` fits.
    parts: bool,
    /// Gives a part whatever the `If-Range` says.
    careless: bool,
    /// Breaks the connection of the next answer after so many bytes.
    cut: Option<usize>,
    /// Sends so many bytes of the next answer and then nothing more.
    stall: Option<usize>,
    /// Says every file is this large.
    claims: Option<u64>,
    /// Refuses the next requests with these, then all with `always`.
    refuse: VecDeque<u16>,
    always: Option<u16>,
    slow: bool,
    asked: Vec<Asked>,
    now: usize,
    most: usize,
}

#[derive(Clone)]
struct Pretend {
    url: String,
    does: Arc<Mutex<Behaviour>>,
}

impl Pretend {
    async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let does = Arc::new(Mutex::new(Behaviour { parts: true, ..Behaviour::default() }));
        let shared = does.clone();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let does = shared.clone();
                tokio::spawn(async move {
                    does.lock().unwrap().now += 1;
                    let _ = answer(stream, &does).await;
                    does.lock().unwrap().now -= 1;
                });
            }
        });
        Self { url, does }
    }

    fn set(&self, change: impl FnOnce(&mut Behaviour)) {
        change(&mut self.does.lock().unwrap());
    }

    fn asked(&self) -> Vec<Asked> {
        self.does.lock().unwrap().asked.clone()
    }
}

async fn answer(mut stream: TcpStream, does: &Mutex<Behaviour>) -> std::io::Result<()> {
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        head.push(stream.read_u8().await?);
    }
    let head = String::from_utf8(head).unwrap();
    let of = |name: &str| {
        let line = head.lines().find(|l| l.to_ascii_lowercase().starts_with(&format!("{name}: ")))?;
        Some(line[name.len() + 2..].to_string())
    };
    let url = url::Url::parse(&format!("http://x{}", head.split(' ').nth(1).unwrap())).unwrap();
    let id = url.query_pairs().find(|(k, _)| k == "id").map(|(_, v)| v.into_owned());
    let file = id.unwrap_or_else(|| url.path().trim_start_matches('/').to_string());
    let (range, if_range) = (of("range"), of("if-range"));

    let (reply, body, cut, stall, slow, claims) = {
        let mut d = does.lock().unwrap();
        d.asked.push(Asked { file: file.clone(), range: range.clone(), if_range: if_range.clone() });
        d.most = d.most.max(d.now);
        let refused = d.refuse.pop_front().or(d.always);
        match (refused, d.files.get(&file).cloned()) {
            (Some(status), _) => (format!("{status} No\r\nRetry-After: 1"), Vec::new(), None, None, false, None),
            (None, None) => ("404 Not Found".to_string(), Vec::new(), None, None, false, None),
            (None, Some((bytes, etag))) => {
                let from = range.and_then(|r| r.strip_prefix("bytes=")?.split('-').next()?.parse::<usize>().ok());
                let fits = if_range.is_none_or(|e| e == etag) || d.careless;
                let tag = if etag.is_empty() { String::new() } else { format!("\r\nETag: {etag}") };
                let (reply, body) = match from.filter(|from| d.parts && fits && *from < bytes.len()) {
                    Some(from) => {
                        let range = format!("bytes {from}-{}/{}", bytes.len() - 1, bytes.len());
                        (format!("206 Partial Content\r\nContent-Range: {range}{tag}"), bytes[from..].to_vec())
                    }
                    None => (format!("200 OK{tag}"), bytes),
                };
                (reply, body, d.cut.take(), d.stall.take(), d.slow, d.claims)
            }
        }
    };
    let length = body.len();
    let said = claims.unwrap_or(length as u64);
    let head = format!("HTTP/1.1 {reply}\r\nContent-Type: audio/flac\r\nContent-Length: {said}\r\nConnection: close\r\n\r\n");
    stream.write_all(head.as_bytes()).await?;
    if slow {
        tokio::time::sleep(Duration::from_millis(400)).await;
    }
    let sent = cut.or(stall).unwrap_or(length).min(length);
    stream.write_all(&body[..sent]).await?;
    stream.flush().await?;
    if stall.is_some() {
        std::future::pending::<()>().await;
    }
    stream.shutdown().await
}

// ── A library ────────────────────────────────────────────────────────

/// Bytes that are nowhere the same.
fn sound(seed: u32, len: usize) -> Vec<u8> {
    (0..len as u32).map(|i| (i.wrapping_mul(2_654_435_761).wrapping_add(seed * 977) >> 13) as u8).collect()
}

struct Kept {
    server: Pretend,
    app: axum::Router,
    state: Arc<AppState>,
    dir: tempfile::TempDir,
}

const LEN: usize = 60_000;

/// Server 1 is cloud storage with `n` files, songs 1 to `n`, all in playlist 1.
async fn cloud(n: u32) -> Kept {
    let k = library("webdav").await;
    let files: Vec<FileSong> = (1..=n)
        .map(|i| {
            let path = format!("{i}.flac");
            let etag = format!("\"v1-{i}\"");
            k.server.set(|d| drop(d.files.insert(path.clone(), (sound(i, LEN), etag.clone()))));
            let named = from_path(&path).unwrap();
            FileSong { named, size: Some(LEN as i64), stamp: stamp_of(&etag), path }
        })
        .collect();
    {
        let conn = k.state.conn.lock().await;
        servers::upsert_files(&conn, 1, &files).unwrap();
        listed(&conn, n);
    }
    k
}

fn listed(conn: &aurora_core::rusqlite::Connection, n: u32) {
    conn.execute_batch("INSERT INTO playlists (name, created_at, updated_at) VALUES ('Mine', 'x', 'x')").unwrap();
    for i in 1..=n {
        let sql = "INSERT INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (1, ?1, ?1, 'x')";
        conn.execute(sql, [i]).unwrap();
    }
}

async fn library(kind: &str) -> Kept {
    let server = Pretend::start().await;
    let (app, state, dir) = app_with(None);
    servers::insert(&*state.conn.lock().await, kind, "Home", &server.url, "demo").unwrap();
    secrets::update(&secrets::path_for(state.db_path.as_deref().unwrap()), |s| {
        let secret = ServerSecret { base_url: server.url.clone(), api_key: false, secret: PASSWORD.into(), ..ServerSecret::default() };
        s.servers.insert("1".into(), secret);
    })
    .unwrap();
    Kept { server, app, state, dir }
}

fn request(verb: &str, uri: &str, body: Value) -> Request<Body> {
    let request = Request::builder().method(verb).uri(uri).header(header::CONTENT_TYPE, "application/json");
    request.body(Body::from(body.to_string())).unwrap()
}

impl Kept {
    async fn ask(&self, verb: &str, uri: &str, body: Value) -> Answer {
        send(&self.app, request(verb, uri, body)).await
    }

    /// Keep playlist 1 and set to work.
    async fn keep(&self) -> tokio::task::JoinHandle<()> {
        let kept = self.ask("POST", "/api/kept", json!({"playlist_id": 1})).await;
        assert_eq!(kept.status, StatusCode::OK, "{}", kept.text());
        kept::start(self.state.clone()).unwrap()
    }

    async fn status(&self) -> Value {
        let answer = get(&self.app, "/api/kept").await;
        assert_eq!(answer.status, StatusCode::OK, "{}", answer.text());
        answer.json()["data"].clone()
    }

    async fn until(&self, what: &str, is: impl Fn(&Value) -> bool) -> Value {
        let mut last = Value::Null;
        for _ in 0..400 {
            last = self.status().await;
            if is(&last) {
                return last;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("{what}: {last}, asked {:?}, there {:?}", self.server.asked(), self.names());
    }

    async fn until_kept(&self, n: u64) -> Value {
        self.until("kept", |s| s["lists"][0]["kept"] == n && s["left"] == 0).await
    }

    async fn until_stopped(&self, why: &str) -> Value {
        self.until(why, |s| s["stopped"] == why).await
    }

    async fn until_there(&self, what: &str, is: impl Fn(&[String]) -> bool) {
        for _ in 0..400 {
            if is(&self.names()) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("{what}: {:?}", self.names());
    }

    fn folder(&self) -> PathBuf {
        self.dir.path().join("kept")
    }

    fn names(&self) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(self.folder())
            .map(|dir| dir.map(|e| e.unwrap().file_name().into_string().unwrap()).collect())
            .unwrap_or_default();
        names.sort();
        names
    }

    /// The copy of the only song that has one.
    fn only(&self) -> Vec<u8> {
        let names = self.names();
        assert_eq!(names.len(), 1, "{names:?}");
        assert!(names[0].starts_with("song-") && names[0].ends_with(".flac"), "{names:?}");
        std::fs::read(self.folder().join(&names[0])).unwrap()
    }

    async fn play(&self, song: i64, range: Option<&str>) -> Answer {
        let mut request = Request::builder().uri(format!("/api/songs/{song}/remote-stream"));
        if let Some(range) = range {
            request = request.header(header::RANGE, range);
        }
        send(&self.app, request.body(Body::empty()).unwrap()).await
    }

    fn db(&self) -> &Path {
        self.state.db_path.as_deref().unwrap()
    }

    async fn sql(&self, sql: &str) {
        self.state.conn.lock().await.execute_batch(sql).unwrap();
    }
}

// ── Keeping and playing ──────────────────────────────────────────────

#[tokio::test]
async fn a_kept_playlist_is_copied_and_plays_from_the_copy() {
    let k = cloud(2).await;
    k.sql(
        "INSERT INTO songs (id, title, artist, source, external_id, created_at, updated_at) VALUES
           (8, 'own', 'a', 'local_scan', NULL, 'x', 'x'), (9, 'add-on', 'a', 'addon:x', '1.flac', 'x', 'x');
         INSERT INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (1, 8, 8, 'x'), (1, 9, 9, 'x')",
    )
    .await;
    k.keep().await;
    let done = k.until_kept(2).await;
    assert_eq!(done["lists"][0]["songs"], 2, "only the server's songs count: {done}");
    assert_eq!((&done["bytes"], &done["stopped"]), (&json!(2 * LEN), &Value::Null));
    assert_eq!(done["limit"], json!(10u64 * 1024 * 1024 * 1024));
    assert_eq!(k.names().len(), 2, "{:?}", k.names());

    let before = k.server.asked().len();
    let whole = k.play(1, None).await;
    assert_eq!((whole.status, whole.body == sound(1, LEN)), (StatusCode::OK, true));
    let part = k.play(2, Some("bytes=1000-1999")).await;
    assert_eq!((part.status, part.body == sound(2, LEN)[1000..2000]), (StatusCode::PARTIAL_CONTENT, true));
    assert_eq!(part.header(header::CONTENT_RANGE), format!("bytes 1000-1999/{LEN}"));
    assert_eq!(k.play(2, Some("bytes=900000-")).await.status, StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(k.server.asked().len(), before, "the server is not asked");
}

#[tokio::test]
async fn the_shell_is_told_the_name_of_a_whole_copy_only() {
    let k = cloud(2).await;
    let name_of = async |song: i64| {
        let answer = get(&k.app, &format!("/api/kept/songs/{song}")).await;
        (answer.status == StatusCode::OK).then(|| answer.json()["data"].clone())
    };
    std::fs::create_dir(k.folder()).unwrap();
    std::fs::write(k.folder().join("song-1.part"), "half").unwrap();
    assert_eq!(name_of(1).await, None, "half a file is no copy");
    k.sql("DELETE FROM playlist_songs WHERE song_id = 2").await;
    let running = k.keep().await;
    let done = k.until_kept(1).await;
    assert_eq!(done["here"], json!([1]));
    assert_eq!(name_of(1).await, Some(json!({"name": k.names()[0]})), "the name and nothing else");
    assert_eq!((name_of(2).await, name_of(77).await), (None, None));
    running.abort();
    let _ = running.await;

    k.sql("UPDATE songs SET file_mtime = 5").await;
    assert_eq!((name_of(1).await, &k.status().await["here"]), (None, &json!([])), "the server has another one");
    kept::start(k.state.clone());
    k.until_kept(1).await;
    std::fs::remove_file(k.folder().join(&k.names()[0])).unwrap();
    assert_eq!(name_of(1).await, None, "and none that is gone");
}

/// The own engine has the file open and opens it again to seek, so it stays while the numbers say it is gone.
#[tokio::test]
async fn a_copy_the_engine_has_loaded_goes_once_it_is_let_go() {
    let k = cloud(2).await;
    k.keep().await;
    let id = k.until_kept(2).await["lists"][0]["id"].clone();
    let name = k.names().into_iter().find(|n| n.starts_with("song-1-")).unwrap();
    let held = std::fs::File::open(k.folder().join(&name)).unwrap();
    held.try_lock_shared().unwrap();

    let stopped = k.ask("DELETE", &format!("/api/kept/{id}"), json!({})).await.json()["data"].clone();
    let numbers = |s: &Value| (s["lists"].clone(), s["here"].clone(), s["bytes"].clone());
    assert_eq!(numbers(&stopped), (json!([]), json!([]), json!(0)), "at once");
    k.until_there("only the one that plays", |names| *names == [name.clone()]).await;
    kept::wake(&k.state, false);
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(k.only() == sound(1, LEN), "it stays whole");
    assert_eq!(numbers(&k.status().await), (json!([]), json!([]), json!(0)));
    assert_eq!(get(&k.app, "/api/kept/songs/1").await.status, StatusCode::NOT_FOUND);

    drop(held);
    kept::wake(&k.state, false);
    k.until_there("nothing", <[String]>::is_empty).await;
}

#[tokio::test]
async fn a_newer_copy_comes_beside_one_that_plays() {
    let k = cloud(1).await;
    k.keep().await;
    k.until_kept(1).await;
    let old = k.names().remove(0);
    let held = std::fs::File::open(k.folder().join(&old)).unwrap();
    held.try_lock_shared().unwrap();
    k.server.set(|d| *d.files.get_mut("1.flac").unwrap() = (sound(2, LEN), "\"v2\"".into()));
    k.sql("UPDATE songs SET file_mtime = 5").await;
    kept::wake(&k.state, false);
    let now = k.until_kept(1).await;
    assert_eq!(now["bytes"], json!(LEN), "the old one no longer counts");
    assert!(k.names().len() == 2 && k.names().contains(&old));
    drop(held);
    kept::wake(&k.state, false);
    k.until_there("only the new one", |names| names.len() == 1 && names[0] != old).await;
    assert!(k.only() == sound(2, LEN));
}

#[tokio::test]
async fn a_music_server_s_album_is_kept_and_a_429_is_waited_for() {
    let k = library("subsonic").await;
    k.server.set(|d| {
        d.files.insert("r/1".into(), (sound(1, LEN), String::new()));
        d.refuse.push_back(429);
    });
    let song = RemoteSong {
        id: "r/1".into(),
        title: "t".into(),
        artist: "A".into(),
        album: Some("One".into()),
        album_artist: Some("A".into()),
        format: Some("../flac".into()),
        size: Some(LEN as i64),
        ..RemoteSong::default()
    };
    servers::upsert_songs(&*k.state.conn.lock().await, 1, &[song]).unwrap();
    let offer = get(&k.app, "/api/kept/offer").await.json()["data"].clone();
    assert_eq!(offer, json!({"playlists": [], "albums": [{"album": "One", "album_artist": "A"}]}));
    let kept = k.ask("POST", "/api/kept", json!({"album": "One", "album_artist": "A"})).await;
    assert_eq!(kept.status, StatusCode::OK, "{}", kept.text());
    kept::start(k.state.clone());
    k.until_kept(1).await;
    assert_eq!(k.server.asked().len(), 2);
    let names = k.names();
    assert!(names.len() == 1 && names[0].ends_with(".audio"), "the server's word is in no name: {names:?}");
    assert!(k.play(1, None).await.body == sound(1, LEN));
}

#[tokio::test]
async fn only_lists_with_songs_of_a_server_can_be_kept() {
    let k = cloud(1).await;
    k.sql("DELETE FROM playlist_songs").await;
    for body in [json!({"playlist_id": 1}), json!({"playlist_id": 77}), json!({"album": "No", "album_artist": "One"})] {
        assert_eq!(k.ask("POST", "/api/kept", body).await.status, StatusCode::CONFLICT);
    }
    for body in [json!({}), json!({"album": "No"}), json!({"playlist_id": 1, "album": "No", "album_artist": "x"})] {
        assert_eq!(k.ask("POST", "/api/kept", body).await.status, StatusCode::BAD_REQUEST);
    }
    assert_eq!(k.ask("DELETE", "/api/kept/5", json!({})).await.status, StatusCode::NOT_FOUND);
    assert_eq!(k.status().await["lists"], json!([]));
}

#[tokio::test]
async fn two_at_a_time_and_none_while_a_song_loads() {
    let k = cloud(5).await;
    k.server.set(|d| d.slow = true);
    let playing = Loading::begin((k.db().to_path_buf(), 1));
    k.keep().await;
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert!(k.server.asked().is_empty(), "what plays comes first");
    drop(playing);
    k.until_kept(5).await;
    assert_eq!(k.server.does.lock().unwrap().most, 2);
}

// ── What goes wrong on the way ───────────────────────────────────────

#[tokio::test]
async fn a_cut_connection_goes_on_where_it_broke() {
    let k = cloud(1).await;
    k.server.set(|d| d.cut = Some(20_000));
    k.keep().await;
    k.until_kept(1).await;
    assert!(k.only() == sound(1, LEN));
    let asked = k.server.asked();
    assert_eq!(asked.len(), 2, "{asked:?}");
    assert_eq!((&asked[0].range, &asked[0].if_range), (&None, &None));
    assert_eq!(asked[1].range.as_deref(), Some("bytes=20000-"));
    assert_eq!(asked[1].if_range.as_deref(), Some("\"v1-1\""));
}

#[tokio::test]
async fn a_server_that_ignores_the_range_starts_over() {
    let k = cloud(1).await;
    k.server.set(|d| (d.cut, d.parts) = (Some(20_000), false));
    k.keep().await;
    k.until_kept(1).await;
    assert!(k.only() == sound(1, LEN));
    assert_eq!(k.server.asked().len(), 2);
}

#[tokio::test]
async fn an_etag_that_does_not_stand_for_the_bytes_starts_over() {
    for etag in ["W/\"v1\"", ""] {
        let k = cloud(1).await;
        k.server.set(|d| {
            d.files.get_mut("1.flac").unwrap().1 = etag.into();
            d.cut = Some(20_000);
        });
        k.keep().await;
        k.until_kept(1).await;
        assert!(k.only() == sound(1, LEN));
        assert!(k.server.asked().iter().all(|a| a.range.is_none()), "{etag:?}: {:?}", k.server.asked());
    }
}

/// The file is another one when the second part is asked for. A careful server sends all of it; a careless one sends
/// the rest of the new file, which must not be put behind the beginning of the old one.
#[tokio::test]
async fn parts_of_two_versions_are_never_put_together() {
    for careless in [false, true] {
        let k = cloud(1).await;
        k.server.set(|d| (d.cut, d.careless) = (Some(20_000), careless));
        k.keep().await;
        k.until_stopped("unreachable").await;
        k.server.set(|d| *d.files.get_mut("1.flac").unwrap() = (sound(99, LEN), "\"v2\"".into()));
        k.until_kept(1).await;
        assert!(k.only() == sound(99, LEN), "careless: {careless}");
    }
}

#[tokio::test]
async fn a_file_of_the_wrong_size_does_not_count_and_leaves_nothing() {
    let k = cloud(1).await;
    k.server.set(|d| d.files.get_mut("1.flac").unwrap().0.truncate(LEN - 1));
    k.keep().await;
    for _ in 0..200 {
        if !k.server.asked().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(k.server.asked().len(), 1, "not asked for again and again");
    assert_eq!(k.names(), Vec::<String>::new());
    let now = k.status().await;
    assert_eq!((&now["lists"][0]["kept"], &now["bytes"]), (&json!(0), &json!(0)));
    // the next look of the library knows the new size
    k.sql("UPDATE songs SET file_size = file_size - 1").await;
    kept::wake(&k.state, false);
    k.until_kept(1).await;
}

#[tokio::test]
async fn a_refused_sign_in_is_not_tried_again_until_it_is_given_anew() {
    let k = cloud(3).await;
    k.server.set(|d| d.always = Some(401));
    k.keep().await;
    k.until_stopped("sign_in").await;
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert!(k.server.asked().len() <= 2, "{:?}", k.server.asked());
    k.server.set(|d| d.always = None);
    kept::wake(&k.state, true);
    k.until_kept(3).await;
}

#[tokio::test]
async fn it_goes_on_when_the_server_answers_again() {
    let k = cloud(2).await;
    k.server.set(|d| d.refuse = VecDeque::from([429, 500, 500]));
    k.keep().await;
    k.until_stopped("unreachable").await;
    k.until_kept(2).await;
    assert!(k.server.asked().len() <= 6, "{:?}", k.server.asked());
}

#[tokio::test]
async fn it_goes_on_after_a_restart() {
    let k = cloud(1).await;
    k.server.set(|d| d.stall = Some(30_000));
    let running = k.keep().await;
    let part = k.folder().join("song-1.part");
    for _ in 0..400 {
        if std::fs::metadata(&part).is_ok_and(|m| m.len() == 30_000) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    running.abort();
    assert!(running.await.unwrap_err().is_cancelled());
    let half = k.status().await;
    assert_eq!(half["lists"][0]["kept"], 0, "half a file is no copy");
    assert!(half["bytes"].as_u64().unwrap() >= 30_000, "but takes up room: {half}");
    kept::start(k.state.clone());
    k.until_kept(1).await;
    assert!(k.only() == sound(1, LEN));
    assert_eq!(k.server.asked()[1].range.as_deref(), Some("bytes=30000-"));
}

#[tokio::test]
async fn at_the_limit_nothing_is_fetched_and_nothing_removed() {
    let k = cloud(2).await;
    // smaller than those to choose from, so that no large files are needed
    std::fs::write(k.dir.path().join("kept.json"), r#"{"limit_gb": 1}"#).unwrap();
    k.sql("UPDATE songs SET file_size = 1500000000 WHERE id = 2").await;
    k.keep().await;
    k.until("one kept, then the limit", |s| s["stopped"] == "limit" && s["lists"][0]["kept"] == 1).await;
    assert_eq!((k.server.asked().len(), k.names().len()), (1, 1));
    for wrong in [json!({"gb": 7}), json!({"gb": 0})] {
        assert_eq!(k.ask("PUT", "/api/kept/limit", wrong).await.status, StatusCode::BAD_REQUEST);
    }
    let set = k.ask("PUT", "/api/kept/limit", json!({"gb": null})).await;
    assert_eq!((set.status, &set.json()["data"]["limit"]), (StatusCode::OK, &Value::Null));
    k.until("no longer stopped", |s| s["stopped"] != "limit").await;
    let set = k.ask("PUT", "/api/kept/limit", json!({"gb": 5})).await;
    assert_eq!(set.json()["data"]["limit"], json!(5u64 * 1024 * 1024 * 1024));
    assert_eq!(k.names().len(), 1);
}

/// What broke off and waits takes up room too; its own song can still go on.
#[tokio::test]
async fn parts_that_wait_count_toward_the_limit() {
    let k = cloud(2).await;
    std::fs::write(k.dir.path().join("kept.json"), r#"{"limit_gb": 1}"#).unwrap();
    std::fs::create_dir(k.folder()).unwrap();
    let size = 1024 * 1024 * 1024 - 30_000;
    std::fs::File::create(k.folder().join("song-2.part")).unwrap().set_len(size).unwrap();
    assert_eq!(k.status().await["bytes"], json!(size));
    k.server.set(|d| d.always = Some(500));
    k.keep().await;
    k.until_stopped("unreachable").await;
    assert_eq!(k.server.asked()[0].file, "2.flac", "there is no room for the first song beside that part");
    k.server.set(|d| d.always = None);
    k.until_kept(2).await;
    assert_eq!(k.status().await["bytes"], json!(2 * LEN));
}

#[tokio::test]
async fn under_a_limit_a_song_of_unknown_size_comes_alone() {
    for (gb, at_once) in [(json!(5), 1), (Value::Null, 2)] {
        let k = cloud(2).await;
        assert_eq!(k.ask("PUT", "/api/kept/limit", json!({"gb": gb})).await.status, StatusCode::OK);
        k.sql("UPDATE songs SET file_size = NULL WHERE id = 1").await;
        k.server.set(|d| d.slow = true);
        k.keep().await;
        k.until_kept(2).await;
        assert_eq!(k.server.does.lock().unwrap().most, at_once, "limit {gb}");
    }
}

#[tokio::test]
async fn parts_no_kept_list_needs_are_removed() {
    let k = cloud(2).await;
    k.sql("DELETE FROM playlist_songs WHERE song_id = 2").await;
    std::fs::create_dir(k.folder()).unwrap();
    for name in ["song-2.part", "song-2.etag", "song-77.part"] {
        std::fs::write(k.folder().join(name), "half").unwrap();
    }
    k.keep().await;
    k.until_kept(1).await;
    assert!(k.only() == sound(1, LEN));
}

#[tokio::test]
async fn a_song_larger_than_any_is_refused_even_without_a_limit() {
    let k = cloud(2).await;
    let set = k.ask("PUT", "/api/kept/limit", json!({"gb": null})).await;
    assert_eq!(set.status, StatusCode::OK);
    // the library does not know the first one's size, and knows that the second one's is too large
    k.sql("UPDATE songs SET file_size = NULL WHERE id = 1; UPDATE songs SET file_size = 5000000000 WHERE id = 2").await;
    k.server.set(|d| d.claims = Some(5_000_000_000));
    k.keep().await;
    for _ in 0..200 {
        if !k.server.asked().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    tokio::time::sleep(Duration::from_secs(1)).await;
    let asked = k.server.asked();
    assert!(asked.len() == 1 && asked[0].file == "1.flac", "{asked:?}");
    assert_eq!(k.names(), Vec::<String>::new());
}

// ── Which copy plays ─────────────────────────────────────────────────

#[tokio::test]
async fn an_older_copy_plays_only_when_the_server_does_not() {
    let k = cloud(1).await;
    let running = k.keep().await;
    k.until_kept(1).await;
    running.abort();
    let _ = running.await;
    k.server.set(|d| *d.files.get_mut("1.flac").unwrap() = (sound(2, LEN), "\"v2\"".into()));
    k.sql("UPDATE songs SET file_mtime = 5").await;
    assert!(k.play(1, None).await.body == sound(2, LEN), "the server has a newer one");
    k.server.set(|d| d.always = Some(500));
    let old = k.play(1, Some("bytes=10-19")).await;
    assert_eq!((old.status, old.body == sound(1, LEN)[10..20]), (StatusCode::PARTIAL_CONTENT, true));
    // who has the beginning of another version gets this one from its start
    let request = Request::builder().uri("/api/songs/1/remote-stream");
    let request = request.header(header::RANGE, "bytes=10-19").header(header::IF_RANGE, "\"v2\"");
    let whole = send(&k.app, request.body(Body::empty()).unwrap()).await;
    assert_eq!((whole.status, whole.body.len()), (StatusCode::OK, LEN));

    // and the newer one takes its place
    k.server.set(|d| d.always = None);
    kept::start(k.state.clone());
    k.until_kept(1).await;
    assert!(k.only() == sound(2, LEN));
}

#[tokio::test]
async fn a_damaged_copy_is_passed_over_and_fetched_again() {
    let k = cloud(1).await;
    k.keep().await;
    k.until_kept(1).await;
    let name = k.names().remove(0);
    std::fs::write(k.folder().join(&name), "short").unwrap();
    assert!(k.play(1, None).await.body == sound(1, LEN));
    k.until_there("another copy", |names| names.len() == 1 && names[0] != name).await;
    k.until_kept(1).await;
    assert!(k.only() == sound(1, LEN));
}

// ── Following a list ─────────────────────────────────────────────────

#[tokio::test]
async fn a_kept_playlist_is_followed_and_strangers_in_the_folder_stay() {
    let k = cloud(3).await;
    k.sql("DELETE FROM playlist_songs WHERE song_id = 3").await;
    k.keep().await;
    k.until_kept(2).await;
    std::fs::write(k.folder().join("my own.flac"), "mine").unwrap();
    std::fs::create_dir(k.folder().join("song-3-0123456789abcdef.flac")).unwrap();

    assert!(k.ask("POST", "/api/playlists/1/songs", json!({"song_id": 3})).await.status.is_success());
    k.until_kept(3).await;
    assert!(k.ask("DELETE", "/api/playlists/1/songs/1", json!({})).await.status.is_success());
    k.until_there("song 1 is gone", |names| !names.iter().any(|n| n.starts_with("song-1-"))).await;
    let id = k.until_kept(2).await["lists"][0]["id"].clone();

    let stopped = k.ask("DELETE", &format!("/api/kept/{id}"), json!({})).await;
    assert_eq!((stopped.status, &stopped.json()["data"]["lists"]), (StatusCode::OK, &json!([])));
    k.until_there("only the strangers", |names| names == ["my own.flac", "song-3-0123456789abcdef.flac"]).await;
    assert_eq!(k.status().await["bytes"], 0);
    assert!(k.play(2, None).await.body == sound(2, LEN), "it plays from the server again");
}

#[tokio::test]
async fn a_song_two_lists_need_stays_for_the_other_and_goes_with_its_server() {
    let k = cloud(1).await;
    k.sql("UPDATE songs SET album = 'One', album_artist = 'A'").await;
    k.keep().await;
    let both = k.ask("POST", "/api/kept", json!({"album": "One", "album_artist": "A"})).await;
    let lists = both.json()["data"]["lists"].clone();
    assert_eq!(lists.as_array().map(Vec::len), Some(2), "{lists}");
    k.until_kept(1).await;
    let name = k.names();
    assert!(k.ask("DELETE", &format!("/api/kept/{}", lists[0]["id"]), json!({})).await.status.is_success());
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(k.names(), name);
    assert_eq!(k.server.asked().len(), 1);
    // the server has lost it: what is here stays
    k.sql("UPDATE songs SET missing_since = 'x'").await;
    kept::wake(&k.state, true);
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(k.names(), name);
    assert!(k.ask("DELETE", "/api/servers/1?confirm=true", json!({})).await.status.is_success());
    k.until_there("nothing", <[String]>::is_empty).await;
}

/// An album of two songs, kept and copied.
async fn kept_album() -> (Kept, Vec<String>) {
    let k = cloud(2).await;
    k.sql("UPDATE songs SET album = 'One', album_artist = 'A', track_number = id").await;
    let kept = k.ask("POST", "/api/kept", json!({"album": "One", "album_artist": "A"})).await;
    assert_eq!(kept.status, StatusCode::OK, "{}", kept.text());
    let running = kept::start(k.state.clone()).unwrap();
    k.until_kept(2).await;
    running.abort();
    let _ = running.await;
    let names = k.names();
    (k, names)
}

#[tokio::test]
async fn a_new_name_costs_a_kept_album_no_copy_even_when_another_list_is_kept_meanwhile() {
    let (k, names) = kept_album().await;
    k.sql("UPDATE songs SET missing_since = 'x' WHERE id = 2").await;
    k.sql("UPDATE songs SET album = 'Won' WHERE id = 1").await;
    let both = k.ask("POST", "/api/kept", json!({"playlist_id": 1})).await.json()["data"]["lists"].clone();
    assert_eq!((&both[0]["album"], &both[0]["kept"], &both[1]["kept"]), (&json!("Won"), &json!(2), &json!(2)), "{both}");
    k.ask("DELETE", &format!("/api/kept/{}", both[1]["id"]), json!({})).await;
    kept::start(k.state.clone());
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!((k.names(), k.server.asked().len()), (names, 2));
}

#[tokio::test]
async fn a_song_with_a_new_id_takes_the_place_of_the_old_copy_only_once_it_is_whole() {
    let (k, names) = kept_album().await;
    k.sql("UPDATE songs SET missing_since = 'x' WHERE id = 1").await;
    k.sql(
        "INSERT INTO songs (title, artist, album, album_artist, track_number, source, external_id, file_size, file_mtime, created_at, updated_at)
         SELECT upper(title), artist, album, album_artist, 1, source, 'new.flac', file_size, 5, 'x', 'x' FROM songs WHERE id = 1",
    )
    .await;
    // a row without its file is no copy
    {
        let conn = k.state.conn.lock().await;
        let wanted = db::wanted(&conn).unwrap();
        let stamp = wanted.songs.iter().find(|s| s.id == 3).unwrap().stamp.clone();
        db::set_copy(&conn, &db::Copy { song_id: 3, name: "not there".into(), stamp, size: 1 }).unwrap();
    }
    k.server.set(|d| d.always = Some(500));
    kept::start(k.state.clone());
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(k.names(), names);
    k.server.set(|d| {
        d.always = None;
        d.files.insert("new.flac".into(), (sound(3, LEN), "\"n\"".into()));
    });
    kept::wake(&k.state, true);
    k.until_there("the new copy", |now| now.iter().any(|n| n.starts_with("song-3-") && n.ends_with(".flac"))).await;
    kept::wake(&k.state, true);
    k.until_there("no old copy", |now| now.len() == 2 && !now.iter().any(|n| n.starts_with("song-1-"))).await;
    let list = k.until_kept(2).await["lists"][0].clone();
    assert_eq!((&list["songs"], &list["kept"]), (&json!(2), &json!(2)));
}
