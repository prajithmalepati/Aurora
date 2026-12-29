//! The sources Aurora brings along, asked of a small server that answers as Audius does.

#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

mod common;

use std::sync::Arc;

use aurora_server::AppState;
use aurora_server::routes::addons::AddonState;
use aurora_server::routes::sources::{Audius, Sources};
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::{Answer, get, send};
use serde_json::{Value, json};
use tokio::sync::Mutex;
use wiremock::matchers::{path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

const ID: &str = "aurora.audius";

struct Fixture {
    audius: MockServer,
    app: axum::Router,
    state: Arc<AppState>,
    _dir: tempfile::TempDir,
}

async fn fixture() -> Fixture {
    let audius = MockServer::start().await;
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("aurora.db");
    let conn = aurora_core::db::open_and_migrate(&db_path).unwrap();
    let mut addon_state = AddonState::new();
    addon_state.sources = Sources::new(vec![Box::new(Audius::at(&audius.uri()))]);
    addon_state.sources.settle(&conn).unwrap();
    let state = Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: Some(db_path),
        readers: Default::default(),
        addon_state: Arc::new(addon_state),
        watcher_handle: None,
        aurora_token: None,
    });
    Fixture { audius, app: aurora_server::build_router(state.clone()), state, _dir: dir }
}

/// A song as Audius gives it, shortened.
fn song(id: &str, title: &str, may_be_heard: bool) -> Value {
    json!({
        "id": id,
        "title": title,
        "duration": 190,
        "genre": "Electronic",
        "isrc": null,
        "is_delete": false,
        "is_stream_gated": !may_be_heard,
        "access": {"stream": may_be_heard, "download": may_be_heard},
        "album_backlink": {"playlist_id": 7, "playlist_name": "Of Eleven Leaves"},
        "artwork": {
            "150x150": "https://node.example/content/c1/150x150.jpg",
            "480x480": "https://node.example/content/c1/480x480.jpg",
            "mirrors": ["https://other.example"],
        },
        "user": {"id": "u1", "name": "A Maker", "handle": "maker"},
    })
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
    let list = get(&f.app, "/api/addons").await.json();
    let row = &list["data"][0];
    assert_eq!((&row["id"], &row["name"], &row["built_in"], &row["enabled"]), (&json!(ID), &json!("Audius"), &json!(true), &json!(true)));
    assert!(row["genres"].as_array().unwrap().contains(&json!("Hip-Hop/Rap")));

    assert_eq!(row["links"][0], json!({"name": "Privacy policy", "url": "https://audius.co/legal/privacy-policy"}));

    let uri = format!("/api/addons/{ID}");
    assert_eq!(send(&f.app, request("DELETE", &uri, json!({}))).await.status, StatusCode::FORBIDDEN);
    assert_eq!(send(&f.app, request("PATCH", &uri, json!({"enabled": false}))).await.status, StatusCode::OK);
    // the next start
    f.state.addon_state.sources.settle(&*f.state.conn.lock().await).unwrap();
    let list = get(&f.app, "/api/addons").await.json();
    assert_eq!(list["data"].as_array().unwrap().len(), 1);
    assert_eq!(list["data"][0]["enabled"], false);
    for call in ["search?q=a", "popular", "listen/abc"] {
        assert_eq!(get(&f.app, &format!("{uri}/{call}")).await.status, StatusCode::FORBIDDEN, "{call}");
    }
    assert!(f.audius.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn search_gives_songs_as_an_add_on_does_without_those_not_everybody_may_hear() {
    let f = fixture().await;
    let mut reserved = song("aB4", "For another app", true);
    reserved["allowed_api_keys"] = json!(["its key"]);
    Mock::given(path("/tracks/search"))
        .and(query_param("query", "eleven & more"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"data": [
            song("aB1", " First ", true), song("aB2", "Paid", false), reserved, {"id": "aB3", "title": "No maker"},
        ]})))
        .mount(&f.audius)
        .await;
    let answer = get(&f.app, &format!("/api/addons/{ID}/search?q=eleven%20%26%20more")).await;
    assert_eq!(answer.status, StatusCode::OK);
    assert_eq!(answer.json()["meta"]["addon_id"], ID);
    assert_eq!(tracks(&answer), [json!({
        "id": "aB1", "title": "First", "artist": "A Maker", "album": "Of Eleven Leaves", "duration": 190,
        "artworkURL": "https://node.example/content/c1/480x480.jpg#https://other.example", "format": "mp3", "isrc": null,
    })]);
}

#[tokio::test]
async fn what_is_popular_is_asked_for_in_all_genres_or_one() {
    let f = fixture().await;
    Mock::given(path("/tracks/trending"))
        .and(query_param("genre", "Hip-Hop/Rap"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"data": [song("rap", "One", true)]})))
        .mount(&f.audius)
        .await;
    Mock::given(path("/tracks/trending"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"data": [song("all", "All", true)]})))
        .with_priority(9)
        .mount(&f.audius)
        .await;
    let popular = format!("/api/addons/{ID}/popular");
    assert_eq!(tracks(&get(&f.app, &popular).await)[0]["id"], "all");
    assert_eq!(tracks(&get(&f.app, &format!("{popular}?genre=Hip-Hop%2FRap")).await)[0]["id"], "rap");
}

#[tokio::test]
async fn a_service_that_is_down_is_asked_again_as_soon_as_it_is_back() {
    let f = fixture().await;
    let popular = format!("/api/addons/{ID}/popular");
    Mock::given(path("/tracks/trending")).respond_with(ResponseTemplate::new(500)).up_to_n_times(4).mount(&f.audius).await;
    for _ in 0..4 {
        assert_eq!(get(&f.app, &popular).await.status, StatusCode::BAD_GATEWAY);
    }
    Mock::given(path("/tracks/trending"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"data": []})))
        .mount(&f.audius)
        .await;
    assert_eq!(get(&f.app, &popular).await.status, StatusCode::OK);
}

#[tokio::test]
async fn a_song_is_heard_without_being_saved() {
    let f = fixture().await;
    Mock::given(path("/tracks/aB1/stream"))
        .respond_with(ResponseTemplate::new(302).insert_header("location", format!("{}/file", f.audius.uri())))
        .mount(&f.audius)
        .await;
    Mock::given(path("/file"))
        .respond_with(
            ResponseTemplate::new(206).insert_header("content-range", "bytes 2-4/5").set_body_raw(b"cde".to_vec(), "audio/mpeg"),
        )
        .mount(&f.audius)
        .await;
    let ask = Request::builder().uri(format!("/api/addons/{ID}/listen/aB1")).header("range", "bytes=2-");
    let heard = send(&f.app, ask.body(Body::empty()).unwrap()).await;
    assert_eq!((heard.status, heard.body.as_slice()), (StatusCode::PARTIAL_CONTENT, b"cde".as_slice()));
    assert_eq!(heard.header(header::CONTENT_RANGE), "bytes 2-4/5");
    let file = f.audius.received_requests().await.unwrap().pop().unwrap();
    assert_eq!(file.headers.get("range").unwrap(), "bytes=2-");
    assert_eq!(get(&f.app, "/api/songs").await.json()["data"], json!([]));

    let bad = get(&f.app, &format!("/api/addons/{ID}/listen/..%2Fusers")).await;
    assert_eq!(bad.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn an_add_on_somebody_added_has_neither() {
    let f = fixture().await;
    aurora_core::db::queries::insert_addon(&*f.state.conn.lock().await, "x", "http://127.0.0.1:9", None, None, "{}").unwrap();
    for call in ["popular", "listen/abc"] {
        assert_eq!(get(&f.app, &format!("/api/addons/x/{call}")).await.status, StatusCode::NOT_FOUND, "{call}");
    }
}

#[tokio::test]
async fn a_saved_song_is_one_like_any_other_and_found_again() {
    let f = fixture().await;
    Mock::given(path("/tracks/trending"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"data": [song("aB1", "First", true), song("aB2", "Second", true)]})))
        .mount(&f.audius)
        .await;
    Mock::given(path("/tracks/aB1/stream"))
        .respond_with(ResponseTemplate::new(200).set_body_raw(b"abcde".to_vec(), "audio/mpeg"))
        .mount(&f.audius)
        .await;
    let body = json!({"title": "First", "artist": "A Maker", "external_id": "aB1"});
    let saved = send(&f.app, request("POST", &format!("/api/addons/{ID}/save"), body)).await;
    assert_eq!(saved.status, StatusCode::OK);
    let id = saved.json()["data"]["id"].clone();
    assert_eq!(saved.json()["data"]["source"], format!("addon:{ID}"));

    assert_eq!(get(&f.app, &format!("/api/songs/{id}/resolve")).await.json()["data"]["type"], "stream");
    assert_eq!(get(&f.app, &format!("/api/songs/{id}/remote-stream")).await.body, b"abcde");
    let popular = tracks(&get(&f.app, &format!("/api/addons/{ID}/popular")).await);
    assert_eq!((&popular[0]["song_id"], popular[1].get("song_id")), (&id, None));
}

#[tokio::test]
async fn a_cover_comes_from_the_next_host_that_has_it() {
    let f = fixture().await;
    let png = || ResponseTemplate::new(200).set_body_raw(b"picture".to_vec(), "image/png");
    Mock::given(path("/content/c1.png")).respond_with(ResponseTemplate::new(502)).mount(&f.audius).await;
    Mock::given(path("/slow/c2.png")).respond_with(png().set_delay(std::time::Duration::from_secs(20))).mount(&f.audius).await;
    Mock::given(path("/second/content/c1.png")).respond_with(png()).mount(&f.audius).await;
    Mock::given(path("/second/slow/c2.png")).respond_with(png()).mount(&f.audius).await;
    let base = f.audius.uri();
    let ask = |file: &str| format!("/api/addons/artwork?addon={ID}&url={base}/{file}%23{base}/none,{base}/second");
    for file in ["content/c1.png", "slow/c2.png"] {
        let answer = get(&f.app, &ask(file)).await;
        assert_eq!((answer.status, answer.body.as_slice()), (StatusCode::OK, b"picture".as_slice()), "{file}");
    }
    assert_eq!(get(&f.app, &format!("/api/addons/artwork?addon={ID}&url={base}/content/c1.png")).await.status, StatusCode::BAD_GATEWAY);
}
