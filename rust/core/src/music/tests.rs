//! Only local wiremock servers are contacted.

use serde_json::json;
use wiremock::matchers::{any, header_exists, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::*;

const TOKEN: &str = "0123456789abcdef";

fn at(url: &str) -> One {
    let quick = Limits { connect: Duration::from_millis(500), timeout: Duration::from_millis(500), ..Limits::default() };
    One::Jellyfin(jellyfin::Client::with_limits(url, "d1", TOKEN, quick).unwrap())
}

fn songs(id: &str) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(json!({"Items": [{"Id": id, "Name": id}], "TotalRecordCount": 1, "StartIndex": 0}))
}

async fn answering(answer: ResponseTemplate) -> MockServer {
    let server = MockServer::start().await;
    Mock::given(any()).respond_with(answer).mount(&server).await;
    server
}

async fn asked(server: &MockServer) -> usize {
    server.received_requests().await.unwrap().len()
}

async fn who(music: &Music) -> Result<String, Error> {
    Ok(music.search_songs(0, 1).await?.remove(0).id)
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
    assert_eq!(asked(&second).await, 0);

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
    assert_eq!((asked(&first).await, asked(&second).await), (1, 3));

    // the time is over
    let key = format!("{} {}", first.uri(), second.uri());
    second_first().insert(key.clone(), Instant::now());
    assert_eq!(who(&music).await.as_deref(), Ok("second"));
    assert_eq!(asked(&first).await, 2);

    // while the second goes first and is silent, the first is asked, and goes first again
    first.reset().await;
    second.reset().await;
    Mock::given(any()).respond_with(songs("first")).mount(&first).await;
    Mock::given(any()).respond_with(songs("late").set_delay(Duration::from_secs(5))).mount(&second).await;
    assert_eq!(who(&music).await.as_deref(), Ok("first"));
    assert!(!second_first().contains_key(&key));
}

#[tokio::test]
async fn a_jellyfin_server_is_the_same_by_its_id_and_only_then_gets_the_token() {
    let server = MockServer::start().await;
    let info = json!({"ProductName": "Jellyfin Server", "Version": "10.10.7", "Id": "e1"});
    Mock::given(path("/System/Info/Public")).respond_with(ResponseTemplate::new(200).set_body_json(info)).mount(&server).await;
    Mock::given(path("/Users/Me")).respond_with(ResponseTemplate::new(200).set_body_json(json!({}))).mount(&server).await;
    let one = at(&server.uri());
    assert_eq!(one.is_the_same(Some("e2"), &[]).await, Ok(false));
    let sent = server.received_requests().await.unwrap();
    assert!(sent.iter().all(|r| r.headers.get("authorization").is_none()));
    assert_eq!(one.is_the_same(Some("e1"), &[]).await, Ok(true));

    server.reset().await;
    let info = json!({"ProductName": "Jellyfin Server", "Version": "10.10.7", "Id": "e1"});
    Mock::given(path("/System/Info/Public")).respond_with(ResponseTemplate::new(200).set_body_json(info)).mount(&server).await;
    Mock::given(header_exists("authorization")).respond_with(ResponseTemplate::new(401)).mount(&server).await;
    assert!(matches!(one.is_the_same(Some("e1"), &[]).await, Err(Error::Auth(_))));
}
