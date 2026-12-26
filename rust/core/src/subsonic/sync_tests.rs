use serde_json::{Value, json};
use wiremock::matchers::{path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::sync::{Bounds, Pager};
use super::*;
use crate::music::Music;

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
    let client = Music::from(Client::new(&server.uri(), cred).unwrap());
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
async fn pages_with_videos_do_not_end_the_walk() {
    let video = |id: &str| json!({"id": id, "title": id, "isVideo": true});
    let listing = |list: Value| ok(json!({"searchResult3": {"song": list}}));
    let server = MockServer::start().await;
    search(&server, 0, listing(json!([{"id": "1", "title": "1"}, video("v1")]))).await;
    search(&server, 2, listing(json!([video("v2"), video("v3")]))).await;
    search(&server, 4, page(&["2"])).await;
    search(&server, 5, page(&[])).await;
    assert_eq!(walk(&server).await.unwrap(), (strings(&["1", "2"]), true));
}

#[tokio::test]
async fn a_song_list_that_is_none_is_an_error() {
    let server = MockServer::start().await;
    search(&server, 0, page(&["1"])).await;
    search(&server, 1, ok(json!({"searchResult3": {"song": {"id": "2", "title": "2"}}}))).await;
    assert!(matches!(walk(&server).await, Err(Error::NotSubsonic(_))));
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

// ── A server that does not end ──

use std::time::Duration;
use wiremock::Request;

const ENDLESS: Error = Error::NotSubsonic("its song list does not end");

/// An album list with `per_page` ids never given before at every offset.
async fn endless_albums(server: &MockServer, per_page: usize) {
    search(server, 0, page(&[])).await;
    Mock::given(path("/rest/getAlbumList2"))
        .respond_with(move |req: &Request| {
            let offset = req.url.query_pairs().find(|(k, _)| k == "offset").unwrap().1.into_owned();
            let list: Value = (0..per_page).map(|i| json!({"id": format!("{offset}-{i}")})).collect();
            ok(json!({"albumList2": {"album": list}}))
        })
        .mount(server)
        .await;
}

/// The error a bounded walk ends with, and the requests it made.
async fn walk_bounded(server: &MockServer, bounds: Bounds) -> (Option<Error>, usize) {
    let cred = Credential::Password { username: "u".into(), password: "p".into() };
    let client = Music::from(Client::new(&server.uri(), cred).unwrap());
    let mut pager = Pager::with_bounds(&client, bounds);
    let walk = async {
        loop {
            match pager.next().await {
                Ok(Some(_)) => {}
                Ok(None) => break None,
                Err(e) => break Some(e),
            }
        }
    };
    let out = tokio::time::timeout(Duration::from_secs(5), walk).await.expect("the walk did not end");
    (out, server.received_requests().await.unwrap().len())
}

#[tokio::test]
async fn endless_new_albums_end_in_an_error() {
    let server = MockServer::start().await;
    endless_albums(&server, 5).await;
    Mock::given(path("/rest/getAlbum")).respond_with(with_songs(&["1"])).mount(&server).await;
    let bounds = Bounds { albums: 12, ..Bounds::default() };
    let (err, requests) = walk_bounded(&server, bounds).await;
    assert_eq!(err, Some(ENDLESS));
    assert!(requests <= 16, "{requests}");
}

#[tokio::test]
async fn albums_without_songs_cannot_keep_a_walk_alive() {
    let server = MockServer::start().await;
    endless_albums(&server, 5).await;
    Mock::given(path("/rest/getAlbum")).respond_with(with_songs(&[])).mount(&server).await;
    let bounds = Bounds { requests: 30, ..Bounds::default() };
    assert_eq!(walk_bounded(&server, bounds).await, (Some(ENDLESS), 30));
}

#[tokio::test]
async fn endless_new_songs_end_in_an_error() {
    let server = MockServer::start().await;
    Mock::given(path("/rest/search3"))
        .respond_with(|req: &Request| {
            let at = req.url.query_pairs().find(|(k, _)| k == "songOffset").unwrap().1.into_owned();
            page(&[&at])
        })
        .mount(&server)
        .await;
    let bounds = Bounds { songs: 10, ..Bounds::default() };
    let (err, requests) = walk_bounded(&server, bounds).await;
    assert_eq!(err, Some(ENDLESS));
    assert!(requests <= 11, "{requests}");
}

#[tokio::test]
async fn an_over_long_id_from_the_server_is_an_error() {
    let long = "x".repeat(513);
    let fits = "x".repeat(512);
    let too_long = Error::NotSubsonic("it gave an id that is too long");
    let cred = || Credential::Password { username: "u".into(), password: "p".into() };
    for (id, want) in [(&fits, None), (&long, Some(too_long))] {
        let server = MockServer::start().await;
        let song_id = json!({"searchResult3": {"song": [{"id": id, "title": "t"}]}});
        let cover_id = json!({"searchResult3": {"song": [{"id": "1", "title": "t", "coverArt": id}]}});
        let client = Client::new(&server.uri(), cred()).unwrap();
        for body in [song_id, cover_id] {
            server.reset().await;
            search(&server, 0, ok(body)).await;
            assert_eq!(client.search_songs(0, 500).await.err(), want);
        }
        albums(&server, 0, &[id]).await;
        assert_eq!(client.album_ids(0, 500).await.err(), want);
    }
}
