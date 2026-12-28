//! The door for an assistant: what its key may do, the file that holds it, and
//! how a command reaches the window.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::{Body, BodyDataStream};
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tokio::sync::Mutex;
use tower::ServiceExt;

use aurora_server::AppState;
use aurora_server::assistant::Door;

const TOKEN: &str = "app-token";
const NOT_OPEN: &str = "Aurora is not open";

struct App {
    router: Router,
    state: Arc<AppState>,
    door: Arc<Door>,
    dir: tempfile::TempDir,
}

fn app() -> App {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("aurora.db");
    let conn = aurora_core::db::open_and_migrate(&db).unwrap();
    conn.execute_batch(
        "INSERT INTO songs (id, title, artist, album, duration, source, file_path, file_format, created_at, updated_at) VALUES
         (1, 'Alpha', 'Ann', 'First', 100, 'manual', '/music/secret/a.mp3', 'mp3', '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z'),
         (2, 'Beta', 'Ben', 'First', 200, 'manual', '/music/secret/b.mp3', 'mp3', '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z');",
    )
    .unwrap();
    let state = Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: Some(db.clone()),
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: Some(TOKEN.into()),
    });
    let door = Arc::new(Door::new(Some(&db), 4321).waiting(Duration::from_millis(400)));
    let router = aurora_server::build_router_with(state.clone(), door.clone());
    App { router, state, door, dir }
}

impl App {
    fn file(&self) -> PathBuf {
        self.dir.path().join("assistant.json")
    }

    fn key(&self) -> String {
        let text = std::fs::read_to_string(self.file()).unwrap();
        serde_json::from_str::<Value>(&text).unwrap()["key"].as_str().unwrap().into()
    }

    async fn send(&self, request: Request<Body>) -> (StatusCode, String) {
        let response = self.router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        (status, String::from_utf8_lossy(&body).into_owned())
    }

    async fn ours(&self, method: &str, path: &str, body: Value) -> (StatusCode, String) {
        self.send(request(method, path, &[("x-aurora-token", TOKEN)], body)).await
    }

    async fn tool(&self, tool: &str, args: Value) -> Value {
        let key = self.key();
        let body = json!({"tool": tool, "args": args});
        let (status, text) = self
            .send(request("POST", "/api/assistant/tool", &[("x-aurora-assistant", &key)], body))
            .await;
        assert_eq!(status, StatusCode::OK, "{text}");
        serde_json::from_str(&text).unwrap()
    }

    /// Open a window's stream; returns the window's number and the stream.
    async fn window(&self) -> (u64, Stream) {
        let request = request("POST", "/api/assistant/window", &[("x-aurora-token", TOKEN)], json!({}));
        let response = self.router.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let mut stream = Stream(response.into_body().into_data_stream());
        let number = stream.next().await["window"].as_u64().unwrap();
        (number, stream)
    }

    async fn state_of(&self, window: u64, playing: bool) {
        let state = json!({"window": window, "song": 1, "playing": playing, "position": 10.0, "duration": 100.0,
            "volume": 0.5, "repeat": "none", "shuffle": false, "index": 0, "queue": [1, 2]});
        let (status, text) = self.ours("POST", "/api/assistant/state", state).await;
        assert_eq!(status, StatusCode::OK, "{text}");
    }
}

struct Stream(BodyDataStream);

impl Stream {
    async fn next(&mut self) -> Value {
        use futures_util::StreamExt;
        loop {
            let chunk = tokio::time::timeout(Duration::from_secs(5), self.0.next()).await.unwrap().unwrap().unwrap();
            if let Some(data) = std::str::from_utf8(&chunk).unwrap().strip_prefix("data: ") {
                return serde_json::from_str(data.trim()).unwrap();
            }
        }
    }
}

fn request(method: &str, path: &str, headers: &[(&str, &str)], body: Value) -> Request<Body> {
    let mut request =
        Request::builder().method(method).uri(path).header("content-type", "application/json").header("host", "127.0.0.1:4321");
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    request.body(Body::from(body.to_string())).unwrap()
}

#[tokio::test]
async fn the_file_is_there_only_while_the_setting_is_on() {
    let app = app();
    assert!(!app.file().exists());
    let (_, _stream) = app.window().await;
    let file: Value = serde_json::from_str(&std::fs::read_to_string(app.file()).unwrap()).unwrap();
    assert_eq!(file["port"], 4321);
    assert!(file["key"].as_str().unwrap().len() >= 32);
    assert!(!file.to_string().contains(TOKEN));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(app.file()).unwrap().permissions().mode() & 0o777, 0o600);
    }
    let old = app.key();
    assert_eq!(app.ours("POST", "/api/assistant/off", json!({})).await.0, StatusCode::OK);
    assert!(!app.file().exists());
    let call = request("POST", "/api/assistant/tool", &[("x-aurora-assistant", &old)], json!({"tool": "list_tags"}));
    assert_eq!(app.send(call).await.0, StatusCode::UNAUTHORIZED);
    let (_, _again) = app.window().await;
    assert_ne!(app.key(), old);
    app.door.close();
    assert!(!app.file().exists());
}

#[tokio::test]
async fn the_key_opens_the_tools_and_nothing_else() {
    let app = app();
    let (_, _stream) = app.window().await;
    let key = app.key();
    for (method, path) in [
        ("GET", "/api/songs"),
        ("GET", "/api/songs/1"),
        ("DELETE", "/api/songs/1"),
        ("PUT", "/api/songs/1"),
        ("GET", "/api/songs/1/stream"),
        ("DELETE", "/api/playlists/1"),
        ("POST", "/api/scan"),
        ("GET", "/api/watch"),
        ("GET", "/api/scrobble/status"),
        ("GET", "/api/servers"),
        ("POST", "/api/assistant/window"),
        ("POST", "/api/assistant/off"),
        ("POST", "/api/assistant/state"),
        ("GET", "/api/assistant/command"),
    ] {
        for headers in [[("x-aurora-assistant", key.as_str())], [("x-aurora-token", key.as_str())]] {
            let (status, _) = app.send(request(method, path, &headers, json!({}))).await;
            assert_eq!(status, StatusCode::UNAUTHORIZED, "{method} {path}");
        }
    }
    let call = |headers: &[(&str, &str)]| request("POST", "/api/assistant/tool", headers, json!({"tool": "list_tags"}));
    assert_eq!(app.send(call(&[])).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(app.send(call(&[("x-aurora-assistant", "wrong")])).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(app.send(call(&[("x-aurora-token", TOKEN)])).await.0, StatusCode::UNAUTHORIZED);
    // a web page, key or not
    let page = call(&[("x-aurora-assistant", &key), ("origin", "http://localhost:5173")]);
    assert_eq!(app.send(page).await.0, StatusCode::FORBIDDEN);
    // a page whose own name was made to point here
    let mut page = call(&[("x-aurora-assistant", &key)]);
    page.headers_mut().insert("host", "evil.example:4321".parse().unwrap());
    assert_eq!(app.send(page).await.0, StatusCode::FORBIDDEN);
    for tool in ["delete_songs", "settings", "scan"] {
        assert!(app.tool(tool, json!({})).await["error"].is_string(), "{tool}");
    }
    assert!(app.tool("search_songs", json!({"query": "a", "file_path": "/etc"})).await["error"].is_string());
}

#[tokio::test]
async fn answers_hold_no_paths() {
    let app = app();
    let (window, _stream) = app.window().await;
    app.state_of(window, false).await;
    let found = app.tool("search_songs", json!({"query": "alpha"})).await;
    assert_eq!(found["data"]["total"], 1);
    assert_eq!(found["data"]["songs"][0]["title"], "Alpha");
    let filtered = app.tool("search_songs", json!({"query": "artist:ben", "language": "filter"})).await;
    assert_eq!(filtered["data"]["songs"][0]["id"], 2);
    app.tool("make_playlist", json!({"name": "Night", "song_ids": [2, 1]})).await;
    let by_list = app.tool("search_songs", json!({"query": "Night", "language": "filter"})).await;
    let ids: Vec<_> = by_list["data"]["songs"].as_array().unwrap().iter().map(|s| (&s["id"], &s["tags"])).collect();
    assert_eq!(ids, [(&json!(1), &json!([])), (&json!(2), &json!([]))], "a playlist is no tag of its songs");
    let now = app.tool("now_playing", json!({})).await;
    assert_eq!(now["data"]["song"]["title"], "Alpha");
    assert_eq!(now["data"]["queue"]["total"], 2);
    assert_eq!(now["data"]["volume"], 50);
    let tagged = app.tool("tag_songs", json!({"song_ids": [1], "tags": ["calm"]})).await;
    let untagged = app.tool("untag_songs", json!({"song_ids": [1], "tags": ["calm"]})).await;
    let smart = app.tool("make_smart_playlist", json!({"name": "Ben", "filter": "artist:ben"})).await;
    for answer in [found, filtered, now, tagged, untagged, smart] {
        assert!(!answer.to_string().contains("secret"), "{answer}");
    }
}

#[tokio::test]
async fn a_song_comes_with_its_year_genre_and_plays() {
    let app = app();
    app.state
        .conn
        .lock()
        .await
        .execute_batch(
            "UPDATE songs SET year = 1999, genre = 'Jazz' WHERE id = 1; UPDATE songs SET genre = '' WHERE id = 2;
             INSERT INTO aurora_ext (song_id, play_count) VALUES (1, 7);",
        )
        .unwrap();
    let (_, _stream) = app.window().await;
    let found = app.tool("search_songs", json!({"query": "first"})).await;
    let songs = &found["data"]["songs"];
    assert_eq!((&songs[0]["year"], &songs[0]["genre"], &songs[0]["plays"]), (&json!(1999), &json!("Jazz"), &json!(7)));
    assert_eq!(songs[1]["plays"], 0);
    assert!(songs[1].get("year").is_none() && songs[1].get("genre").is_none(), "{found}");
}

#[tokio::test]
async fn a_command_waits_for_the_newest_window() {
    let app = app();
    let (first, mut old) = app.window().await;
    let (second, mut new) = app.window().await;
    assert_ne!(first, second);
    let answer = async {
        let command = new.next().await;
        assert_eq!(command["do"], "play");
        assert_eq!(command["ids"], json!([2, 1]));
        let reply = json!({"window": second, "id": command["id"]});
        assert_eq!(app.ours("POST", "/api/assistant/reply", reply).await.0, StatusCode::OK);
    };
    let (played, ()) = tokio::join!(app.tool("play", json!({"song_ids": [2, 1]})), answer);
    assert!(played["data"].is_object(), "{played}");
    assert!(tokio::time::timeout(Duration::from_millis(100), old.next()).await.is_err());

    // the newest one leaves: the one before counts again
    drop(new);
    let answer = async {
        let command = old.next().await;
        let reply = json!({"window": first, "id": command["id"], "error": "No playable files"});
        app.ours("POST", "/api/assistant/reply", reply).await;
    };
    let (refused, ()) = tokio::join!(app.tool("control", json!({"action": "pause"})), answer);
    assert_eq!(refused["error"], "No playable files");
}

#[tokio::test]
async fn no_window_and_a_slow_window_are_said_plainly() {
    let app = app();
    let (_, stream) = app.window().await;
    let slow = app.tool("control", json!({"action": "pause"})).await;
    assert_eq!(slow["error"], "Aurora did not answer in time");
    drop(stream);
    for (tool, args) in [
        ("control", json!({"action": "pause"})),
        ("now_playing", json!({})),
        ("make_playlist", json!({"name": "x", "song_ids": [1]})),
        ("make_smart_playlist", json!({"name": "x", "filter": "calm"})),
    ] {
        assert_eq!(app.tool(tool, args).await["error"], NOT_OPEN, "{tool}");
    }
}

#[tokio::test]
async fn a_playlist_and_tags_are_made_and_the_window_is_told() {
    let app = app();
    let (_, mut window) = app.window().await;
    let made = app.tool("make_playlist", json!({"name": "Night", "song_ids": [2, 1]})).await;
    assert_eq!(made["data"]["added"], 2);
    let told = window.next().await;
    assert_eq!((told["do"].as_str(), told["name"].as_str()), (Some("made"), Some("Night")));
    let id = made["data"]["playlist_id"].as_i64().unwrap();
    let again = app.tool("add_to_playlist", json!({"playlist_id": id, "song_ids": [1]})).await;
    assert_eq!(again["data"]["added"], 0);
    let told = window.next().await;
    assert_eq!((told["do"].as_str(), told["playlist"].as_str(), told["added"].as_i64()), (Some("changed"), Some("Night"), Some(0)));
    let tagged = app.tool("tag_songs", json!({"song_ids": [1], "tags": ["calm"]})).await;
    assert_eq!(tagged["data"]["tagged"], 1);
    let told = window.next().await;
    assert_eq!((&told["do"], &told["on"]), (&json!("tagged"), &json!(true)));
    assert_eq!((&told["tags"][0]["name"], &told["tags"][0]["song_ids"]), (&json!("calm"), &json!([1])));
    let tags = app.tool("list_tags", json!({})).await;
    assert_eq!(tags["data"]["tags"][0]["name"], "calm");
    let unknown = app.tool("make_playlist", json!({"name": "Ghost", "song_ids": [99]})).await;
    assert!(unknown["error"].is_string());
    let lists = app.tool("list_playlists", json!({})).await;
    assert_eq!(lists["data"]["total"], 1);
}

#[tokio::test]
async fn a_playlist_that_fails_halfway_leaves_nothing() {
    let app = app();
    let (_, _stream) = app.window().await;
    let full = "CREATE TRIGGER no_room BEFORE INSERT ON playlist_songs WHEN NEW.song_id = 2 BEGIN SELECT RAISE(ABORT, 'full'); END";
    app.state.conn.lock().await.execute_batch(full).unwrap();
    let failed = app.tool("make_playlist", json!({"name": "Night", "song_ids": [1, 2]})).await;
    assert!(failed["error"].is_string(), "{failed}");
    assert_eq!(app.tool("list_playlists", json!({})).await["data"]["total"], 0);
    // and the name is free
    let made = app.tool("make_playlist", json!({"name": "Night", "song_ids": [1]})).await;
    assert_eq!(made["data"]["added"], 1);
}

#[tokio::test]
async fn the_window_hears_which_songs_changed_and_can_undo_exactly_that() {
    let app = app();
    let (_, mut window) = app.window().await;
    app.tool("tag_songs", json!({"song_ids": [1], "tags": ["calm"]})).await;
    window.next().await;
    let tags = || async { app.tool("list_tags", json!({})).await["data"]["tags"].clone() };
    let before = tags().await;

    app.tool("tag_songs", json!({"song_ids": [1, 2], "tags": ["Calm", "late"]})).await;
    let put = window.next().await["tags"].clone();
    let said: Vec<_> = put.as_array().unwrap().iter().map(|t| (&t["name"], &t["song_ids"], &t["made"])).collect();
    assert_eq!(said, [(&json!("calm"), &json!([2]), &json!(false)), (&json!("late"), &json!([1, 2]), &json!(true))]);
    let undone = app.ours("POST", "/api/tags/untag", json!({"tags": put})).await;
    assert_eq!(undone.0, StatusCode::OK, "{}", undone.1);
    assert_eq!(tags().await, before);

    let taken = app.tool("untag_songs", json!({"song_ids": [1, 2], "tags": [" CALM "]})).await;
    assert_eq!(taken, json!({"data": {"untagged": 1}}));
    assert_eq!(tags().await, json!([{"name": "calm", "songs": 0}]));
    let told = window.next().await;
    assert_eq!((&told["on"], &told["tags"][0]["song_ids"]), (&json!(false), &json!([1])));
    let undone = app.ours("POST", "/api/tags/restore", json!({"tags": told["tags"]})).await;
    assert_eq!(undone.0, StatusCode::OK, "{}", undone.1);
    assert_eq!(tags().await, before);
}

#[tokio::test]
async fn a_comma_ends_the_name_of_a_tag() {
    let app = app();
    let (_, _stream) = app.window().await;
    app.tool("tag_songs", json!({"song_ids": [1], "tags": ["Calm, late"]})).await;
    for tags in [",", "a,b,c,d,e,f,g,h,i,j,k"] {
        assert!(app.tool("tag_songs", json!({"song_ids": [1], "tags": [tags]})).await["error"].is_string(), "{tags}");
    }
    let tags = app.tool("list_tags", json!({})).await;
    assert_eq!(tags["data"]["tags"], json!([{"name": "calm", "songs": 1}, {"name": "late", "songs": 1}]));
}

#[tokio::test]
async fn a_smart_playlist_is_made_from_a_filter() {
    let app = app();
    let (_, mut window) = app.window().await;
    let make = |name: &str, filter: &str| app.tool("make_smart_playlist", json!({"name": name, "filter": filter}));
    let made = make(" Ben ", "artist:ben").await;
    let id = made["data"]["smart_playlist_id"].as_i64().unwrap();
    assert_eq!(window.next().await, json!({"do": "made", "smart": id, "name": "Ben"}));
    let songs = app.ours("GET", &format!("/api/smart-playlists/{id}/songs"), json!({})).await.1;
    let songs: Value = serde_json::from_str(&songs).unwrap();
    assert_eq!((songs["data"].as_array().unwrap().len(), &songs["data"][0]["id"]), (1, &json!(2)));

    assert_eq!(make("Ben", "artist:ann").await["error"], "A playlist with that name is already there");
    let wrong = make("Other", "(calm").await;
    assert_eq!(wrong["error"], app.tool("search_songs", json!({"query": "(calm", "language": "filter"})).await["error"]);
    assert!(wrong["error"].as_str().unwrap().contains("parenthesis"), "{wrong}");
    assert!(make(" ", "calm").await["error"].is_string());
    assert!(make("Other", " ").await["error"].is_string());
    let lists = app.tool("list_playlists", json!({})).await;
    assert_eq!(lists["data"]["total"], 1);
}

#[tokio::test]
async fn untagging_is_all_or_nothing() {
    let app = app();
    let (_, _stream) = app.window().await;
    app.tool("tag_songs", json!({"song_ids": [1], "tags": ["calm"]})).await;
    let missing = app.tool("untag_songs", json!({"song_ids": [1], "tags": ["calm", "loud"]})).await;
    assert_eq!(missing["error"], "There is no tag \"loud\"");
    let unknown = app.tool("untag_songs", json!({"song_ids": [1, 99], "tags": ["calm"]})).await;
    assert_eq!(unknown["error"], "There is no song with the id 99");
    for args in [
        json!({"song_ids": [], "tags": ["calm"]}),
        json!({"song_ids": vec![1; 501], "tags": ["calm"]}),
        json!({"song_ids": [1], "tags": []}),
        json!({"song_ids": [1], "tags": vec!["calm"; 11]}),
    ] {
        assert!(app.tool("untag_songs", args).await["error"].is_string());
    }
    let tags = app.tool("list_tags", json!({})).await;
    assert_eq!(tags["data"]["tags"], json!([{"name": "calm", "songs": 1}]));
}

#[tokio::test]
async fn a_door_without_a_window_answers_nothing() {
    let app = app();
    let (_, stream) = app.window().await;
    assert_eq!(app.tool("search_songs", json!({"query": "alpha"})).await["data"]["total"], 1);
    drop(stream);
    for (tool, args) in [
        ("search_songs", json!({"query": "alpha"})),
        ("list_playlists", json!({})),
        ("list_tags", json!({})),
        ("lyrics", json!({"song_id": 1})),
        ("tag_songs", json!({"song_ids": [1], "tags": ["calm"]})),
        ("untag_songs", json!({"song_ids": [1], "tags": ["calm"]})),
    ] {
        assert_eq!(app.tool(tool, args).await, json!({"error": NOT_OPEN}), "{tool}");
    }
}

#[tokio::test]
async fn a_door_that_closes_during_a_call_leaves_it_without_an_answer() {
    for again in [false, true] {
        for (tool, args) in [
            ("search_songs", json!({"query": "alpha"})),
            ("lyrics", json!({"song_id": 1})),
            ("make_playlist", json!({"name": "Night", "song_ids": [1]})),
            ("make_smart_playlist", json!({"name": "x", "filter": "calm"})),
            ("tag_songs", json!({"song_ids": [1], "tags": ["calm"]})),
            ("untag_songs", json!({"song_ids": [1], "tags": ["calm"]})),
        ] {
            let app = app();
            let (_, _stream) = app.window().await;
            // the library is busy, so the call has to wait
            let busy = app.state.conn.lock().await;
            let mut call = std::pin::pin!(app.tool(tool, args));
            assert!(tokio::time::timeout(Duration::from_millis(100), &mut call).await.is_err());
            app.door.close();
            // switched on again at once: that is another door
            let _new = if again { Some(app.window().await) } else { None };
            drop(busy);
            assert_eq!(call.await, json!({"error": NOT_OPEN}), "{tool}");
            let conn = app.state.conn.lock().await;
            let made: i64 = conn
                .query_row("SELECT (SELECT COUNT(*) FROM playlists) + (SELECT COUNT(*) FROM song_tags)", [], |r| r.get(0))
                .unwrap();
            assert_eq!(made, 0, "{tool}");
        }
    }
}
