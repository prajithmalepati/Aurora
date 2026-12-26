//! Only local wiremock servers are contacted.

use serde_json::json;
use wiremock::matchers::{any, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::*;

const TOKEN: &str = "0123456789abcdef";
const INFO: &str = "/System/Info/Public";

fn at(url: &str) -> One {
    let quick = Limits { connect: Duration::from_millis(500), timeout: Duration::from_millis(500), ..Limits::default() };
    One::Jellyfin(jellyfin::Client::with_limits(url, "e1", "d1", TOKEN, quick).unwrap())
}

fn songs(id: &str) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(json!({"Items": [{"Id": id, "Name": id}], "TotalRecordCount": 1, "StartIndex": 0}))
}

async fn is(server: &MockServer, id: &str) {
    let info = json!({"ProductName": "Jellyfin Server", "Version": "10.10.7", "Id": id});
    Mock::given(path(INFO)).respond_with(ResponseTemplate::new(200).set_body_json(info)).mount(server).await;
}

async fn answering(answer: ResponseTemplate) -> MockServer {
    let server = MockServer::start().await;
    is(&server, "e1").await;
    Mock::given(any()).respond_with(answer).mount(&server).await;
    server
}

/// Requests with a sign-in, and questions for the id.
async fn asked(server: &MockServer) -> (usize, usize) {
    let all = server.received_requests().await.unwrap();
    let signed = all.iter().filter(|r| r.headers.contains_key("authorization")).count();
    (signed, all.iter().filter(|r| r.url.path() == INFO).count())
}

async fn who(music: &Music) -> Result<String, Error> {
    Ok(music.search_songs(0, 1).await?.songs.remove(0).id)
}

/// Nobody answers here in time.
async fn silent() -> MockServer {
    answering(songs("late").set_delay(Duration::from_secs(5))).await
}

#[tokio::test]
async fn the_second_address_is_asked_only_when_nobody_answers_at_the_first() {
    let second = answering(songs("second")).await;
    for (status, want) in [
        (401, Error::Auth("The server refused the sign-in")),
        (404, Error::NotFound),
        (500, Error::Server(500)),
    ] {
        let first = answering(ResponseTemplate::new(status)).await;
        let music = Music::new(at(&first.uri()), Some(at(&second.uri())));
        assert_eq!(who(&music).await, Err(want));
    }
    let first = answering(songs("first")).await;
    let music = Music::new(at(&first.uri()), Some(at(&second.uri())));
    assert_eq!(who(&music).await.as_deref(), Ok("first"));
    assert_eq!(asked(&second).await, (0, 0));

    // no connection
    let music = Music::new(at("http://127.0.0.1:1"), Some(at(&second.uri())));
    assert_eq!(who(&music).await.as_deref(), Ok("second"));
    let alone = Music::new(at("http://127.0.0.1:1"), None);
    assert!(who(&alone).await.is_err());
}

#[tokio::test]
async fn the_one_that_answered_goes_first_for_five_minutes() {
    assert_eq!(HOLD, Duration::from_secs(300));
    let (first, second) = (silent().await, answering(songs("second")).await);
    let music = Music::new(at(&first.uri()), Some(at(&second.uri())));
    for _ in 0..3 {
        assert_eq!(who(&music).await.as_deref(), Ok("second"));
    }
    assert_eq!((asked(&first).await, asked(&second).await), ((1, 0), (3, 1)), "its id is asked for once");

    // the time is over
    let key = format!("{} {}", first.uri(), second.uri());
    second_first().insert(key.clone(), Instant::now());
    assert_eq!(who(&music).await.as_deref(), Ok("second"));
    assert_eq!((asked(&first).await, asked(&second).await), ((2, 0), (4, 2)));

    // while the second goes first and is silent, the first is asked, and goes first again
    first.reset().await;
    second.reset().await;
    is(&first, "e1").await;
    Mock::given(any()).respond_with(songs("first")).mount(&first).await;
    Mock::given(any()).respond_with(songs("late").set_delay(Duration::from_secs(5))).mount(&second).await;
    assert_eq!(who(&music).await.as_deref(), Ok("first"));
    assert!(!second_first().contains_key(&key));
}

#[tokio::test]
async fn another_server_at_the_other_address_does_not_get_the_token() {
    let stranger = MockServer::start().await;
    is(&stranger, "e2").await;
    Mock::given(any()).respond_with(songs("stranger")).mount(&stranger).await;
    let music = Music::new(at("http://127.0.0.1:1"), Some(at(&stranger.uri())));
    assert!(matches!(who(&music).await, Err(Error::Unreachable(_))));
    assert_eq!(asked(&stranger).await, (0, 1));
    assert!(music.sign_out().await.is_err());
    assert_eq!(asked(&stranger).await.0, 0);
}

/// Answers each connection with these bytes, whatever is asked.
fn saying(bytes: &'static [u8]) -> String {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("https://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for socket in listener.incoming() {
            let Ok(mut socket) = socket else { return };
            let _ = socket.read(&mut [0; 4096]);
            let _ = socket.write_all(bytes);
            // until the other side has read it and goes
            let _ = socket.read(&mut [0; 16]);
        }
    });
    address
}

#[tokio::test]
async fn a_failed_secure_connection_is_an_answer() {
    let second = answering(songs("second")).await;
    // a TLS alert (handshake failure), and no TLS at all
    for bytes in [&b"\x15\x03\x03\x00\x02\x02\x28"[..], b"HTTP/1.1 400 Bad Request\r\n\r\n"] {
        let music = Music::new(at(&saying(bytes)), Some(at(&second.uri())));
        let said = who(&music).await.unwrap_err();
        assert!(said.to_string().contains("certificate"), "{said}");
        assert!(!said.is_silence() && said.is_transport());
    }
    assert_eq!(asked(&second).await, (0, 0));
}
