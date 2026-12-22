//! Process-level tests against the staged sidecar binary (backend-bin/aurora_server).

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

/// A stand-in backend that notes `AURORA_LAST_EXIT` and reports a fatal error,
/// so that one start is one line.
#[test]
#[cfg(unix)]
fn the_first_start_says_closed_and_a_restart_says_crash() {
    let dir = scratch("last-exit");
    let bin = dir.join("backend");
    let seen = dir.join("seen");
    // Written by a child: a file this process still holds open cannot be run.
    let script = format!(
        "#!/bin/sh\necho \"$AURORA_LAST_EXIT\" >> '{}'\nexit {}\n",
        seen.display(),
        crate::supervisor::EXIT_FATAL_STARTUP
    );
    let written = Command::new("sh")
        .args(["-c", "printf %s \"$1\" > \"$2\" && chmod +x \"$2\"", "sh", &script])
        .arg(&bin)
        .status()
        .unwrap();
    assert!(written.success());

    assert!(matches!(super::first_start(&bin, None, "t"), Ok(super::FirstStart::Fatal)));
    assert!(matches!(super::gate_restart(&bin, None, "t"), Ok(super::Gate::Exited(Some(_)))));
    assert_eq!(std::fs::read_to_string(&seen).unwrap(), "closed\ncrash\n");
    let _ = std::fs::remove_dir_all(&dir);
}
