//! The listener's proxy: everything that leaves the home goes through it, or nowhere.
//! The proxies are small ones on this machine; the names in `.example` belong to nobody.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

mod common;

use std::net::SocketAddr;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use aurora_core::scrobble::{self, Config, secrets};
use aurora_core::{proxy, webdav};
use aurora_server::AppState;
use aurora_server::routes::addons::AddonState;
use aurora_server::translator::{TABLE, Translator};
use axum::body::Body;
use axum::http::{Request, StatusCode};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Mutex, MutexGuard};
use wiremock::matchers::path;
use wiremock::{Mock, MockServer, ResponseTemplate};

use common::{Answer, PASSWORD, app_with, get, ok, send};

// The proxy and AURORA_LRCLIB_URL belong to the whole process: one test at a time.
static ONE: Mutex<()> = Mutex::const_new(());

struct Alone {
    dir: tempfile::TempDir,
    _one: MutexGuard<'static, ()>,
}

/// Without a proxy, before and after.
async fn alone() -> Alone {
    let alone = Alone { _one: ONE.lock().await, dir: tempfile::tempdir().unwrap() };
    proxy::load(&alone.dir.path().join("secrets.json"));
    alone
}

impl Drop for Alone {
    fn drop(&mut self) {
        proxy::load(&self.dir.path().join("none.json"));
        // SAFETY: as in `lyrics_at`
        unsafe { std::env::remove_var("AURORA_LRCLIB_URL") };
    }
}

fn lyrics_at(address: &str) {
    #[expect(clippy::disallowed_methods, reason = "the server reads it from there")]
    // SAFETY: Rust's reads of the environment are locked, and `Alone` lets one test at a time set this variable.
    unsafe { std::env::set_var("AURORA_LRCLIB_URL", address) };
}

/// What a proxy was asked for, as `host:port`, and the sign-ins it was given.
#[derive(Default)]
struct Heard {
    places: StdMutex<Vec<String>>,
    sign_ins: StdMutex<Vec<String>>,
}

struct Pretend {
    port: u16,
    heard: Arc<Heard>,
}

impl Pretend {
    /// Leads every place to `to`, or refuses them all. Takes SOCKS5 and HTTP.
    async fn start(to: Option<SocketAddr>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let heard = Arc::new(Heard::default());
        let kept = heard.clone();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let heard = kept.clone();
                tokio::spawn(async move { drop(lead(stream, to, &heard).await) });
            }
        });
        Self { port, heard }
    }

    fn places(&self) -> Vec<String> {
        self.heard.places.lock().unwrap().clone()
    }
}

async fn lead(mut stream: TcpStream, to: Option<SocketAddr>, heard: &Heard) -> std::io::Result<()> {
    let mut first = [0];
    stream.read_exact(&mut first).await?;
    if first[0] == 5 { socks(stream, to, heard).await } else { http(stream, first[0], to, heard).await }
}

async fn some(stream: &mut TcpStream) -> std::io::Result<Vec<u8>> {
    let mut long = [0];
    stream.read_exact(&mut long).await?;
    let mut bytes = vec![0; usize::from(long[0])];
    stream.read_exact(&mut bytes).await?;
    Ok(bytes)
}

async fn socks(mut stream: TcpStream, to: Option<SocketAddr>, heard: &Heard) -> std::io::Result<()> {
    if some(&mut stream).await?.contains(&2) {
        stream.write_all(&[5, 2]).await?;
        stream.read_exact(&mut [0]).await?;
        let (name, password) = (some(&mut stream).await?, some(&mut stream).await?);
        let sign_in = format!("{} {}", String::from_utf8_lossy(&name), String::from_utf8_lossy(&password));
        heard.sign_ins.lock().unwrap().push(sign_in);
        stream.write_all(&[1, 0]).await?;
    } else {
        stream.write_all(&[5, 0]).await?;
    }
    let mut head = [0; 4];
    stream.read_exact(&mut head).await?;
    let host = match head[3] {
        3 => String::from_utf8_lossy(&some(&mut stream).await?).into_owned(),
        // a number where a name was typed: it was looked up on this side
        _ => "a number".into(),
    };
    let port = if head[3] == 3 { stream.read_u16().await? } else { 0 };
    heard.places.lock().unwrap().push(format!("{host}:{port}"));
    let Some(to) = to else { return stream.write_all(&[5, 5, 0, 1, 0, 0, 0, 0, 0, 0]).await };
    let mut there = TcpStream::connect(to).await?;
    stream.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
    tokio::io::copy_bidirectional(&mut stream, &mut there).await.map(drop)
}

async fn http(mut stream: TcpStream, first: u8, to: Option<SocketAddr>, heard: &Heard) -> std::io::Result<()> {
    let mut head = vec![first];
    while !head.ends_with(b"\r\n\r\n") {
        head.push(stream.read_u8().await?);
    }
    let text = String::from_utf8_lossy(&head).into_owned();
    let mut words = text.split_whitespace();
    let (method, target) = (words.next().unwrap_or(""), words.next().unwrap_or(""));
    let place = match target.strip_prefix("http://") {
        Some(rest) => {
            let host = rest.split('/').next().unwrap_or("");
            if host.contains(':') { host.to_string() } else { format!("{host}:80") }
        }
        None => target.to_string(),
    };
    heard.places.lock().unwrap().push(place);
    let sign_in = text.lines().find(|l| l.to_ascii_lowercase().starts_with("proxy-authorization:"));
    heard.sign_ins.lock().unwrap().extend(sign_in.map(str::to_string));
    let Some(to) = to else {
        return stream.write_all(b"HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").await;
    };
    let mut there = TcpStream::connect(to).await?;
    if method == "CONNECT" {
        stream.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await?;
    } else {
        there.write_all(&head).await?;
    }
    tokio::io::copy_bidirectional(&mut stream, &mut there).await.map(drop)
}

async fn call(app: &axum::Router, method: &str, uri: &str, body: Value) -> Answer {
    let request = Request::builder().method(method).uri(uri).header("content-type", "application/json");
    send(app, request.body(Body::from(body.to_string())).unwrap()).await
}

async fn set(app: &axum::Router, address: &str) -> Value {
    let answer = call(app, "PUT", "/api/proxy", json!({"address": address})).await;
    assert_eq!(answer.status, StatusCode::OK, "{}", answer.text());
    answer.json()["data"].clone()
}

async fn with_a_song(state: &AppState) {
    let song = "INSERT INTO songs (id, title, artist, duration, source, created_at, updated_at) \
                VALUES (1, 'Paper Boats', 'The Harbor', 200, 'manual', '', '')";
    state.conn.lock().await.execute_batch(song).unwrap();
}

async fn words() -> MockServer {
    let server = MockServer::start().await;
    let found = ResponseTemplate::new(200).set_body_json(json!({"syncedLyrics": "[00:01.00]hello"}));
    Mock::given(path("/api/get")).respond_with(found).mount(&server).await;
    server
}

#[tokio::test]
async fn lyrics_go_through_it_and_it_looks_the_name_up() {
    let _alone = alone().await;
    let server = words().await;
    lyrics_at("http://words.example");
    for scheme in ["http", "socks5"] {
        let (app, state, _dir) = app_with(None);
        with_a_song(&state).await;
        let pretend = Pretend::start(Some(*server.address())).await;
        let address = format!("{scheme}://127.0.0.1:{}", pretend.port);
        let answer = set(&app, &address).await;
        assert_eq!(answer, json!({"address": address, "signs_in": false, "unreadable": false, "works": true}));
        let found = get(&app, "/api/songs/1/lyrics?online=1").await.json();
        assert_eq!(found["data"]["synced"][0]["line"], "hello", "{scheme}");
        let places = pretend.places();
        assert!(places.len() >= 2 && places.iter().all(|p| p == "words.example:80"), "{places:?}");
    }
}

#[tokio::test]
async fn when_it_is_off_the_lookup_fails_and_nobody_hears_of_it() {
    let _alone = alone().await;
    let server = words().await;
    // counts as outside, and leads here on Linux: a request beside the proxy would arrive
    lyrics_at(&format!("http://0.0.0.0:{}", server.address().port()));
    let (app, state, _dir) = app_with(None);
    with_a_song(&state).await;
    let off = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
    for scheme in ["http", "socks5"] {
        let answer = set(&app, &format!("{scheme}://{off}")).await;
        assert_eq!((&answer["works"], &answer["address"]), (&json!(false), &json!(format!("{scheme}://{off}"))));
        assert_eq!(get(&app, "/api/songs/1/lyrics?online=1").await.json()["data"]["failed"], true);
    }
    assert!(server.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn while_the_setting_cannot_be_read_nothing_goes_online() {
    let _alone = alone().await;
    let server = words().await;
    lyrics_at(&format!("http://0.0.0.0:{}", server.address().port()));
    for broken in ["{ not json", r#"{"proxy": 5}"#, r#"{"proxy": "nonsense"}"#] {
        let (app, state, dir) = app_with(None);
        with_a_song(&state).await;
        let file = dir.path().join("secrets.json");
        std::fs::write(&file, broken).unwrap();
        proxy::load(&file);
        assert_eq!(get(&app, "/api/proxy").await.json()["data"]["unreadable"], true, "{broken}");
        assert_eq!(get(&app, "/api/songs/1/lyrics?online=1").await.json()["data"]["failed"], true);
    }
    assert!(server.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn a_server_at_home_goes_around_it() {
    let _alone = alone().await;
    let server = MockServer::start().await;
    Mock::given(path("/rest/ping")).respond_with(ok(json!({}))).mount(&server).await;
    let (app, _state, _dir) = app_with(None);
    let pretend = Pretend::start(None).await;
    lyrics_at("http://words.example");
    set(&app, &format!("socks5://127.0.0.1:{}", pretend.port)).await;
    let before = pretend.places();
    let form = json!({"url": server.uri(), "username": "demo", "password": PASSWORD});
    let tested = call(&app, "POST", "/api/servers/test", form).await;
    assert_eq!(tested.status, StatusCode::OK, "{}", tested.text());
    assert_eq!(pretend.places(), before);
}

#[tokio::test]
async fn every_way_out_asks_it() {
    let alone = alone().await;
    let db_path = alone.dir.path().join("aurora.db");
    let state = Arc::new(AppState {
        conn: Mutex::new(aurora_core::db::open_and_migrate(&db_path).unwrap()),
        db_path: Some(db_path.clone()),
        readers: Default::default(),
        addon_state: Arc::new(AddonState::with_translator(Translator::new("https://models.example/", &TABLE))),
        watcher_handle: None,
        aurora_token: None,
    });
    let config = Config {
        listenbrainz_url: "https://listens.example".into(),
        lastfm_url: "https://lastfm.example/2.0/".into(),
        lastfm_key: Some("k".into()),
        lastfm_secret: Some("s".into()),
    };
    scrobble::install(&db_path, config);
    with_a_song(&state).await;
    let app = aurora_server::build_router(state);
    // made before there was a proxy, and used after
    let kept = webdav::Client::new("https://kept.example", "demo", PASSWORD).unwrap();
    lyrics_at("https://words.example");
    for scheme in ["http", "socks5"] {
        let pretend = Pretend::start(None).await;
        assert_eq!(set(&app, &format!("{scheme}://127.0.0.1:{}", pretend.port)).await["works"], false);
        assert_eq!(get(&app, "/api/songs/1/lyrics?online=1").await.json()["data"]["failed"], true);
        assert!(kept.connect().await.is_err());
        let login = |url: &str| json!({"url": url, "username": "demo", "password": PASSWORD});
        let mut storage = login("https://dav.example");
        storage["kind"] = json!("webdav");
        for (uri, body) in [
            ("/api/scrobble/listenbrainz/connect", json!({"token": "t"})),
            ("/api/scrobble/lastfm/connect", json!({"username": "u", "password": "p"})),
            ("/api/servers/test", login("https://music.example")),
            ("/api/servers/test", login("http://plain.example")),
            ("/api/servers/test", storage),
            ("/api/addons", json!({"base_url": "https://addon.example"})),
        ] {
            let status = call(&app, "POST", uri, body).await.status;
            assert_eq!(status, StatusCode::BAD_GATEWAY, "{uri}");
        }
        assert_eq!(get(&app, "/api/update/newest").await.status, StatusCode::BAD_GATEWAY);
        let language = TABLE.languages[0].id;
        call(&app, "POST", &format!("/api/translator/{language}"), Value::Null).await;
        // it answers before it asks
        for _ in 0..100 {
            if !get(&app, "/api/translator").await.text().contains("loading") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let mut places = pretend.places();
        places.sort();
        places.dedup();
        let all = [
            "addon.example:443", "api.github.com:443", "dav.example:443", "kept.example:443", "lastfm.example:443",
            "listens.example:443", "models.example:443", "music.example:443", "plain.example:80", "words.example:443",
        ];
        assert_eq!(places, all, "{scheme}");
    }
}

#[tokio::test]
async fn an_add_on_does_not_lead_home_and_its_name_is_not_looked_up_here() {
    let _alone = alone().await;
    let (app, _state, _dir) = app_with(None);
    let pretend = Pretend::start(None).await;
    lyrics_at("https://words.example");
    set(&app, &format!("socks5://127.0.0.1:{}", pretend.port)).await;
    for address in ["https://nas", "https://nas.local", "https://x.localhost", "https://192.168.1.20", "https://[fd12::1]"] {
        let answer = call(&app, "POST", "/api/addons", json!({"base_url": address})).await;
        assert_eq!(answer.status, StatusCode::BAD_REQUEST, "{address}: {}", answer.text());
    }
    assert!(pretend.places().iter().all(|p| p == "words.example:443"), "{:?}", pretend.places());
}

const NEEDS_HTTPS: &str = "With a proxy set, an add-on's address has to start with https://";

#[tokio::test]
async fn an_add_on_outside_is_asked_by_https_only_wherever_it_leads() {
    let _alone = alone().await;
    let (app, state, _dir) = app_with(None);
    let add = |address: String| call(&app, "POST", "/api/addons", json!({"base_url": address}));

    // refused without a proxy too, in other words
    let before = add("http://shelf.example:8123".into()).await;
    assert_eq!(before.status, StatusCode::BAD_REQUEST);
    assert!(!before.text().contains("proxy"), "{}", before.text());

    // an add-on on this computer is asked directly, and what it leads to is not
    let addon = MockServer::start().await;
    let leads = |to: &str| ResponseTemplate::new(302).insert_header("location", to);
    for (from, to) in [("/plain", "http://shelf.example/a"), ("/home", "https://192.168.1.1/a"), ("/away", "https://cdn.example/a")] {
        Mock::given(path(format!("{from}/manifest.json"))).respond_with(leads(to)).mount(&addon).await;
        Mock::given(path(format!("{from}.jpg"))).respond_with(leads(to)).mount(&addon).await;
    }
    aurora_core::db::queries::insert_addon(&*state.conn.lock().await, "x", &addon.uri(), None, None, "{}").unwrap();

    let device = MockServer::start().await;
    let pretend = Pretend::start(Some(*device.address())).await;
    lyrics_at("https://words.example");
    set(&app, &format!("socks5://127.0.0.1:{}", pretend.port)).await;
    let refused = add("http://shelf.example:8123".into()).await;
    assert_eq!((refused.status, &refused.json()["detail"]), (StatusCode::BAD_REQUEST, &json!(NEEDS_HTTPS)));
    let refused = add(format!("{}/plain", addon.uri())).await;
    assert_eq!((refused.status, &refused.json()["detail"]), (StatusCode::BAD_REQUEST, &json!(NEEDS_HTTPS)));
    assert_eq!(add(format!("{}/home", addon.uri())).await.status, StatusCode::BAD_REQUEST);
    for address in ["http://shelf.example/a.jpg".to_string(), format!("{}/plain.jpg", addon.uri())] {
        let picture = get(&app, &format!("/api/addons/artwork?addon=x&url={address}")).await;
        assert_eq!((picture.status, &picture.json()["detail"]), (StatusCode::BAD_REQUEST, &json!(NEEDS_HTTPS)), "{address}");
    }
    let picture = get(&app, &format!("/api/addons/artwork?addon=x&url={}/home.jpg", addon.uri())).await;
    assert_eq!(picture.status, StatusCode::BAD_REQUEST);
    assert!(pretend.places().iter().all(|p| p == "words.example:443"), "{:?}", pretend.places());

    // https goes on, and a device that cannot prove the name gets no request
    assert_eq!(add(format!("{}/away", addon.uri())).await.status, StatusCode::BAD_GATEWAY);
    assert!(pretend.places().contains(&"cdn.example:443".to_string()));
    assert!(device.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn the_sign_in_reaches_the_proxy_and_no_answer() {
    const NAME: &str = "me@home";
    const SECRET: &str = "p%41 ß:@/SECRET";
    let _alone = alone().await;
    lyrics_at("https://words.example");
    let (app, state, _dir) = app_with(None);
    let pretend = Pretend::start(None).await;
    for scheme in ["socks5", "http"] {
        let address = format!("{scheme}://127.0.0.1:{}", pretend.port);
        let form = json!({"address": address, "username": NAME, "password": SECRET});
        let saved = call(&app, "PUT", "/api/proxy", form).await;
        assert_eq!((saved.status, &saved.json()["data"]["signs_in"]), (StatusCode::OK, &json!(true)));
        for answer in [
            saved,
            get(&app, "/api/proxy").await,
            get(&app, "/api/update/newest").await,
            call(&app, "PUT", "/api/proxy", json!({"address": "nonsense", "username": NAME, "password": SECRET})).await,
            call(&app, "PUT", "/api/proxy", json!({"address": format!("http://{NAME}:{SECRET}@nas")})).await,
            call(&app, "PUT", "/api/proxy", json!({"address": 5, "password": [SECRET]})).await,
        ] {
            assert!(!answer.text().contains("SECRET") && !answer.text().contains("me@"), "{}", answer.text());
        }
    }
    let given = pretend.heard.sign_ins.lock().unwrap().clone();
    assert_eq!(given.first(), Some(&format!("{NAME} {SECRET}")));
    // "me@home:p%41 ß:@/SECRET"
    assert!(given.last().unwrap().ends_with("Basic bWVAaG9tZTpwJTQxIMOfOkAvU0VDUkVU"), "{given:?}");

    // what is kept comes back after a restart, and goes when it is removed
    let file = secrets::path_for(state.db_path.as_deref().unwrap());
    proxy::load(&file);
    assert_eq!(get(&app, "/api/proxy").await.json()["data"]["signs_in"], true);
    let none = call(&app, "PUT", "/api/proxy", json!({"address": null})).await.json();
    assert_eq!(none["data"], json!({"address": null, "signs_in": false, "unreadable": false, "works": null}));
    assert!(!std::fs::read_to_string(&file).unwrap().contains("SECRET"));
    assert!(!proxy::is_set());
}
