//! A library whose YouTube asks a stand-in for yt-dlp, with the sound on a small server.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use aurora_server::AppState;
use aurora_server::routes::addons::AddonState;
use aurora_server::routes::sources::{Sources, YouTube};
use serde_json::{Value, json};
use tokio::sync::Mutex;
use wiremock::{MockServer, Request, Respond, ResponseTemplate};

pub(crate) const ID: &str = "aurora.youtube";

/// Between two searches nobody waits for.
pub(crate) const PAUSE: Duration = Duration::from_millis(100);

pub(crate) struct Fixture {
    pub files: MockServer,
    pub app: axum::Router,
    pub state: Arc<AppState>,
    pub dir: tempfile::TempDir,
}

fn stand_in(dir: &Path) -> PathBuf {
    let built = Path::new(env!("CARGO_BIN_EXE_aurora_server")).with_file_name("examples");
    let name = format!("stand_in_yt_dlp{}", std::env::consts::EXE_SUFFIX);
    let program = dir.join(&name);
    std::fs::copy(built.join(name), &program).expect("cargo build -p aurora_server --examples makes the stand-in");
    program
}

/// A song as yt-dlp lists it; its sound is at `/file/<id>`.
pub(crate) fn entry(files: &MockServer, id: &str, title: &str, channel: &str, seconds: i64) -> Value {
    json!({
        "id": id, "title": title, "channel": channel, "duration": seconds, "channel_is_verified": null, "live_status": null,
        "thumbnails": [
            {"url": format!("{}/small.jpg", files.uri()), "width": 360},
            {"url": format!("{}/large.jpg", files.uri()), "width": 720},
        ],
        "url": format!("{}/file/{id}", files.uri()),
    })
}

/// Switched on, with the stand-in and no songs. `patience` as [`YouTube::with`] takes it.
pub(crate) async fn fixture(patience: Option<Duration>) -> Fixture {
    fixture_from(None, patience, PAUSE).await
}

pub(crate) async fn fixture_pausing(patience: Option<Duration>, pause: Duration) -> Fixture {
    fixture_from(None, patience, pause).await
}

/// With the sound on `host`, the only one it may come from.
pub(crate) async fn fixture_from(host: Option<String>, patience: Option<Duration>, pause: Duration) -> Fixture {
    fixture_with(|program, files| YouTube::with(Some(program), Some(host.unwrap_or(files.uri())), patience).pausing(pause)).await
}

/// `youtube` makes the source, from the stand-in and the server the sound is on.
pub(crate) async fn fixture_with(youtube: impl FnOnce(PathBuf, &MockServer) -> YouTube) -> Fixture {
    let files = MockServer::start().await;
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("aurora.db");
    let conn = aurora_core::db::open_and_migrate(&db_path).unwrap();
    let mut addon_state = AddonState::new();
    addon_state.sources = Sources::new(vec![Box::new(youtube(stand_in(dir.path()), &files))]);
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
    let f = Fixture { files, app: aurora_server::build_router(state.clone()), state, dir };
    f.songs(&[]);
    f
}

impl Fixture {
    pub(crate) fn songs(&self, songs: &[Value]) {
        std::fs::write(self.dir.path().join("songs.json"), json!(songs).to_string()).unwrap();
    }

    pub(crate) fn mode(&self, mode: &str) {
        std::fs::write(self.dir.path().join("mode"), mode).unwrap();
    }

    /// Every time yt-dlp was started.
    pub(crate) fn asked(&self) -> Vec<Value> {
        let asked = std::fs::read_to_string(self.dir.path().join("asked")).unwrap_or_default();
        asked.lines().map(|line| serde_json::from_str(line).unwrap()).collect()
    }
}

/// A file as a host gives it: the part it is asked for, after `wait`.
pub(crate) struct Ranged {
    pub bytes: Vec<u8>,
    pub kind: &'static str,
    pub wait: Duration,
}

impl Respond for Ranged {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let range = request.headers["range"].to_str().unwrap().strip_prefix("bytes=").unwrap();
        let (from, last) = range.split_once('-').unwrap();
        let size = self.bytes.len();
        let (from, last) = (from.parse::<usize>().unwrap(), last.parse().map_or(size - 1, |last: usize| last.min(size - 1)));
        ResponseTemplate::new(206)
            .insert_header("content-range", format!("bytes {from}-{last}/{size}"))
            .set_body_raw(&self.bytes[from..=last], self.kind)
            .set_delay(self.wait)
    }
}
