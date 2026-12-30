//! A phone allows no second program, so the server runs inside the app: the
//! same steps as `aurora_server`'s `main`, on a runtime of its own, with a free
//! port and a token as on a computer, and its data in the app's private folder.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc::Sender;

use tauri::Manager;

use crate::{SidecarState, gen_token};

async fn serve(token: String, ready: Sender<u16>) -> anyhow::Result<()> {
    let db_path = aurora_core::paths::DB_PATH.clone();
    // before anything can go online
    aurora_core::proxy::load(&aurora_core::scrobble::secrets::path_for(&db_path));
    let conn = aurora_core::db::open_and_migrate(&db_path)?;
    // Android ends apps whenever it likes: that must not count against a file
    aurora_core::scanner::settle_last_exit(false);
    let (watcher, _shutdown) =
        aurora_server::background_watcher::start_background_watcher(db_path.clone());
    aurora_core::scanner::backfill::spawn_backfill(db_path.clone());
    aurora_core::scanner::waveforms::start(db_path.clone());
    let addon_state = Arc::new(aurora_server::routes::addons::AddonState::of(&conn));
    let state = Arc::new(aurora_server::AppState {
        conn: tokio::sync::Mutex::new(conn),
        db_path: Some(db_path.clone()),
        readers: Default::default(),
        addon_state,
        watcher_handle: Some(watcher),
        aurora_token: Some(token),
    });
    let router = aurora_server::build_router(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    ready.send(listener.local_addr()?.port())?;
    let _scrobbles =
        aurora_core::scrobble::start_sender(aurora_core::scrobble::runtime_for(&db_path), &db_path);
    aurora_server::kept::start(state);
    axum::serve(listener, router).await?;
    Ok(())
}

/// Starts the Python that lies in the package for the listener's own yt-dlp. Android unpacks the libraries of a package
/// beside each other, and runs programs from nowhere else.
fn python() -> Option<PathBuf> {
    let maps = std::fs::read_to_string("/proc/self/maps").ok()?;
    let ours = maps.lines().find_map(|line| line.find('/').map(|at| &line[at..]).filter(|file| file.ends_with("/libapp_lib.so")))?;
    Some(Path::new(ours).with_file_name("libaurora_python.so")).filter(|starter| starter.is_file())
}

/// Start the server in its own thread and return the port it listens on.
fn start_server(data: &Path, cache: &Path, token: String) -> anyhow::Result<u16> {
    std::fs::create_dir_all(data)?;
    // SAFETY: before the server's threads exist, and nothing else reads these
    unsafe {
        std::env::set_var("AURORA_DATA_DIR", data);
        std::env::set_var("HOME", data);
        std::env::set_var("TMPDIR", cache);
        if let Some(starter) = python() {
            std::env::set_var("AURORA_PYTHON", starter);
        }
    }
    let (ready, port) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("aurora-server".into())
        .spawn(move || {
            let served = tokio::runtime::Runtime::new()
                .map_err(anyhow::Error::from)
                .and_then(|runtime| runtime.block_on(serve(token, ready)));
            if let Err(e) = served {
                log::error!("server: {e:#}");
            }
        })?;
    Ok(port.recv_timeout(std::time::Duration::from_secs(30))?)
}

pub fn start(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let began = std::time::Instant::now();
    let token = gen_token();
    let data = app.path().app_data_dir()?.join("library");
    let port = start_server(&data, &app.path().app_cache_dir()?, token.clone())?;
    log::info!("server: listening after {} ms", began.elapsed().as_millis());
    {
        let state = app.state::<SidecarState>();
        *state.port.lock().unwrap_or_else(|e| e.into_inner()) = port;
        *state.token.lock().unwrap_or_else(|e| e.into_inner()) = token.clone();
    }
    let init = format!(
        "window.__AURORA_BASE_URL__ = \"http://127.0.0.1:{port}\";\nwindow.__AURORA_TOKEN__ = \"{token}\";"
    );
    tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::default())
        .initialization_script(&init)
        .build()?;
    Ok(())
}
