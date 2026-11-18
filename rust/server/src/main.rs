use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use tokio::sync::Mutex;

use aurora_server::AppState;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let db_path = std::env::var("AURORA_DB_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|_| aurora_core::paths::DB_PATH.clone());

    let port: u16 = std::env::var("AURORA_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8001);

    println!("Aurora Rust server starting...");
    println!("  DB path: {}", db_path.display());
    println!("  Port:    {port}");

    let conn = aurora_core::db::open_and_migrate(&db_path)?;
    let user_version: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    println!("  user_version: {user_version}");

    // Start background file watcher (native FS events, debounced)
    let (watcher_handle, _shutdown) =
        aurora_server::background_watcher::start_background_watcher(db_path.clone());
    println!("  Background watcher: started");

    aurora_core::scanner::backfill::spawn_backfill(db_path.clone());

    let aurora_token = std::env::var("AURORA_TOKEN").ok().filter(|t| !t.is_empty());
    if aurora_token.is_some() {
        println!("  Token:   configured (auth enabled)");
    }

    let state = Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: Some(db_path),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: Some(watcher_handle),
        aurora_token,
    });

    let app = aurora_server::build_router(state);

    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    println!("Listening on {addr}");

    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app).await?;

    Ok(())
}
