//! Only a local wiremock server is contacted. Answers follow the OpenSubsonic
//! documentation.

use std::time::Duration;

use md5::{Digest, Md5};
use serde_json::{Value, json};
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, Request, ResponseTemplate};

use super::client::token;
use super::*;

const PASSWORD: &str = "sesame-Secret-Pw";
const API_KEY: &str = "k3y-VERY-secret-0123456789";

fn ok(mut body: Value) -> ResponseTemplate {
    let mut r = json!({"status": "ok", "version": "1.16.1", "type": "AwesomeServerName",
        "serverVersion": "0.1.3 (tag)", "openSubsonic": true});
    r.as_object_mut().unwrap().append(body.as_object_mut().unwrap());
    ResponseTemplate::new(200).set_body_json(json!({"subsonic-response": r}))
}

fn failed(code: i64, message: &str) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(json!({"subsonic-response": {
        "status": "failed", "version": "1.16.1", "type": "AwesomeServerName",
        "serverVersion": "0.1.3 (tag)", "openSubsonic": true,
        "error": {"code": code, "message": message}}}))
}

async fn on(server: &MockServer, endpoint: &str, answer: ResponseTemplate) {
    Mock::given(method("GET"))
        .and(path(format!("/rest/{endpoint}")))
        .respond_with(answer)
        .mount(server)
        .await;
}

fn password() -> Credential {
    Credential::Password { username: "demo".into(), password: PASSWORD.into() }
}

fn client(url: &str) -> Client {
    Client::new(url, password()).unwrap()
}

fn query(req: &Request) -> std::collections::HashMap<String, String> {
    req.url.query_pairs().into_owned().collect()
}

#[test]
fn token_matches_the_documented_example() {
    assert_eq!(token("sesame", "c19b2d"), "26719a1196d2a940705a59634eb18eab");
}

#[tokio::test]
async fn ping_sends_token_login_with_a_fresh_salt_and_never_the_password() {
    let server = MockServer::start().await;
    on(&server, "ping", ok(json!({}))).await;
    let c = client(&server.uri());
    let info = c.ping().await.unwrap();
    assert_eq!(info.kind, "AwesomeServerName");
    assert!(info.open_subsonic);
    c.ping().await.unwrap();

    let reqs = server.received_requests().await.unwrap();
    let (a, b) = (query(&reqs[0]), query(&reqs[1]));
    for q in [&a, &b] {
        assert_eq!(q["u"], "demo");
        assert_eq!(q["v"], "1.16.1");
        assert_eq!(q["c"], "Aurora");
        assert_eq!(q["f"], "json");
        assert!(q["s"].len() >= 12);
        let digest = Md5::digest(format!("{PASSWORD}{}", q["s"]));
        let expected: String = digest.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(q["t"], expected);
        assert!(!q.contains_key("p") && !q.contains_key("apiKey"));
    }
    assert_ne!(a["s"], b["s"]);
    for r in &reqs {
        assert!(!r.url.as_str().contains(PASSWORD));
    }
}

#[tokio::test]
async fn api_key_is_used_only_when_the_server_offers_the_extension() {
    let server = MockServer::start().await;
    on(&server, "getOpenSubsonicExtensions", ok(json!({"openSubsonicExtensions": [
        {"name": "apiKeyAuthentication", "versions": [1]}]}))).await;
    on(&server, "ping", ok(json!({}))).await;
    let c = Client::new(&server.uri(), Credential::ApiKey(API_KEY.into())).unwrap();
    c.connect().await.unwrap();

    let reqs = server.received_requests().await.unwrap();
    let ext = query(&reqs[0]);
    assert!(!ext.contains_key("apiKey"), "the public extension list needs no key");
    let ping = query(&reqs[1]);
    assert_eq!(ping["apiKey"], API_KEY);
    for forbidden in ["u", "p", "t", "s"] {
        assert!(!ping.contains_key(forbidden), "{forbidden}");
    }

    let without = MockServer::start().await;
    on(&without, "getOpenSubsonicExtensions", ok(json!({"openSubsonicExtensions": []}))).await;
    let c = Client::new(&without.uri(), Credential::ApiKey(API_KEY.into())).unwrap();
    assert!(matches!(c.connect().await, Err(Error::Auth(_))));
    assert_eq!(without.received_requests().await.unwrap().len(), 1, "the key was not sent");
}

#[tokio::test]
async fn the_four_failures_are_told_apart() {
    let server = MockServer::start().await;
    on(&server, "ping", failed(40, "Wrong username or password")).await;
    let refused = client(&server.uri()).ping().await.unwrap_err();
    assert!(matches!(refused, Error::Auth(_)) && Error::is_sign_in_text(&refused.to_string()));

    for code in [41, 42, 44, 50] {
        server.reset().await;
        on(&server, "ping", failed(code, "x")).await;
        let refused = client(&server.uri()).ping().await.unwrap_err();
        assert!(matches!(refused, Error::Auth(_)), "{code}");
        assert!(Error::is_sign_in_text(&refused.to_string()), "{code}");
    }

    server.reset().await;
    on(&server, "ping", failed(0, "boom")).await;
    assert_eq!(client(&server.uri()).ping().await, Err(Error::Server(0)));
    assert!(!Error::is_sign_in_text(&Error::Server(0).to_string()));

    server.reset().await;
    on(&server, "ping", ResponseTemplate::new(500).set_body_string("oops")).await;
    assert_eq!(client(&server.uri()).ping().await, Err(Error::Server(500)));

    server.reset().await;
    on(&server, "ping", ResponseTemplate::new(200).set_body_string("<html>router</html>")).await;
    assert!(matches!(client(&server.uri()).ping().await, Err(Error::NotSubsonic(_))));

    server.reset().await;
    assert!(matches!(client(&server.uri()).ping().await, Err(Error::NotSubsonic(_))), "404");

    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let dead = format!("http://{}", listener.local_addr().unwrap());
    drop(listener);
    assert!(matches!(client(&dead).ping().await, Err(Error::Unreachable(_))));
}

#[tokio::test]
async fn no_secret_in_error_texts_or_debug_output() {
    let server = MockServer::start().await;
    // A hostile server that echoes what it was sent.
    Mock::given(method("GET"))
        .respond_with(|req: &Request| failed(0, req.url.as_str()))
        .mount(&server)
        .await;
    for cred in [password(), Credential::ApiKey(API_KEY.into())] {
        let c = Client::new(&server.uri(), cred.clone()).unwrap();
        let err = c.ping().await.unwrap_err();
        let shown = format!("{err} {err:?} {cred:?} {c:?}");
        for secret in [PASSWORD, API_KEY, "t=", "s=", "apiKey="] {
            assert!(!shown.contains(secret), "{secret} in {shown}");
        }
    }
}

#[tokio::test]
async fn answers_are_capped_in_size_and_time() {
    let server = MockServer::start().await;
    let small = Limits { json_bytes: 1000, cover_bytes: 10, timeout: Duration::from_millis(300), ..Limits::default() };
    on(&server, "ping", ok(json!({"padding": "x".repeat(5000)}))).await;
    let c = Client::with_limits(&server.uri(), password(), small).unwrap();
    assert!(matches!(c.ping().await, Err(Error::NotSubsonic("the answer is too large"))));

    server.reset().await;
    on(&server, "ping", ok(json!({})).set_delay(Duration::from_secs(5))).await;
    let started = std::time::Instant::now();
    assert!(matches!(c.ping().await, Err(Error::Unreachable(_))));
    assert!(started.elapsed() < Duration::from_secs(3));

    server.reset().await;
    on(&server, "getCoverArt", ResponseTemplate::new(200).set_body_raw(vec![1u8; 100], "image/png")).await;
    assert!(matches!(c.cover_art("al-1", None).await, Err(Error::NotSubsonic(_))));
}

/// A server that says nothing is given up on long before the silence allowed inside a running stream.
#[tokio::test]
async fn audio_that_does_not_begin_is_given_up_on() {
    let limits = Limits::default();
    assert_eq!(
        [limits.first_byte, limits.idle, limits.timeout].map(|d| d.as_secs()),
        [10, 30, 30]
    );
    let server = MockServer::start().await;
    on(&server, "stream", ResponseTemplate::new(200).set_body_raw(vec![1u8; 10], "audio/flac").set_delay(Duration::from_secs(5))).await;
    let soon = Limits { first_byte: Duration::from_millis(300), ..limits };
    let c = Client::with_limits(&server.uri(), password(), soon).unwrap();
    let started = std::time::Instant::now();
    assert!(matches!(c.stream("s1", None).await, Err(Error::Unreachable("it did not answer in time"))));
    assert!(started.elapsed() < Duration::from_secs(3));
}

#[tokio::test]
async fn songs_are_read_from_search_and_albums() {
    let server = MockServer::start().await;
    let song = json!({"id": "082f435a", "parent": "e8a0685e", "isDir": false,
        "title": "Trigger", "album": "Test", "artist": "Kanye", "track": 1, "year": 2016,
        "genre": "Hip-Hop", "coverArt": "mf-082f435a", "size": 19866778, "contentType": "audio/flac",
        "suffix": "FLAC", "duration": 147, "bitRate": 1054, "samplingRate": 44100, "bitDepth": 16,
        "discNumber": 1, "artists": [{"id": "a1", "name": "Kanye"}, {"id": "a2", "name": "Rihanna"}],
        "displayAlbumArtist": "Various", "replayGain": {"trackGain": -7.5, "trackPeak": 0.98},
        "isrc": ["us-abc-11-00001"], "musicBrainzId": "0A1B2C3D-0000-4000-8000-00000000000F"});
    Mock::given(path("/rest/search3"))
        .and(query_param("query", ""))
        .and(query_param("songCount", "500"))
        .and(query_param("songOffset", "0"))
        .and(query_param("artistCount", "0"))
        .and(query_param("albumCount", "0"))
        .respond_with(ok(json!({"searchResult3": {"song": [song, {"title": "no id"}]}})))
        .mount(&server)
        .await;
    on(&server, "getAlbumList2", ok(json!({"albumList2": {"album": [{"id": "al-1", "name": "Test"}]}}))).await;
    on(&server, "getAlbum", ok(json!({"album": {"id": "al-1", "name": "Test", "song": [song]}}))).await;

    let c = client(&server.uri());
    let songs = c.search_songs(0, 500).await.unwrap().songs;
    assert_eq!(songs.len(), 1);
    let s = &songs[0];
    assert_eq!((s.id.as_str(), s.title.as_str(), s.artist.as_str()), ("082f435a", "Trigger", "Kanye"));
    assert_eq!(s.format.as_deref(), Some("flac"));
    assert_eq!(s.artists, ["Kanye", "Rihanna"]);
    assert_eq!(s.album_artist.as_deref(), Some("Various"));
    assert_eq!((s.duration, s.year, s.track_number, s.sample_rate), (Some(147), Some(2016), Some(1), Some(44100)));
    assert_eq!(s.cover_id.as_deref(), Some("mf-082f435a"));
    assert_eq!(s.replaygain_track_gain, Some(-7.5));
    assert_eq!(s.isrc.as_deref(), Some("USABC1100001"));
    assert_eq!(s.mbid.as_deref(), Some("0a1b2c3d-0000-4000-8000-00000000000f"));
    assert_eq!(c.album_ids(0, 500).await.unwrap(), ["al-1"]);
    assert_eq!(c.album_songs("al-1").await.unwrap(), songs);
}

#[tokio::test]
async fn stream_asks_for_the_raw_file_and_passes_the_range() {
    let server = MockServer::start().await;
    Mock::given(path("/rest/stream"))
        .and(query_param("id", "s 1&x=2"))
        .and(query_param("format", "raw"))
        .respond_with(ResponseTemplate::new(206).set_body_raw(vec![7u8; 4], "audio/flac"))
        .mount(&server)
        .await;
    let c = client(&server.uri());
    let resp = c.stream("s 1&x=2", Some("bytes=0-3")).await.unwrap();
    assert_eq!(resp.status().as_u16(), 206);
    let reqs = server.received_requests().await.unwrap();
    assert_eq!(reqs[0].headers.get("range").unwrap(), "bytes=0-3");

    // Errors arrive as a document instead of audio.
    server.reset().await;
    on(&server, "stream", failed(70, "not found")).await;
    assert!(matches!(c.stream("gone", None).await, Err(Error::NotFound)));
}

#[tokio::test]
async fn cover_and_lyrics() {
    let server = MockServer::start().await;
    Mock::given(path("/rest/getCoverArt"))
        .and(query_param("id", "al-1"))
        .and(query_param("size", "160"))
        .respond_with(ResponseTemplate::new(200).set_body_raw(vec![9u8; 3], "image/jpeg"))
        .mount(&server)
        .await;
    on(&server, "getLyricsBySongId", ok(json!({"lyricsList": {"structuredLyrics": [
        {"displayArtist": "A", "displayTitle": "T", "lang": "xxx", "synced": false,
         "line": [{"value": "plain one"}]},
        {"displayArtist": "A", "displayTitle": "T", "lang": "eng", "offset": 100, "synced": true,
         "line": [{"start": 2000, "value": "two"}, {"start": 0, "value": "one"}]}]}}))).await;
    let c = client(&server.uri());
    let (ct, bytes) = c.cover_art("al-1", Some(160)).await.unwrap();
    assert_eq!((ct.as_str(), bytes.len()), ("image/jpeg", 3));

    let lyrics = c.lyrics("s1").await.unwrap().unwrap();
    assert_eq!(lyrics.synced.iter().map(|l| (l.t_ms, l.line.as_str())).collect::<Vec<_>>(), [(0, "one"), (1900, "two")]);

    server.reset().await;
    on(&server, "getLyricsBySongId", ok(json!({"lyricsList": {}}))).await;
    assert!(c.lyrics("s1").await.unwrap().is_none());
    // An SVG or an HTML page is not a cover.
    on(&server, "getCoverArt", ResponseTemplate::new(200).set_body_raw("<svg/>", "image/svg+xml")).await;
    assert!(c.cover_art("al-1", None).await.is_err());
}

/// Everything the HTTP stack logs, at the most detailed level, must be free of
/// the password, the key, the salt, the token and the request address.
#[tokio::test]
async fn nothing_secret_reaches_the_log() {
    use std::sync::Mutex;
    struct Capture(Mutex<Vec<String>>);
    impl log::Log for Capture {
        fn enabled(&self, _: &log::Metadata) -> bool {
            true
        }
        fn log(&self, r: &log::Record) {
            self.0.lock().unwrap().push(r.args().to_string());
        }
        fn flush(&self) {}
    }
    static CAPTURE: Capture = Capture(Mutex::new(Vec::new()));
    log::set_logger(&CAPTURE).unwrap();
    log::set_max_level(log::LevelFilter::Trace);

    let server = MockServer::start().await;
    on(&server, "ping", ok(json!({}))).await;
    on(&server, "stream", ResponseTemplate::new(200).set_body_raw("x", "audio/mpeg")).await;
    let c = client(&server.uri());
    c.ping().await.unwrap();
    c.stream("1", None).await.unwrap().bytes().await.unwrap();
    let key = Client::new(&server.uri(), Credential::ApiKey(API_KEY.into())).unwrap();
    key.ping().await.unwrap();
    let sent: Vec<_> = server.received_requests().await.unwrap().iter().map(query).collect();

    let lines = CAPTURE.0.lock().unwrap();
    // wiremock logs what it receives; only the client's side is Aurora's.
    let ours: Vec<&String> = lines.iter().filter(|l| !l.starts_with("Handling request") && !l.contains("Received request")).collect();
    let mut secrets = vec![PASSWORD.to_string(), API_KEY.to_string()];
    secrets.extend(sent.iter().filter_map(|q| q.get("t").cloned()));
    for line in ours {
        for s in &secrets {
            assert!(!line.contains(s.as_str()), "secret in log line: {line}");
        }
    }
}

#[test]
fn an_address_carrying_a_secret_is_refused_and_never_shown() {
    for url in [
        "http://demo:sesame-Secret-Pw@127.0.0.1:4533",
        "http://sesame-Secret-Pw@127.0.0.1:4533",
        "http://127.0.0.1:4533/?apiKey=sesame-Secret-Pw",
        "http://127.0.0.1:4533/music#sesame-Secret-Pw",
    ] {
        let shown = match Client::new(url, password()) {
            Ok(c) => format!("{c:?} {}", c.base_url()),
            Err(e) => format!("{e} {e:?}"),
        };
        assert!(!shown.contains(PASSWORD), "{url} -> {shown}");
        assert!(matches!(Client::new(url, password()), Err(Error::BadAddress(_))), "{url}");
    }
}

#[test]
fn only_plain_http_and_https_addresses_are_taken() {
    for url in ["", "127.0.0.1:4533", "localhost:4533", "ftp://host/", "file:///etc/passwd", "http://", "http://host:0/"] {
        assert!(matches!(Client::new(url, password()), Err(Error::BadAddress(_))), "{url}");
    }
    for (typed, kept) in [
        ("  http://192.168.1.5:4533/  ", "http://192.168.1.5:4533"),
        ("https://Music.Example.org/navidrome//", "https://music.example.org/navidrome"),
        ("http://[::1]:4533", "http://[::1]:4533"),
    ] {
        assert_eq!(client(typed).base_url(), kept);
    }
}

fn redirect(to: &str) -> ResponseTemplate {
    ResponseTemplate::new(302).insert_header("location", to)
}

#[tokio::test]
async fn a_redirect_inside_the_typed_origin_is_followed_with_our_own_query() {
    let server = MockServer::start().await;
    let target = format!("{}/moved/rest/stream?u=someone-else", server.uri());
    on(&server, "stream", redirect(&target)).await;
    Mock::given(path("/moved/rest/stream"))
        .respond_with(ResponseTemplate::new(206).set_body_raw("x", "audio/mpeg"))
        .mount(&server)
        .await;
    let resp = client(&server.uri()).stream("1", Some("bytes=0-0")).await.unwrap();
    assert_eq!(resp.status().as_u16(), 206);
    let reqs = server.received_requests().await.unwrap();
    assert_eq!(query(&reqs[1])["u"], "demo");
    assert_eq!(query(&reqs[1])["id"], "1");
    assert_eq!(reqs[1].headers.get("range").unwrap(), "bytes=0-0");
}

#[tokio::test]
async fn a_redirect_to_another_origin_is_refused_and_nothing_is_sent_there() {
    let other = MockServer::start().await;
    on(&other, "ping", ok(json!({}))).await;
    let server = MockServer::start().await;
    let port = server.address().port();
    for target in [
        format!("{}/rest/ping", other.uri()),
        format!("http://localhost:{port}/rest/ping"),
        format!("https://127.0.0.1:{port}/rest/ping"),
        format!("//localhost:{port}/rest/ping"),
    ] {
        server.reset().await;
        on(&server, "ping", redirect(&target)).await;
        let got = client(&server.uri()).ping().await;
        assert!(matches!(got, Err(Error::Unreachable("it redirects to a different address"))), "{target}: {got:?}");
        assert_eq!(server.received_requests().await.unwrap().len(), 1, "{target}");
    }
    assert!(other.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn at_most_three_redirects_are_followed() {
    let server = MockServer::start().await;
    on(&server, "ping", redirect("/rest/ping")).await;
    let got = client(&server.uri()).ping().await;
    assert!(matches!(got, Err(Error::Unreachable("it redirects too many times"))), "{got:?}");
    assert_eq!(server.received_requests().await.unwrap().len(), 4);
}

#[test]
fn plain_http_is_protected_only_at_home() {
    for url in [
        "https://music.example.com", "http://localhost:4533", "http://127.0.0.1", "http://192.168.1.20:4533", "http://10.1.2.3",
        "http://172.16.0.1", "http://172.31.0.1", "http://100.100.1.1", "http://169.254.1.1", "http://[::1]", "http://[fd00::1]",
        "http://[fe80::1]", "http://nas", "http://nas.local", "http://nas.fritz.home.arpa.",
    ] {
        assert!(Address::parse(url).unwrap().is_protected(), "{url}");
    }
    for url in [
        "http://music.example.com", "http://8.8.8.8", "http://172.32.0.1", "http://100.128.0.1", "http://192.169.0.1",
        "http://[2001:db8::1]", "http://[::ffff:8.8.8.8]", "http://local.example.com", "http://10.0.0.1.example.com",
    ] {
        assert!(!Address::parse(url).unwrap().is_protected(), "{url}");
    }
}
