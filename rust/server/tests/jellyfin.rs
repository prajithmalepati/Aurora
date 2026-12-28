//! A Jellyfin server of the user's, and a second address for any music server.
//! Only local wiremock servers are contacted.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

mod common;

use std::time::Duration;

use aurora_core::db::servers;
use aurora_core::scrobble::secrets::{self, ServerSecret};
use aurora_core::subsonic::RemoteSong;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::*;
use serde_json::{Value, json};
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

const TOKEN: &str = "0123456789abcdef0123456789abcdef";
const NEW_TOKEN: &str = "fedcba9876543210fedcba9876543210";

async fn ask(app: &axum::Router, verb: &str, uri: &str, body: Value) -> Answer {
    let req = Request::builder().method(verb).uri(uri).header(header::CONTENT_TYPE, "application/json");
    send(app, req.body(Body::from(body.to_string())).unwrap()).await
}

fn json_answer(body: Value) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(body)
}

async fn on(server: &MockServer, at: &str, answer: ResponseTemplate) {
    Mock::given(path(at)).respond_with(answer).mount(server).await;
}

/// What a Jellyfin server with one song says.
async fn answers(server: &MockServer, id: &str, token: &str) {
    let info = json!({"ProductName": "Jellyfin Server", "Version": "10.10.7", "Id": id, "ServerName": "attic"});
    on(server, "/System/Info/Public", json_answer(info)).await;
    on(server, "/Users/AuthenticateByName", json_answer(json!({"AccessToken": token, "ServerId": id}))).await;
    on(server, "/Users/Me", json_answer(json!({"Name": "demo"}))).await;
    on(server, "/Sessions/Logout", ResponseTemplate::new(204)).await;
    let song = json!({"Id": "s1", "Name": "Paper Boats", "Artists": ["Mira Vale"], "Container": "flac"});
    for (start, items) in [("0", json!([song])), ("1", json!([]))] {
        let at = start.parse::<u32>().unwrap();
        Mock::given(path("/Items"))
            .and(query_param("startIndex", start))
            .respond_with(json_answer(json!({"Items": items, "TotalRecordCount": 1, "StartIndex": at})))
            .mount(server)
            .await;
    }
    let audio = ResponseTemplate::new(200).set_body_raw(vec![7u8; 10], "audio/flac");
    on(server, "/Items/s1/File", audio).await;
}

fn login(server: &MockServer) -> Value {
    json!({"url": format!("{}/", server.uri()), "username": "demo", "password": PASSWORD})
}

/// Library with one Jellyfin server added and read.
async fn added() -> Fixture {
    let server = MockServer::start().await;
    answers(&server, "e1", TOKEN).await;
    let (app, state, dir) = app_with(None);
    let a = ask(&app, "POST", "/api/servers", login(&server)).await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.text());
    let read = ask(&app, "POST", "/api/servers/1/sync", json!({})).await;
    assert!(read.text().contains(r#""added":1"#), "{}", read.text());
    Fixture { server, app, state, dir }
}

/// The form for a second address, with the password typed again.
fn second(url: impl Into<String>) -> Value {
    json!({"url": url.into(), "password": PASSWORD})
}

fn sent_a_sign_in(r: &wiremock::Request) -> bool {
    r.headers.contains_key("authorization") || r.url.path().starts_with("/rest")
}

fn kept(f: &Fixture) -> ServerSecret {
    secrets::load(&secrets::path_for(f.state.db_path.as_deref().unwrap())).servers["1"].clone()
}

async fn row(f: &Fixture) -> Value {
    get(&f.app, "/api/servers").await.json()["data"][0].clone()
}

fn device_of(request: &wiremock::Request) -> String {
    let said = request.headers["authorization"].to_str().unwrap();
    said.split("DeviceId=\"").nth(1).unwrap().split('"').next().unwrap().to_string()
}

/// The tokens that were signed out, once there are `n`.
async fn signed_out(server: &MockServer, n: usize) -> Vec<String> {
    for _ in 0..100 {
        let all = server.received_requests().await.unwrap();
        let out: Vec<String> = all
            .iter()
            .filter(|r| r.url.path() == "/Sessions/Logout")
            .map(|r| r.headers["authorization"].to_str().unwrap().split("Token=\"").nth(1).unwrap().trim_end_matches('"').into())
            .collect();
        if out.len() >= n {
            return out;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("nobody was signed out");
}

#[tokio::test]
async fn jellyfin_is_found_out_and_only_its_token_is_kept() {
    let f = added().await;
    let shown = row(&f).await;
    assert_eq!((&shown["kind"], &shown["username"], &shown["song_count"]), (&json!("jellyfin"), &json!("demo"), &json!(1)));
    assert_eq!(shown["sign_in_again"], false);
    let stored = std::fs::read_to_string(f.dir.path().join("secrets.json")).unwrap();
    assert!(!stored.contains(PASSWORD) && !shown.to_string().contains(TOKEN));
    let kept = kept(&f);
    assert_eq!((kept.secret.as_str(), &kept.base_url), (TOKEN, &f.server.uri()));

    let sent = f.server.received_requests().await.unwrap();
    assert_eq!(sent[0].url.path(), "/System/Info/Public");
    assert!(sent.iter().all(|r| !r.url.path().starts_with("/rest") && !r.url.as_str().contains(TOKEN)));

    let played = get(&f.app, "/api/songs/1/remote-stream").await;
    assert_eq!((played.status, played.body.len()), (StatusCode::OK, 10));
    assert!(!played.text().contains(TOKEN));
}

#[tokio::test]
async fn an_api_key_is_never_sent_to_jellyfin() {
    let server = MockServer::start().await;
    answers(&server, "e1", TOKEN).await;
    let (app, _state, _dir) = app_with(None);
    let a = ask(&app, "POST", "/api/servers", json!({"url": server.uri(), "api_key": "KEY-very-secret"})).await;
    assert_eq!((a.status, &a.json()["code"]), (StatusCode::BAD_REQUEST, &json!("wrong_credentials")));
    assert_eq!(server.received_requests().await.unwrap().len(), 1);
}

#[tokio::test]
async fn a_subsonic_server_cannot_call_itself_jellyfin() {
    let server = MockServer::start().await;
    on(&server, "/rest/ping", ok(json!({"type": "jellyfin"}))).await;
    let (app, _state, _dir) = app_with(None);
    let a = ask(&app, "POST", "/api/servers", login(&server)).await;
    assert_eq!(a.json()["data"]["kind"], "subsonic", "{}", a.text());
}

#[tokio::test]
async fn a_refused_token_asks_for_the_sign_in_and_the_new_one_keeps_the_name() {
    let f = added().await;
    let device = kept(&f).jellyfin.unwrap().device;
    f.server.reset().await;
    on(&f.server, "/Items", ResponseTemplate::new(401)).await;
    ask(&f.app, "POST", "/api/servers/1/sync", json!({})).await;
    let shown = row(&f).await;
    assert_eq!((&shown["sign_in_again"], &shown["present_count"]), (&json!(true), &json!(1)));

    f.server.reset().await;
    answers(&f.server, "e1", NEW_TOKEN).await;
    let a = ask(&f.app, "PUT", "/api/servers/1", login(&f.server)).await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.text());
    let now = kept(&f);
    assert_eq!((now.secret.as_str(), now.jellyfin.unwrap().device), (NEW_TOKEN, device));
}

#[tokio::test]
async fn a_test_and_a_second_try_leave_the_first_sign_in_alone() {
    let f = added().await;
    let device = kept(&f).jellyfin.unwrap().device;
    f.server.reset().await;
    answers(&f.server, "e1", NEW_TOKEN).await;
    assert_eq!(ask(&f.app, "POST", "/api/servers/test", login(&f.server)).await.status, StatusCode::OK);
    assert_eq!(ask(&f.app, "POST", "/api/servers", login(&f.server)).await.status, StatusCode::CONFLICT);
    assert_eq!(signed_out(&f.server, 2).await, [NEW_TOKEN, NEW_TOKEN]);
    let sent = f.server.received_requests().await.unwrap();
    let names: Vec<String> = sent.iter().filter(|r| r.url.path() == "/Users/AuthenticateByName").map(device_of).collect();
    assert!(names.len() == 2 && !names.contains(&device), "Jellyfin ends the older sign-in of one name");
    assert_eq!(kept(&f).secret, TOKEN);
}

#[tokio::test]
async fn removing_signs_out() {
    let f = added().await;
    assert_eq!(ask(&f.app, "DELETE", "/api/servers/1", json!({})).await.status, StatusCode::CONFLICT);
    assert_eq!(ask(&f.app, "DELETE", "/api/servers/1?confirm=true", json!({})).await.status, StatusCode::OK);
    assert_eq!(signed_out(&f.server, 1).await, [TOKEN]);
}

#[tokio::test]
async fn a_pass_that_breaks_off_marks_nothing() {
    let f = added().await;
    f.server.reset().await;
    let page = json!({"Items": [], "TotalRecordCount": 1, "StartIndex": 0});
    on(&f.server, "/Items", json_answer(page)).await;
    let read = ask(&f.app, "POST", "/api/servers/1/sync", json!({})).await;
    assert!(read.text().contains(r#""type":"error""#), "{}", read.text());
    assert_eq!(row(&f).await["present_count"], 1);
}

const SECOND: &str = "/api/servers/1/second-address";

#[tokio::test]
async fn a_second_address_has_to_be_the_same_jellyfin_server() {
    let f = added().await;
    let other = MockServer::start().await;
    answers(&other, "e2", TOKEN).await;
    let a = ask(&f.app, "PUT", SECOND, second(other.uri())).await;
    assert_eq!(a.status, StatusCode::BAD_REQUEST);
    assert_eq!(a.json()["detail"], "The server you added does not answer at this address");
    assert_eq!(other.received_requests().await.unwrap().len(), 1, "it did not get the token");
    let same = ask(&f.app, "PUT", SECOND, second(f.server.uri())).await;
    assert_eq!(same.status, StatusCode::BAD_REQUEST);
    assert_eq!((&row(&f).await["second_url"], kept(&f).second_url), (&Value::Null, None));

    let away = MockServer::start().await;
    answers(&away, "e1", NEW_TOKEN).await;
    let unsaid = ask(&f.app, "PUT", SECOND, json!({"url": away.uri()})).await;
    assert_eq!(unsaid.status, StatusCode::BAD_REQUEST);
    let open = ask(&f.app, "PUT", SECOND, second("http://music.example.invalid")).await;
    assert_eq!(open.json()["detail"], "An address outside your home network has to start with https://");
    assert!(away.received_requests().await.unwrap().is_empty());
    let a = ask(&f.app, "PUT", SECOND, second(format!(" {}/ ", away.uri()))).await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.text());
    assert_eq!(a.json()["data"]["second_url"], away.uri());
    assert_eq!(kept(&f).second_url, Some(away.uri()));
    assert_eq!(signed_out(&away, 1).await, [NEW_TOKEN], "the sign-in that tried the password is over");
    let sent = away.received_requests().await.unwrap();
    assert!(sent.iter().filter_map(|r| r.headers.get("authorization")).all(|v| !v.to_str().unwrap().contains(TOKEN)));
    assert_eq!(kept(&f).secret, TOKEN);

    // signing in again at the same server keeps it
    assert_eq!(ask(&f.app, "PUT", "/api/servers/1", login(&f.server)).await.status, StatusCode::OK);
    assert_eq!((&row(&f).await["second_url"], kept(&f).second_url), (&json!(away.uri()), Some(away.uri())));

    let a = ask(&f.app, "PUT", SECOND, json!({"url": ""})).await;
    assert_eq!((a.status, &a.json()["data"]["second_url"]), (StatusCode::OK, &Value::Null));
    assert_eq!(kept(&f).second_url, None);
}

#[tokio::test]
async fn a_wrong_password_adds_no_second_address() {
    let f = added().await;
    let away = MockServer::start().await;
    let info = json!({"ProductName": "Jellyfin Server", "Version": "10.10.7", "Id": "e1"});
    on(&away, "/System/Info/Public", json_answer(info)).await;
    on(&away, "/Users/AuthenticateByName", ResponseTemplate::new(401)).await;
    let a = ask(&f.app, "PUT", SECOND, second(away.uri())).await;
    assert_eq!((a.status, &a.json()["detail"]), (StatusCode::BAD_REQUEST, &json!("Wrong user name or password")));
    assert_eq!((&row(&f).await["second_url"], kept(&f).second_url), (&Value::Null, None));
}

#[tokio::test]
async fn what_a_server_is_does_not_change() {
    // another Jellyfin server, or none, where the added one was
    let f = added().await;
    let before = (row(&f).await, std::fs::read_to_string(f.dir.path().join("secrets.json")).unwrap());
    for other in [true, false] {
        f.server.reset().await;
        if other {
            answers(&f.server, "e2", NEW_TOKEN).await;
        }
        on(&f.server, "/rest/ping", ok(json!({}))).await;
        let a = ask(&f.app, "PUT", "/api/servers/1", login(&f.server)).await;
        assert_eq!(a.status, StatusCode::BAD_REQUEST);
        assert_eq!(a.json()["detail"], "The server you added does not answer at this address");
        assert!(!f.server.received_requests().await.unwrap().iter().any(sent_a_sign_in));
        let now = (row(&f).await, std::fs::read_to_string(f.dir.path().join("secrets.json")).unwrap());
        assert_eq!(now, before);
    }

    // a Subsonic server is not asked whether it is Jellyfin
    let f = fixture().await;
    answers(&f.server, "e1", TOKEN).await;
    let a = ask(&f.app, "PUT", "/api/servers/1", login(&f.server)).await;
    assert!(!a.status.is_success(), "{}", a.text());
    let sent = f.server.received_requests().await.unwrap();
    assert!(sent.iter().all(|r| r.url.path().starts_with("/rest")));
}

#[tokio::test]
async fn songs_play_from_the_second_address_and_a_changed_database_sends_the_sign_in_nowhere() {
    let f = added().await;
    let away = MockServer::start().await;
    answers(&away, "e1", TOKEN).await;
    assert_eq!(ask(&f.app, "PUT", SECOND, second(away.uri())).await.status, StatusCode::OK);
    // the first address is gone
    let nowhere = "http://127.0.0.1:1";
    let move_first = async |url: &str| {
        f.state.conn.lock().await.execute("UPDATE servers SET base_url = ?1", [url]).unwrap();
        let at = secrets::path_for(f.state.db_path.as_deref().unwrap());
        secrets::update(&at, |s| s.servers.get_mut("1").unwrap().base_url = url.into()).unwrap();
    };
    move_first(nowhere).await;
    let played = get(&f.app, "/api/songs/1/remote-stream").await;
    assert_eq!((played.status, played.body.len()), (StatusCode::OK, 10), "{}", played.text());
    let read = ask(&f.app, "POST", "/api/servers/1/sync", json!({})).await;
    assert!(read.text().contains(r#""complete":true"#), "{}", read.text());

    let stranger = MockServer::start().await;
    answers(&stranger, "e1", TOKEN).await;
    f.state.conn.lock().await.execute("UPDATE servers SET second_url = ?1", [stranger.uri()]).unwrap();
    assert_eq!(get(&f.app, "/api/songs/1/remote-stream").await.status, StatusCode::BAD_GATEWAY);
    assert!(stranger.received_requests().await.unwrap().is_empty());
}

/// The answer to `getSong` for each of the songs, by its title.
async fn has_songs(server: &MockServer, titles: &[(&str, &str)]) {
    on(server, "/rest/ping", ok(json!({}))).await;
    for (id, title) in titles {
        let song = json!({"song": {"id": id, "title": title, "artist": "A", "duration": 100}});
        Mock::given(method("GET"))
            .and(path("/rest/getSong"))
            .and(query_param("id", *id))
            .respond_with(ok(song))
            .mount(server)
            .await;
    }
    on(server, "/rest/getSong", ok(json!({"status": "failed", "error": {"code": 70}}))).await;
}

#[tokio::test]
async fn another_music_server_is_known_by_a_few_of_its_songs() {
    let f = fixture().await;
    {
        let conn = f.state.conn.lock().await;
        conn.execute("DELETE FROM songs", []).unwrap();
        let empty = second("http://127.0.0.1:1");
        drop(conn);
        let a = ask(&f.app, "PUT", SECOND, empty).await;
        assert_eq!(a.json()["detail"], "Let Aurora read the songs of this server first");
    }
    let song = |id: &str, title: &str| RemoteSong {
        id: id.into(),
        title: title.into(),
        artist: "A".into(),
        duration: Some(100),
        ..RemoteSong::default()
    };
    let songs = [song("1", "Lanterns"), song("2", "Low Tide"), song("3", "Kites")];
    servers::upsert_songs(&*f.state.conn.lock().await, 1, &songs).unwrap();

    let other = MockServer::start().await;
    has_songs(&other, &[("1", "Something else"), ("2", "Low Tide")]).await;
    let a = ask(&f.app, "PUT", SECOND, second(other.uri())).await;
    assert_eq!((a.status, &a.json()["detail"]), (StatusCode::BAD_REQUEST, &json!("The server you added does not answer at this address")));

    // one was renamed since the last look
    let away = MockServer::start().await;
    has_songs(&away, &[("1", "Lanterns"), ("2", "Low Tide"), ("3", "Kites (2024)")]).await;
    let a = ask(&f.app, "PUT", SECOND, second(away.uri())).await;
    assert_eq!((a.status, &a.json()["data"]["second_url"]), (StatusCode::OK, &json!(away.uri())), "{}", a.text());
    assert!(!a.text().contains(PASSWORD));

    let storage = "UPDATE servers SET kind = 'webdav'";
    f.state.conn.lock().await.execute(storage, []).unwrap();
    assert_eq!(ask(&f.app, "PUT", SECOND, second(away.uri())).await.status, StatusCode::BAD_REQUEST);
    assert_eq!(ask(&f.app, "PUT", "/api/servers/9/second-address", json!({"url": ""})).await.status, StatusCode::NOT_FOUND);
}
