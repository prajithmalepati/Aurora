//! The door for programs that bring new songs: its key, its three calls and what they refuse.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

mod common;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use aurora_server::AppState;
use axum::Router;
use axum::body::{Body, BodyDataStream};
use axum::http::{Request, StatusCode};
use common::{app_with, send};
use futures_util::StreamExt;
use serde_json::{Value, json};
use tower::ServiceExt;

const TOKEN: &str = "app-token";
const HOST: &str = "127.0.0.1:4321";

struct App {
    router: Router,
    state: Arc<AppState>,
    dir: tempfile::TempDir,
}

struct Stream(BodyDataStream);

impl Stream {
    async fn next(&mut self) -> Option<Value> {
        loop {
            let chunk = tokio::time::timeout(Duration::from_secs(30), self.0.next()).await.unwrap()?.unwrap();
            if let Some(data) = std::str::from_utf8(&chunk).unwrap().strip_prefix("data: ") {
                return serde_json::from_str(data.trim()).ok();
            }
        }
    }
}

fn app() -> App {
    let (router, state, dir) = app_with(Some(TOKEN));
    App { router, state, dir }
}

fn request(method: &str, path: &str, headers: &[(&str, &str)], body: Value) -> Request<Body> {
    let mut request = Request::builder().method(method).uri(path).header("content-type", "application/json");
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    request.body(Body::from(body.to_string())).unwrap()
}

impl App {
    fn file(&self) -> PathBuf {
        self.dir.path().join("tools.json")
    }

    fn key_in(&self, file: &str) -> String {
        let text = std::fs::read_to_string(self.dir.path().join(file)).unwrap();
        serde_json::from_str::<Value>(&text).unwrap()["key"].as_str().unwrap().into()
    }

    async fn ours(&self, path: &str) -> StatusCode {
        send(&self.router, request("POST", path, &[("x-aurora-token", TOKEN)], json!({}))).await.status
    }

    async fn stream(&self, request: Request<Body>) -> Stream {
        let answer = self.router.clone().oneshot(request).await.unwrap();
        assert_eq!(answer.status(), StatusCode::OK);
        Stream(answer.into_body().into_data_stream())
    }

    async fn window(&self) -> Stream {
        self.stream(request("POST", "/api/tools/window", &[("x-aurora-token", TOKEN)], json!({}))).await
    }

    async fn events(&self) -> Stream {
        let key = self.key_in("tools.json");
        self.stream(request("GET", "/api/tools/events", &[("host", HOST), ("x-aurora-tools", &key)], json!({}))).await
    }

    async fn call(&self, path: &str, body: Value) -> (StatusCode, Value) {
        let key = self.key_in("tools.json");
        let answer = send(&self.router, request("POST", path, &[("host", HOST), ("x-aurora-tools", &key)], body)).await;
        (answer.status, answer.json())
    }

    async fn look(&self, folder: &Path) -> (StatusCode, Value) {
        self.call("/api/tools/look", json!({"folder": folder.to_str().unwrap()})).await
    }

    /// A library folder with one song in `new`.
    async fn library(&self) -> PathBuf {
        let folder = self.dir.path().join("music");
        std::fs::create_dir_all(folder.join("new")).unwrap();
        let song = Path::new(env!("CARGO_MANIFEST_DIR")).join("../core/tests/fixtures/test_song.ogg");
        std::fs::copy(song, folder.join("new").join("a.ogg")).unwrap();
        let body = json!({"path": folder.to_str().unwrap()});
        let answer = send(&self.router, request("POST", "/api/watch", &[("x-aurora-token", TOKEN)], body)).await;
        PathBuf::from(answer.json()["data"]["folder_path"].as_str().unwrap())
    }
}

#[tokio::test]
async fn the_file_is_there_only_while_a_window_holds_the_door() {
    let app = app();
    assert!(!app.file().exists());
    let window = app.window().await;
    let first = app.key_in("tools.json");
    assert!(first.len() >= 32);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(app.file()).unwrap().permissions().mode() & 0o777, 0o600);
    }
    // a second window keeps it open
    let second = app.window().await;
    drop(window);
    assert_eq!(app.key_in("tools.json"), first);
    drop(second);
    assert!(!app.file().exists());

    let mut window = app.window().await;
    let mut events = app.events().await;
    let old = app.key_in("tools.json");
    assert_ne!(old, first);
    assert_eq!(app.ours("/api/tools/off").await, StatusCode::OK);
    assert!(!app.file().exists());
    assert!(events.next().await.is_none() && window.next().await.is_none(), "the streams end");
    let call = request("POST", "/api/tools/waiting", &[("host", HOST), ("x-aurora-tools", &old)], json!({}));
    assert_eq!(send(&app.router, call).await.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn each_key_opens_its_own_door_and_nothing_else() {
    let app = app();
    let _window = app.window().await;
    let _assistant = app.stream(request("POST", "/api/assistant/window", &[("x-aurora-token", TOKEN)], json!({}))).await;
    let (tools, assistant) = (app.key_in("tools.json"), app.key_in("assistant.json"));
    assert_ne!(tools, assistant);
    let status = async |method: &str, path: &str, headers: &[(&str, &str)]| {
        send(&app.router, request(method, path, headers, json!({"tool": "list_tags"}))).await.status
    };
    for (method, path) in [("POST", "/api/tools/look"), ("POST", "/api/tools/waiting"), ("GET", "/api/tools/events")] {
        for key in [("x-aurora-tools", assistant.as_str()), ("x-aurora-assistant", assistant.as_str()), ("x-aurora-assistant", tools.as_str()),
            ("x-aurora-tools", "wrong"), ("x-aurora-tools", ""), ("x-aurora-token", TOKEN), ("x-other", "")]
        {
            assert_eq!(status(method, path, &[("host", HOST), key]).await, StatusCode::UNAUTHORIZED, "{path} {key:?}");
        }
        let query = format!("{path}?token={tools}");
        assert_eq!(status(method, &query, &[("host", HOST)]).await, StatusCode::UNAUTHORIZED);
        // a web page, key or not
        let key = ("x-aurora-tools", tools.as_str());
        for page in [[("host", HOST), ("origin", "http://localhost:5173")], [("host", HOST), ("origin", "null")], [("host", "evil.example:4321"), ("x-a", "")]] {
            assert_eq!(status(method, path, &[page[0], page[1], key]).await, StatusCode::FORBIDDEN, "{page:?}");
        }
        assert_eq!(status(method, path, &[key]).await, StatusCode::FORBIDDEN, "no host");
    }
    let tool = status("POST", "/api/assistant/tool", &[("host", HOST), ("x-aurora-assistant", &tools)]).await;
    assert_eq!(tool, StatusCode::UNAUTHORIZED);
    for (method, path) in [
        ("GET", "/api/songs"),
        ("DELETE", "/api/songs/1"),
        ("POST", "/api/scan"),
        ("GET", "/api/watch"),
        ("GET", "/api/addons"),
        ("POST", "/api/tools/window"),
        ("POST", "/api/tools/off"),
        ("POST", "/api/assistant/window"),
    ] {
        for name in ["x-aurora-tools", "x-aurora-token"] {
            assert_eq!(status(method, path, &[("host", HOST), (name, &tools)]).await, StatusCode::UNAUTHORIZED, "{path}");
        }
    }
}

#[tokio::test]
async fn a_look_finds_new_songs_and_says_so_without_names() {
    let app = app();
    let folder = app.library().await;
    let (mut window, mut events) = (app.window().await, app.events().await);
    app.state
        .conn
        .lock()
        .await
        .execute_batch("INSERT INTO playlists (id, name, created_at, updated_at) VALUES (1, 'P', 'x', 'x')")
        .unwrap();

    let (status, body) = app.look(&folder.join("new")).await;
    assert_eq!((status, body), (StatusCode::ACCEPTED, json!({"data": {"started": true}})));
    assert_eq!(events.next().await.unwrap(), json!({"event": "look_started"}));
    assert_eq!(events.next().await.unwrap(), json!({"event": "look_done", "new": 1, "changed": 0}));
    assert_eq!(window.next().await.unwrap(), json!({"do": "changed"}));

    // nothing new the second time; the first look has ended, so this one may start
    assert_eq!(app.look(&folder).await.0, StatusCode::ACCEPTED);
    assert_eq!(events.next().await.unwrap(), json!({"event": "look_started"}));
    assert_eq!(events.next().await.unwrap(), json!({"event": "look_done", "new": 0, "changed": 0}));

    // a playlist that waits for the song
    {
        let conn = app.state.conn.lock().await;
        let row = |r: &aurora_core::rusqlite::Row| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?));
        let (title, artist) = conn.query_row("SELECT title, artist FROM songs", [], row).unwrap();
        conn.execute(
            "INSERT INTO playlist_missing (playlist_id, position, title, artist, line, added_at) \
             SELECT 1, 0, ?1, ?2, file_path, 'x' FROM songs",
            [title, artist],
        )
        .unwrap();
    }
    let (status, body) = app.call("/api/tools/waiting", json!({})).await;
    assert_eq!((status, body), (StatusCode::OK, json!({"data": {"found": 1}})));
    assert_eq!(events.next().await.unwrap(), json!({"event": "waiting_found", "songs": 1}));
    assert_eq!(app.call("/api/tools/waiting", json!({})).await.1, json!({"data": {"found": 0}}));
}

#[tokio::test]
async fn a_folder_outside_the_library_is_refused_with_one_sentence() {
    let app = app();
    let folder = app.library().await;
    let outside = folder.parent().unwrap().join("other");
    std::fs::create_dir(&outside).unwrap();
    let _window = app.window().await;
    for asked in [outside.clone(), folder.join("..").join("other"), folder.join("not there"), "/".into(), r"\\nas\music".into(), "Q:/music".into(), "".into()] {
        let (status, body) = app.look(&asked).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{asked:?}");
        assert_eq!(body, json!({"error": "That is not a folder of Aurora's library"}), "{asked:?}");
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&outside, folder.join("link")).unwrap();
        assert_eq!(app.look(&folder.join("link")).await.0, StatusCode::FORBIDDEN);
    }
    for call in [json!({}), json!({"folder": 1}), json!({"folder": folder.to_str().unwrap(), "playlist": "x"})] {
        assert_eq!(app.call("/api/tools/look", call.clone()).await.0, StatusCode::BAD_REQUEST, "{call}");
    }
    // a folder taken out of the library is out
    app.state.conn.lock().await.execute("DELETE FROM watched_folders", []).unwrap();
    assert_eq!(app.look(&folder).await.0, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn a_second_look_while_one_runs_is_told_so() {
    let app = app();
    let folder = app.library().await;
    let _window = app.window().await;
    let mut events = app.events().await;
    // the library is being written: the look cannot end before this does
    let writer = aurora_core::rusqlite::Connection::open(app.dir.path().join("aurora.db")).unwrap();
    writer.execute_batch("BEGIN IMMEDIATE").unwrap();
    assert_eq!(app.look(&folder).await.0, StatusCode::ACCEPTED);
    for (status, body) in [app.look(&folder).await, app.call("/api/tools/waiting", json!({})).await] {
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(body, json!({"error": "Aurora is still looking. Try again when it is done"}));
    }
    writer.execute_batch("COMMIT").unwrap();
    assert_eq!(events.next().await.unwrap()["event"], "look_started");
    assert_eq!(events.next().await.unwrap(), json!({"event": "look_done", "new": 1, "changed": 0}));
}
