//! The files the lyrics are translated with, fetched from a small server of our own that breaks off, stalls and lies as told.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

mod common;

use std::collections::HashMap;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use aurora_server::AppState;
use aurora_server::routes::addons::AddonState;
use aurora_server::translator::{File, Language, Table, Translator};
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::{Answer, app_with, get, send};
use serde_json::Value;
use sha2::Digest;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const TOKEN: &str = "app-token";

// ── The pretended server ─────────────────────────────────────────────

#[derive(Default)]
struct Behaviour {
    /// By asset; what is not here is a 404.
    files: HashMap<String, Vec<u8>>,
    /// Breaks off half way through these.
    cut: Vec<String>,
    /// Stands still half way through these for as long as they are named here.
    held: Vec<String>,
    /// Does not say how long an answer is.
    silent: bool,
    asked: Vec<String>,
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
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let does = Arc::new(Mutex::new(Behaviour::default()));
        let shared = does.clone();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let does = shared.clone();
                tokio::spawn(async move {
                    let _ = answer(stream, &does).await;
                });
            }
        });
        Self { url, does }
    }

    fn set(&self, change: impl FnOnce(&mut Behaviour)) {
        change(&mut self.does.lock().unwrap());
    }

    fn asked(&self) -> Vec<String> {
        self.does.lock().unwrap().asked.clone()
    }
}

async fn answer(mut stream: TcpStream, does: &Mutex<Behaviour>) -> std::io::Result<()> {
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        head.push(stream.read_u8().await?);
    }
    let head = String::from_utf8(head).unwrap();
    let asset = head.split(' ').nth(1).unwrap().trim_start_matches('/').to_string();
    let (body, cut, silent) = {
        let mut d = does.lock().unwrap();
        d.asked.push(asset.clone());
        d.now += 1;
        d.most = d.most.max(d.now);
        (d.files.get(&asset).cloned(), d.cut.contains(&asset), d.silent)
    };
    let status = if body.is_some() { "200 OK" } else { "404 Not Found" };
    let body = body.unwrap_or_default();
    let length = if silent { String::new() } else { format!("Content-Length: {}\r\n", body.len()) };
    let half = body.len() / 2;
    stream.write_all(format!("HTTP/1.1 {status}\r\n{length}Connection: close\r\n\r\n").as_bytes()).await?;
    stream.write_all(&body[..half]).await?;
    stream.flush().await?;
    while does.lock().unwrap().held.contains(&asset) {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    // before the last bytes: the next request may come as soon as they are there
    does.lock().unwrap().now -= 1;
    if !cut {
        stream.write_all(&body[half..]).await?;
    }
    stream.shutdown().await
}

// ── A table of small files ───────────────────────────────────────────

/// Bytes without any order, so that they do not pack to nothing.
fn bytes(seed: u32, len: usize) -> Vec<u8> {
    let next = |x: &u32| Some(x.wrapping_mul(1_664_525).wrapping_add(1_013_904_223));
    std::iter::successors(Some(seed), next).skip(1).map(|x| (x >> 24) as u8).take(len).collect()
}

fn packed(raw: &[u8]) -> Vec<u8> {
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    gz.write_all(raw).unwrap();
    gz.finish().unwrap()
}

const ENGINE: &str = "engine.wasm";
const JA: [&str; 2] = ["ja-lex.bin", "ja-model.bin"];
const KO: [&str; 1] = ["ko-model.bin"];
const INDIC: [&str; 2] = ["indic-encoder.bin", "own-engine.wasm"];

fn raw(name: &str) -> Vec<u8> {
    match name {
        ENGINE => bytes(1, 150_000),
        "ja-lex.bin" => bytes(2, 40_000),
        "ja-model.bin" => bytes(3, 200_000),
        "ko-model.bin" => bytes(4, 150_000),
        "own-engine.wasm" => bytes(5, 60_000),
        "indic-encoder.bin" => bytes(6, 120_000),
        _ => panic!("{name}"),
    }
}

fn gz(name: &str) -> String {
    format!("{name}.gz")
}

fn file(kind: &'static str, name: &str) -> File {
    let raw = raw(name);
    File {
        kind,
        asset: gz(name).leak(),
        download: packed(&raw).len() as u64,
        size: raw.len() as u64,
        sha256: aurora_core::hex(&sha2::Sha256::digest(&raw)).leak(),
    }
}

fn table() -> &'static Table {
    let ja = vec![file("lex", JA[0]), file("model", JA[1])].leak();
    let ko = vec![file("model", KO[0])].leak();
    let languages =
        vec![Language { id: "ja", needs_engine: true, files: ja }, Language { id: "ko", needs_engine: true, files: ko }];
    Box::leak(Box::new(Table { engine: file("wasm", ENGINE), languages: languages.leak() }))
}

/// Japanese, and a language that brings its own engine.
fn table_with_indic() -> &'static Table {
    let ja = vec![file("lex", JA[0]), file("model", JA[1])].leak();
    let indic = vec![file("encoder", INDIC[0]), file("engine", INDIC[1])].leak();
    let languages = vec![
        Language { id: "ja", needs_engine: true, files: ja },
        Language { id: "indic", needs_engine: false, files: indic },
    ];
    Box::leak(Box::new(Table { engine: file("wasm", ENGINE), languages: languages.leak() }))
}

struct App {
    server: Pretend,
    router: axum::Router,
    table: &'static Table,
    dir: tempfile::TempDir,
}

fn router(url: &str, table: &'static Table, dir: &tempfile::TempDir) -> axum::Router {
    let db_path = dir.path().join("aurora.db");
    aurora_server::build_router(Arc::new(AppState {
        conn: tokio::sync::Mutex::new(aurora_core::db::open_and_migrate(&db_path).unwrap()),
        db_path: Some(db_path),
        readers: Default::default(),
        addon_state: Arc::new(AddonState::with_translator(Translator::new(url, table))),
        watcher_handle: None,
        aurora_token: None,
    }))
}

async fn app() -> App {
    app_of(table()).await
}

async fn app_of(table: &'static Table) -> App {
    let server = Pretend::start().await;
    server.set(|d| {
        for name in [ENGINE, JA[0], JA[1], KO[0], INDIC[0], INDIC[1]] {
            d.files.insert(gz(name), packed(&raw(name)));
        }
    });
    let dir = tempfile::tempdir().unwrap();
    App { router: router(&server.url, table, &dir), server, table, dir }
}

impl App {
    async fn ask(&self, verb: &str, uri: &str) -> Answer {
        send(&self.router, Request::builder().method(verb).uri(uri).body(Body::empty()).unwrap()).await
    }

    async fn status(&self) -> Value {
        let answer = get(&self.router, "/api/translator").await;
        assert_eq!(answer.status, StatusCode::OK, "{}", answer.text());
        answer.json()["data"].clone()
    }

    async fn load(&self, id: &str) -> Value {
        let answer = self.ask("POST", &format!("/api/translator/{id}")).await;
        assert_eq!(answer.status, StatusCode::OK, "{}", answer.text());
        answer.json()["data"].clone()
    }

    async fn remove(&self, id: &str) -> Value {
        let answer = self.ask("DELETE", &format!("/api/translator/{id}")).await;
        assert_eq!(answer.status, StatusCode::OK, "{}", answer.text());
        answer.json()["data"].clone()
    }

    async fn until(&self, id: &str, what: &str, is: impl Fn(&Value) -> bool) -> Value {
        let mut last = Value::Null;
        for _ in 0..1000 {
            last = of(&self.status().await, id).clone();
            if is(&last) {
                return last;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("{what}: {last}, asked {:?}, there {:?}", self.server.asked(), self.names());
    }

    async fn until_state(&self, id: &str, state: &str) -> Value {
        self.until(id, state, |l| l["state"] == state).await
    }

    /// Until the part of `name` has bytes in it.
    async fn until_part(&self, name: &str) {
        let part = self.folder().join(format!("{name}.part"));
        for _ in 0..1000 {
            if std::fs::metadata(&part).is_ok_and(|m| m.len() > 0) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("no part of {name}, asked {:?}, there {:?}", self.server.asked(), self.names());
    }

    fn folder(&self) -> PathBuf {
        self.dir.path().join("models")
    }

    fn names(&self) -> Vec<String> {
        let Ok(there) = std::fs::read_dir(self.folder()) else { return Vec::new() };
        let mut names: Vec<_> = there.map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }
}

fn of<'a>(status: &'a Value, id: &str) -> &'a Value {
    status["languages"].as_array().unwrap().iter().find(|l| l["id"] == id).unwrap()
}

// ── The way of a language ────────────────────────────────────────────

#[tokio::test]
async fn a_language_comes_whole_and_nothing_is_asked_before() {
    let app = app().await;
    let engine = &app.table.engine;
    let ja: (u64, u64) = app.table.languages[0].files.iter().fold((0, 0), |(d, s), f| (d + f.download, s + f.size));
    let before = app.status().await;
    assert_eq!(before["engine_ready"], false);
    assert_eq!(before["languages"].as_array().unwrap().len(), 2);
    let absent = of(&before, "ja");
    assert_eq!((&absent["state"], absent["done"].as_f64()), (&Value::from("absent"), Some(0.0)));
    assert_eq!(absent["download"], ja.0 + engine.download);
    assert_eq!(absent["size"], ja.1 + engine.size);
    for uri in ["/api/translator/engine", "/api/translator/ja/files/model"] {
        assert_eq!(app.ask("GET", uri).await.status, StatusCode::NOT_FOUND, "{uri}");
    }
    assert!(app.server.asked().is_empty() && !app.folder().exists());

    let answer = app.load("ja").await;
    assert_eq!(of(&answer, "ja")["state"], "loading");
    assert_eq!(of(&answer, "ko")["state"], "absent");
    let ready = app.until_state("ja", "ready").await;
    assert_eq!((ready["download"].as_u64(), ready["size"].as_u64()), (Some(ja.0), Some(ja.1)));
    assert_eq!(app.status().await["engine_ready"], true);
    assert_eq!(app.names(), [ENGINE, JA[0], JA[1]]);
    assert_eq!(app.server.asked(), [ENGINE, JA[0], JA[1]].map(gz));

    let answer = app.ask("GET", "/api/translator/engine").await;
    assert_eq!((answer.status, answer.header(header::CONTENT_TYPE)), (StatusCode::OK, "application/wasm"));
    assert_eq!(answer.body, raw(ENGINE));
    for (kind, name) in [("lex", JA[0]), ("model", JA[1])] {
        let answer = app.ask("GET", &format!("/api/translator/ja/files/{kind}")).await;
        assert_eq!(answer.header(header::CONTENT_TYPE), "application/octet-stream");
        assert_eq!(answer.header(header::CONTENT_LENGTH), raw(name).len().to_string());
        assert!(answer.body == raw(name), "{kind}");
    }
    assert_eq!(app.ask("GET", "/api/translator/ko/files/model").await.status, StatusCode::NOT_FOUND);

    app.load("ja").await;
    let later = router(&app.server.url, app.table, &app.dir);
    let status = get(&later, "/api/translator").await.json()["data"].clone();
    assert_eq!(of(&status, "ja")["state"], "ready", "after a restart");
    assert_eq!(app.server.asked().len(), 3, "what is here is not asked for again");
}

#[tokio::test]
async fn what_is_not_in_the_table_is_not_found() {
    let app = app().await;
    for (verb, uri) in [
        ("POST", "/api/translator/te"),
        ("DELETE", "/api/translator/te"),
        ("POST", "/api/translator/..%2Faurora.db"),
        ("DELETE", "/api/translator/..%2Faurora.db"),
        ("GET", "/api/translator/te/files/model"),
        ("GET", "/api/translator/ja/files/ja-model.bin"),
        ("GET", "/api/translator/ja/files/..%2F..%2Faurora.db"),
    ] {
        assert_eq!(app.ask(verb, uri).await.status, StatusCode::NOT_FOUND, "{verb} {uri}");
    }
    assert!(app.server.asked().is_empty() && app.dir.path().join("aurora.db").exists());
}

#[tokio::test]
async fn progress_is_told_while_it_loads() {
    let app = app().await;
    app.server.set(|d| d.held.push(gz(JA[1])));
    app.load("ja").await;
    let half = app.until("ja", "over a half", |l| l["done"].as_f64().unwrap() > 0.5).await;
    assert_eq!(half["state"], "loading");
    assert!(half["done"].as_f64().unwrap() < 1.0);
    assert_eq!(app.ask("GET", "/api/translator/ja/files/lex").await.status, StatusCode::NOT_FOUND);
    app.server.set(|d| d.held.clear());
    app.until_state("ja", "ready").await;
}

// ── What goes wrong ──────────────────────────────────────────────────

#[tokio::test]
async fn a_download_that_breaks_off_leaves_no_part_and_can_be_tried_again() {
    let app = app().await;
    app.server.set(|d| d.cut.push(gz(JA[1])));
    app.load("ja").await;
    let failed = app.until_state("ja", "failed").await;
    assert_eq!(failed["reason"], "offline");
    assert_eq!(app.names(), [ENGINE, JA[0]]);
    assert_eq!(app.ask("GET", "/api/translator/ja/files/lex").await.status, StatusCode::NOT_FOUND);
    let [lex, model] = app.table.languages[0].files else { panic!() };
    assert_eq!((&failed["here"], &failed["download"]), (&Value::from(lex.size), &Value::from(model.download)));
    // also after a restart: it can be gone on with, or removed
    let later = router(&app.server.url, app.table, &app.dir);
    let status = get(&later, "/api/translator").await.json()["data"].clone();
    assert_eq!((&of(&status, "ja")["state"], &of(&status, "ja")["here"]), (&Value::from("absent"), &Value::from(lex.size)));
    assert_eq!(of(&status, "ko")["here"], 0);

    app.server.set(|d| d.cut.clear());
    let again = app.load("ja").await;
    assert_eq!(of(&again, "ja")["state"], "loading");
    let ready = app.until_state("ja", "ready").await;
    assert!(ready.get("reason").is_none());
    assert_eq!(app.server.asked(), [ENGINE, JA[0], JA[1], JA[1]].map(gz), "whole files are not fetched twice");
}

#[tokio::test]
async fn a_server_that_is_not_there_and_a_file_that_is_not_there_are_told_apart() {
    let app = app().await;
    app.server.set(|d| drop(d.files.remove(&gz(KO[0]))));
    app.load("ko").await;
    assert_eq!(app.until_state("ko", "failed").await["reason"], "other");

    let gone = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/", gone.local_addr().unwrap());
    drop(gone);
    let dir = tempfile::tempdir().unwrap();
    let app = App { router: router(&url, app.table, &dir), dir, ..app };
    app.load("ja").await;
    assert_eq!(app.until_state("ja", "failed").await["reason"], "offline");
}

#[tokio::test]
async fn wrong_bytes_are_refused() {
    let whole = raw(KO[0]);
    let mut other = whole.clone();
    other[whole.len() - 1] ^= 1;
    let mut longer = whole.clone();
    longer.extend_from_slice(&[7; 100_000]);
    let mut broken = packed(&whole);
    broken.truncate(broken.len() / 2);
    let mut trailing = packed(&whole);
    trailing.extend_from_slice(&[7; 1000]);
    let page = b"<!doctype html><title>Sign in</title>".to_vec();
    let cases = [
        ("another file of the same size", packed(&other)),
        ("one that unpacks to more", packed(&longer)),
        ("one that unpacks to less", packed(&whole[..1000])),
        ("half a file, sent as a whole one", broken),
        ("more bytes than were said", trailing),
        ("a page", page),
        ("nothing", Vec::new()),
    ];
    for silent in [false, true] {
        for (what, body) in &cases {
            let app = app().await;
            app.server.set(|d| {
                d.silent = silent;
                d.files.insert(gz(KO[0]), body.clone());
            });
            app.load("ko").await;
            let failed = app.until_state("ko", "failed").await;
            assert_eq!(failed["reason"], "damaged", "{what}, silent: {silent}");
            assert_eq!(app.names(), [ENGINE], "{what}");
        }
    }
}

#[tokio::test]
async fn a_file_of_the_wrong_size_counts_as_absent_and_old_parts_go() {
    let app = app().await;
    app.load("ko").await;
    app.until_state("ko", "ready").await;
    std::fs::write(app.folder().join(KO[0]), "short").unwrap();
    std::fs::write(app.folder().join(format!("{}.part", JA[1])), "of an earlier run").unwrap();
    std::fs::write(app.folder().join("mine.part"), "mine").unwrap();
    assert_eq!(of(&app.status().await, "ko")["state"], "absent");
    assert_eq!(app.ask("GET", "/api/translator/ko/files/model").await.status, StatusCode::NOT_FOUND);

    app.load("ko").await;
    app.until_state("ko", "ready").await;
    assert_eq!(app.names(), [ENGINE, KO[0], "mine.part"]);
    assert!(std::fs::read(app.folder().join(KO[0])).unwrap() == raw(KO[0]));
    app.remove("ko").await;
    assert_eq!(app.names(), ["mine.part"], "a file that is not Aurora's stays");
}

#[cfg(unix)]
#[tokio::test]
async fn a_link_in_the_place_of_the_folder_is_not_followed() {
    let app = app().await;
    let elsewhere = tempfile::tempdir().unwrap();
    let theirs = elsewhere.path().join(JA[0]);
    std::fs::write(&theirs, raw(JA[0])).unwrap();
    std::os::unix::fs::symlink(elsewhere.path(), app.folder()).unwrap();
    app.load("ja").await;
    assert_eq!(app.until_state("ja", "failed").await["reason"], "other");
    assert_eq!(app.ask("DELETE", "/api/translator/ja").await.status, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(theirs.exists());
    assert_eq!(std::fs::read_dir(elsewhere.path()).unwrap().count(), 1);
    assert!(app.server.asked().is_empty());
}

// ── Several at once ──────────────────────────────────────────────────

#[tokio::test]
async fn two_requests_at_once_are_one_download() {
    let app = app().await;
    tokio::join!(app.load("ja"), app.load("ja"));
    app.until_state("ja", "ready").await;
    assert_eq!(app.server.asked(), [ENGINE, JA[0], JA[1]].map(gz));
}

#[tokio::test]
async fn one_language_loads_at_a_time_and_the_engine_comes_once() {
    let app = app().await;
    app.load("ja").await;
    let both = app.load("ko").await;
    assert_eq!(of(&both, "ko")["state"], "loading", "it waits its turn");
    app.until_state("ja", "ready").await;
    app.until_state("ko", "ready").await;
    assert_eq!(app.server.asked(), [ENGINE, JA[0], JA[1], KO[0]].map(gz));
    assert_eq!(app.server.does.lock().unwrap().most, 1);
}

#[tokio::test]
async fn removing_one_that_broke_off_leaves_nothing() {
    let app = app().await;
    app.server.set(|d| d.cut.push(gz(JA[1])));
    app.load("ja").await;
    app.until_state("ja", "failed").await;
    app.remove("ja").await;
    assert!(app.names().is_empty(), "{:?}", app.names());
    let status = app.status().await;
    assert_eq!((&of(&status, "ja")["state"], &of(&status, "ja")["here"]), (&Value::from("absent"), &Value::from(0)));
}

#[tokio::test]
async fn stopping_the_only_download_leaves_nothing() {
    let app = app().await;
    app.server.set(|d| d.held.push(gz(JA[1])));
    app.load("ja").await;
    app.until_part(JA[1]).await;
    let after = app.remove("ja").await;
    assert_eq!(of(&after, "ja")["state"], "absent");
    assert_eq!(after["engine_ready"], false);
    assert!(app.names().is_empty(), "{:?}", app.names());
    app.server.set(|d| d.held.clear());
    app.load("ja").await;
    app.until_state("ja", "ready").await;
}

#[tokio::test]
async fn the_engine_stays_while_another_language_needs_it() {
    let app = app().await;
    app.load("ja").await;
    app.until_state("ja", "ready").await;
    app.server.set(|d| d.held.push(gz(KO[0])));
    app.load("ko").await;
    app.until_part(KO[0]).await;
    app.remove("ko").await;
    assert_eq!(app.names(), [ENGINE, JA[0], JA[1]]);
    assert_eq!(of(&app.status().await, "ja")["state"], "ready");

    app.load("ko").await;
    app.until_part(KO[0]).await;
    app.remove("ja").await;
    assert!(app.names().contains(&ENGINE.to_string()), "the one that loads needs it");
    app.server.set(|d| d.held.clear());
    app.until_state("ko", "ready").await;
    app.remove("ko").await;
    assert!(app.names().is_empty(), "{:?}", app.names());
}

#[tokio::test]
async fn stopping_the_first_lets_the_waiting_one_load() {
    let app = app().await;
    app.server.set(|d| d.held.push(gz(ENGINE)));
    app.load("ja").await;
    app.until_part(ENGINE).await;
    app.load("ko").await;
    app.remove("ja").await;
    app.server.set(|d| d.held.clear());
    app.until_state("ko", "ready").await;
    assert_eq!(app.names(), [ENGINE, KO[0]]);
}

#[tokio::test]
async fn a_waiting_one_can_be_stopped_too() {
    let app = app().await;
    app.server.set(|d| d.held.push(gz(JA[1])));
    app.load("ja").await;
    app.load("ko").await;
    let after = app.remove("ko").await;
    assert_eq!(of(&after, "ko")["state"], "absent");
    app.server.set(|d| d.held.clear());
    app.until_state("ja", "ready").await;
    assert_eq!(app.server.asked(), [ENGINE, JA[0], JA[1]].map(gz));
}

// ── A language with an engine of its own ─────────────────────────────

#[tokio::test]
async fn a_language_with_its_own_engine_leaves_the_other_one_alone() {
    let app = app_of(table_with_indic()).await;
    let indic = app.table.languages[1].files.iter().fold((0, 0), |(d, s), f| (d + f.download, s + f.size));
    let said = |l: &Value| (l["download"].as_u64().unwrap(), l["size"].as_u64().unwrap());
    assert_eq!(said(of(&app.status().await, "indic")), indic, "the engine it does not need is not counted");
    app.load("indic").await;
    let ready = app.until_state("indic", "ready").await;
    assert_eq!(said(&ready), indic);
    assert_eq!(app.server.asked(), INDIC.map(gz));
    assert_eq!(app.names(), INDIC);
    let status = app.status().await;
    assert_eq!((&status["engine_ready"], &of(&status, "ja")["state"]), (&Value::from(false), &Value::from("absent")));
    let ja = app.table.languages[0].files.iter().map(|f| f.download).sum::<u64>();
    assert_eq!(said(of(&status, "ja")).0, ja + app.table.engine.download);
    for (kind, name) in [("encoder", INDIC[0]), ("engine", INDIC[1])] {
        let answer = app.ask("GET", &format!("/api/translator/indic/files/{kind}")).await;
        assert!(answer.status == StatusCode::OK && answer.body == raw(name), "{kind}");
    }
    assert_eq!(app.ask("GET", "/api/translator/engine").await.status, StatusCode::NOT_FOUND);
    app.load("indic").await;
    assert_eq!(app.server.asked().len(), 2, "what is here is not asked for again");
}

#[tokio::test]
async fn the_engine_goes_with_the_last_language_that_needs_it() {
    let app = app_of(table_with_indic()).await;
    for id in ["indic", "ja"] {
        app.load(id).await;
        app.until_state(id, "ready").await;
    }
    app.remove("ja").await;
    assert_eq!(app.names(), INDIC, "the other one does not keep it");
    assert_eq!(of(&app.status().await, "indic")["state"], "ready");

    app.load("ja").await;
    app.until_state("ja", "ready").await;
    app.remove("indic").await;
    assert_eq!(app.names(), [ENGINE, JA[0], JA[1]]);
    assert_eq!(of(&app.status().await, "ja")["state"], "ready");
    app.remove("ja").await;
    assert!(app.names().is_empty(), "{:?}", app.names());
}

#[tokio::test]
async fn one_that_loads_without_the_engine_does_not_keep_it() {
    let app = app_of(table_with_indic()).await;
    app.load("ja").await;
    app.until_state("ja", "ready").await;
    app.server.set(|d| d.held.push(gz(INDIC[1])));
    app.load("indic").await;
    app.until_part(INDIC[1]).await;
    app.remove("ja").await;
    assert!(!app.names().iter().any(|n| n == ENGINE), "{:?}", app.names());
    app.server.set(|d| d.held.clear());
    app.until_state("indic", "ready").await;
    assert_eq!(app.names(), INDIC);
}

// ── Who may ask ──────────────────────────────────────────────────────

#[tokio::test]
async fn only_the_app_s_own_token_opens_it() {
    let (router, _state, dir) = app_with(Some(TOKEN));
    let ask = |verb: &str, uri: &str, name: &str, key: &str| {
        let request = Request::builder().method(verb).uri(uri).header("host", "127.0.0.1:4321").header(name, key);
        send(&router, request.body(Body::empty()).unwrap())
    };
    let request = Request::builder().method("POST").uri("/api/tools/window").header("x-aurora-token", TOKEN);
    // the door is open for as long as this answer is held
    let window = tower::ServiceExt::oneshot(router.clone(), request.body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(window.status(), StatusCode::OK);
    let kept = std::fs::read(dir.path().join("tools.json")).unwrap();
    let key = serde_json::from_slice::<Value>(&kept).unwrap()["key"].as_str().unwrap().to_string();
    for (verb, uri) in [
        ("GET", "/api/translator"),
        ("POST", "/api/translator/ja"),
        ("DELETE", "/api/translator/ja"),
        ("GET", "/api/translator/engine"),
        ("GET", "/api/translator/ja/files/model"),
    ] {
        for name in ["x-aurora-tools", "x-aurora-token"] {
            assert_eq!(ask(verb, uri, name, &key).await.status, StatusCode::UNAUTHORIZED, "{verb} {uri} {name}");
        }
    }
    let ours = ask("GET", "/api/translator", "x-aurora-token", TOKEN).await;
    assert_eq!(ours.status, StatusCode::OK);
    let ids: Vec<_> = ours.json()["data"]["languages"].as_array().unwrap().iter().map(|l| l["id"].clone()).collect();
    assert_eq!(ids, ["ja", "ko", "ru", "es", "zh-Hans", "zh-Hant", "indic"]);
    assert!(!dir.path().join("models").exists());
    drop(window);
}
