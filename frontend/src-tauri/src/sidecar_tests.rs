//! Process-level tests against the staged sidecar binary (backend-bin/aurora_server).
#![cfg_attr(not(unix), expect(dead_code, unused_imports, reason = "most of these tests need a Unix"))]

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

fn server_bin() -> PathBuf {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("backend-bin/aurora_server");
    assert!(p.is_file(), "stage the sidecar first: {}", p.display());
    p
}

fn scratch(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("aurora-u12b-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn server_cmd(dir: &std::path::Path) -> Command {
    let mut c = Command::new(server_bin());
    c.env("AURORA_DATA_DIR", dir)
        .env("AURORA_DB_PATH", dir.join("aurora.db"))
        .env("AURORA_PORT", super::find_free_port().to_string());
    c
}

/// Exists and is not a zombie.
fn alive(pid: u32) -> bool {
    match std::fs::read_to_string(format!("/proc/{pid}/stat")) {
        Ok(s) => !s.rsplit(')').next().unwrap_or("").trim_start().starts_with('Z'),
        Err(_) => false,
    }
}

fn wait_gone(pid: u32, secs: u64) -> bool {
    let t = Instant::now();
    while t.elapsed() < Duration::from_secs(secs) {
        if !alive(pid) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    false
}

fn kill9(pid: u32) {
    let _ = Command::new("kill").args(["-9", &pid.to_string()]).status();
}

#[test]
fn unopenable_database_exits_78_with_error_on_stderr() {
    let dir = scratch("exit78");
    // A directory where the DB file should be.
    std::fs::create_dir_all(dir.join("aurora.db")).unwrap();
    let out = server_cmd(&dir).output().unwrap();
    assert_eq!(out.status.code(), Some(crate::supervisor::EXIT_FATAL_STARTUP));
    let err = String::from_utf8_lossy(&out.stderr);
    assert!(err.lines().any(|l| l.starts_with("Error:")), "stderr: {err}");
    let _ = std::fs::remove_dir_all(&dir);
}

/// Parent is `sh`, which sets no PDEATHSIG: only the server's own poll can stop it.
#[test]
#[cfg(unix)]
fn server_exits_when_parent_pid_dies_poll_only() {
    let dir = scratch("poll");
    let bin = server_bin();
    let mut sh = Command::new("sh")
        .arg("-c")
        .arg(format!("AURORA_PARENT_PID=$$ {} >/dev/null 2>&1 & echo $!; wait", bin.display()))
        .env("AURORA_DATA_DIR", &dir)
        .env("AURORA_DB_PATH", dir.join("aurora.db"))
        .env("AURORA_PORT", super::find_free_port().to_string())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(sh.stdout.take().unwrap()).read_line(&mut line).unwrap();
    let server: u32 = line.trim().parse().unwrap();
    std::thread::sleep(Duration::from_secs(1));
    assert!(alive(server), "server should be running while parent lives");
    kill9(sh.id());
    let _ = sh.wait();
    let gone = wait_gone(server, 5);
    if !gone {
        kill9(server);
    }
    assert!(gone, "server survived its parent (poll)");
    let _ = std::fs::remove_dir_all(&dir);
}

/// Re-exec of this test binary acting as the parent: spawns the server through
/// `configure_parent_death` only (no AURORA_PARENT_PID), prints its pid, sleeps.
#[test]
#[ignore]
fn parent_helper() {
    let Ok(dir) = std::env::var("AURORA_TEST_HELPER_DIR") else { return };
    let mut cmd = server_cmd(std::path::Path::new(&dir));
    cmd.stdout(Stdio::null()).stderr(Stdio::null());
    crate::parent_death::configure_parent_death(&mut cmd);
    let mut child = cmd.spawn().unwrap();
    println!("CHILD_PID {}", child.id());
    // Blocks until the server exits (or this helper is killed by the test).
    let _ = child.wait();
}

#[test]
#[cfg(target_os = "linux")]
fn server_dies_with_parent_via_pdeathsig_only() {
    let dir = scratch("pdeathsig");
    let mut parent = Command::new(std::env::current_exe().unwrap())
        .args(["--ignored", "--exact", "sidecar_tests::parent_helper", "--nocapture", "--test-threads=1"])
        .env("AURORA_TEST_HELPER_DIR", &dir)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut server = 0u32;
    for line in BufReader::new(parent.stdout.take().unwrap()).lines() {
        let line = line.unwrap();
        // the harness may prefix its own text on the same line
        if let Some(i) = line.find("CHILD_PID ") {
            server = line[i + 10..].trim().parse().unwrap();
            break;
        }
    }
    assert_ne!(server, 0);
    std::thread::sleep(Duration::from_secs(1));
    assert!(alive(server));
    kill9(parent.id());
    let _ = parent.wait();
    // The poll is inactive here, so this is PR_SET_PDEATHSIG alone.
    let gone = wait_gone(server, 5);
    if !gone {
        kill9(server);
    }
    assert!(gone, "server survived its parent (pdeathsig)");
    let _ = std::fs::remove_dir_all(&dir);
}

/// A stand-in backend: a shell script at `dir/backend`.
#[cfg(unix)]
fn stand_in(dir: &std::path::Path, body: &str) -> PathBuf {
    let bin = dir.join("backend");
    // Written by a child: a file this process still holds open cannot be run.
    let written = Command::new("sh")
        .args(["-c", "printf %s \"$1\" > \"$2\" && chmod +x \"$2\"", "sh", &format!("#!/bin/sh\n{body}\n")])
        .arg(&bin)
        .status()
        .unwrap();
    assert!(written.success());
    bin
}

/// What the window and the person are told, in order.
#[derive(Default)]
struct Told(std::sync::Mutex<Vec<String>>);

impl Told {
    fn add(&self, what: &str) {
        self.0.lock().unwrap().push(what.into());
    }
    fn all(&self) -> Vec<String> {
        self.0.lock().unwrap().clone()
    }
}

impl super::Ui for Told {
    fn ready(&self, _port: u16) {
        self.add("ready");
    }
    fn unhealthy(&self) {
        self.add("unhealthy");
    }
    fn fatal(&self) {
        self.add("fatal");
    }
    fn gave_up(&self) {
        self.add("gave up");
    }
    fn spawn_failed(&self, _error: &std::io::Error) {
        self.add("spawn failed");
    }
}

fn wait_for(secs: u64, what: impl Fn() -> bool) -> bool {
    let t = Instant::now();
    while t.elapsed() < Duration::from_secs(secs) {
        if what() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    false
}

fn child_pid(state: &super::SidecarState) -> Option<u32> {
    super::lock(&state.child).as_ref().map(std::process::Child::id)
}

#[test]
#[cfg(unix)]
fn the_first_start_says_closed_and_a_restart_says_crash() {
    let dir = scratch("last-exit");
    let seen = dir.join("seen");
    let bin = stand_in(
        &dir,
        &format!(
            "echo \"$AURORA_LAST_EXIT\" >> '{}'\nexit {}",
            seen.display(),
            crate::supervisor::EXIT_FATAL_STARTUP
        ),
    );
    let state = super::SidecarState::default();

    assert!(matches!(super::first_start(&state, &bin, None, "t"), Ok(super::FirstStart::Fatal)));
    assert!(matches!(super::gate_restart(&state, &bin, None, "t"), Ok(super::Gate::Exited(Some(_)))));
    assert_eq!(std::fs::read_to_string(&seen).unwrap(), "closed\ncrash\n");
    let _ = std::fs::remove_dir_all(&dir);
}

/// The real server, a second late: nothing is told before it answers, the port
/// is 0 until then, and it outlives the start (the thread stays with it).
#[test]
#[cfg(unix)]
fn the_port_is_told_only_once_the_server_answers() {
    let dir = scratch("late");
    let bin = stand_in(
        &dir,
        &format!(
            "sleep 1\nexport AURORA_DATA_DIR='{d}' AURORA_DB_PATH='{d}/aurora.db'\nexec '{}'",
            server_bin().display(),
            d = dir.display()
        ),
    );
    let state = super::SidecarState::default();
    let told = Told::default();
    let started = Instant::now();
    std::thread::scope(|s| {
        s.spawn(|| super::supervise(&state, &bin, None, &told));
        std::thread::sleep(Duration::from_millis(500));
        let early = told.all();
        let up = wait_for(10, || !told.all().is_empty());
        let took = started.elapsed();
        let pid = child_pid(&state);
        // past the monitor's first look
        std::thread::sleep(Duration::from_millis(2500));
        let still = pid.is_some_and(alive);
        state.stop();
        assert!(early.is_empty(), "told before the server answered: {early:?}");
        assert!(up && took >= Duration::from_secs(1), "ready after {took:?}");
        assert!(still, "the server ended by itself");
        assert!(pid.is_some_and(|p| wait_gone(p, 5)), "server left behind");
    });
    assert_eq!(told.all(), ["ready"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
#[cfg(unix)]
fn closing_while_the_server_starts_ends_it_and_says_nothing() {
    let dir = scratch("close-early");
    let bin = stand_in(&dir, "exec sleep 60");
    let state = super::SidecarState::default();
    let told = Told::default();
    let mut pid = None;
    std::thread::scope(|s| {
        let run = s.spawn(|| super::supervise(&state, &bin, None, &told));
        assert!(wait_for(5, || child_pid(&state).is_some()));
        pid = child_pid(&state);
        let t = Instant::now();
        state.stop();
        run.join().unwrap();
        assert!(t.elapsed() < Duration::from_secs(5));
    });
    assert!(wait_gone(pid.unwrap(), 5), "server left behind");
    assert!(told.all().is_empty(), "{:?}", told.all());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
#[cfg(unix)]
fn an_app_that_is_already_closing_starts_no_server() {
    let dir = scratch("closed-before");
    let seen = dir.join("seen");
    let bin = stand_in(&dir, &format!("touch '{}'", seen.display()));
    let state = super::SidecarState::default();
    state.stop();
    let told = Told::default();
    super::supervise(&state, &bin, None, &told);
    assert!(child_pid(&state).is_none() && !seen.exists() && told.all().is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
#[cfg(unix)]
fn every_failed_first_start_is_told_once() {
    let dir = scratch("failures");
    for (body, said) in [
        (format!("exit {}", crate::supervisor::EXIT_FATAL_STARTUP), "fatal"),
        ("exit 1".to_string(), "gave up"),
    ] {
        let bin = stand_in(&dir, &body);
        let told = Told::default();
        super::supervise(&super::SidecarState::default(), &bin, None, &told);
        assert_eq!(told.all(), [said]);
    }
    let told = Told::default();
    super::supervise(&super::SidecarState::default(), &dir.join("not-there"), None, &told);
    assert_eq!(told.all(), ["spawn failed"]);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Alive but never answering: the window is let go ahead, then told (`FIRST_TIMEOUT`).
#[test]
#[cfg(unix)]
fn a_server_that_never_answers_is_published_and_then_called_unhealthy() {
    let dir = scratch("unhealthy");
    let bin = stand_in(&dir, "exec sleep 60");
    let state = super::SidecarState::default();
    let told = Told::default();
    std::thread::scope(|s| {
        s.spawn(|| super::supervise(&state, &bin, None, &told));
        let done = wait_for(25, || told.all().len() == 2);
        state.stop();
        assert!(done);
    });
    assert_eq!(told.all(), ["ready", "unhealthy"]);
    let _ = std::fs::remove_dir_all(&dir);
}
