#[cfg(target_os = "android")]
mod android;
mod audio;
mod parent_death;
mod supervisor;
#[cfg(test)]
mod sidecar_tests;

use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::net::TcpListener;
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager, RunEvent};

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
    backend_bin(|| app.path().resource_dir().expect("resource_dir"))
}

fn backend_bin(resource_dir: impl FnOnce() -> std::path::PathBuf) -> std::path::PathBuf {
    if cfg!(debug_assertions) {
        // Dev: repo-relative path from src-tauri/
        // Requires: cargo build --release -p aurora_server
        let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        manifest_dir.join("../../rust/target/release").join(BIN)
    } else {
        // Bundled under resource_dir/backend/ (see resource map in tauri.conf.json).
        resource_dir().join("backend").join(BIN)
    }
}

/// `aurora mcp` is what an assistant starts when Aurora is an AppImage, whose
/// insides move at every start: the server program takes over this process's
/// input and output, and no window is made.
fn run_bridge(package: &tauri::PackageInfo) -> ! {
    let bin = backend_bin(|| {
        tauri::utils::platform::resource_dir(package, &tauri::Env::default()).unwrap_or_default()
    });
    let mut cmd = Command::new(bin);
    cmd.arg("mcp");
    #[cfg(unix)]
    let failed = std::os::unix::process::CommandExt::exec(&mut cmd);
    #[cfg(not(unix))]
    let failed = match cmd.status() {
        Ok(status) => std::process::exit(status.code().unwrap_or(1)),
        Err(e) => e,
    };
    eprintln!("Aurora could not start its server program: {failed}");
    std::process::exit(1)
}

/// Switch the assistant's door off, so that its key's file does not outlive the
/// app: the server is killed, not asked to end.
fn close_door(port: u16, token: &str) {
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(1))
        .no_proxy()
        .build();
    if let Ok(client) = client {
        let url = format!("http://127.0.0.1:{port}/api/assistant/off");
        let _ = client.post(url).header("X-Aurora-Token", token).send();
    }
}

/// Resolve the backend log file path under the app log dir, creating the dir.
/// Returns None if the platform log dir can't be resolved.
fn backend_log_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    let dir = app.path().app_log_dir().ok()?;
    let _ = std::fs::create_dir_all(&dir);
    Some(dir.join("backend.log"))
}

/// How the last backend ended, passed on to the next one: a scan that was cut
/// off by a close must not count against the file it was reading.
#[derive(Clone, Copy)]
enum LastExit {
    /// The app was closed, or this is its first start.
    Closed,
    /// The backend died without being asked to.
    Crash,
}

impl LastExit {
    fn as_env(self) -> &'static str {
        match self {
            LastExit::Closed => "closed",
            LastExit::Crash => "crash",
        }
    }
}

fn spawn_backend(
    bin: &std::path::Path,
    port: u16,
    token: &str,
    log_path: Option<&std::path::Path>,
    last_exit: LastExit,
) -> std::io::Result<Child> {
    let mut cmd = Command::new(bin);
    cmd.env("AURORA_PORT", port.to_string())
        .env("AURORA_TOKEN", token)
        .env("AURORA_LAST_EXIT", last_exit.as_env())
        // The server polls this pid and exits when the shell is gone.
        .env("AURORA_PARENT_PID", std::process::id().to_string());
    parent_death::configure_parent_death(&mut cmd);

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
    let child = cmd.spawn()?;
    parent_death::adopt_child(&child);
    Ok(child)
}

/// Validate that an HTTP response matches the Aurora health contract.
///
/// Asked without the token, the server answers `{"status": "ok"}`.
/// A 2xx response with a different body (e.g. plain text, no status) is not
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
        && v.get("database").is_none_or(|d| d == "connected")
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

const HEALTH_TIMEOUT: Duration = Duration::from_secs(15);

/// Outcome of one spawn + health-gate cycle on a fresh port.
enum Gate {
    Healthy(Child, u16),
    /// Alive after the timeout but never healthy.
    Unhealthy(Child, u16),
    /// Exited before becoming healthy, with its exit code (None: signal).
    Exited(Option<i32>),
}

fn gen_token() -> String {
    let mut buf = [0u8; 32];
    getrandom::fill(&mut buf).expect("getrandom failed");
    buf.iter().map(|b| format!("{:02x}", b)).collect()
}

/// Spawn the backend on a fresh port and wait for it to pass the health gate.
fn gate_once(
    bin: &std::path::Path,
    log_path: Option<&std::path::Path>,
    token: &str,
    last_exit: LastExit,
) -> std::io::Result<Gate> {
    let port = find_free_port();
    log::info!("sidecar: spawning {} on port {}", bin.display(), port);
    let mut child = spawn_backend(bin, port, token, log_path, last_exit)?;
    let url = format!("http://127.0.0.1:{}/api/health", port);
    let start = Instant::now();
    while start.elapsed() < HEALTH_TIMEOUT {
        match child.try_wait() {
            Ok(Some(status)) => {
                log::warn!("sidecar: backend exited early ({})", status);
                return Ok(Gate::Exited(status.code()));
            }
            Ok(None) => {}
            Err(e) => {
                log::error!("sidecar: try_wait error during health gate: {}", e);
                break;
            }
        }
        if let Ok(resp) = reqwest::blocking::get(&url) {
            let status = resp.status();
            let body = resp.text().unwrap_or_default();
            if is_valid_health_response(status, &body) {
                return Ok(Gate::Healthy(child, port));
            }
        }
        std::thread::sleep(Duration::from_millis(300));
    }
    match child.try_wait() {
        Ok(Some(status)) => Ok(Gate::Exited(status.code())),
        _ => Ok(Gate::Unhealthy(child, port)),
    }
}

enum FirstStart {
    Up { child: Child, port: u16, healthy: bool },
    Fatal,
    Exhausted,
}

/// First start: retry early exits (port-bind race) up to the policy limit, but
/// stop at once on the fatal startup exit code.
fn first_start(
    bin: &std::path::Path,
    log_path: Option<&std::path::Path>,
    token: &str,
) -> std::io::Result<FirstStart> {
    let mut failed = 0u32;
    loop {
        match gate_once(bin, log_path, token, LastExit::Closed)? {
            Gate::Healthy(child, port) => return Ok(FirstStart::Up { child, port, healthy: true }),
            Gate::Unhealthy(child, port) => return Ok(FirstStart::Up { child, port, healthy: false }),
            Gate::Exited(code) => {
                failed += 1;
                match supervisor::next_action(failed, code) {
                    supervisor::Action::Retry => {}
                    supervisor::Action::Fatal => return Ok(FirstStart::Fatal),
                    supervisor::Action::GiveUp => return Ok(FirstStart::Exhausted),
                }
            }
        }
    }
}

fn home_dir() -> Option<String> {
    std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")).ok()
}

/// (log dir, log file name) for dialog text.
fn log_parts(app: &tauri::AppHandle) -> (String, String) {
    match backend_log_path(app) {
        Some(p) => (
            p.parent().map(|d| d.display().to_string()).unwrap_or_default(),
            p.file_name()
                .map(|f| f.to_string_lossy().into_owned())
                .unwrap_or_else(|| "backend.log".into()),
        ),
        None => ("(application log directory)".into(), "backend.log".into()),
    }
}

/// Last `Error:` line the server wrote (reads the tail of backend.log).
fn read_last_error(app: &tauri::AppHandle) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(backend_log_path(app)?).ok()?;
    let len = f.metadata().ok()?.len();
    f.seek(SeekFrom::Start(len.saturating_sub(64 * 1024))).ok()?;
    let mut buf = Vec::new();
    f.read_to_end(&mut buf).ok()?;
    supervisor::last_error_line(&String::from_utf8_lossy(&buf))
}

fn show_error_dialog(app: &tauri::AppHandle, msg: &str) {
    use tauri_plugin_dialog::DialogExt;
    app.dialog()
        .message(msg)
        .title("Aurora — Backend Error")
        .blocking_show();
}

fn show_fatal_dialog(app: &tauri::AppHandle, token: &str) {
    let (dir, file) = log_parts(app);
    let err = read_last_error(app);
    let msg = supervisor::format_fatal_diagnostic(err.as_deref(), &dir, &file, home_dir().as_deref(), token);
    log::error!("sidecar: fatal startup error: {}", msg.replace('\n', " "));
    show_error_dialog(app, &msg);
}

fn show_giveup_dialog(app: &tauri::AppHandle, token: &str) {
    let (dir, file) = log_parts(app);
    let msg = supervisor::format_giveup_diagnostic(&dir, &file, home_dir().as_deref(), token);
    log::error!("sidecar: giving up after {} failed restarts", supervisor::MAX_ATTEMPTS);
    show_error_dialog(app, &msg);
}

fn show_unhealthy_dialog(app: &tauri::AppHandle, token: &str) {
    let (dir, file) = log_parts(app);
    let msg = supervisor::strip_home(&format_startup_diagnostic(&dir, &file), home_dir().as_deref())
        .replace(token, "[redacted]");
    log::error!("sidecar: first start unhealthy");
    show_error_dialog(app, &msg);
}

/// Push a new port to the webview: managed state, an eval on the live window
/// and the `sidecar-restarted` event. The token is unchanged.
fn publish_port(app: &tauri::AppHandle, port: u16) {
    let state = app.state::<SidecarState>();
    *state.port.lock().unwrap_or_else(|e| e.into_inner()) = port;
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.eval(format!("window.__AURORA_BASE_URL__ = \"http://127.0.0.1:{port}\";"));
    }
    let _ = app.emit("sidecar-restarted", serde_json::json!({ "port": port }));
}

/// Current sidecar port, for the frontend to re-read after a reload (the
/// window's init script still carries the port of the first start).
#[tauri::command]
fn sidecar_endpoint(state: tauri::State<'_, SidecarState>) -> u16 {
    *state.port.lock().unwrap_or_else(|e| e.into_inner())
}

/// One start to replace a backend that died.
fn gate_restart(
    bin: &std::path::Path,
    log_path: Option<&std::path::Path>,
    token: &str,
) -> std::io::Result<Gate> {
    gate_once(bin, log_path, token, LastExit::Crash)
}

/// Restart after the sidecar died with `code`. Each attempt goes through the
/// health gate on a fresh port. Returns true when the monitor should keep running.
fn restart_sidecar(handle: &tauri::AppHandle, mut code: Option<i32>) -> bool {
    let state = handle.state::<SidecarState>();
    let token = state.token.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if supervisor::next_action(0, code) == supervisor::Action::Fatal {
        show_fatal_dialog(handle, &token);
        return false;
    }
    let bin = resolve_backend_bin(handle);
    let log_path = backend_log_path(handle);
    let mut attempt = 1u32;
    loop {
        std::thread::sleep(supervisor::backoff(attempt));
        if state.shutting_down.load(Ordering::Acquire) {
            return false;
        }
        log::info!("sidecar: restart attempt {}/{}", attempt, supervisor::MAX_ATTEMPTS);
        match gate_restart(&bin, log_path.as_deref(), &token) {
            Ok(Gate::Healthy(mut child, port)) => {
                let mut guard = state.child.lock().unwrap_or_else(|e| e.into_inner());
                if state.shutting_down.load(Ordering::Acquire) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return false;
                }
                *guard = Some(child);
                drop(guard);
                publish_port(handle, port);
                log::info!("sidecar: restarted and healthy");
                return true;
            }
            Ok(Gate::Unhealthy(mut child, _)) => {
                let _ = child.kill();
                let _ = child.wait();
                code = None;
            }
            Ok(Gate::Exited(c)) => code = c,
            Err(e) => {
                log::error!("sidecar: restart spawn failed: {}", e);
                code = None;
            }
        }
        match supervisor::next_action(attempt, code) {
            supervisor::Action::Retry => attempt += 1,
            supervisor::Action::Fatal => {
                show_fatal_dialog(handle, &token);
                return false;
            }
            supervisor::Action::GiveUp => {
                show_giveup_dialog(handle, &token);
                return false;
            }
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    // a phone has no assistant beside it to start the bridge
    #[cfg(desktop)]
    if std::env::args().nth(1).as_deref() == Some("mcp") {
        run_bridge(context.package_info());
    }

    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_single_instance::Builder::new().callback(|app, _argv, _cwd| {
            // Focus/unminimize existing window when second instance launched
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }).build())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(target_os = "android")]
    let builder = builder.plugin(tauri_plugin_aurora_mobile::init());

    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(audio::AudioState::default())
        .invoke_handler(tauri::generate_handler![
            audio::audio_load,
            audio::audio_play,
            audio::audio_pause,
            audio::audio_stop,
            audio::audio_unload,
            audio::audio_reset,
            audio::audio_seek,
            audio::audio_set_volume,
            audio::audio_fade,
            audio::audio_state,
            sidecar_endpoint,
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
                .target(if cfg!(any(debug_assertions, target_os = "android")) {
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout)
                } else {
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some("aurora".into()),
                    })
                });
            app.handle().plugin(log_builder.build())?;

            #[cfg(target_os = "android")]
            return android::start(app);

            let bin = resolve_backend_bin(app.handle());
            let token = gen_token();
            let log_path = backend_log_path(app.handle());

            let (child, port, healthy) = match first_start(&bin, log_path.as_deref(), &token) {
                Ok(FirstStart::Up { child, port, healthy }) => (child, port, healthy),
                Ok(FirstStart::Fatal) => {
                    show_fatal_dialog(app.handle(), &token);
                    return Err("backend reported a fatal startup error".into());
                }
                Ok(FirstStart::Exhausted) => {
                    show_giveup_dialog(app.handle(), &token);
                    return Err("backend exited early on all start attempts".into());
                }
                Err(e) => {
                    log::error!("sidecar: failed to spawn backend: {}", e);
                    let msg = supervisor::strip_home(
                        &format!("Failed to start backend:\n{}\n\nPath: {}", e, bin.display()),
                        home_dir().as_deref(),
                    );
                    show_error_dialog(app.handle(), &msg);
                    return Err(Box::new(e));
                }
            };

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

            // Background monitor thread: restart (health-gated, fresh port) if the sidecar dies
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let state = handle.state::<SidecarState>();
                loop {
                    std::thread::sleep(Duration::from_secs(2));
                    if state.shutting_down.load(Ordering::Acquire) {
                        return;
                    }
                    let exited = {
                        let mut guard = state.child.lock().unwrap_or_else(|e| e.into_inner());
                        // re-check after acquiring the lock (exit handler sets the flag first)
                        if state.shutting_down.load(Ordering::Acquire) {
                            return;
                        }
                        match guard.as_mut().map(|c| c.try_wait()) {
                            Some(Ok(Some(status))) => {
                                log::warn!("sidecar: backend exited ({}), restarting...", status);
                                *guard = None;
                                Some(status.code())
                            }
                            Some(Err(e)) => {
                                log::error!("sidecar: try_wait error: {}", e);
                                None
                            }
                            _ => None,
                        }
                    };
                    if let Some(code) = exited
                        && !restart_sidecar(&handle, code)
                    {
                        return;
                    }
                }
            });

            if !healthy {
                show_unhealthy_dialog(app.handle(), &token);
            }

            Ok(())
        })
        .build(context)
        .expect("error building tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::ExitRequested { .. } = event {
            let state = app_handle.state::<SidecarState>();
            // Signal monitor thread to stop BEFORE killing the child
            state.shutting_down.store(true, Ordering::Release);
            close_door(
                *state.port.lock().unwrap_or_else(|e| e.into_inner()),
                &state.token.lock().unwrap_or_else(|e| e.into_inner()),
            );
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
    fn the_short_answer_without_a_token_is_accepted() {
        assert!(is_valid_health_response(StatusCode::OK, r#"{"status":"ok"}"#));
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
