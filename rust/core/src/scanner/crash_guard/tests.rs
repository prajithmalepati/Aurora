//! A scan that dies mid-file is staged for real: the test binary runs itself as a
//! child, which aborts, exits or hangs while it reads the chosen file.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use std::sync::atomic::{AtomicBool, Ordering};

use super::*;
use crate::scanner::db::{ScanProgress, import_scanned_songs, walk_audio_files};

const CHILD: &str = "scanner::crash_guard::tests::child_scan";

/// Called by the scan loop in test builds, while the file counts as being read.
pub(crate) fn die_here(path: &Path) {
    let Ok(plan) = std::env::var("SCAN_TEST_DIE") else { return };
    let (how, name) = plan.split_once(':').unwrap();
    if how == "crowd" {
        return die_in_a_crowd(path, name);
    }
    if path.file_name().and_then(|n| n.to_str()) != Some(name) {
        return;
    }
    match how {
        "abort" => std::process::abort(),
        "exit" => std::process::exit(0),
        _ => {
            fs::write(std::env::var("SCAN_TEST_HANGING").unwrap(), "").unwrap();
            std::thread::sleep(Duration::from_secs(120));
            std::process::exit(1);
        }
    }
}

/// Abort on `bad` once three other files are being read too (or, when they are
/// kept from being read beside it, after a while).
fn die_in_a_crowd(path: &Path, bad: &str) {
    let root = PathBuf::from(std::env::var("SCAN_TEST_ROOT").unwrap());
    let name = path.file_name().unwrap().to_str().unwrap();
    if name != bad {
        fs::write(root.join(format!("{name}.in")), "").unwrap();
        std::thread::sleep(Duration::from_secs(2));
        return;
    }
    let start = Instant::now();
    while names(&root, "in").len() < 3 && start.elapsed() < Duration::from_secs(5) {
        std::thread::sleep(Duration::from_millis(10));
    }
    std::process::abort();
}

/// Not a test of its own: one scan in a fresh process, driven by the tests below.
#[test]
#[ignore = "helper process for the crash tests"]
fn child_scan() {
    let Ok(root) = std::env::var("SCAN_TEST_ROOT") else { return };
    let root = PathBuf::from(root);
    let conn = crate::db::open_and_migrate(&root.join("test.db")).unwrap();
    let cancel = AtomicBool::new(false);
    let cancel_after_first = std::env::var_os("SCAN_TEST_CANCEL").is_some();
    let on_progress = |event: ScanProgress| {
        if cancel_after_first && matches!(event, ScanProgress::Progress { .. }) {
            cancel.store(true, Ordering::Relaxed);
        }
    };
    let result = import_scanned_songs(
        &conn,
        root.join("music").to_str().unwrap(),
        None,
        Some(&cancel),
        Some(&on_progress),
    )
    .unwrap();
    let songs: i64 = conn.query_row("SELECT COUNT(*) FROM songs", [], |r| r.get(0)).unwrap();
    let errors: Vec<String> = result.errors.iter().map(|e| format!("{}|{}", e.file, e.error)).collect();
    fs::write(
        root.join("report"),
        format!("{songs}\n{}\n{}", result.scanned, errors.join("\n")),
    )
    .unwrap();
}

struct Report {
    songs: usize,
    scanned: usize,
    errors: Vec<String>,
}

/// A music folder of three short WAVs plus a private data dir, all temporary.
struct Library {
    root: tempfile::TempDir,
    /// The file the walk reads first, so the others are all "later" ones.
    bad: PathBuf,
}

fn wav(samples: u32) -> Vec<u8> {
    let data = samples * 2;
    let mut out = b"RIFF".to_vec();
    out.extend((36 + data).to_le_bytes());
    out.extend(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    out.extend(1u16.to_le_bytes());
    out.extend(1u16.to_le_bytes());
    out.extend(8000u32.to_le_bytes());
    out.extend(16000u32.to_le_bytes());
    out.extend(2u16.to_le_bytes());
    out.extend(16u16.to_le_bytes());
    out.extend(b"data");
    out.extend(data.to_le_bytes());
    out.resize(44 + data as usize, 0);
    out
}

impl Library {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let music = root.path().join("music");
        fs::create_dir(&music).unwrap();
        for name in ["a.wav", "b.wav", "c.wav"] {
            fs::write(music.join(name), wav(800)).unwrap();
        }
        let bad = walk_audio_files(music.to_str().unwrap()).unwrap().remove(0);
        Self { root, bad }
    }

    fn data_dir(&self) -> PathBuf {
        self.root.path().join("data")
    }

    fn scanning(&self) -> PathBuf {
        self.data_dir().join("cache").join("scanning")
    }

    fn forget_library(&self) {
        for name in ["test.db", "test.db-wal", "test.db-shm"] {
            let _ = fs::remove_file(self.root.path().join(name));
        }
    }

    fn command(&self, die: Option<&str>) -> Command {
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        cmd.args([CHILD, "--exact", "--ignored", "--test-threads=1", "--nocapture"])
            .env("AURORA_DATA_DIR", self.data_dir())
            .env("SCAN_TEST_ROOT", self.root.path())
            .env("SCAN_TEST_HANGING", self.root.path().join("hanging"))
            .env_remove("SCAN_TEST_DIE")
            .env("SCAN_TEST_WORKERS", "1")
            .env_remove("SCAN_TEST_CANCEL")
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if let Some(how) = die {
            let name = self.bad.file_name().unwrap().to_str().unwrap();
            cmd.env("SCAN_TEST_DIE", format!("{how}:{name}"));
        }
        cmd
    }

    fn run(&self, mut cmd: Command) -> Option<Report> {
        let report = self.root.path().join("report");
        let _ = fs::remove_file(&report);
        let status = cmd.status().unwrap();
        let text = fs::read_to_string(&report).ok()?;
        assert!(status.success());
        let mut lines = text.lines();
        Some(Report {
            songs: lines.next()?.parse().unwrap(),
            scanned: lines.next()?.parse().unwrap(),
            errors: lines.map(String::from).collect(),
        })
    }

    /// A scan where nothing goes wrong.
    fn scan(&self) -> Report {
        self.run(self.command(None)).expect("scan should finish")
    }

    /// A scan that would die if it read the bad file again.
    fn scan_armed(&self) -> Option<Report> {
        self.run(self.command(Some("abort")))
    }

    fn abort(&self) {
        assert!(self.scan_armed().is_none(), "the child should have aborted");
    }

    /// Start a scan and wait until it is stuck reading the bad file.
    fn hang(&self) -> Child {
        let flag = self.root.path().join("hanging");
        let _ = fs::remove_file(&flag);
        let child = self.command(Some("hang")).spawn().unwrap();
        let start = Instant::now();
        while !flag.exists() {
            assert!(start.elapsed() < Duration::from_secs(60), "child never reached the file");
            std::thread::sleep(Duration::from_millis(20));
        }
        child
    }

    fn assert_all_imported(&self, report: &Report) {
        assert_eq!((report.songs, report.errors.len()), (3, 0), "{:?}", report.errors);
    }

    fn assert_bad_skipped(&self, report: &Report) {
        assert_eq!((report.songs, report.scanned), (2, 3));
        assert_eq!(report.errors.len(), 1);
        let (file, why) = report.errors[0].split_once('|').unwrap();
        assert_eq!(Path::new(file), self.bad);
        assert!(why.starts_with("Skipped:") && why.contains("twice"), "{why}");
    }
}

fn names(dir: &Path, extension: &str) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else { return Vec::new() };
    entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == extension))
        .collect()
}

#[test]
fn a_file_that_aborts_the_scan_twice_is_skipped_until_it_changes() {
    let lib = Library::new();
    let original = fs::read(&lib.bad).unwrap();
    lib.abort();
    lib.abort(); // the first retry: read again, dies again
    let third = lib.scan_armed().expect("two strikes: not read, so no abort");
    lib.assert_bad_skipped(&third);
    lib.assert_bad_skipped(&lib.scan_armed().expect("still skipped"));
    assert_eq!(fs::read(&lib.bad).unwrap(), original, "music is never touched");

    fs::write(&lib.bad, wav(1600)).unwrap();
    lib.assert_all_imported(&lib.scan());
    assert!(names(&lib.scanning(), "strikes").is_empty());
}

#[test]
fn a_new_mtime_alone_clears_the_skip() {
    let lib = Library::new();
    lib.abort();
    lib.abort();
    lib.assert_bad_skipped(&lib.scan());
    let file = fs::File::options().write(true).open(&lib.bad).unwrap();
    file.set_modified(std::time::SystemTime::now() + Duration::from_secs(60)).unwrap();
    drop(file);
    lib.assert_all_imported(&lib.scan());
}

#[test]
fn a_clean_read_clears_a_strike() {
    let lib = Library::new();
    lib.abort();
    lib.assert_all_imported(&lib.scan());
    lib.forget_library(); // or the unchanged file is not read again
    lib.abort();
    // One strike again, not two: the file is still read.
    lib.assert_all_imported(&lib.scan());
    assert!(names(&lib.scanning(), "strikes").is_empty());
    assert!(names(&lib.scanning(), "reading").is_empty());
}

#[test]
fn an_exit_nobody_vouches_for_costs_one_strike() {
    let lib = Library::new();
    assert!(lib.run(lib.command(Some("exit"))).is_none());
    // Scans that do not get as far as reading it add no strike.
    let mut cancelled = lib.command(None);
    cancelled.env("SCAN_TEST_CANCEL", "1");
    lib.run(cancelled).unwrap();
    lib.assert_all_imported(&lib.scan());
    assert!(names(&lib.scanning(), "strikes").is_empty());
}

#[test]
fn a_kill_nobody_vouches_for_costs_one_strike() {
    let lib = Library::new();
    let mut child = lib.hang();
    child.kill().unwrap();
    child.wait().unwrap();
    lib.assert_all_imported(&lib.scan());
    assert!(names(&lib.scanning(), "strikes").is_empty());
}

#[test]
fn a_scan_in_another_live_process_is_left_alone() {
    let lib = Library::new();
    let mut child = lib.hang();
    lib.assert_all_imported(&lib.scan());
    assert_eq!(names(&lib.scanning(), "reading").len(), 1, "the live scan keeps its entry");
    assert!(names(&lib.scanning(), "strikes").is_empty());
    child.kill().unwrap();
    child.wait().unwrap();
}

#[test]
fn a_cancelled_scan_leaves_nothing_behind() {
    let lib = Library::new();
    let mut cmd = lib.command(None);
    cmd.env("SCAN_TEST_CANCEL", "1");
    assert_eq!(lib.run(cmd).unwrap().scanned, 1);
    assert!(names(&lib.scanning(), "reading").is_empty());
    assert!(names(&lib.scanning(), "strikes").is_empty());
}

#[test]
fn an_unwritable_cache_dir_does_not_stop_the_scan() {
    let lib = Library::new();
    fs::create_dir(lib.data_dir()).unwrap();
    fs::write(lib.data_dir().join("cache"), "a file where the directory should be").unwrap();
    lib.assert_all_imported(&lib.scan());
}

fn kill(mut child: Child) {
    child.kill().unwrap();
    child.wait().unwrap();
}

#[test]
fn closing_the_app_never_adds_up_to_a_skip() {
    let lib = Library::new();
    for _ in 0..3 {
        // Getting stuck in it shows the file is still being read.
        kill(lib.hang());
        settle(&lib.scanning(), false);
        assert!(names(&lib.scanning(), "reading").is_empty());
        assert!(names(&lib.scanning(), "strikes").is_empty());
    }
    lib.assert_all_imported(&lib.scan());
}

#[test]
fn two_crashes_the_app_saw_skip_the_file() {
    let lib = Library::new();
    for _ in 0..2 {
        lib.abort();
        settle(&lib.scanning(), true);
    }
    lib.assert_bad_skipped(&lib.scan_armed().expect("skipped, so no abort"));
}

#[test]
fn closing_the_app_keeps_an_earlier_crash_strike() {
    let lib = Library::new();
    lib.abort();
    settle(&lib.scanning(), true);
    kill(lib.hang());
    settle(&lib.scanning(), false);
    let records = names(&lib.scanning(), "strikes");
    assert_eq!(records.len(), 1);
    assert_eq!(strikes(&records[0]).unwrap().0, 1);
}

#[test]
fn settling_leaves_a_live_scan_alone() {
    let lib = Library::new();
    let child = lib.hang();
    for crashed in [false, true] {
        settle(&lib.scanning(), crashed);
        assert_eq!(names(&lib.scanning(), "reading").len(), 1);
        assert!(names(&lib.scanning(), "strikes").is_empty());
    }
    kill(child);
}

#[test]
fn settling_without_a_directory_creates_nothing() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("cache").join("scanning");
    settle(&dir, false);
    settle(&dir, true);
    assert!(!tmp.path().join("cache").exists());
}

// The guard itself, without child processes.

fn song(dir: &Path) -> PathBuf {
    let path = dir.join("song.wav");
    fs::write(&path, wav(80)).unwrap();
    path
}

/// What a dead scan that was reading `path` leaves behind.
fn leftover(scanning: &Path, name: &str, path: &Path) {
    fs::create_dir_all(scanning).unwrap();
    let mut entry = fs::File::create(scanning.join(name)).unwrap();
    let stamp = Stamp::of(path).unwrap();
    note(&mut entry, stamp, path.as_os_str().as_encoded_bytes()).unwrap();
}

#[test]
fn two_scans_in_one_process_do_not_disturb_each_other() {
    let tmp = tempfile::tempdir().unwrap();
    let (dir, path) = (tmp.path().join("scanning"), song(tmp.path()));
    let mut first = ReadGuard::begin(dir.clone());
    first.read(&path, || {
        let mut second = ReadGuard::begin(dir.clone());
        assert_eq!(second.read(&path, || 2), Some(2));
        assert_eq!(names(&dir, "reading").len(), 2);
        assert!(names(&dir, "strikes").is_empty());
    });
    drop(first);
    assert!(names(&dir, "reading").is_empty());
}

#[test]
fn one_death_is_one_strike_even_with_two_scans_on_the_same_file() {
    let tmp = tempfile::tempdir().unwrap();
    let (dir, path) = (tmp.path().join("scanning"), song(tmp.path()));
    leftover(&dir, "1.reading", &path);
    leftover(&dir, "2.reading", &path);
    let mut guard = ReadGuard::begin(dir);
    assert_eq!(guard.read(&path, || ()), Some(()));
}

#[test]
fn half_written_entries_and_strangers_are_harmless() {
    let tmp = tempfile::tempdir().unwrap();
    let (dir, path) = (tmp.path().join("scanning"), song(tmp.path()));
    fs::create_dir(&dir).unwrap();
    for (name, content) in [("1.reading", &b""[..]), ("2.reading", b"12"), ("3.reading", b"\0\0\0\0")] {
        fs::write(dir.join(name), content).unwrap();
    }
    fs::write(dir.join("keep.txt"), "not ours").unwrap();
    let mut guard = ReadGuard::begin(dir.clone());
    assert_eq!(guard.read(&path, || ()), Some(()));
    drop(guard);
    assert!(names(&dir, "reading").is_empty() && names(&dir, "strikes").is_empty());
    assert!(dir.join("keep.txt").exists());
}

#[test]
fn a_crash_with_several_files_in_flight_skips_only_the_bad_one() {
    let lib = Library::new();
    fs::write(lib.root.path().join("music").join("d.wav"), wav(800)).unwrap();
    let crowd = || {
        for flag in names(lib.root.path(), "in") {
            fs::remove_file(flag).unwrap();
        }
        let mut cmd = lib.command(Some("crowd"));
        cmd.env("SCAN_TEST_WORKERS", "4");
        cmd
    };
    let strike_counts = || {
        let mut counts: Vec<u32> = names(&lib.scanning(), "strikes")
            .iter()
            .map(|record| strikes(record).unwrap().0)
            .collect();
        counts.sort_unstable();
        counts
    };

    assert!(lib.run(crowd()).is_none());
    settle(&lib.scanning(), true);
    assert_eq!(strike_counts(), [1, 1, 1, 1], "all four were being read");

    // Every one of them is now read alone, so only the bad one dies again.
    assert!(lib.run(crowd()).is_none());
    settle(&lib.scanning(), true);
    let counts = strike_counts();
    assert_eq!(counts.last(), Some(&2));
    assert!(counts.iter().rev().skip(1).all(|&n| n == 1), "{counts:?}");

    let report = lib.run(crowd()).expect("the bad file is left out");
    assert_eq!((report.songs, report.scanned, report.errors.len()), (3, 4, 1), "{:?}", report.errors);
    assert!(report.errors[0].starts_with(lib.bad.to_str().unwrap()));
}
