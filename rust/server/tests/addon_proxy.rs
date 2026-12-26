//! What add-ons answer and how it is taken. Only stand-ins on this machine are contacted.

mod common;

use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use aurora_core::db::queries;
use aurora_server::AppState;
use common::{Answer, app_with, get, send};

async fn register(state: &AppState, base_url: &str, manifest: Value) {
    queries::insert_addon(&*state.conn.lock().await, "x", base_url, None, None, &manifest.to_string()).unwrap();
}

async fn fail_count(app: &axum::Router) -> i64 {
    get(app, "/api/addons").await.json()["data"][0]["fail_count"].as_i64().unwrap()
}

async fn post(app: &axum::Router, uri: &str, body: Value) -> Answer {
    let request = Request::builder()
        .method("POST")
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    send(app, request).await
}

async fn answers(addon: &MockServer, at: &str, body: Value) {
    Mock::given(method("GET"))
        .and(path(at))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .mount(addon)
        .await;
}

/// An add-on that sends `head` and then keeps the line open.
async fn holding(head: &'static str) -> (String, tokio::sync::mpsc::Receiver<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let (sent, received) = tokio::sync::mpsc::channel(1);
    tokio::spawn(async move {
        let (mut line, _) = listener.accept().await.unwrap();
        let _ = line.read(&mut [0u8; 4096]).await;
        line.write_all(head.as_bytes()).await.unwrap();
        let _ = sent.send(()).await;
        tokio::time::sleep(Duration::from_secs(60)).await;
    });
    (base, received)
}

#[tokio::test]
async fn a_slow_answer_does_not_hold_up_the_library() {
    let (base, mut sent) = holding("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 50\r\n\r\n{").await;
    let (app, state, _dir) = app_with(None);
    register(&state, &base, json!({})).await;
    let search = tokio::spawn({
        let app = app.clone();
        async move { get(&app, "/api/addons/x/search?q=boats").await.status }
    });
    sent.recv().await.unwrap();
    // time for the headers to be read
    tokio::time::sleep(Duration::from_millis(200)).await;
    let songs = tokio::time::timeout(Duration::from_secs(1), get(&app, "/api/songs")).await;
    assert_eq!(songs.expect("the library waits for the add-on").status, StatusCode::OK);
    assert!(!search.is_finished());
    search.abort();
}

#[tokio::test]
async fn a_broken_answer_counts_as_a_failure_and_a_whole_one_clears_it() {
    let addon = MockServer::start().await;
    Mock::given(path("/search"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{"))
        .up_to_n_times(1)
        .mount(&addon)
        .await;
    answers(&addon, "/search", json!({"tracks": []})).await;
    let (app, state, _dir) = app_with(None);
    register(&state, &addon.uri(), json!({})).await;
    assert_eq!(get(&app, "/api/addons/x/search?q=a").await.status, StatusCode::BAD_GATEWAY);
    assert_eq!(fail_count(&app).await, 1);
    assert_eq!(get(&app, "/api/addons/x/search?q=a").await.status, StatusCode::OK);
    assert_eq!(fail_count(&app).await, 0);
}

#[tokio::test]
async fn an_error_never_holds_the_address_that_was_asked() {
    let (app, state, _dir) = app_with(None);
    // nobody is at home there any more
    let gone = {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        format!("http://{}/key-SECRET-9", listener.local_addr().unwrap())
    };
    register(&state, &gone, json!({})).await;
    let failed = get(&app, "/api/addons/x/search?q=boats").await;
    assert_eq!(failed.status, StatusCode::BAD_GATEWAY);
    assert!(!failed.text().contains("SECRET"), "{}", failed.text());
    let failed = post(&app, "/api/addons", json!({"base_url": format!("{gone}/other")})).await;
    assert_eq!(failed.status, StatusCode::BAD_GATEWAY);
    assert!(!failed.text().contains("SECRET"), "{}", failed.text());

    // the line breaks in the middle of an answer
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/key-SECRET-9", listener.local_addr().unwrap());
    tokio::spawn(async move {
        let (mut line, _) = listener.accept().await.unwrap();
        let _ = line.read(&mut [0u8; 4096]).await;
        line.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 50\r\n\r\n{").await.unwrap();
    });
    let failed = post(&app, "/api/addons", json!({"base_url": base})).await;
    assert_eq!(failed.status, StatusCode::BAD_GATEWAY);
    assert!(!failed.text().contains("SECRET"), "{}", failed.text());
}
