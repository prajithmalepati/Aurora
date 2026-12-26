//! The door for programs on this computer that bring new songs. While the
//! user's setting is on, the window holds a stream open here, and `tools.json`
//! beside the database holds the port and a key of its own. That key opens
//! three calls: look through a folder of the library, try the songs playlists
//! wait for again, and hear when that is done. Answers hold numbers, never a
//! title or a path.

use std::convert::Infallible;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{broadcast, mpsc};

use crate::AppState;
use crate::assistant::Door;
use crate::door_key::DoorKey;
use crate::routes::watcher::existing_folder;

pub const KEY_HEADER: &str = "x-aurora-tools";
pub const BUSY: &str = "Aurora is still looking. Try again when it is done";
pub const NOT_IN_LIBRARY: &str = "That is not a folder of Aurora's library";
const FILE: &str = "tools.json";
const NOT_A_CALL: &str = "That is not a call Aurora knows";
const FAILED: &str = "Aurora could not look";

/// Where the port and key stand: beside the database, in the data folder.
pub fn file_for(db_path: &Path) -> PathBuf {
    db_path.with_file_name(FILE)
}

#[derive(Default)]
struct Inner {
    last: u64,
    windows: Vec<(u64, mpsc::Sender<Value>)>,
    /// `Some` while the door is open.
    events: Option<broadcast::Sender<Value>>,
}

pub struct ToolDoor {
    key: DoorKey,
    inner: Mutex<Inner>,
    looking: AtomicBool,
}

impl ToolDoor {
    /// This door has the port and folder of the assistant's, and nothing else of it.
    pub fn beside(door: &Door) -> Self {
        ToolDoor { key: door.key.beside(FILE), inner: Mutex::default(), looking: AtomicBool::new(false) }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Switch off: the file goes, the key is forgotten and the streams end.
    fn close(&self) {
        self.shut(&mut self.lock());
    }

    fn shut(&self, inner: &mut Inner) {
        *inner = Inner { last: inner.last, ..Inner::default() };
        self.key.close();
    }

    /// Take a window in, opening the door for the first one.
    fn join(&self) -> std::io::Result<(u64, mpsc::Receiver<Value>)> {
        let mut inner = self.lock();
        self.key.open()?;
        inner.events.get_or_insert_with(|| broadcast::channel(64).0);
        inner.last += 1;
        let id = inner.last;
        let (news, received) = mpsc::channel(16);
        inner.windows.push((id, news));
        Ok((id, received))
    }

    /// The last window that goes closes the door.
    fn leave(&self, id: u64) {
        let mut inner = self.lock();
        let before = inner.windows.len();
        inner.windows.retain(|(window, _)| *window != id);
        if before > 0 && inner.windows.is_empty() {
            self.shut(&mut inner);
        }
    }

    fn tell(&self, event: Value) {
        if let Some(events) = &self.lock().events {
            let _ = events.send(event);
        }
    }

    /// The windows show what is new.
    fn refresh_windows(&self) {
        for (_, window) in &self.lock().windows {
            let _ = window.try_send(json!({"do": "changed"}));
        }
    }

    /// What came of it, said to everyone who listens.
    fn found(&self, state: &AppState, songs: usize, waiting: usize) {
        if waiting > 0 {
            self.tell(json!({"event": "waiting_found", "songs": waiting}));
            crate::kept::wake(state, false);
        }
        if songs + waiting > 0 {
            self.refresh_windows();
        }
    }
}

/// The right to look; released on drop.
struct Turn(Arc<ToolDoor>);

impl Turn {
    fn take(door: &Arc<ToolDoor>) -> Option<Turn> {
        (!door.looking.swap(true, Ordering::AcqRel)).then(|| Turn(door.clone()))
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        self.0.looking.store(false, Ordering::Release);
    }
}

type Held = Extension<Arc<ToolDoor>>;

/// The window's own calls; they sit behind the app's token like the rest.
pub(crate) fn window_routes(door: Arc<ToolDoor>) -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/tools/window", post(open))
        .route("/api/tools/off", post(off))
        .layer(Extension(door))
}

/// The three calls the key opens. No CORS: a web page has no use for them.
pub(crate) fn routes(door: Arc<ToolDoor>) -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/tools/look", post(look))
        .route("/api/tools/waiting", post(waiting))
        .route("/api/tools/events", get(events))
        .layer(axum::middleware::from_fn_with_state(door.clone(), guard))
        .layer(Extension(door))
}

/// Nothing of a request is read before its key.
async fn guard(State(door): State<Arc<ToolDoor>>, request: Request, next: Next) -> Response {
    match door.key.refuses(request.headers(), KEY_HEADER) {
        Some(status) => status.into_response(),
        None => next.run(request).await,
    }
}

fn error(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"error": message}))).into_response()
}

fn event_stream(body: Body) -> Response {
    ([(header::CONTENT_TYPE, "text/event-stream"), (header::CACHE_CONTROL, "no-cache")], body).into_response()
}

struct Leaves(Arc<ToolDoor>, u64);

impl Drop for Leaves {
    fn drop(&mut self) {
        self.0.leave(self.1);
    }
}

/// POST /api/tools/window: open while this stream is, and says when the library has changed.
async fn open(Extension(door): Held) -> Response {
    let Ok((id, mut news)) = door.join() else {
        return error(StatusCode::INTERNAL_SERVER_ERROR, "The door could not be opened");
    };
    let leaves = Leaves(door, id);
    let stream = async_stream::stream! {
        let _leaves = leaves;
        yield Ok::<_, Infallible>(": open\n\n".to_string());
        loop {
            match tokio::time::timeout(Duration::from_secs(15), news.recv()).await {
                Ok(Some(news)) => yield Ok(format!("data: {news}\n\n")),
                Ok(None) => break,
                Err(_) => yield Ok(": keepalive\n\n".to_string()),
            }
        }
    };
    event_stream(Body::from_stream(stream))
}

async fn off(Extension(door): Held) -> StatusCode {
    door.close();
    StatusCode::OK
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Look {
    folder: String,
}

/// POST /api/tools/look: answers at once; the events say when it is done.
async fn look(State(state): State<Arc<AppState>>, Extension(door): Held, Json(call): Json<Value>) -> Response {
    let Ok(Look { folder }) = serde_json::from_value(call) else {
        return error(StatusCode::BAD_REQUEST, NOT_A_CALL);
    };
    let Some(turn) = Turn::take(&door) else { return error(StatusCode::CONFLICT, BUSY) };
    let roots = aurora_core::db::queries::list_active_watched_folders(&*state.conn.lock().await);
    let (Ok(roots), Some(db_path)) = (roots, state.db_path.clone()) else {
        return error(StatusCode::INTERNAL_SERVER_ERROR, FAILED);
    };
    let checked = tokio::task::spawn_blocking(move || in_library(&folder, roots.iter().map(|(_, path)| path.as_str())));
    let Ok(Some(folder)) = checked.await else { return error(StatusCode::FORBIDDEN, NOT_IN_LIBRARY) };

    door.tell(json!({"event": "look_started"}));
    tokio::spawn(async move {
        let result = tokio::task::spawn_blocking(move || {
            let conn = aurora_core::db::open_and_migrate(&db_path)?;
            aurora_core::scanner::db::import_scanned_songs(&conn, &folder, None, None, None)
        })
        .await;
        // whoever hears that it is done may ask for the next one
        drop(turn);
        match result {
            Ok(Ok(r)) => {
                let changed = (r.imported + r.replaced).saturating_sub(r.new_songs);
                door.tell(json!({"event": "look_done", "new": r.new_songs, "changed": changed}));
                door.found(&state, r.new_songs + changed + r.pictures, r.waiting_found);
            }
            _ => {
                eprintln!("Tools: a look failed");
                door.tell(json!({"event": "look_done", "new": 0, "changed": 0, "failed": true}));
            }
        }
    });
    (StatusCode::ACCEPTED, Json(json!({"data": {"started": true}}))).into_response()
}

/// POST /api/tools/waiting: the songs playlists wait for are looked for in the library again.
async fn waiting(State(state): State<Arc<AppState>>, Extension(door): Held) -> Response {
    let Some(_turn) = Turn::take(&door) else { return error(StatusCode::CONFLICT, BUSY) };
    let Some(db_path) = state.db_path.clone() else { return error(StatusCode::INTERNAL_SERVER_ERROR, FAILED) };
    let settled = tokio::task::spawn_blocking(move || {
        let conn = aurora_core::db::open_and_migrate(&db_path)?;
        anyhow::Ok(aurora_core::db::waiting::settle_after_change(&conn))
    })
    .await;
    let Ok(Ok(songs)) = settled else { return error(StatusCode::INTERNAL_SERVER_ERROR, FAILED) };
    door.found(&state, 0, songs);
    Json(json!({"data": {"found": songs}})).into_response()
}

/// GET /api/tools/events: numbers only, until the door closes.
async fn events(Extension(door): Held) -> Response {
    let Some(mut heard) = door.lock().events.as_ref().map(broadcast::Sender::subscribe) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    drop(door);
    let stream = async_stream::stream! {
        yield Ok::<_, Infallible>(": open\n\n".to_string());
        loop {
            match tokio::time::timeout(Duration::from_secs(15), heard.recv()).await {
                Ok(Ok(event)) => yield Ok(format!("data: {event}\n\n")),
                Ok(Err(broadcast::error::RecvError::Lagged(_))) => {}
                Ok(Err(broadcast::error::RecvError::Closed)) => break,
                Err(_) => yield Ok(": keepalive\n\n".to_string()),
            }
        }
    };
    event_stream(Body::from_stream(stream))
}

/// The folder as it is stored, when it is one of `roots` or lies in one. The
/// text is compared before the disk is touched: asking Windows about another
/// computer's folder would already sign in there. Then once more with every
/// link followed.
fn in_library<'a>(folder: &str, roots: impl Iterator<Item = &'a str> + Clone) -> Option<String> {
    let asked = Path::new(folder);
    let inside = |path: &Path| roots.clone().any(|root| lies_in(path, Path::new(root)));
    if !asked.is_absolute() || asked.components().any(|c| c == Component::ParentDir) || !inside(asked) {
        return None;
    }
    existing_folder(folder).filter(|real| inside(Path::new(real)))
}

fn lies_in(path: &Path, root: &Path) -> bool {
    let mut parts = path.components();
    root.is_absolute() && root.components().all(|part| parts.next().is_some_and(|p| same(p, part)))
}

fn same(a: Component, b: Component) -> bool {
    a == b || (cfg!(windows) && a.as_os_str().eq_ignore_ascii_case(b.as_os_str()))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Folders {
        _dir: tempfile::TempDir,
        library: PathBuf,
        other: PathBuf,
    }

    fn folders() -> Folders {
        let dir = tempfile::tempdir().unwrap();
        let base = PathBuf::from(existing_folder(dir.path().to_str().unwrap()).unwrap());
        let (library, other) = (base.join("music"), base.join("music2"));
        std::fs::create_dir_all(library.join("new").join("album")).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        Folders { _dir: dir, library, other }
    }

    fn asked(folder: &Path, root: &Path) -> Option<String> {
        in_library(folder.to_str().unwrap(), [root.to_str().unwrap()].into_iter())
    }

    #[test]
    fn a_library_folder_and_what_lies_in_it() {
        let f = folders();
        let deep = f.library.join("new").join("album");
        assert_eq!(asked(&f.library, &f.library).as_deref(), f.library.to_str());
        assert_eq!(asked(&deep, &f.library).as_deref(), deep.to_str());
    }

    #[test]
    fn everything_else_is_refused() {
        let f = folders();
        let file = f.library.join("a.txt");
        std::fs::write(&file, "x").unwrap();
        for folder in [
            f.other.clone(),
            f.library.parent().unwrap().into(),
            f.library.join("..").join("music2"),
            f.library.join("new").join("..").join("new"),
            f.library.join("not there"),
            file,
            "".into(),
            "music".into(),
            "/".into(),
            r"\\nas\music".into(),
            "//nas/music".into(),
            r"\\?\C:\Windows".into(),
            r"\\.\C:\Windows".into(),
            r"Q:\music".into(),
            "Q:music".into(),
        ] {
            assert_eq!(asked(&folder, &f.library), None, "{folder:?}");
        }
        assert_eq!(in_library(f.library.to_str().unwrap(), std::iter::empty()), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_out_is_refused() {
        let f = folders();
        let link = f.library.join("link");
        std::os::unix::fs::symlink(&f.other, &link).unwrap();
        std::fs::create_dir(f.other.join("in")).unwrap();
        assert_eq!(asked(&link, &f.library), None);
        assert_eq!(asked(&link.join("in"), &f.library), None);
    }

    #[cfg(windows)]
    #[test]
    fn windows_names_have_no_case() {
        let f = folders();
        let loud = PathBuf::from(f.library.to_str().unwrap().to_uppercase());
        assert!(asked(&loud, &f.library).is_some());
    }

    #[test]
    fn one_turn_at_a_time() {
        let door = Arc::new(ToolDoor::beside(&Door::new(None, 0)));
        let turn = Turn::take(&door);
        assert!(turn.is_some());
        assert!(Turn::take(&door).is_none());
        drop(turn);
        assert!(Turn::take(&door).is_some());
    }
}
