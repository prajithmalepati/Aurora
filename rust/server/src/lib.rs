use std::path::PathBuf;
use std::sync::Arc;

use tokio::sync::Mutex;
use tower_http::cors::CorsLayer;

pub mod assistant;
pub mod background_watcher;
mod door_key;
pub mod kept;
mod own_folder;
pub mod routes;
pub mod server_sync;
pub mod tool_door;
pub mod translator;
mod unzip;
pub mod webdav;

/// Shared application state — holds a single rusqlite Connection
/// plus the DB file path (for opening scan-dedicated connections).
///
/// Wrapped in `Arc<Mutex<>>` so axum handlers can share it.
/// A Connection may move between threads but not be used by two at once (it is
/// not `Sync`), hence the `Mutex`, held only during synchronous DB calls.
pub struct AppState {
    pub conn: Mutex<aurora_core::rusqlite::Connection>,
    /// Path to the SQLite DB file. None for in-memory test harness.
    pub db_path: Option<PathBuf>,
    pub readers: Readers,
    /// Addon proxy state (HTTP client, rate limiters), and the translator, which uses the same client.
    pub addon_state: Arc<routes::addons::AddonState>,
    /// Background file watcher handle — endpoints signal reconfiguration.
    pub watcher_handle: Option<background_watcher::WatcherHandle>,
    /// Sidecar auth token. When `Some`, all `/api/*` except `OPTIONS` and a bare
    /// `/api/health` require a matching `X-Aurora-Token` header or `?token=`
    /// query parameter. When `None`, auth is fully disabled (web-dev mode).
    pub aurora_token: Option<String>,
}

/// The state of a server, and all that works beside it: the watcher, and what reads files in the background. One way for
/// the program on a computer and for the phone app, which has the server inside. `scanner::settle_last_exit` comes
/// before, as from here on files are read. Dropping the second value ends the watcher.
pub fn start(
    db_path: PathBuf,
    conn: aurora_core::rusqlite::Connection,
    aurora_token: Option<String>,
) -> (Arc<AppState>, tokio::sync::watch::Sender<bool>) {
    let (watcher, shutdown) = background_watcher::start_background_watcher(db_path.clone());
    let changes = watcher.changes.clone();
    aurora_core::scanner::backfill::spawn_backfill(db_path.clone(), move || {
        changes.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    });
    aurora_core::scanner::waveforms::start(db_path.clone());
    let addon_state = Arc::new(routes::addons::AddonState::of(&conn));
    let state = Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: Some(db_path),
        readers: Readers::default(),
        addon_state,
        watcher_handle: Some(watcher),
        aurora_token,
    });
    (state, shutdown)
}

/// Connections that only read, kept for the next one who needs it: a new one has to bring the whole file into memory
/// anew, which takes longer than most reads.
#[derive(Default)]
pub struct Readers(std::sync::Mutex<Vec<aurora_core::rusqlite::Connection>>);

impl Readers {
    /// More than this are open only while they are needed.
    const KEPT: usize = 4;

    fn take(&self, db_path: &std::path::Path) -> anyhow::Result<aurora_core::rusqlite::Connection> {
        let kept = self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).pop();
        kept.map_or_else(|| aurora_core::db::open_readonly(db_path), Ok)
    }

    fn give_back(&self, conn: aurora_core::rusqlite::Connection) {
        let mut kept = self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if kept.len() < Self::KEPT {
            kept.push(conn);
        }
    }
}

impl AppState {
    /// Run a long read on a thread and a connection of its own, and make its answer there: whatever else the window
    /// asks for meanwhile does not wait for it. It sees all that was written before.
    pub async fn read<T: Send + 'static>(
        self: &Arc<Self>,
        work: impl FnOnce(&aurora_core::rusqlite::Connection) -> T + Send + 'static,
    ) -> T {
        let Some(path) = self.db_path.clone() else { return work(&*self.conn.lock().await) };
        let state = Arc::clone(self);
        let done = tokio::task::spawn_blocking(move || match state.readers.take(&path) {
            Ok(conn) => {
                let answer = work(&conn);
                state.readers.give_back(conn);
                Ok(answer)
            }
            Err(_) => Err(work),
        });
        match done.await {
            Ok(Ok(answer)) => answer,
            Ok(Err(work)) => work(&*self.conn.lock().await),
            Err(broken) => std::panic::resume_unwind(broken.into_panic()),
        }
    }
}

/// Origins allowed when no token is configured: local dev servers and the
/// Tauri webview.
fn is_local_origin(origin: &axum::http::HeaderValue) -> bool {
    let Ok(origin) = origin.to_str() else { return false };
    let Ok(u) = url::Url::parse(origin) else { return false };
    let Some(host) = u.host_str() else { return false };
    matches!(
        (u.scheme(), host),
        ("http", "localhost" | "127.0.0.1" | "tauri.localhost")
            | ("https", "tauri.localhost")
            | ("tauri", "localhost")
    )
}

fn cors_layer(token_configured: bool) -> CorsLayer {
    let layer = CorsLayer::very_permissive();
    if token_configured {
        layer
    } else {
        layer.allow_origin(tower_http::cors::AllowOrigin::predicate(|origin, _| {
            is_local_origin(origin)
        }))
    }
}

/// Constant-time string comparison.
/// XOR-accumulates bytes so timing does not leak which position mismatched.
fn constant_time_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (x, y) in a.bytes().zip(b.bytes()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// The token a request brings: the `X-Aurora-Token` header first, then the
/// `?token=` query parameter.
fn provided_token(headers: &axum::http::HeaderMap, uri: &axum::http::Uri) -> Option<String> {
    if let Some(token) = headers.get("X-Aurora-Token").and_then(|v| v.to_str().ok()) {
        return Some(token.to_string());
    }
    url::form_urlencoded::parse(uri.query()?.as_bytes())
        .find(|(k, _)| k == "token")
        .map(|(_, v)| v.into_owned())
}

/// Whether the request may read what only the app may: it brings the token, or
/// none is configured.
pub(crate) fn has_token(state: &AppState, headers: &axum::http::HeaderMap, uri: &axum::http::Uri) -> bool {
    state.aurora_token.as_deref().is_none_or(|expected| {
        provided_token(headers, uri).is_some_and(|t| constant_time_eq(&t, expected))
    })
}

/// Token-auth middleware.  Reads the configured token from AppState.
/// Exempts `/api/health` (all methods) and `OPTIONS` (CORS preflight).
/// Returns 401 "Unauthorized" when token is missing or mismatched.
async fn token_auth_middleware(
    State(state): State<Arc<AppState>>,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    // If no token configured, auth is off — pass through
    let expected = match &state.aurora_token {
        Some(t) => t.as_str(),
        None => return next.run(request).await,
    };

    let path = request.uri().path();
    let method = request.method();

    // /api/health answers anyone, the shell's health gate included; the handler
    // says more than "ok" only to a request with the token
    if path == "/api/health" {
        return next.run(request).await;
    }

    // Exempt OPTIONS — CORS preflight carries no custom headers
    if method == axum::http::Method::OPTIONS {
        return next.run(request).await;
    }

    match provided_token(request.headers(), request.uri()) {
        Some(t) if constant_time_eq(&t, expected) => next.run(request).await,
        _ => axum::response::Response::builder()
            .status(axum::http::StatusCode::UNAUTHORIZED)
            .body(axum::body::Body::from("Unauthorized"))
            .expect("a fixed answer"),
    }
}

use axum::extract::State;

/// Without a token (web-dev mode) CORS only hides responses: a "simple"
/// cross-site POST still reaches the handler. Refuse writes whose Origin is not
/// local. Requests without an Origin (curl, scripts) pass.
async fn local_write_guard(
    State(state): State<Arc<AppState>>,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::http::Method;
    let safe = matches!(*request.method(), Method::GET | Method::HEAD | Method::OPTIONS);
    let foreign = request
        .headers()
        .get(axum::http::header::ORIGIN)
        .is_some_and(|origin| !is_local_origin(origin));
    if state.aurora_token.is_none() && !safe && foreign {
        return axum::response::IntoResponse::into_response((
            axum::http::StatusCode::FORBIDDEN,
            "Forbidden",
        ));
    }
    next.run(request).await
}

/// Build the axum Router with all API routes mounted.
///
/// Used by the test harnesses; `main()` knows its port and passes its own door.
pub fn build_router(state: Arc<AppState>) -> axum::Router {
    let door = Arc::new(assistant::Door::new(state.db_path.as_deref(), 0));
    build_router_with(state, door)
}

pub fn build_router_with(state: Arc<AppState>, door: Arc<assistant::Door>) -> axum::Router {
    let tools = Arc::new(tool_door::ToolDoor::beside(&door));
    let api_routes = axum::Router::new()
        .route("/api/health", axum::routing::get(routes::health))
        .route(
            "/api/songs",
            axum::routing::get(routes::list_songs).post(routes::create_song),
        )
        .route("/api/songs/by-ids", axum::routing::post(routes::songs_by_ids))
        .route("/api/songs/goes-with", axum::routing::post(routes::goes_with))
        .route("/api/songs/details", axum::routing::put(routes::edit_details))
        .route(
            "/api/songs/details/restore",
            // the old words of 5000 songs come back in one request
            axum::routing::post(routes::restore_details)
                .layer(axum::extract::DefaultBodyLimit::max(64 * 1024 * 1024)),
        )
        .route("/api/songs/{song_id}/details/file", axum::routing::post(routes::use_file_details))
        .route(
            "/api/songs/{song_id}",
            axum::routing::get(routes::get_song)
                .put(routes::update_song)
                .delete(routes::delete_song),
        )
        .route(
            "/api/songs/{song_id}/played",
            axum::routing::post(routes::mark_played),
        )
        .route(
            "/api/songs/{song_id}/stream",
            axum::routing::get(routes::stream_song),
        )
        .route(
            "/api/songs/{song_id}/levels",
            axum::routing::get(routes::song_levels),
        )
        .route(
            "/api/songs/{song_id}/spectrum",
            axum::routing::get(routes::song_spectrum),
        )
        .route(
            "/api/songs/{song_id}/waveform",
            axum::routing::get(routes::song_waveform),
        )
        .route(
            "/api/songs/{song_id}/bleed-thumb",
            axum::routing::get(routes::bleed_thumb),
        )
        .route(
            "/api/album-art/{filename}",
            axum::routing::get(routes::album_art),
        )
        .route(
            "/api/tags",
            axum::routing::get(routes::list_tags).post(routes::create_tag),
        )
        .route("/api/tags/tidy", axum::routing::get(routes::tidy_tags))
        .route("/api/tags/remove", axum::routing::post(routes::remove_tags))
        .route("/api/tags/restore", axum::routing::post(routes::restore_tags))
        .route("/api/tags/untag", axum::routing::post(routes::undo_tagging))
        .route(
            "/api/tags/songs",
            axum::routing::post(routes::tag_songs)
                // the ids of a whole library
                .layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/api/tags/songs/remove",
            axum::routing::post(routes::untag_songs)
                .layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/api/tags/{tag_id}",
            axum::routing::delete(routes::delete_tag),
        )
        .route(
            "/api/songs/{song_id}/tags",
            axum::routing::post(routes::assign_tags),
        )
        .route(
            "/api/songs/{song_id}/tags/{tag_id}",
            axum::routing::delete(routes::remove_tag),
        )
        .route("/api/filter", axum::routing::post(routes::filter_endpoint))
        // ── Playlist routes ──
        .route(
            "/api/playlists",
            axum::routing::get(routes::list_playlists).post(routes::create_playlist),
        )
        .route(
            "/api/playlists/import",
            axum::routing::post(routes::import_playlist)
                // a whole library as one JSON list is several megabytes
                .layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/api/playlists/{playlist_id}",
            axum::routing::get(routes::get_playlist)
                .put(routes::update_playlist)
                .delete(routes::delete_playlist),
        )
        .route(
            "/api/playlists/{playlist_id}/covers",
            axum::routing::get(routes::playlist_covers),
        )
        .route(
            "/api/playlists/{playlist_id}/waiting",
            axum::routing::post(routes::restore_waiting)
                // whatever line the import took can come back
                .layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/api/playlists/{playlist_id}/waiting/{row}",
            axum::routing::post(routes::answer_waiting).delete(routes::remove_waiting),
        )
        .route(
            "/api/playlists/{playlist_id}/songs",
            axum::routing::post(routes::add_song_to_playlist),
        )
        .route(
            "/api/playlists/{playlist_id}/songs/batch",
            axum::routing::post(routes::add_songs_to_playlist)
                // the ids of a whole library
                .layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/api/playlists/{playlist_id}/songs/remove",
            axum::routing::post(routes::remove_songs_from_playlist)
                .layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/api/playlists/{playlist_id}/songs/reorder",
            axum::routing::put(routes::reorder_playlist_songs),
        )
        .route(
            "/api/playlists/{playlist_id}/songs/{song_id}",
            axum::routing::delete(routes::remove_song_from_playlist),
        )
        .route(
            "/api/playlists/{playlist_id}/songs/{song_id}/timing",
            axum::routing::patch(routes::update_song_timing),
        )
        .route(
            "/api/playlists/{playlist_id}/image",
            axum::routing::put(routes::upload_playlist_image)
                .delete(routes::delete_playlist_image)
                // axum default is 2MB; raise to 12MB (10MB payload + multipart overhead).
                // Handler's own 10MB → 413 check remains the enforcing boundary.
                .layer(axum::extract::DefaultBodyLimit::max(12 * 1024 * 1024)),
        )
        .route(
            "/api/playlists/{playlist_id}/export",
            axum::routing::get(routes::export_playlist),
        )
        .route(
            "/api/playlist-images/{filename}",
            axum::routing::get(routes::serve_playlist_image),
        )
        // ── Smart playlist routes ──
        .route(
            "/api/smart-playlists",
            axum::routing::get(routes::list_smart_playlists)
                .post(routes::create_smart_playlist),
        )
        .route(
            "/api/smart-playlists/{playlist_id}",
            axum::routing::get(routes::get_smart_playlist)
                .put(routes::update_smart_playlist)
                .delete(routes::delete_smart_playlist),
        )
        .route(
            "/api/smart-playlists/{playlist_id}/covers",
            axum::routing::get(routes::smart_playlist_covers),
        )
        .route(
            "/api/smart-playlists/{playlist_id}/songs",
            axum::routing::get(routes::resolve_smart_playlist),
        )
        // ── Folder routes ──
        .route("/api/folders", axum::routing::get(routes::get_folder_tree))
        .route(
            "/api/folders/songs",
            axum::routing::get(routes::get_folder_songs),
        )
        // ── Album routes ──
        .route("/api/albums", axum::routing::get(routes::list_albums))
        .route(
            "/api/albums/{album_name}",
            axum::routing::get(routes::get_album),
        )
        // ── Scanner routes ──
        .route(
            "/api/scan",
            axum::routing::post(routes::scanner::scan_folder_endpoint),
        )
        .route(
            "/api/scan/folders",
            axum::routing::post(routes::scanner::count_song_folders),
        )
        .route(
            "/api/folders/playlists",
            axum::routing::post(routes::make_folder_playlists),
        )
        .route(
            "/api/scan/stream",
            axum::routing::post(routes::scanner::scan_folder_stream),
        )
        // ── Watcher routes ──
        .route(
            "/api/watch",
            axum::routing::get(routes::watcher::list_watched_folders)
                .post(routes::watcher::add_watched_folder),
        )
        .route(
            "/api/watch/changes",
            axum::routing::get(routes::watcher::library_changes),
        )
        .route(
            "/api/watch/{folder_id}",
            axum::routing::delete(routes::watcher::remove_watched_folder)
                .put(routes::watcher::move_watched_folder),
        )
        .route(
            "/api/watch/{folder_id}/scan",
            axum::routing::post(routes::watcher::trigger_scan),
        )
        // ── Addon routes ──
        .route(
            "/api/addons",
            axum::routing::get(routes::addons::list_addons).post(routes::addons::add_addon),
        )
        .route(
            "/api/addons/artwork",
            axum::routing::get(routes::addons::addon_artwork),
        )
        .route(
            "/api/songs/{song_id}/remote-stream",
            axum::routing::get(routes::addons::song_remote_stream),
        )
        .route("/api/songs/{song_id}/ahead", axum::routing::post(routes::addons::song_ahead))
        .route(
            "/api/addons/{addon_id}",
            axum::routing::patch(routes::addons::toggle_addon).delete(routes::addons::delete_addon),
        )
        .route(
            "/api/addons/{addon_id}/key",
            axum::routing::put(routes::addons::keep_addon_key).delete(routes::addons::forget_addon_key),
        )
        .route(
            "/api/addons/{addon_id}/install",
            axum::routing::post(routes::addons::install_program),
        )
        .route(
            "/api/addons/{addon_id}/file",
            axum::routing::put(routes::addons::take_file).layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/api/addons/{addon_id}/search",
            axum::routing::get(routes::addons::addon_search),
        )
        .route(
            "/api/addons/{addon_id}/similar",
            axum::routing::get(routes::addons::similar),
        )
        .route(
            "/api/addons/{addon_id}/listen/{external_id}",
            axum::routing::get(routes::addons::listen),
        )
        .route(
            "/api/addons/{addon_id}/levels/{external_id}",
            axum::routing::get(routes::addons::levels),
        )
        .route(
            "/api/addons/{addon_id}/ahead/{external_id}",
            axum::routing::post(routes::addons::ahead),
        )
        .route(
            "/api/addons/{addon_id}/stream/{external_id}",
            axum::routing::get(routes::addons::addon_stream),
        )
        .route(
            "/api/addons/{addon_id}/lyrics",
            axum::routing::get(routes::addons::addon_lyrics),
        )
        .route(
            "/api/addons/{addon_id}/heard",
            axum::routing::post(routes::addons::heard),
        )
        .route(
            "/api/addons/{addon_id}/known",
            axum::routing::post(routes::addons::known),
        )
        .route(
            "/api/addons/{addon_id}/singers/{external_id}",
            axum::routing::post(routes::addons::singers),
        )
        .route(
            "/api/addons/{addon_id}/save",
            axum::routing::post(routes::addons::save_addon_track),
        )
        .route(
            "/api/songs/{song_id}/resolve",
            axum::routing::get(routes::addons::resolve_stream),
        )
        .merge(routes::move_in::router())
        .merge(routes::history::router())
        .merge(routes::scrobble::router())
        .merge(routes::lyrics::router())
        .merge(routes::lyrics_choice::router())
        .merge(routes::finding::router())
        .merge(routes::proxy::router())
        .merge(routes::update::router())
        .merge(routes::tag_io::router())
        .merge(routes::take_along::router())
        .merge(routes::facets::router())
        .merge(routes::library::router())
        .merge(routes::servers::router())
        .merge(routes::kept::router())
        .merge(routes::translator::router())
        .merge(assistant::window_routes(door.clone()))
        .merge(tool_door::window_routes(tools.clone()));

    // Apply token-auth middleware around all /api routes.
    // Health and OPTIONS are exempted inside the middleware function.
    //
    // CORS: Tauri WebView2 sends requests from tauri://localhost or
    // https://tauri.localhost — origins the browser considers opaque.
    // With a token configured any origin is reflected (the token protects
    // the API). Without one (web-dev mode) only local origins are allowed.
    api_routes
        .layer(axum::middleware::from_fn_with_state(state.clone(), kept::follow_changes))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            local_write_guard,
        ))
        .layer(cors_layer(state.aurora_token.is_some()))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            token_auth_middleware,
        ))
        // after the layers: these requests have their own keys and no CORS
        .merge(assistant::tool_routes(door))
        .merge(tool_door::routes(tools))
        .with_state(state)
}
