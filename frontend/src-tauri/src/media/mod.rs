//! "Now playing" and the media keys for the songs that Aurora's own engine plays. The web view gives these only to
//! sound the page makes itself, so here the shell does it. The page decides which of the two shows a song
//! (`frontend/src/lib/shellMedia.ts`): never both.

#[cfg(target_os = "linux")]
mod mpris;
mod playing;
#[cfg(windows)]
mod smtc;

use std::sync::{Arc, mpsc};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, State};

use crate::{SidecarState, lock};
use playing::{Button, Fault, NowPlaying, Press, Shown, System};

const EVENT_NAME: &str = "aurora-media";

/// How often the place of a playing song is told again, for a system that does not count along.
const EVERY: Duration = Duration::from_secs(5);

pub(crate) struct MediaState(mpsc::Sender<Option<Shown>>);

/// What plays now; none when nothing does, or the page shows it itself.
#[tauri::command]
pub(crate) fn media_show(media: State<'_, MediaState>, now: Option<NowPlaying>) {
    let _ = media.0.send(now.map(Shown::new));
}

/// To be called before there is a window. The system is not asked for anything until a song plays.
pub(crate) fn start(app: &AppHandle) {
    #[cfg(windows)]
    smtc::name_program(&app.config().identifier);
    let (tell, told) = mpsc::channel();
    app.manage(MediaState(tell));
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("aurora-media".into())
        .spawn(move || playing::run(&told, EVERY, || system(&app), |path| cover(&app, path)));
    if let Err(e) = spawned {
        log::warn!("media controls: {e}");
    }
}

fn system(app: &AppHandle) -> Result<Box<dyn System>, Fault> {
    let press = press(app);
    #[cfg(target_os = "linux")]
    {
        let dir = app.path().runtime_dir().or_else(|_| app.path().app_cache_dir())?;
        let covers = dir.join(&app.config().identifier).join("now-playing");
        Ok(Box::new(mpris::Controls::new(zbus::blocking::connection::Builder::session()?, press, covers)?))
    }
    #[cfg(windows)]
    {
        let window = app.get_webview_window("main").ok_or("no window")?;
        Ok(Box::new(smtc::Controls::new(window.hwnd()?, press)?))
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    {
        let _ = press;
        Err("none here".into())
    }
}

fn press(app: &AppHandle) -> Press {
    let app = app.clone();
    Arc::new(move |button| {
        if button != Button::Raise {
            let _ = app.emit(EVENT_NAME, button);
        } else if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    })
}

/// A cover from the sidecar, the only one that is ever sent the token.
fn cover(app: &AppHandle, path: &str) -> Option<Vec<u8>> {
    if !path.starts_with("/api/") {
        return None;
    }
    let sidecar = app.state::<SidecarState>();
    let (port, token) = (*lock(&sidecar.port), lock(&sidecar.token).clone());
    let client = reqwest::blocking::Client::builder().timeout(Duration::from_secs(5)).no_proxy().build().ok()?;
    let answer = client
        .get(format!("http://127.0.0.1:{port}{path}"))
        .header("X-Aurora-Token", token)
        .send()
        .and_then(|a| a.error_for_status())
        .ok()?;
    Some(answer.bytes().ok()?.to_vec())
}
