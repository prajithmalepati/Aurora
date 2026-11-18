mod audio;

use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::net::TcpListener;
use std::time::{Duration, Instant};
use tauri::{Manager, RunEvent};

struct SidecarState {
    child: Mutex<Option<Child>>,
    port: Mutex<u16>,
    token: Mutex<String>,
    shutting_down: AtomicBool,
}

fn find_free_port() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind ephemeral port");
    let port = listener.local_addr().unwrap().port();
    drop(listener);
    port
}

const BIN: &str = if cfg!(target_os = "windows") {
    "aurora_server.exe"
} else {
    "aurora_server"
};

fn resolve_backend_bin(app: &tauri::AppHandle) -> std::path::PathBuf {
    if cfg!(debug_assertions) {
        // Dev: repo-relative path from src-tauri/
        // Requires: cargo build --release -p aurora_server
        let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        manifest_dir.join("../../rust/target/release").join(BIN)
    } else {
        // Bundled under resource_dir/backend/ (see resource map in tauri.conf.json).
        let resource_dir = app.path().resource_dir().expect("resource_dir");
        resource_dir.join("backend").join(BIN)
    }
}

/// Resolve the backend log file path under the app log dir, creating the dir.
/// Returns None if the platform log dir can't be resolved.
fn backend_log_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    let dir = app.path().app_log_dir().ok()?;
    let _ = std::fs::create_dir_all(&dir);
    Some(dir.join("backend.log"))
}

fn spawn_backend(
    bin: &std::path::Path,
    port: u16,
    token: &str,
    log_path: Option<&std::path::Path>,
) -> std::io::Result<Child> {
    let mut cmd = Command::new(bin);
    cmd.env("AURORA_PORT", port.to_string())
        .env("AURORA_TOKEN", token);

    if cfg!(debug_assertions) {
        cmd.stdout(std::process::Stdio::inherit())
            .stderr(std::process::Stdio::inherit());
    } else if let Some(path) = log_path {
        // Release: tee backend stdout+stderr to a file so backend-side failures
        // survive for post-mortem — release builds otherwise log nothing. Append
        // so monitor-thread restarts don't truncate the history.
        match std::fs::OpenOptions::new().create(true).append(true).open(path) {
            Ok(file) => match file.try_clone() {
                Ok(err_file) => {
                    cmd.stdout(file).stderr(err_file);
                }
                Err(e) => {
                    log::warn!("sidecar: could not clone backend log handle: {}", e);
                    cmd.stdout(file).stderr(std::process::Stdio::null());
                }
            },
            Err(e) => {
                log::warn!("sidecar: could not open backend log {}: {}", path.display(), e);
                cmd.stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null());
            }
        }
    } else {
        cmd.stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
    }

    // Windows: the Rust binary is a console-subsystem exe. Without this flag
    // Windows gives it a visible console window; closing that window kills the
    // backend and the monitor thread respawns it → the window reopens in a loop.
    // CREATE_NO_WINDOW suppresses the console for the initial spawn AND every
    // monitor-thread restart, since both go through this function.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.spawn()
}

/// Validate that an HTTP response matches the Aurora health contract.
///
/// The Rust server returns at minimum `{"status": "ok", "database": "connected"}`.
/// A 2xx response with a different body (e.g. plain text, missing fields) is not
/// considered healthy — the server may still be starting up or misconfigured.
fn is_valid_health_response(status: reqwest::StatusCode, body: &str) -> bool {
    if !status.is_success() {
        return false;
    }
    let v: serde_json::Value = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(_) => return false,
    };
    v.get("status").and_then(|s| s.as_str()) == Some("ok")
        && v.get("database").and_then(|d| d.as_str()) == Some("connected")
}

/// Format an actionable diagnostic message for an alive-but-unhealthy sidecar.
///
/// The message names the failure (health gate), points to the log file for
/// details, and deliberately omits secrets (auth token, port, env vars).
fn format_startup_diagnostic(log_dir: &str, log_file: &str) -> String {
    format!(
        "The backend started but did not pass its health check.\n\n\
         Check the backend log for errors:\n  {log_dir}/{log_file}\n\n\
         If the problem persists, try restarting Aurora.",
    )
}

/// Spawn backend with health gate, retrying on early exit (port-bind race).
///
/// Returns `(child, port, token, healthy)`. After 3 early-exit attempts, returns Err.
/// If the child stays alive but unhealthy after 15s, proceeds (slow cold start).
fn spawn_with_health_gate(app: &tauri::AppHandle) -> std::io::Result<(Child, u16, String, bool)> {
    let bin = resolve_backend_bin(app);
    let log_path = backend_log_path(app);

    // Generate 32-byte random auth token, hex-encoded
    let mut buf = [0u8; 32];
    getrandom::getrandom(&mut buf).expect("getrandom failed");
    let token: String = buf.iter().map(|b| format!("{:02x}", b)).collect();

    for attempt in 1..=3u32 {
        let port = find_free_port();
        log::info!(
            "sidecar: spawn attempt {}/3 — {} on port {}",
            attempt,
            bin.display(),
            port
        );

        let mut child = spawn_backend(&bin, port, &token, log_path.as_deref())?;
        let url = format!("http://127.0.0.1:{}/api/health", port);
        let start = Instant::now();
        let mut healthy = false;

        while start.elapsed() < Duration::from_secs(15) {
            // Early-exit check — bind failure kills the server within ~1s
            match child.try_wait() {
                Ok(Some(status)) => {
                    log::warn!(
                        "sidecar: backend exited early on port {} ({}), retrying",
                        port,
                        status
                    );
                    // Don't drop child — let it be cleaned up by going out of scope
                    // Jump to next attempt
                    healthy = false;
                    break;
                }
                Ok(None) => { /* still running */ }
                Err(e) => {
                    log::error!("sidecar: try_wait error during health gate: {}", e);
                    break;
                }
            }

            if let Ok(resp) = reqwest::blocking::get(&url) {
                let status = resp.status();
                let body = resp.text().unwrap_or_default();
                if is_valid_health_response(status, &body) {
                    healthy = true;
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(300));
        }

        // If we get here with healthy=false AND the child didn't exit early,
        // it's a slow cold start — proceed anyway (don't retry)
        if healthy || child.try_wait().ok().flatten().is_none() {
            // Either healthy or alive-after-timeout (slow cold start)
            return Ok((child, port, token, healthy));
        }
        // else: child exited early, loop to next attempt
    }

    Err(std::io::Error::other(
        "backend exited early on all 3 port attempts (port-bind race?)",
    ))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::Builder::new().callback(|app, _argv, _cwd| {
            // Focus/unminimize existing window when second instance launched
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }).build())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .manage(audio::AudioState::default())
        .invoke_handler(tauri::generate_handler![
            audio::audio_load,
            audio::audio_play,
            audio::audio_pause,
            audio::audio_stop,
            audio::audio_unload,
            audio::audio_seek,
            audio::audio_set_volume,
            audio::audio_fade,
            audio::audio_state,
        ])
        .manage(SidecarState {
            child: Mutex::new(None),
            port: Mutex::new(0),
            token: Mutex::new(String::new()),
            shutting_down: AtomicBool::new(false),
        })
        .setup(|app| {
            // Logging: debug → stdout; release → file in the app log dir.
            // Release builds previously logged nothing, which made the v0.1.1
            // field debugging blind. The Rust side now records the sidecar
            // narrative (spawn attempts, ports, health, exits, restarts) to
            // <app_log_dir>/aurora.log; backend stdout/stderr is teed to
            // backend.log in the same dir (see spawn_backend).
            let log_builder = tauri_plugin_log::Builder::default()
                .level(log::LevelFilter::Info)
                .target(if cfg!(debug_assertions) {
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout)
                } else {
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some("aurora".into()),
                    })
                });
            app.handle().plugin(log_builder.build())?;

            let bin = resolve_backend_bin(app.handle());
            log::info!("sidecar: spawning {}", bin.display());

            let (child, port, token, healthy) = match spawn_with_health_gate(app.handle()) {
                Ok(result) => result,
                Err(e) => {
                    log::error!("sidecar: failed to spawn backend after 3 attempts: {}", e);
                    let msg = format!(
                        "Failed to start backend after 3 attempts:\n{}\n\nPath: {}",
                        e,
                        bin.display()
                    );
                    use tauri_plugin_dialog::DialogExt;
                    app.dialog()
                        .message(&msg)
                        .title("Aurora — Backend Error")
                        .blocking_show();
                    return Err(Box::new(e));
                }
            };

            if !healthy {
                let log_info = backend_log_path(app.handle());
                let diagnostic = if let Some(ref path) = log_info {
                    let dir = path.parent().map(|p| p.display().to_string()).unwrap_or_default();
                    let file = path.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_else(|| "backend.log".into());
                    format_startup_diagnostic(&dir, &file)
                } else {
                    "The backend started but did not pass its health check. Check the application logs for details.".into()
                };
                log::error!("sidecar: {}", diagnostic);
            }

            // Store port + token + child in managed state
            {
                let state = app.state::<SidecarState>();
                *state.port.lock().unwrap_or_else(|e| e.into_inner()) = port;
                *state.token.lock().unwrap_or_else(|e| e.into_inner()) = token.clone();
                // Detach child from our handle — stored in state for monitor thread
                *state.child.lock().unwrap_or_else(|e| e.into_inner()) = Some(child);
            }

            // Inject base URL and auth token via initialization_script (runs before page JS on every nav)
            let init = format!(
                "window.__AURORA_BASE_URL__ = \"http://127.0.0.1:{}\";\nwindow.__AURORA_TOKEN__ = \"{}\";",
                port, token
            );

            // Create window AFTER health gate — user never sees a white/frozen screen
            tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::default())
                .title("Aurora")
                .inner_size(1280.0, 800.0)
                .min_inner_size(960.0, 600.0)
                .initialization_script(&init)
                .build()?;

            log::info!("sidecar: ready on port {}", port);

            // Background monitor thread — restart with backoff if sidecar dies
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let state = handle.state::<SidecarState>();
                loop {
                    std::thread::sleep(Duration::from_secs(2));
                    // Exit if app is shutting down
                    if state.shutting_down.load(Ordering::Acquire) {
                        return;
                    }
                    let mut guard = state.child.lock().unwrap_or_else(|e| e.into_inner());
                    // FIX-003: re-check after acquiring lock — flag may have been set
                    // between the check above and the lock acquisition
                    if state.shutting_down.load(Ordering::Acquire) {
                        return;
                    }
                    if let Some(ref mut child) = *guard {
                        match child.try_wait() {
                            Ok(Some(status)) => {
                                log::warn!("sidecar: backend exited ({}), restarting...", status);
                                // Clear cached exit status so try_wait can't re-trigger
                                *guard = None;
                                if state.shutting_down.load(Ordering::Acquire) {
                                    return;
                                }
                                let port = *state.port.lock().unwrap_or_else(|e| e.into_inner());
                                let token = state.token.lock().unwrap_or_else(|e| e.into_inner()).clone();
                                let bin = resolve_backend_bin(&handle);
                                let log_path = backend_log_path(&handle);
                                // 3 attempts with backoff
                                let mut restarted = false;
                                for attempt in 1..=3u32 {
                                    let delay = Duration::from_secs(attempt as u64);
                                    log::info!(
                                        "sidecar: restart attempt {} after {:?}",
                                        attempt,
                                        delay
                                    );
                                    drop(guard); // release lock during sleep
                                    std::thread::sleep(delay);
                                    if state.shutting_down.load(Ordering::Acquire) {
                                        return;
                                    }
                                    guard = state.child.lock().unwrap_or_else(|e| e.into_inner());
                                    match spawn_backend(&bin, port, &token, log_path.as_deref()) {
                                        Ok(new_child) => {
                                            *guard = Some(new_child);
                                            log::info!("sidecar: restarted successfully");
                                            restarted = true;
                                            break;
                                        }
                                        Err(e) => {
                                            log::error!("sidecar: restart failed: {}", e);
                                        }
                                    }
                                }
                                if !restarted {
                                    log::error!("sidecar: giving up after 3 failed restarts");
                                }
                            }
                            Ok(None) => { /* still running */ }
                            Err(e) => {
                                log::error!("sidecar: try_wait error: {}", e);
                            }
                        }
                    }
                }
            });

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error building tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::ExitRequested { .. } = event {
            let state = app_handle.state::<SidecarState>();
            // Signal monitor thread to stop BEFORE killing the child
            state.shutting_down.store(true, Ordering::Release);
            let mut guard = state.child.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(ref mut child) = *guard {
                log::info!("sidecar: killing backend on exit");
                let _ = child.kill();
                let _ = child.wait();
                *guard = None;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::StatusCode;

    #[test]
    fn valid_health_accepted() {
        let body = r#"{"status":"ok","database":"connected","song_count":5,"tag_count":3,"playlist_count":1,"db_path":"/tmp/aurora.db","data_dir":"/tmp/aurora"}"#;
        assert!(is_valid_health_response(StatusCode::OK, body));
    }

    #[test]
    fn missing_status_rejected() {
        let body = r#"{"database":"connected","song_count":0}"#;
        assert!(!is_valid_health_response(StatusCode::OK, body));
    }

    #[test]
    fn missing_database_rejected() {
        let body = r#"{"status":"ok","song_count":0}"#;
        assert!(!is_valid_health_response(StatusCode::OK, body));
    }

    #[test]
    fn wrong_status_value_rejected() {
        let body = r#"{"status":"error","database":"connected"}"#;
        assert!(!is_valid_health_response(StatusCode::OK, body));
    }

    #[test]
    fn wrong_database_value_rejected() {
        let body = r#"{"status":"ok","database":"disconnected"}"#;
        assert!(!is_valid_health_response(StatusCode::OK, body));
    }

    #[test]
    fn plain_text_rejected() {
        assert!(!is_valid_health_response(StatusCode::OK, "OK"));
    }

    #[test]
    fn empty_body_rejected() {
        assert!(!is_valid_health_response(StatusCode::OK, ""));
    }

    #[test]
    fn non_2xx_rejected_even_with_valid_body() {
        let body = r#"{"status":"ok","database":"connected"}"#;
        assert!(!is_valid_health_response(StatusCode::SERVICE_UNAVAILABLE, body));
    }

    // --- format_startup_diagnostic tests ---

    #[test]
    fn diagnostic_includes_health_check_failure() {
        let msg = format_startup_diagnostic("/home/user/.config/Aurora/logs", "backend.log");
        assert!(msg.contains("health check"), "message names the failure: {}", msg);
    }

    #[test]
    fn diagnostic_includes_log_path() {
        let msg = format_startup_diagnostic("/home/user/.config/Aurora/logs", "backend.log");
        assert!(msg.contains("/home/user/.config/Aurora/logs/backend.log"));
    }

    #[test]
    fn diagnostic_no_secrets() {
        let msg = format_startup_diagnostic("/tmp/logs", "backend.log");
        assert!(!msg.contains("token"), "must not mention token");
        assert!(!msg.to_lowercase().contains("port"), "must not mention port");
        assert!(!msg.contains("AURORA_TOKEN"), "must not mention env vars");
    }
}
