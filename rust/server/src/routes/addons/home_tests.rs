//! Add-ons on the home network. The way to the pretend device leads through a
//! proxy to a pretend server on this machine; every check before it is the real one.

use axum::body::Body;
use axum::http::Request;
use http_body_util::BodyExt;
use serde_json::json;
use tower::ServiceExt;
use wiremock::matchers::{header_exists, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::*;

const HOME: &str = "http://10.255.254.253:8123";

struct Home {
    app: axum::Router,
    state: Arc<AppState>,
    device: MockServer,
    _dir: tempfile::TempDir,
}

async fn home() -> Home {
    let device = MockServer::start().await;
    Mock::given(path("/manifest.json"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"id": "shelf", "name": "Shelf", "version": "1", "resources": ["search"]})))
        .mount(&device)
        .await;
    Mock::given(path("/ok.png"))
        .respond_with(ResponseTemplate::new(200).set_body_raw(vec![1u8; 8], "image/png"))
        .mount(&device)
        .await;
    Mock::given(path("/a.mp3"))
        .respond_with(ResponseTemplate::new(200).set_body_raw(vec![7u8; 100], "audio/mpeg"))
        .mount(&device)
        .await;
    let mut addons = AddonState::new();
    for clients in [&mut addons.http, &mut addons.stream] {
        let proxy = reqwest::Proxy::http(device.uri()).unwrap();
        clients.home = Clients::guarded(aurora_core::proxy::direct(), false).proxy(proxy).build().unwrap();
    }
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("aurora.db");
    let state = Arc::new(AppState {
        conn: Mutex::new(aurora_core::db::open_and_migrate(&db_path).unwrap()),
        db_path: Some(db_path),
        readers: Default::default(),
        addon_state: Arc::new(addons),
        watcher_handle: None,
        aurora_token: None,
    });
    Home { app: crate::build_router(state.clone()), state, device, _dir: dir }
}

impl Home {
    async fn send(&self, method: &str, uri: &str, body: Value) -> (StatusCode, Value) {
        let request = Request::builder()
            .method(method)
            .uri(uri)
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let answer = self.app.clone().oneshot(request).await.unwrap();
        let status = answer.status();
        let body = answer.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&body).unwrap_or(Value::Null))
    }

    async fn add(&self) {
        let (status, body) = self.send("POST", "/api/addons", json!({"base_url": HOME, "at_home": true})).await;
        assert_eq!(status, StatusCode::OK, "{body}");
    }

    async fn picture(&self, url: &str) -> StatusCode {
        let url: String = url::form_urlencoded::byte_serialize(url.as_bytes()).collect();
        self.send("GET", &format!("/api/addons/artwork?addon=shelf&url={url}"), Value::Null).await.0
    }

    async fn requests(&self) -> usize {
        self.device.received_requests().await.unwrap().len()
    }
}

#[tokio::test]
async fn an_add_on_at_home_waits_for_the_yes() {
    let home = home().await;
    let (status, body) = home.send("POST", "/api/addons", json!({"base_url": format!("{HOME}/")})).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["code"], "at_home");
    assert_eq!(body["data"], json!({"address": "10.255.254.253", "base_url": HOME}));
    assert_eq!(home.requests().await, 0);

    home.add().await;
    let (_, list) = home.send("GET", "/api/addons", Value::Null).await;
    assert_eq!((&list["data"][0]["id"], &list["data"][0]["at_home"]), (&json!("shelf"), &json!(true)));
    assert_eq!(home.picture(&format!("{HOME}/ok.png")).await, StatusCode::OK);
    home.state
        .conn
        .lock()
        .await
        .execute(
            "INSERT INTO songs (id, title, artist, source, external_id, stream_url, created_at, updated_at) \
             VALUES (1, 't', 'a', 'addon:shelf', 'e', ?1, 'x', 'x')",
            [format!("{HOME}/a.mp3")],
        )
        .unwrap();
    assert_eq!(home.send("GET", "/api/songs/1/remote-stream", Value::Null).await.0, StatusCode::OK);
}

#[tokio::test]
async fn a_yes_opens_one_address_and_nothing_beside_it() {
    let home = home().await;
    home.add().await;
    let before = home.requests().await;
    for url in [
        "http://10.255.254.253:8124/ok.png",
        "http://10.255.254.253/ok.png",
        "https://10.255.254.253:8123/ok.png",
        "http://10.255.254.252:8123/ok.png",
        "http://192.168.255.253:8123/ok.png",
        "http://[::ffff:10.255.254.253]:8123/ok.png",
        "http://127.0.0.1:8123/ok.png",
        "http://169.254.169.254/ok.png",
    ] {
        assert_eq!(home.picture(url).await, StatusCode::BAD_REQUEST, "{url}");
    }
    assert_eq!(home.requests().await, before);
    // another add-on cannot use it, nor this one once it is off
    aurora_core::db::queries::insert_addon(&*home.state.conn.lock().await, "far", "https://far.example", None, None, "{}").unwrap();
    let url = "/api/addons/artwork?addon=far&url=http%3A%2F%2F10.255.254.253%3A8123%2Fok.png";
    assert_eq!(home.send("GET", url, Value::Null).await.0, StatusCode::BAD_REQUEST);
    aurora_core::db::queries::toggle_addon(&*home.state.conn.lock().await, "shelf", false).unwrap();
    assert_eq!(home.picture(&format!("{HOME}/ok.png")).await, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn a_redirect_at_home_stays_on_the_address() {
    let home = home().await;
    home.add().await;
    for (from, to, status) in [
        ("/same", "/ok.png", StatusCode::OK),
        ("/port", "http://10.255.254.253:8124/ok.png", StatusCode::BAD_REQUEST),
        ("/router", "http://10.255.254.1/ok.png", StatusCode::BAD_REQUEST),
        ("/here", "http://127.0.0.1:8001/ok.png", StatusCode::BAD_REQUEST),
    ] {
        Mock::given(path(from))
            .respond_with(ResponseTemplate::new(302).insert_header("location", to))
            .mount(&home.device)
            .await;
        assert_eq!(home.picture(&format!("{HOME}{from}")).await, status, "{from}");
    }
}

#[tokio::test]
async fn an_address_without_a_yes_in_the_library_is_refused() {
    let home = home().await;
    aurora_core::db::queries::insert_addon(&*home.state.conn.lock().await, "shelf", HOME, None, None, "{}").unwrap();
    assert_eq!(home.picture(&format!("{HOME}/ok.png")).await, StatusCode::BAD_REQUEST);
    assert_eq!(home.send("GET", "/api/addons/shelf/search?q=a", Value::Null).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(home.requests().await, 0);
}

#[tokio::test]
async fn what_is_not_at_home_is_never_asked_about() {
    let home = home().await;
    for url in [
        "https://10.255.254.253:8123",
        "http://169.254.1.1",
        "http://100.64.0.1",
        "http://127.0.0.2:8000",
        "http://0.0.0.0:8000",
        "http://[fe80::1]:8000",
        "http://[::ffff:10.255.254.253]:8123",
        "http://no-such-host.invalid",
    ] {
        let (status, body) = home.send("POST", "/api/addons", json!({"base_url": url, "at_home": true})).await;
        assert_eq!((status, &body["code"]), (StatusCode::BAD_REQUEST, &Value::Null), "{url}");
    }
    assert_eq!(home.requests().await, 0);
}

#[tokio::test]
async fn a_name_never_stands_for_an_address_at_home() {
    let yes = Owner::new("http://shelf.example:8123", true, None).unwrap();
    assert!(validate_url_for_ssrf("http://shelf.example:8123/", Some(&yes)).await.is_err());
    // and if one got this far, connecting refuses what it points to
    let clients = AddonState::new().http;
    let refused = format!("{:?}", clients.home.get("http://localhost:9/").send().await.unwrap_err());
    assert!(refused.contains("SSRF blocked"), "{refused}");
}

#[tokio::test]
async fn a_redirect_from_far_away_does_not_reach_home() {
    let yes = Owner::new(HOME, true, None).unwrap();
    let url = format!("{HOME}/x");
    assert_eq!(check_hop(&url, Some(&yes), None).await, Ok(Place::Home));
    assert_eq!(check_hop(&url, Some(&yes), Some(Place::Home)).await, Ok(Place::Home));
    assert!(check_hop(&url, Some(&yes), Some(Place::Remote)).await.is_err());
}

#[tokio::test]
async fn an_add_on_can_ask_for_its_key_from_the_start() {
    let home = home().await;
    home.device.reset().await;
    Mock::given(method("GET"))
        .and(path("/manifest.json"))
        .and(header_exists("x-api-key"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"id": "shelf", "name": "Shelf", "version": "1", "resources": []})))
        .mount(&home.device)
        .await;
    let form = json!({"base_url": HOME, "at_home": true, "key": {"name": "X-Api-Key", "value": "shelf-SECRET"}});
    let (status, body) = home.send("POST", "/api/addons", form).await;
    assert_eq!((status, &body["data"]["has_key"]), (StatusCode::OK, &json!(true)), "{body}");
    assert!(!body.to_string().contains("SECRET"));
}
