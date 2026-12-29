#[cfg(target_os = "android")]
mod android;
mod audio;
#[cfg(desktop)]
mod media;
mod parent_death;
mod supervisor;
#[cfg(desktop)]
mod update;
#[cfg(test)]
mod sidecar_tests;

use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::net::TcpListener;
use std::time::{Duration, Instant};
use tauri::{Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalRect, PhysicalSize, RunEvent};

#[derive(Default)]
struct SidecarState {
    /// The server, from the moment it is started: an exit while it is still
    /// starting finds it here and ends it.
    child: Mutex<Option<Child>>,
    /// 0 until a server has passed its health check. The page waits for that.
    port: Mutex<u16>,
    token: Mutex<String>,
    /// Where the server keeps the sign-ins and the proxy, once it has said so.
    secrets: Mutex<Option<std::path::PathBuf>>,
    shutting_down: AtomicBool,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl SidecarState {
    fn closing(&self) -> bool {
        self.shutting_down.load(Ordering::Acquire)
    }

    fn kill_child(&self) {
        if let Some(mut child) = lock(&self.child).take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    /// The app is going: no server is started from now on, and none is left.
    fn stop(&self) {
        // Set BEFORE the child is taken: a start checks it while holding the lock.
        self.shutting_down.store(true, Ordering::Release);
        let port = *lock(&self.port);
        if port != 0 {
            close_doors(port, &lock(&self.token));
        }
        self.kill_child();
    }
}

fn find_free_port() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind ephemeral port");
    let port = listener.local_addr().expect("a bound socket has an address").port();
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

/// The window's size where there is room for it.
const FIRST_SIZE: LogicalSize<f64> = LogicalSize { width: 1280.0, height: 800.0 };

/// A window larger than the room beside the taskbar would hide the player: 1280x800 on a small screen, or a size saved
/// on another one.
fn fit_on_screen(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    if window.is_maximized()? || window.is_fullscreen()? {
        return Ok(());
    }
    let Some(monitor) = window.current_monitor()? else { return Ok(()) };
    let (outer, inner) = (window.outer_size()?, window.inner_size()?);
    if let Some((at, size)) = fitted(monitor.work_area(), window.outer_position()?, outer) {
        window.set_size(PhysicalSize::new(
            size.width.saturating_sub(outer.width.saturating_sub(inner.width)),
            size.height.saturating_sub(outer.height.saturating_sub(inner.height)),
        ))?;
        window.set_position(at)?;
    }
    Ok(())
}

/// Place and size of a window that is too large for its room. None for one that fits: its owner may have put it so that
/// it sticks out.
fn fitted(
    room: &PhysicalRect<i32, u32>,
    at: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
) -> Option<(PhysicalPosition<i32>, PhysicalSize<u32>)> {
    let fit = PhysicalSize::new(size.width.min(room.size.width), size.height.min(room.size.height));
    let within = |at: i32, start: i32, spare: u32| at.clamp(start, start + spare as i32);
    (fit != size).then(|| {
        let x = within(at.x, room.position.x, room.size.width - fit.width);
        let y = within(at.y, room.position.y, room.size.height - fit.height);
        (PhysicalPosition::new(x, y), fit)
    })
}

/// The window as it opens on a screen without room for all of it. [`fit_on_screen`] has its turn only once the web view
/// is there, which takes seconds at the very first start. None: there is room.
fn first_place(room: &PhysicalRect<i32, u32>, scale: f64) -> Option<(LogicalPosition<f64>, LogicalSize<f64>)> {
    // what Windows puts around it
    const FRAME: LogicalSize<f64> = LogicalSize { width: 16.0, height: 39.0 };
    let outer: PhysicalSize<u32> =
        LogicalSize::new(FIRST_SIZE.width + FRAME.width, FIRST_SIZE.height + FRAME.height).to_physical(scale);
    let middle = room.position.x + room.size.width.saturating_sub(outer.width) as i32 / 2;
    let (at, size) = fitted(room, PhysicalPosition::new(middle, room.position.y), outer)?;
    let size: LogicalSize<f64> = size.to_logical(scale);
    Some((at.to_logical(scale), LogicalSize::new(size.width - FRAME.width, size.height - FRAME.height)))
}

/// The one way to ask Aurora's own server. The token stays on this computer,
/// whatever proxy the system has.
#[expect(clippy::disallowed_methods, reason = "the door itself")]
pub(crate) fn own_server() -> reqwest::blocking::ClientBuilder {
    reqwest::blocking::Client::builder().no_proxy()
}

/// Switch the doors for an assistant and for tools off, so that their keys' files
/// do not outlive the app: the server is killed, not asked to end.
fn close_doors(port: u16, token: &str) {
    if let Ok(client) = own_server().timeout(Duration::from_secs(1)).build() {
        for door in ["assistant", "tools"] {
            let url = format!("http://127.0.0.1:{port}/api/{door}/off");
            let _ = client.post(url).header("X-Aurora-Token", token).send();
        }
    }
}

/// Resolve the backend log file path under the app log dir, creating the dir.
/// Returns None if the platform log dir can't be resolved.
fn backend_log_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    let dir = app.path().app_log_dir().ok()?;
    let _ = std::fs::create_dir_all(&dir);
    Some(dir.join("backend.log"))
}

/// Before the first server opens it: a log grown past 2 MB becomes `backend.old.log`.
fn set_aside_a_large_log(path: &std::path::Path) {
    if std::fs::metadata(path).is_ok_and(|m| m.len() > 2 * 1024 * 1024) {
        let _ = std::fs::rename(path, path.with_file_name("backend.old.log"));
    }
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
/// The first start after an update copies the whole library before it changes
/// it: minutes for a large one on a slow disk.
const FIRST_TIMEOUT: Duration = Duration::from_secs(if cfg!(test) { 6 } else { 300 });

/// Outcome of one spawn + health-gate cycle on a fresh port. The server that
/// was started is in `SidecarState::child`.
enum Gate {
    Healthy(u16),
    /// Alive after the timeout but never healthy.
    Unhealthy(u16),
    /// Exited before becoming healthy, with its exit code (None: signal).
    Exited(Option<i32>),
    /// The app is closing.
    Closing,
}

fn gen_token() -> String {
    let mut buf = [0u8; 32];
    getrandom::fill(&mut buf).expect("getrandom failed");
    buf.iter().map(|b| format!("{:02x}", b)).collect()
}

/// Windows takes about 2 s to refuse a connection to a port nothing listens on
/// yet, so one question must not wait for that. On this machine a server that
/// listens is connected to in well under a millisecond.
fn health_client() -> reqwest::Result<reqwest::blocking::Client> {
    own_server().connect_timeout(Duration::from_millis(100)).timeout(Duration::from_secs(5)).build()
}

/// How long to wait before the health is asked again: often at first, so that a
/// normal start is noticed at once, then slower.
fn health_pause(waited: Duration) -> Duration {
    Duration::from_millis(if waited < Duration::from_secs(3) { 50 } else { 250 })
}

fn is_healthy(client: &reqwest::blocking::Client, url: &str) -> bool {
    client.get(url).send().is_ok_and(|resp| {
        let status = resp.status();
        is_valid_health_response(status, &resp.text().unwrap_or_default())
    })
}

/// Spawn the backend on a fresh port and wait for it to pass the health gate.
fn gate_once(
    state: &SidecarState,
    bin: &std::path::Path,
    log_path: Option<&std::path::Path>,
    token: &str,
    last_exit: LastExit,
    patience: Duration,
) -> std::io::Result<Gate> {
    let port = find_free_port();
    let url = format!("http://127.0.0.1:{}/api/health", port);
    let client = health_client().map_err(std::io::Error::other)?;
    {
        let mut child = lock(&state.child);
        if state.closing() {
            return Ok(Gate::Closing);
        }
        log::info!("sidecar: spawning {} on port {}", bin.display(), port);
        *child = Some(spawn_backend(bin, port, token, log_path, last_exit)?);
    }
    let start = Instant::now();
    loop {
        {
            let mut child = lock(&state.child);
            if state.closing() {
                return Ok(Gate::Closing);
            }
            match child.as_mut().map(|c| c.try_wait()) {
                Some(Ok(Some(status))) => {
                    log::warn!("sidecar: backend exited early ({})", status);
                    *child = None;
                    return Ok(Gate::Exited(status.code()));
                }
                Some(Ok(None)) => {}
                Some(Err(e)) => {
                    log::error!("sidecar: try_wait error during health gate: {}", e);
                    return Ok(Gate::Unhealthy(port));
                }
                None => return Ok(Gate::Closing),
            }
        }
        if start.elapsed() >= patience {
            return Ok(Gate::Unhealthy(port));
        }
        if is_healthy(&client, &url) {
            return Ok(Gate::Healthy(port));
        }
        std::thread::sleep(health_pause(start.elapsed()));
    }
}

enum FirstStart {
    Up { port: u16, healthy: bool },
    Fatal,
    Exhausted,
    Closing,
}

/// First start: retry early exits (port-bind race) up to the policy limit, but
/// stop at once on the fatal startup exit code.
fn first_start(
    state: &SidecarState,
    bin: &std::path::Path,
    log_path: Option<&std::path::Path>,
    token: &str,
) -> std::io::Result<FirstStart> {
    let mut failed = 0u32;
    loop {
        match gate_once(state, bin, log_path, token, LastExit::Closed, FIRST_TIMEOUT)? {
            Gate::Healthy(port) => return Ok(FirstStart::Up { port, healthy: true }),
            Gate::Unhealthy(port) => return Ok(FirstStart::Up { port, healthy: false }),
            Gate::Closing => return Ok(FirstStart::Closing),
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

/// What the person and the window are told. The app's own is `AppUi`.
trait Ui {
    /// A server answers on this port (at first, and after every restart).
    fn ready(&self, port: u16);
    /// The first server runs but never passed its health check. Does not wait.
    fn unhealthy(&self);
    fn fatal(&self);
    fn gave_up(&self);
    fn spawn_failed(&self, error: &std::io::Error);
}

/// The whole life of the server, on its own thread so that the window is there
/// meanwhile. The thread must be the one that starts every server and must last
/// as long as the app: on Linux a child is ended when the thread that spawned it
/// ends (`PR_SET_PDEATHSIG`).
fn supervise(
    state: &SidecarState,
    bin: &std::path::Path,
    log_path: Option<&std::path::Path>,
    ui: &impl Ui,
) {
    let token = lock(&state.token).clone();
    match first_start(state, bin, log_path, &token) {
        Ok(FirstStart::Up { port, healthy }) => {
            ui.ready(port);
            log::info!("sidecar: ready on port {}", port);
            if !healthy {
                ui.unhealthy();
            }
            monitor(state, bin, log_path, &token, ui);
        }
        Ok(FirstStart::Fatal) => ui.fatal(),
        Ok(FirstStart::Exhausted) => ui.gave_up(),
        Ok(FirstStart::Closing) => {}
        Err(e) => {
            log::error!("sidecar: failed to spawn backend: {}", e);
            ui.spawn_failed(&e);
        }
    }
}

/// Restart the server whenever it dies, until the app closes or it is given up.
fn monitor(
    state: &SidecarState,
    bin: &std::path::Path,
    log_path: Option<&std::path::Path>,
    token: &str,
    ui: &impl Ui,
) {
    loop {
        std::thread::sleep(Duration::from_secs(2));
        let exited = {
            let mut guard = lock(&state.child);
            // checked under the lock (the exit handler sets the flag first)
            if state.closing() {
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
            && !restart_sidecar(state, bin, log_path, token, code, ui)
        {
            return;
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

/// The error box, in front of Aurora's window.
fn error_dialog(
    app: &tauri::AppHandle,
    msg: &str,
) -> tauri_plugin_dialog::MessageDialogBuilder<tauri::Wry> {
    use tauri_plugin_dialog::DialogExt;
    let dialog = app.dialog().message(msg).title("Aurora");
    // a phone has one window, which every box stands in front of
    #[cfg(desktop)]
    if let Some(window) = app.get_webview_window("main") {
        return dialog.parent(&window);
    }
    dialog
}

/// Waits for the answer: never call it on the main thread.
fn show_error_dialog(app: &tauri::AppHandle, msg: &str) {
    error_dialog(app, msg).blocking_show();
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
    // not waited for: the server is watched meanwhile
    error_dialog(app, &msg).show(|_| {});
}

/// Push a new port to the webview: managed state, an eval on the live window
/// and the `sidecar-restarted` event. The token is unchanged.
fn publish_port(app: &tauri::AppHandle, port: u16) {
    *lock(&app.state::<SidecarState>().port) = port;
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.eval(format!("window.__AURORA_BASE_URL__ = \"http://127.0.0.1:{port}\";"));
    }
    let _ = app.emit("sidecar-restarted", serde_json::json!({ "port": port }));
}

struct AppUi {
    app: tauri::AppHandle,
    bin: std::path::PathBuf,
    token: String,
}

impl Ui for AppUi {
    fn ready(&self, port: u16) {
        publish_port(&self.app, port);
    }

    fn unhealthy(&self) {
        show_unhealthy_dialog(&self.app, &self.token);
    }

    // With no server at all the app ends once the box has been read.
    fn fatal(&self) {
        show_fatal_dialog(&self.app, &self.token);
        self.end_if_never_up();
    }

    fn gave_up(&self) {
        show_giveup_dialog(&self.app, &self.token);
        self.end_if_never_up();
    }

    fn spawn_failed(&self, error: &std::io::Error) {
        let msg = supervisor::strip_home(
            &format!("Failed to start backend:\n{}\n\nPath: {}", error, self.bin.display()),
            home_dir().as_deref(),
        );
        show_error_dialog(&self.app, &msg);
        self.end_if_never_up();
    }
}

impl AppUi {
    /// A first start that failed closes the app; after that the window stays.
    fn end_if_never_up(&self) {
        if *lock(&self.app.state::<SidecarState>().port) == 0 {
            self.app.exit(1);
        }
    }
}

/// Current sidecar port, 0 while the first server is still starting. The page
/// asks until there is one, and again after a reload.
#[tauri::command]
fn sidecar_endpoint(state: tauri::State<'_, SidecarState>) -> u16 {
    *lock(&state.port)
}

/// One start to replace a backend that died.
fn gate_restart(
    state: &SidecarState,
    bin: &std::path::Path,
    log_path: Option<&std::path::Path>,
    token: &str,
) -> std::io::Result<Gate> {
    gate_once(state, bin, log_path, token, LastExit::Crash, HEALTH_TIMEOUT)
}

/// Restart after the sidecar died with `code`. Each attempt goes through the
/// health gate on a fresh port. Returns true when the monitor should keep running.
fn restart_sidecar(
    state: &SidecarState,
    bin: &std::path::Path,
    log_path: Option<&std::path::Path>,
    token: &str,
    mut code: Option<i32>,
    ui: &impl Ui,
) -> bool {
    if supervisor::next_action(0, code) == supervisor::Action::Fatal {
        ui.fatal();
        return false;
    }
    let mut attempt = 1u32;
    loop {
        std::thread::sleep(supervisor::backoff(attempt));
        if state.closing() {
            return false;
        }
        log::info!("sidecar: restart attempt {}/{}", attempt, supervisor::MAX_ATTEMPTS);
        match gate_restart(state, bin, log_path, token) {
            Ok(Gate::Healthy(port)) => {
                ui.ready(port);
                log::info!("sidecar: restarted and healthy");
                return true;
            }
            Ok(Gate::Unhealthy(_)) => {
                state.kill_child();
                code = None;
            }
            Ok(Gate::Exited(c)) => code = c,
            Ok(Gate::Closing) => return false,
            Err(e) => {
                log::error!("sidecar: restart spawn failed: {}", e);
                code = None;
            }
        }
        match supervisor::next_action(attempt, code) {
            supervisor::Action::Retry => attempt += 1,
            supervisor::Action::Fatal => {
                ui.fatal();
                return false;
            }
            supervisor::Action::GiveUp => {
                ui.gave_up();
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
            audio::audio_set_equalizer,
            audio::audio_watch_device,
            #[cfg(desktop)]
            media::media_show,
            sidecar_endpoint,
            #[cfg(desktop)]
            update::look_for_update,
        ])
        .manage(SidecarState::default())
        .setup(|app| {
            // Logging: debug → stdout; release → file in the app log dir.
            // The Rust side records the sidecar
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
            if let Some(path) = &log_path {
                set_aside_a_large_log(path);
            }
            *lock(&app.state::<SidecarState>().token) = token.clone();

            #[cfg(desktop)]
            media::start(app.handle());

            // The window comes first and waits for the server: the page asks
            // `sidecar_endpoint` for its port. The token is injected before page
            // JS on every navigation.
            let init = format!("window.__AURORA_TOKEN__ = \"{token}\";");
            let mut window = tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::default())
                .title("Aurora")
                .inner_size(FIRST_SIZE.width, FIRST_SIZE.height)
                .min_inner_size(960.0, 600.0)
                // the page's ground (--ground), so that no white is ever seen
                .background_color(tauri::window::Color(5, 6, 9, 255))
                .initialization_script(&init);
            // elsewhere the desktop sees to it
            if cfg!(windows)
                && let Ok(Some(screen)) = app.primary_monitor()
                && let Some((at, size)) = first_place(screen.work_area(), screen.scale_factor())
            {
                window = window.position(at.x, at.y).inner_size(size.width, size.height);
            }
            let window = window.build()?;
            if cfg!(windows) && let Err(e) = fit_on_screen(&window) {
                log::warn!("the window's size could not be checked: {e}");
            }

            // The server starts, and is watched, beside the window.
            let ui = AppUi { app: app.handle().clone(), bin: bin.clone(), token };
            std::thread::spawn(move || {
                let state = ui.app.state::<SidecarState>();
                supervise(&state, &bin, log_path.as_deref(), &ui);
            });

            Ok(())
        })
        .build(context)
        .expect("error building tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::ExitRequested { .. } = event {
            app_handle.state::<SidecarState>().stop();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::StatusCode;

    #[test]
    fn a_window_too_large_for_the_screen_is_made_to_fit() {
        // 1366x768 with a taskbar of 48 at the bottom, and a second screen left of it
        let room = |x| PhysicalRect { position: PhysicalPosition::new(x, 0), size: PhysicalSize::new(1366, 720) };
        let (at, size) = (PhysicalPosition::new, PhysicalSize::new);
        assert_eq!(fitted(&room(0), at(26, 26), size(1296, 839)), Some((at(26, 0), size(1296, 720))));
        assert_eq!(fitted(&room(0), at(300, 26), size(1296, 839)), Some((at(70, 0), size(1296, 720))));
        assert_eq!(fitted(&room(-1366), at(-1400, 10), size(1936, 1056)), Some((at(-1366, 0), size(1366, 720))));
        assert_eq!(fitted(&room(0), at(900, 400), size(1296, 720)), None, "it fits, and stays where it was put");
    }

    #[test]
    fn the_first_window_opens_as_large_as_there_is_room() {
        let room = |w, h| PhysicalRect { position: PhysicalPosition::new(0, 0), size: PhysicalSize::new(w, h) };
        let (at, size) = (LogicalPosition::new, LogicalSize::new);
        assert_eq!(first_place(&room(1920, 1032), 1.0), None);
        assert_eq!(first_place(&room(1366, 720), 1.0), Some((at(35.0, 0.0), size(1280.0, 681.0))));
        // 1920x1080 at 150 %
        assert_eq!(first_place(&room(1920, 1008), 1.5), Some((at(0.0, 0.0), size(1264.0, 633.0))));
    }

    #[test]
    fn a_large_log_is_set_aside_and_a_small_one_stays() {
        let dir = std::env::temp_dir().join(format!("aurora-log-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (log, old) = (dir.join("backend.log"), dir.join("backend.old.log"));
        std::fs::write(&log, "short").unwrap();
        set_aside_a_large_log(&log);
        assert!(log.exists() && !old.exists());
        std::fs::write(&log, vec![b'x'; 3 * 1024 * 1024]).unwrap();
        set_aside_a_large_log(&log);
        assert!(!log.exists());
        assert_eq!(std::fs::metadata(&old).unwrap().len(), 3 * 1024 * 1024);
        std::fs::remove_dir_all(&dir).unwrap();
    }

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

    #[test]
    fn health_is_asked_often_at_first_then_slower() {
        assert_eq!(health_pause(Duration::ZERO), Duration::from_millis(50));
        assert_eq!(health_pause(Duration::from_secs(2)), Duration::from_millis(50));
        assert_eq!(health_pause(Duration::from_secs(4)), Duration::from_millis(250));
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
