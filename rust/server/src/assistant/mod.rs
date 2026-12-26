//! The door for an assistant on this computer. While the user's setting is on,
//! the window holds a stream open here, and one small file beside the database
//! holds the port and a key of its own. That key opens `/api/assistant/tool`
//! and nothing else; the window's calls take the app's token like any other.

use std::collections::HashMap;
use std::convert::Infallible;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use axum::Json;
use axum::body::Body;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot};

use aurora_core::rusqlite::Connection;
use aurora_core::scrobble::secrets::write_private;

use crate::AppState;

pub mod bridge;
mod tools;

pub const NOT_OPEN: &str = "Aurora is not open";
pub const KEY_HEADER: &str = "x-aurora-assistant";

/// Where the port and key stand: beside the database, in the data folder.
pub fn file_for(db_path: &Path) -> PathBuf {
    db_path.parent().unwrap_or_else(|| Path::new(".")).join("assistant.json")
}

/// What the window last said it was doing.
#[derive(Deserialize, Clone)]
pub struct Playing {
    pub song: Option<i64>,
    pub playing: bool,
    /// Seconds into the song.
    pub position: f64,
    pub duration: f64,
    /// 0 to 1.
    pub volume: f64,
    pub repeat: String,
    pub shuffle: bool,
    pub index: usize,
    pub queue: Vec<i64>,
}

struct Window {
    id: u64,
    commands: mpsc::Sender<Value>,
    said: Option<(Playing, Instant)>,
}

#[derive(Default)]
struct Inner {
    /// `Some` while the door is open.
    key: Option<String>,
    /// Oldest first: the last one that is still there counts.
    windows: Vec<Window>,
    last: u64,
    waiting: HashMap<u64, (u64, oneshot::Sender<Option<String>>)>,
}

impl Inner {
    fn newest(&self) -> Option<&Window> {
        self.windows.iter().rev().find(|w| !w.commands.is_closed())
    }
}

pub struct Door {
    file: Option<PathBuf>,
    port: u16,
    wait: Duration,
    inner: Mutex<Inner>,
}

impl Door {
    pub fn new(db_path: Option<&Path>, port: u16) -> Self {
        Door { file: db_path.map(file_for), port, wait: Duration::from_secs(5), inner: Mutex::default() }
    }

    /// How long a command waits for the window.
    pub fn waiting(mut self, wait: Duration) -> Self {
        self.wait = wait;
        self
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Switch off: the file goes, the key is forgotten and the streams end.
    pub fn close(&self) {
        let mut inner = self.lock();
        *inner = Inner { last: inner.last, ..Inner::default() };
        if let Some(file) = &self.file {
            let _ = std::fs::remove_file(file);
        }
    }

    /// Take a window in, opening the door for the first one.
    fn join(&self) -> std::io::Result<(u64, mpsc::Receiver<Value>)> {
        let mut inner = self.lock();
        if inner.key.is_none() {
            let mut bytes = [0u8; 32];
            getrandom::fill(&mut bytes).map_err(std::io::Error::other)?;
            let key: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
            self.write(&key)?;
            inner.key = Some(key);
        }
        inner.windows.retain(|w| !w.commands.is_closed());
        inner.last += 1;
        let id = inner.last;
        let (commands, received) = mpsc::channel(16);
        inner.windows.push(Window { id, commands, said: None });
        Ok((id, received))
    }

    fn write(&self, key: &str) -> std::io::Result<()> {
        let file = self.file.as_ref().ok_or_else(|| std::io::Error::other("there is no data folder"))?;
        let tmp = file.with_extension("json.tmp");
        let _ = std::fs::remove_file(&tmp);
        write_private(&tmp, json!({"port": self.port, "key": key}).to_string().as_bytes())?;
        std::fs::rename(&tmp, file)
    }

    fn opens(&self, key: &str) -> bool {
        self.lock().key.as_deref().is_some_and(|k| crate::constant_time_eq(k, key))
    }

    /// What the window that counts is doing.
    fn playing(&self) -> Result<Playing, String> {
        let inner = self.lock();
        let (said, at) = inner.newest().and_then(|w| w.said.as_ref()).ok_or(NOT_OPEN)?;
        let mut now = said.clone();
        if now.playing {
            now.position += at.elapsed().as_secs_f64();
            if now.duration > 0.0 {
                now.position = now.position.min(now.duration);
            }
        }
        Ok(now)
    }

    fn there(&self) -> Result<(), String> {
        self.lock().newest().map(|_| ()).ok_or_else(|| NOT_OPEN.into())
    }

    /// Hand the window a command and wait for what it says.
    async fn command(&self, mut command: Value) -> Result<(), String> {
        let (number, answer) = {
            let mut inner = self.lock();
            inner.last += 1;
            let number = inner.last;
            let window = inner.newest().ok_or(NOT_OPEN)?;
            let (id, commands) = (window.id, window.commands.clone());
            command["id"] = number.into();
            commands.try_send(command).map_err(|_| "Aurora is busy")?;
            let (said, answer) = oneshot::channel();
            inner.waiting.insert(number, (id, said));
            (number, answer)
        };
        let answer = tokio::time::timeout(self.wait, answer).await;
        self.lock().waiting.remove(&number);
        match answer {
            Ok(Ok(None)) => Ok(()),
            Ok(Ok(Some(error))) => Err(error),
            Ok(Err(_)) => Err(NOT_OPEN.into()),
            Err(_) => Err("Aurora did not answer in time".into()),
        }
    }

    /// Tell the window what has changed; nothing is waited for.
    fn tell(&self, news: Value) {
        if let Some(window) = self.lock().newest() {
            let _ = window.commands.try_send(news);
        }
    }
}

/// One call of the assistant's, good only while the door it came through is open.
struct Visit<'a> {
    door: &'a Door,
    key: &'a str,
}

impl std::ops::Deref for Visit<'_> {
    type Target = Door;
    fn deref(&self) -> &Door {
        self.door
    }
}

impl Visit<'_> {
    /// Closed and opened again, it is another door with another key.
    fn still(&self) -> Result<(), String> {
        if self.opens(self.key) { self.there() } else { Err(NOT_OPEN.into()) }
    }

    /// The library, if the door is still open when its turn comes.
    async fn library<'s>(&self, state: &'s AppState) -> Result<tokio::sync::MutexGuard<'s, Connection>, String> {
        let conn = state.conn.lock().await;
        self.still().map(|()| conn)
    }
}

/// The window's own calls; they sit behind the app's token like the rest.
pub(crate) fn window_routes(door: Arc<Door>) -> axum::Router<Arc<AppState>> {
    axum::Router::new()
        .route("/api/assistant/window", post(open))
        .route("/api/assistant/off", post(off))
        .route("/api/assistant/state", post(said))
        .route("/api/assistant/reply", post(reply))
        .route("/api/assistant/command", get(command_line))
        .layer(axum::Extension(door))
}

/// The one request the assistant's key opens. No CORS: a web page has no use for it.
pub(crate) fn tool_routes(door: Arc<Door>) -> axum::Router<Arc<AppState>> {
    axum::Router::new().route("/api/assistant/tool", post(tool)).layer(axum::Extension(door))
}

type Held = axum::Extension<Arc<Door>>;

/// POST /api/assistant/window: the stream the commands come down.
async fn open(axum::Extension(door): Held) -> Response {
    let Ok((id, mut commands)) = door.join() else {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"detail": "The door could not be opened"})))
            .into_response();
    };
    drop(door);
    let stream = async_stream::stream! {
        yield Ok::<_, Infallible>(format!("data: {}\n\n", json!({"window": id})));
        loop {
            match tokio::time::timeout(Duration::from_secs(15), commands.recv()).await {
                Ok(Some(command)) => yield Ok(format!("data: {command}\n\n")),
                Ok(None) => break,
                Err(_) => yield Ok(": keepalive\n\n".to_string()),
            }
        }
    };
    ([(header::CONTENT_TYPE, "text/event-stream"), (header::CACHE_CONTROL, "no-cache")], Body::from_stream(stream))
        .into_response()
}

async fn off(axum::Extension(door): Held) -> StatusCode {
    door.close();
    StatusCode::OK
}

#[derive(Deserialize)]
struct Said {
    window: u64,
    #[serde(flatten)]
    playing: Playing,
}

async fn said(axum::Extension(door): Held, Json(said): Json<Said>) -> StatusCode {
    let mut inner = door.lock();
    match inner.windows.iter_mut().find(|w| w.id == said.window) {
        Some(window) => {
            window.said = Some((said.playing, Instant::now()));
            StatusCode::OK
        }
        None => StatusCode::NOT_FOUND,
    }
}

#[derive(Deserialize)]
struct Reply {
    window: u64,
    id: u64,
    error: Option<String>,
}

async fn reply(axum::Extension(door): Held, Json(reply): Json<Reply>) -> StatusCode {
    let mut inner = door.lock();
    if inner.waiting.get(&reply.id).is_some_and(|(window, _)| *window == reply.window)
        && let Some((_, said)) = inner.waiting.remove(&reply.id)
    {
        let _ = said.send(reply.error);
        return StatusCode::OK;
    }
    StatusCode::NOT_FOUND
}

/// What an assistant's configuration needs to start the bridge. An AppImage
/// unpacks to another place at every start, so it is named by its own file.
async fn command_line() -> Json<Value> {
    let program = std::env::current_exe().unwrap_or_default();
    let ours = |appdir: std::ffi::OsString| program.starts_with(appdir);
    let command = std::env::var_os("APPIMAGE")
        .filter(|_| std::env::var_os("APPDIR").is_some_and(ours))
        .map_or_else(|| program.clone(), PathBuf::from);
    Json(json!({"command": command.to_string_lossy(), "args": ["mcp"]}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Call {
    tool: String,
    #[serde(default)]
    args: Value,
}

async fn tool(
    State(state): State<Arc<AppState>>,
    axum::Extension(door): Held,
    headers: HeaderMap,
    Json(call): Json<Value>,
) -> Response {
    // a browser says where a request comes from; the bridge is not one
    if headers.contains_key(header::ORIGIN) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let key = headers.get(KEY_HEADER).and_then(|v| v.to_str().ok());
    let Some(key) = key.filter(|k| door.opens(k)) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let visit = Visit { door: &door, key };
    let answer = match serde_json::from_value::<Call>(call) {
        Ok(call) => tools::run(&state, &visit, &call.tool, call.args).await,
        Err(_) => Err("That is not a tool call".into()),
    };
    // it may have been closed meanwhile
    let answer = visit.still().and(answer);
    Json(match answer {
        Ok(data) => json!({"data": data}),
        Err(error) => json!({"error": error}),
    })
    .into_response()
}
