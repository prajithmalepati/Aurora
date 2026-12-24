//! Only a local wiremock server is contacted. Answers follow Jellyfin's public
//! API description (10.10 and 12).

use std::time::Duration;

use serde_json::{Value, json};
use wiremock::matchers::{body_json, header, header_exists, method, path, query_param};
use wiremock::{Mock, MockServer, Request, ResponseTemplate};

use super::*;

const PASSWORD: &str = "sesame-Secret-Pw";
const TOKEN: &str = "0123456789abcdef0123456789abcdef";
const DEVICE: &str = "d0d0d0d0";
const SERVER: &str = "5e5e5e5e5e5e5e5e";
const RECORDING: &str = "0a1b2c3d-0000-4000-8000-00000000000f";

fn info(version: &str) -> Value {
    json!({"LocalAddress": "http://10.0.0.2:8096", "ServerName": "attic", "Version": version,
           "ProductName": "Jellyfin Server", "OperatingSystem": "", "Id": SERVER, "StartupWizardCompleted": true})
}

fn json(body: Value) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(body)
}

async fn on(server: &MockServer, at: &str, answer: ResponseTemplate) {
    Mock::given(path(at)).respond_with(answer).mount(server).await;
}

fn client(server: &MockServer) -> Client {
    Client::with_limits(&server.uri(), DEVICE, TOKEN, Limits::default()).unwrap()
}

fn said(req: &Request) -> String {
    req.headers.get("authorization").map(|v| v.to_str().unwrap().to_string()).unwrap_or_default()
}

fn item(id: &str) -> Value {
    json!({
        "Name": "Paper Boats", "ServerId": SERVER, "Id": id, "Type": "Audio", "MediaType": "Audio",
        "Container": "flac", "RunTimeTicks": 2_345_678_901_i64, "ProductionYear": 2019,
        "IndexNumber": 3, "ParentIndexNumber": 2, "Genres": ["Folk", "Pop"],
        "Artists": ["Mira Vale", "Tom Reed"], "Album": "Harbor", "AlbumId": "a1", "AlbumArtist": "Mira Vale",
        "AlbumPrimaryImageTag": "t9", "ImageTags": {"Primary": "t1"},
        "ProviderIds": {"MusicBrainzTrack": "ffffffff-0000-4000-8000-00000000000f", "MusicBrainzRecording": RECORDING},
        "NormalizationGain": -7.5, "AlbumNormalizationGain": -6.25,
        "MediaSources": [{"Container": "flac", "Size": 31_000_000, "Bitrate": 1_058_400, "MediaStreams": [
            {"Type": "EmbeddedImage", "Codec": "mjpeg"},
            {"Type": "Audio", "Codec": "flac", "SampleRate": 96_000, "BitDepth": 24}]}],
    })
}

#[tokio::test]
async fn a_server_is_known_by_its_public_answer_and_nothing_is_sent_with_the_question() {
    let server = MockServer::start().await;
    on(&server, "/System/Info/Public", json(info("10.10.7"))).await;
    let found = find(&server.uri(), Limits::default()).await.unwrap();
    assert_eq!(found, Some(Found { id: SERVER.into(), version: "10.10.7".into() }));
    let asked = server.received_requests().await.unwrap();
    assert_eq!(asked.len(), 1);
    assert!(asked[0].headers.get("authorization").is_none() && asked[0].url.query().is_none());
}

#[tokio::test]
async fn anything_else_is_not_jellyfin_but_silence_says_nothing() {
    let emby = json!({"LocalAddress": "http://h", "ServerName": "n", "Version": "4.8", "Id": SERVER});
    for answer in [
        ResponseTemplate::new(404),
        ResponseTemplate::new(503),
        ResponseTemplate::new(200).set_body_string("<html>Sign in</html>"),
        ResponseTemplate::new(302).insert_header("location", "https://login.example.invalid/"),
        json(emby),
    ] {
        let server = MockServer::start().await;
        on(&server, "/System/Info/Public", answer).await;
        assert_eq!(find(&server.uri(), Limits::default()).await, Ok(None));
    }
    let slow = MockServer::start().await;
    on(&slow, "/System/Info/Public", json(info("10.10.7")).set_delay(Duration::from_secs(5))).await;
    let soon = Limits { timeout: Duration::from_millis(200), ..Limits::default() };
    assert!(matches!(find(&slow.uri(), soon).await, Err(Error::Unreachable(_))));
}

#[tokio::test]
async fn signing_in_gives_a_token_and_names_only_aurora() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/Users/AuthenticateByName"))
        .and(body_json(json!({"Username": "demo", "Pw": PASSWORD})))
        .respond_with(json(json!({"AccessToken": TOKEN, "ServerId": SERVER, "User": {"Name": "demo"}})))
        .mount(&server)
        .await;
    let found = |version: &str| Found { id: SERVER.into(), version: version.into() };
    let new = found("12.4.0");
    let token = sign_in(&server.uri(), &new, "demo", PASSWORD, DEVICE, Limits::default()).await;
    assert_eq!(token.as_deref(), Ok(TOKEN));
    let version = env!("CARGO_PKG_VERSION");
    let asked = server.received_requests().await.unwrap();
    assert_eq!(
        said(&asked[0]),
        format!(r#"MediaBrowser Client="Aurora", Device="Aurora", DeviceId="{DEVICE}", Version="{version}""#)
    );

    server.reset().await;
    on(&server, "/Users/AuthenticateByName", ResponseTemplate::new(401).set_body_string(PASSWORD)).await;
    let refused = sign_in(&server.uri(), &new, "demo", PASSWORD, DEVICE, Limits::default()).await;
    assert_eq!(refused, Err(Error::Auth("Wrong user name or password")));

    server.reset().await;
    let old = sign_in(&server.uri(), &found("10.9.11"), "demo", PASSWORD, DEVICE, Limits::default()).await;
    assert!(matches!(old, Err(Error::BadAddress(_))), "{old:?}");
    assert!(server.received_requests().await.unwrap().is_empty(), "no password for a server that is too old");
}

#[test]
fn versions() {
    for (version, old) in [("10.9.11", true), ("10.10.0", false), ("10.11.1", false), ("12.4.0", false), ("", false), ("9.99", true)] {
        assert_eq!(is_too_old(version), old, "{version}");
    }
}

#[test]
fn device_names_are_random() {
    let (a, b) = (new_device().unwrap(), new_device().unwrap());
    assert!(a != b && a.len() == 32 && is_plain(&a));
}

#[tokio::test]
async fn songs_come_in_pages_with_all_they_say() {
    let server = MockServer::start().await;
    Mock::given(path("/Items"))
        .and(query_param("includeItemTypes", "Audio"))
        .and(query_param("recursive", "true"))
        .and(query_param("startIndex", "400"))
        .and(query_param("limit", "200"))
        .and(header_exists("authorization"))
        .respond_with(json(json!({"Items": [item("s1")], "TotalRecordCount": 401, "StartIndex": 400})))
        .mount(&server)
        .await;
    let songs = client(&server).search_songs(400, 500).await.unwrap();
    let want = RemoteSong {
        id: "s1".into(),
        title: "Paper Boats".into(),
        artist: "Mira Vale, Tom Reed".into(),
        artists: vec!["Mira Vale".into(), "Tom Reed".into()],
        album: Some("Harbor".into()),
        album_artist: Some("Mira Vale".into()),
        duration: Some(234),
        year: Some(2019),
        genre: Some("Folk".into()),
        track_number: Some(3),
        disc_number: Some(2),
        format: Some("flac".into()),
        bitrate: Some(1058),
        sample_rate: Some(96_000),
        bit_depth: Some(24),
        size: Some(31_000_000),
        cover_id: Some("a1_t9".into()),
        replaygain_track_gain: Some(-7.5),
        replaygain_album_gain: Some(-6.25),
        mbid: Some(RECORDING.into()),
        ..RemoteSong::default()
    };
    assert_eq!(songs, [want]);
    let asked = server.received_requests().await.unwrap();
    assert!(!asked[0].url.as_str().contains(TOKEN), "the token is not in the address");
    assert!(said(&asked[0]).ends_with(&format!(r#"Token="{TOKEN}""#)));
}

#[test]
fn a_song_that_says_little_is_still_a_song() {
    let bare = song(&json!({"Id": "s2", "Container": "mov,mp4,m4a,3gp", "ImageTags": {"Primary": "t2"}})).unwrap();
    assert_eq!((bare.title.as_str(), bare.artist.as_str()), ("Unknown Title", "Unknown Artist"));
    assert_eq!((bare.format.as_deref(), bare.cover_id.as_deref()), (Some("m4a"), Some("s2_t2")));
    assert!(song(&json!({"Name": "No id"})).is_err());
    assert!(song(&json!({"Id": "../x"})).is_err());
}

#[tokio::test]
async fn a_page_that_breaks_off_is_an_error() {
    let page = |items: Value, all: u32, start: u32| json(json!({"Items": items, "TotalRecordCount": all, "StartIndex": start}));
    for (answer, ok) in [
        (page(json!([]), 2, 2), true),
        (page(json!([]), 9, 2), false),
        (page(json!([item("s1")]), 9, 0), false),
        (json(json!({"Message": "?"})), false),
        (ResponseTemplate::new(500), false),
    ] {
        let server = MockServer::start().await;
        on(&server, "/Items", answer).await;
        assert_eq!(client(&server).search_songs(2, 500).await.is_ok(), ok);
    }
}

#[tokio::test]
async fn a_refused_token_asks_for_the_sign_in_again() {
    let server = MockServer::start().await;
    Mock::given(wiremock::matchers::any()).respond_with(ResponseTemplate::new(401)).mount(&server).await;
    let c = client(&server);
    let texts = [
        c.search_songs(0, 1).await.unwrap_err(),
        c.stream("s1", None).await.unwrap_err(),
        c.cover_art("a1_t9", None).await.unwrap_err(),
        c.lyrics("s1").await.unwrap_err(),
        c.check().await.unwrap_err(),
    ];
    for e in texts {
        assert!(Error::is_sign_in_text(&e.to_string()), "{e}");
    }
}

#[tokio::test]
async fn the_original_file_with_its_range() {
    let server = MockServer::start().await;
    let part = ResponseTemplate::new(206).insert_header("content-range", "bytes 2-3/10").set_body_raw(vec![1u8; 2], "audio/flac");
    Mock::given(path("/Items/s1/File")).and(header("range", "bytes=2-3")).respond_with(part).mount(&server).await;
    let c = client(&server);
    let resp = c.stream("s1", Some("bytes=2-3")).await.unwrap();
    assert_eq!((resp.status().as_u16(), resp.bytes().await.unwrap().len()), (206, 2));
    assert_eq!(c.stream("s2", None).await.err(), Some(Error::NotFound));
    assert_eq!(c.stream("../s1", None).await.err(), Some(Error::NotFound));
    assert_eq!(server.received_requests().await.unwrap().len(), 2, "an id that is a path is not asked for");

    on(&server, "/Items/page/File", ResponseTemplate::new(200).set_body_raw("<html>", "text/html")).await;
    assert!(matches!(c.stream("page", None).await, Err(Error::NotSubsonic(_))));
    on(&server, "/Items/busy/File", ResponseTemplate::new(503)).await;
    assert_eq!(c.file("busy", None, None).await.unwrap().status().as_u16(), 503);
}

#[tokio::test]
async fn covers_and_lyrics() {
    let server = MockServer::start().await;
    Mock::given(path("/Items/a1/Images/Primary"))
        .and(query_param("tag", "t9"))
        .and(query_param("maxWidth", "160"))
        .respond_with(ResponseTemplate::new(200).set_body_raw(vec![0xFF, 0xD8, 0xFF], "image/jpeg"))
        .mount(&server)
        .await;
    let c = client(&server);
    assert_eq!(c.cover_art("a1_t9", Some(160)).await.unwrap(), ("image/jpeg".into(), vec![0xFF, 0xD8, 0xFF]));
    assert_eq!(c.cover_art("a1", None).await.err(), Some(Error::NotFound));

    let timed = json!({"Metadata": {}, "Lyrics": [{"Text": "second", "Start": 25_000_000}, {"Text": "first", "Start": 0}]});
    on(&server, "/Audio/s1/Lyrics", json(timed)).await;
    let words = c.lyrics("s1").await.unwrap().unwrap();
    let lines: Vec<_> = words.synced.iter().map(|l| (l.t_ms, l.line.as_str())).collect();
    assert_eq!(lines, [(0, "first"), (2500, "second")]);
    on(&server, "/Audio/s2/Lyrics", json(json!({"Lyrics": [{"Text": "one"}, {"Text": "two"}]}))).await;
    assert_eq!(c.lyrics("s2").await.unwrap().unwrap().plain.as_deref(), Some("one\ntwo"));
    assert_eq!(c.lyrics("s3").await, Ok(None));
}

#[test]
fn nothing_secret_is_printed() {
    let c = Client::with_limits("http://h", DEVICE, TOKEN, Limits::default()).unwrap();
    assert!(!format!("{c:?} {:?}", c.signed).contains(TOKEN));
}
