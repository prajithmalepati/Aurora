//! A source Aurora brings along, asked over the ways an add-on is asked. The one here gives what a small server has.

#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

mod common;

use std::sync::Arc;

use aurora_core::db::queries::ImportSong;
use aurora_core::db::waiting::Outside;
use aurora_server::AppState;
use aurora_server::routes::addons::AddonState;
use aurora_server::routes::sources::{self, Call, Source, Sources};
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::{Answer, get, send};
use serde_json::{Value, json};
use tokio::sync::Mutex;
use wiremock::matchers::path;
use wiremock::{Mock, MockServer, ResponseTemplate};

const ID: &str = "aurora.shelf";

/// Two songs, whose files are at `base`.
struct Shelf {
    base: String,
}

impl Source for Shelf {
    fn manifest(&self) -> Value {
        json!({"id": ID, "name": "Shelf", "version": "1.0.0", "resources": ["search", "stream"]})
    }

    fn files(&self) -> Option<&str> {
        Some(&self.base)
    }

    fn has_song(&self, id: &str) -> bool {
        id.starts_with("aB")
    }

    fn is_ready(&self) -> bool {
        true
    }

    fn refused(&self) -> sources::Refusal {
        (StatusCode::FAILED_DEPENDENCY, "The shelf is locked".to_string())
    }

    fn answer<'a>(&'a self, call: Call<'a>, _: &'a AddonState) -> sources::Answer<'a> {
        Box::pin(async move {
            let song = |id: &str, title: &str| json!({"id": id, "title": title, "artist": "A Maker", "duration": 190});
            match call {
                Call::Search { q: "nothing", .. } => Err((StatusCode::BAD_GATEWAY, "The shelf is empty".to_string())),
                Call::Search { .. } => Ok(json!({"tracks": [song("aB1", "First"), song("aB2", "Second")]})),
                Call::Stream { id, .. } => Ok(json!({"url": format!("{}/file/{id}", self.base), "format": "mp3"})),
                Call::Lyrics { .. } => Ok(json!({"lyrics": ""})),
            }
        })
    }

    fn find<'a>(&'a self, _: &'a ImportSong, _: sources::When) -> sources::Answer<'a, Outside> {
        Box::pin(async { Ok(Outside { id: "aB1".to_string(), cover: None, chosen: false }) })
    }
}

struct Fixture {
    files: MockServer,
    app: axum::Router,
    state: Arc<AppState>,
    _dir: tempfile::TempDir,
}

async fn fixture() -> Fixture {
    let files = MockServer::start().await;
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("aurora.db");
    let conn = aurora_core::db::open_and_migrate(&db_path).unwrap();
    let mut addon_state = AddonState::new();
    addon_state.sources = Sources::new(vec![Box::new(Shelf { base: files.uri() })]);
    addon_state.sources.settle(&conn).unwrap();
    aurora_core::db::queries::toggle_addon(&conn, ID, true).unwrap();
    let state = Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: Some(db_path),
        readers: Default::default(),
        addon_state: Arc::new(addon_state),
        watcher_handle: None,
        aurora_token: None,
    });
    Fixture { files, app: aurora_server::build_router(state.clone()), state, _dir: dir }
}

fn request(method: &str, uri: &str, body: Value) -> Request<Body> {
    let request = Request::builder().method(method).uri(uri).header("content-type", "application/json");
    request.body(Body::from(body.to_string())).unwrap()
}

fn tracks(answer: &Answer) -> Vec<Value> {
    answer.json()["data"]["tracks"].as_array().unwrap().clone()
}

#[tokio::test]
async fn it_is_listed_can_be_switched_off_and_stays() {
    let f = fixture().await;
    let row = &get(&f.app, "/api/addons").await.json()["data"][0];
    assert_eq!((&row["id"], &row["name"], &row["built_in"], &row["enabled"]), (&json!(ID), &json!("Shelf"), &json!(true), &json!(true)));

    let uri = format!("/api/addons/{ID}");
    assert_eq!(send(&f.app, request("DELETE", &uri, json!({}))).await.status, StatusCode::FORBIDDEN);
    assert_eq!(send(&f.app, request("PATCH", &uri, json!({"enabled": false}))).await.status, StatusCode::OK);
    // the next start
    f.state.addon_state.sources.settle(&*f.state.conn.lock().await).unwrap();
    let list = get(&f.app, "/api/addons").await.json();
    assert_eq!(list["data"].as_array().unwrap().len(), 1);
    assert_eq!(list["data"][0]["enabled"], false);
    for call in ["search?q=a", "listen/abc"] {
        assert_eq!(get(&f.app, &format!("{uri}/{call}")).await.status, StatusCode::FORBIDDEN, "{call}");
    }
}

#[tokio::test]
async fn one_that_aurora_does_not_bring_along_any_more_leaves_the_list_and_add_ons_stay() {
    let f = fixture().await;
    let conn = f.state.conn.lock().await;
    let add = |id: &str, place: &str| aurora_core::db::queries::insert_addon(&conn, id, place, None, None, "{}").unwrap();
    add("aurora.audius", "builtin:aurora.audius");
    add("x", "https://x.example");
    f.state.addon_state.sources.settle(&conn).unwrap();
    let left = aurora_core::db::queries::list_addons(&conn).unwrap();
    let mut left: Vec<&str> = left.iter().filter_map(|a| a["id"].as_str()).collect();
    left.sort_unstable();
    assert_eq!(left, [ID, "x"]);
}

#[tokio::test]
async fn a_search_that_fails_often_is_asked_again_the_next_time() {
    let f = fixture().await;
    for _ in 0..4 {
        let failed = get(&f.app, &format!("/api/addons/{ID}/search?q=nothing")).await;
        assert_eq!((failed.status, &failed.json()["detail"]), (StatusCode::BAD_GATEWAY, &json!("The shelf is empty")));
    }
    let found = get(&f.app, &format!("/api/addons/{ID}/search?q=a")).await;
    assert_eq!((found.status, tracks(&found).len()), (StatusCode::OK, 2));
}

#[tokio::test]
async fn a_song_is_heard_without_being_saved() {
    let f = fixture().await;
    Mock::given(path("/file/aB1"))
        .respond_with(
            ResponseTemplate::new(206).insert_header("content-range", "bytes 2-4/5").set_body_raw(b"cde".to_vec(), "audio/mpeg"),
        )
        .mount(&f.files)
        .await;
    let ask = Request::builder().uri(format!("/api/addons/{ID}/listen/aB1")).header("range", "bytes=2-");
    let heard = send(&f.app, ask.body(Body::empty()).unwrap()).await;
    assert_eq!((heard.status, heard.body.as_slice()), (StatusCode::PARTIAL_CONTENT, b"cde".as_slice()));
    assert_eq!(heard.header(header::CONTENT_RANGE), "bytes 2-4/5");
    let file = f.files.received_requests().await.unwrap().pop().unwrap();
    assert_eq!(file.headers.get("range").unwrap(), "bytes=2-");
    assert_eq!(get(&f.app, "/api/songs").await.json()["data"], json!([]));
}

#[tokio::test]
async fn an_add_on_somebody_added_is_heard_from_the_library_only() {
    let f = fixture().await;
    aurora_core::db::queries::insert_addon(&*f.state.conn.lock().await, "x", "http://127.0.0.1:9", None, None, "{}").unwrap();
    assert_eq!(get(&f.app, "/api/addons/x/listen/abc").await.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_saved_song_is_one_like_any_other_and_found_again() {
    let f = fixture().await;
    Mock::given(path("/file/aB1"))
        .respond_with(ResponseTemplate::new(200).set_body_raw(b"abcde".to_vec(), "audio/mpeg"))
        .mount(&f.files)
        .await;
    let body = json!({"title": "First", "artist": "A Maker", "external_id": "aB1"});
    let saved = send(&f.app, request("POST", &format!("/api/addons/{ID}/save"), body)).await;
    assert_eq!(saved.status, StatusCode::OK);
    let id = saved.json()["data"]["id"].clone();
    assert_eq!(saved.json()["data"]["source"], format!("addon:{ID}"));

    assert_eq!(get(&f.app, &format!("/api/songs/{id}/resolve")).await.json()["data"]["type"], "stream");
    assert_eq!(get(&f.app, &format!("/api/songs/{id}/remote-stream")).await.body, b"abcde");
    let found = tracks(&get(&f.app, &format!("/api/addons/{ID}/search?q=a")).await);
    assert_eq!((&found[0]["song_id"], found[1].get("song_id")), (&id, None));
}

#[tokio::test]
async fn a_cover_comes_through_aurora() {
    let f = fixture().await;
    Mock::given(path("/c1.png")).respond_with(ResponseTemplate::new(200).set_body_raw(b"picture".to_vec(), "image/png")).mount(&f.files).await;
    let ask = |file: &str| format!("/api/addons/artwork?addon={ID}&url={}/{file}", f.files.uri());
    let answer = get(&f.app, &ask("c1.png")).await;
    assert_eq!((answer.status, answer.body.as_slice()), (StatusCode::OK, b"picture".as_slice()));
    assert_eq!(get(&f.app, &ask("c2.png")).await.status, StatusCode::BAD_GATEWAY);
}
