use serde_json::{Value, json};
use wiremock::matchers::{path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::sync::Pager;
use super::*;

fn ok(mut body: Value) -> ResponseTemplate {
    let mut r = json!({"status": "ok", "version": "1.16.1"});
    r.as_object_mut().unwrap().append(body.as_object_mut().unwrap());
    ResponseTemplate::new(200).set_body_json(json!({"subsonic-response": r}))
}

fn failed(code: i64) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(json!({"subsonic-response": {
        "status": "failed", "version": "1.16.1", "error": {"code": code, "message": "x"}}}))
}

fn songs(ids: &[&str]) -> Value {
    ids.iter().map(|id| json!({"id": id, "title": id, "isDir": false})).collect()
}

async fn search(server: &MockServer, offset: usize, answer: ResponseTemplate) {
    Mock::given(path("/rest/search3"))
        .and(query_param("songOffset", offset.to_string()))
        .respond_with(answer)
        .mount(server)
        .await;
}

fn page(ids: &[&str]) -> ResponseTemplate {
    ok(json!({"searchResult3": {"song": songs(ids)}}))
}

async fn albums(server: &MockServer, offset: usize, ids: &[&str]) {
    let list: Value = ids.iter().map(|id| json!({"id": id})).collect();
    Mock::given(path("/rest/getAlbumList2"))
        .and(query_param("offset", offset.to_string()))
        .respond_with(ok(json!({"albumList2": {"album": list}})))
        .mount(server)
        .await;
}

async fn album(server: &MockServer, id: &str, answer: ResponseTemplate) {
    Mock::given(path("/rest/getAlbum")).and(query_param("id", id)).respond_with(answer).mount(server).await;
}

fn with_songs(ids: &[&str]) -> ResponseTemplate {
    ok(json!({"album": {"id": "x", "song": songs(ids)}}))
}

async fn walk(server: &MockServer) -> Result<(Vec<String>, bool), Error> {
    let cred = Credential::Password { username: "u".into(), password: "p".into() };
    let client = Client::new(&server.uri(), cred).unwrap();
    let mut pager = Pager::new(&client);
    let mut ids = Vec::new();
    while let Some(batch) = pager.next().await? {
        ids.extend(batch.into_iter().map(|s| s.id));
    }
    assert_eq!(pager.seen().len(), ids.len());
    Ok((ids, pager.complete()))
}

fn strings(ids: &[&str]) -> Vec<String> {
    ids.iter().map(|s| s.to_string()).collect()
}

#[tokio::test]
async fn search_is_paged_until_an_empty_page() {
    let server = MockServer::start().await;
    // A server may give fewer than asked for.
    search(&server, 0, page(&["1", "2"])).await;
    search(&server, 2, page(&["3"])).await;
    search(&server, 3, page(&[])).await;
    assert_eq!(walk(&server).await.unwrap(), (strings(&["1", "2", "3"]), true));
}

#[tokio::test]
async fn an_empty_or_rejected_search_falls_back_to_albums() {
    for first in [page(&[]), failed(10)] {
        let server = MockServer::start().await;
        search(&server, 0, first).await;
        albums(&server, 0, &["a", "b"]).await;
        albums(&server, 2, &[]).await;
        album(&server, "a", with_songs(&["1", "2"])).await;
        album(&server, "b", with_songs(&["2", "3"])).await;
        assert_eq!(walk(&server).await.unwrap(), (strings(&["1", "2", "3"]), true));
    }
}

#[tokio::test]
async fn a_repeated_search_page_falls_back_to_albums() {
    let server = MockServer::start().await;
    Mock::given(path("/rest/search3")).respond_with(page(&["1", "2"])).mount(&server).await;
    albums(&server, 0, &["a"]).await;
    albums(&server, 1, &[]).await;
    album(&server, "a", with_songs(&["1", "2", "3"])).await;
    assert_eq!(walk(&server).await.unwrap(), (strings(&["1", "2", "3"]), true));
}

#[tokio::test]
async fn an_album_that_cannot_be_read_leaves_the_pass_incomplete() {
    let server = MockServer::start().await;
    search(&server, 0, page(&[])).await;
    albums(&server, 0, &["gone", "a"]).await;
    albums(&server, 2, &[]).await;
    album(&server, "gone", failed(70)).await;
    album(&server, "a", with_songs(&["1"])).await;
    assert_eq!(walk(&server).await.unwrap(), (strings(&["1"]), false));
}

#[tokio::test]
async fn an_album_list_that_ignores_the_offset_ends_incomplete() {
    let server = MockServer::start().await;
    search(&server, 0, page(&[])).await;
    Mock::given(path("/rest/getAlbumList2"))
        .respond_with(ok(json!({"albumList2": {"album": [{"id": "a"}]}})))
        .mount(&server)
        .await;
    album(&server, "a", with_songs(&["1"])).await;
    assert_eq!(walk(&server).await.unwrap(), (strings(&["1"]), false));
}

#[tokio::test]
async fn a_failure_part_way_is_an_error() {
    let server = MockServer::start().await;
    search(&server, 0, page(&["1"])).await;
    search(&server, 1, ResponseTemplate::new(500)).await;
    assert_eq!(walk(&server).await, Err(Error::Server(500)));

    server.reset().await;
    search(&server, 0, failed(40)).await;
    assert!(matches!(walk(&server).await, Err(Error::Auth(_))), "no fallback for a bad sign-in");
}
