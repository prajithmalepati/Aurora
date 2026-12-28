//! The server settles the last run's scan entries at startup, as the desktop
//! shell tells it to with `AURORA_LAST_EXIT`.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};

/// Start a real server over a data dir holding what a dead scan left, and
/// return how many strikes it had recorded once it was listening.
fn strikes_after_start(last_exit: Option<&str>) -> usize {
    let data = tempfile::tempdir().unwrap();
    let scanning = data.path().join("cache").join("scanning");
    std::fs::create_dir_all(&scanning).unwrap();
    std::fs::write(scanning.join("1.reading"), "5 6\n/music/song.flac\0").unwrap();

    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let mut command = Command::new(env!("CARGO_BIN_EXE_aurora_server"));
    command
        .env("AURORA_DATA_DIR", data.path())
        .env("AURORA_DB_PATH", data.path().join("aurora.db"))
        .env("AURORA_PLAYLIST_IMAGES_DIR", data.path().join("playlist-images"))
        .env("AURORA_PORT", port.to_string())
        .env_remove("AURORA_TOKEN")
        .env_remove("AURORA_PARENT_PID")
        .env_remove("AURORA_LAST_EXIT")
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if let Some(value) = last_exit {
        command.env("AURORA_LAST_EXIT", value);
    }
    let mut server = command.spawn().unwrap();
    let listening = BufReader::new(server.stdout.take().unwrap())
        .lines()
        .map_while(Result::ok)
        .any(|line| line.starts_with("Listening on"));
    server.kill().unwrap();
    server.wait().unwrap();

    assert!(listening, "the server did not start");
    assert!(!scanning.join("1.reading").exists(), "settled before serving");
    std::fs::read_dir(&scanning)
        .unwrap()
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "strikes"))
        .count()
}

#[test]
fn a_closed_app_costs_no_strike() {
    assert_eq!(strikes_after_start(Some("closed")), 0);
}

#[test]
fn a_crash_or_no_word_from_a_shell_costs_one() {
    for last_exit in [Some("crash"), Some("nonsense"), None] {
        assert_eq!(strikes_after_start(last_exit), 1, "{last_exit:?}");
    }
}
