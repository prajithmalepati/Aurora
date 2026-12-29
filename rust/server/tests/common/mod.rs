//! A library on disk with one server signed in. Only wiremock is contacted.
#![allow(dead_code, reason = "each test program uses a part of it")]
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use std::sync::Arc;

use aurora_core::db::servers;
use aurora_core::scrobble::secrets::{self, ServerSecret};
use aurora_core::subsonic::RemoteSong;
use aurora_server::AppState;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tokio::sync::Mutex;
use tower::ServiceExt;
use wiremock::{MockServer, ResponseTemplate};

pub(crate) mod yt_dlp;

pub(crate) const PASSWORD: &str = "pw-SECRET-77";

pub(crate) struct Fixture {
    pub server: MockServer,
    pub app: axum::Router,
    pub state: Arc<AppState>,
    pub dir: tempfile::TempDir,
}

pub(crate) fn app_with(token: Option<&str>) -> (axum::Router, Arc<AppState>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("aurora.db");
    let state = Arc::new(AppState {
        conn: Mutex::new(aurora_core::db::open_and_migrate(&db_path).unwrap()),
        db_path: Some(db_path),
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: token.map(str::to_string),
    });
    (aurora_server::build_router(state.clone()), state, dir)
}

/// Server 1 with song 1, whose id on the server is `r1`.
pub(crate) async fn fixture() -> Fixture {
    let server = MockServer::start().await;
    let (app, state, dir) = app_with(None);
    {
        let conn = state.conn.lock().await;
        let id = servers::insert(&conn, "subsonic", "Home", &server.uri(), "demo").unwrap();
        let song = RemoteSong {
            id: "r1".into(),
            title: "Trigger".into(),
            artist: "A".into(),
            cover_id: Some("al-1".into()),
            ..RemoteSong::default()
        };
        servers::upsert_songs(&conn, id, &[song]).unwrap();
        secrets::update(&secrets::path_for(state.db_path.as_deref().unwrap()), |s| {
            let secret = ServerSecret { base_url: server.uri(), api_key: false, secret: PASSWORD.into(), ..ServerSecret::default() };
            s.servers.insert(id.to_string(), secret);
        })
        .unwrap();
    }
    Fixture { server, app, state, dir }
}

pub(crate) fn ok(mut body: Value) -> ResponseTemplate {
    let mut r = json!({"status": "ok", "version": "1.16.1", "type": "navidrome", "openSubsonic": true});
    r.as_object_mut().unwrap().append(body.as_object_mut().unwrap());
    ResponseTemplate::new(200).set_body_json(json!({"subsonic-response": r}))
}

pub(crate) struct Answer {
    pub status: StatusCode,
    pub headers: axum::http::HeaderMap,
    pub body: Vec<u8>,
}

impl Answer {
    pub(crate) fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }

    pub(crate) fn text(&self) -> String {
        format!("{:?} {}", self.headers, String::from_utf8_lossy(&self.body))
    }

    pub(crate) fn header(&self, name: header::HeaderName) -> &str {
        self.headers.get(name).and_then(|v| v.to_str().ok()).unwrap_or("")
    }
}

pub(crate) async fn send(app: &axum::Router, req: Request<Body>) -> Answer {
    let r = app.clone().oneshot(req).await.unwrap();
    let (status, headers) = (r.status(), r.headers().clone());
    let body = r.into_body().collect().await.unwrap().to_bytes().to_vec();
    Answer { status, headers, body }
}

pub(crate) async fn get(app: &axum::Router, uri: &str) -> Answer {
    send(app, Request::builder().uri(uri).body(Body::empty()).unwrap()).await
}
