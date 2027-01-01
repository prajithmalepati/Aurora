use std::net::SocketAddr;
use std::sync::Arc;

use tokio::sync::Mutex;

use aurora_server::AppState;

/// EX_CONFIG: the database could not be opened or migrated; retrying cannot help.
const EXIT_FATAL_STARTUP: i32 = 78;

/// When `AURORA_PARENT_PID` is set (by the desktop shell), exit once that
/// parent is gone: the parent pid changes (re-parented) or becomes 1.
#[cfg(unix)]
fn spawn_parent_watch(door_files: [std::path::PathBuf; 2]) {
    let Some(original) = std::env::var("AURORA_PARENT_PID")
        .ok()
        .and_then(|v| v.parse::<u32>().ok())
    else {
        return;
    };
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(2));
        let now = std::os::unix::process::parent_id();
        if now != original || now == 1 {
            eprintln!("parent process gone, exiting");
            door_files.iter().for_each(|f| drop(std::fs::remove_file(f)));
            std::process::exit(0);
        }
    });
}

#[cfg(not(unix))]
fn spawn_parent_watch(_door_files: [std::path::PathBuf; 2]) {}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    // the bridge an assistant starts: before anything is printed or opened
    if std::env::args().nth(1).as_deref() == Some("mcp") {
        return aurora_server::assistant::bridge::run_stdio().await;
    }

    let db_path = aurora_core::paths::env_path("AURORA_DB_PATH")
        .unwrap_or_else(|| aurora_core::paths::DB_PATH.clone());

    let port: u16 = std::env::var("AURORA_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8001);

    let door_files = [aurora_server::assistant::file_for(&db_path), aurora_server::tool_door::file_for(&db_path)];
    spawn_parent_watch(door_files.clone());

    // before anything can go online
    aurora_core::proxy::load(&aurora_core::scrobble::secrets::path_for(&db_path));

    println!("Aurora Rust server starting...");
    println!("  DB path: {}", db_path.display());
    println!("  Port:    {port}");

    let conn = match aurora_core::db::open_and_migrate(&db_path) {
        Ok(conn) => conn,
        Err(e) => {
            // Distinct exit code: the desktop shell must not retry this as a bind race.
            eprintln!("Error: {e:#}");
            std::process::exit(EXIT_FATAL_STARTUP);
        }
    };
    let user_version: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    println!("  user_version: {user_version}");

    // Before anything can scan. Only the desktop shell's "closed" clears the
    // last run's scan entries; with no word they count, as for a crash.
    let closed = std::env::var("AURORA_LAST_EXIT").is_ok_and(|v| v == "closed");
    aurora_core::scanner::settle_last_exit(!closed);

    // Start background file watcher (native FS events, debounced)
    let (watcher_handle, _shutdown) =
        aurora_server::background_watcher::start_background_watcher(db_path.clone());
    println!("  Background watcher: started");

    let changes = watcher_handle.changes.clone();
    aurora_core::scanner::backfill::spawn_backfill(db_path.clone(), move || {
        changes.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    });
    aurora_core::scanner::waveforms::start(db_path.clone());

    let aurora_token = std::env::var("AURORA_TOKEN").ok().filter(|t| !t.is_empty());
    if aurora_token.is_some() {
        println!("  Token:   configured (auth enabled)");
    }

    let addon_state = Arc::new(aurora_server::routes::addons::AddonState::of(&conn));

    let state = Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: Some(db_path.clone()),
        readers: Default::default(),
        addon_state,
        watcher_handle: Some(watcher_handle),
        aurora_token,
    });

    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    println!("Listening on {addr}");

    let listener = tokio::net::TcpListener::bind(addr).await?;
    // the files of an earlier run that did not end well; its port may be anybody's now
    door_files.iter().for_each(|f| drop(std::fs::remove_file(f)));
    let door = Arc::new(aurora_server::assistant::Door::new(Some(&db_path), listener.local_addr()?.port()));
    let app = aurora_server::build_router_with(state.clone(), door);
    // Only a process that owns the port sends scrobbles.
    let _scrobble_sender =
        aurora_core::scrobble::start_sender(aurora_core::scrobble::runtime_for(&db_path), &db_path);
    aurora_server::routes::go_on_finding(state.clone(), std::time::Duration::from_secs(30));
    aurora_server::kept::start(state);
    axum::serve(listener, app).await?;

    Ok(())
}
