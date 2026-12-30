//! Background file watcher — auto-imports songs when files change in watched folders.
//!
//! Uses the `notify` crate (the system's own file events) with debouncing.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime};

use notify::EventKindMask;
use notify_debouncer_mini::{DebouncedEventBatch, Debouncer};
use tokio::sync::{mpsc, watch};
use tokio::time::{Instant, MissedTickBehavior, interval_at, sleep};

use aurora_core::db::queries;
use aurora_core::scanner::db::{SUPPORTED_EXTENSIONS, is_kept_by_aurora};
use aurora_core::scanner::missing::has_songs_below;

/// Handle for communicating with the background watcher task.
/// Stored in AppState so endpoints can signal reconfiguration.
pub struct WatcherHandle {
    /// Send a reconfiguration signal (re-read active folders from DB).
    pub reconfigure_tx: mpsc::Sender<()>,
    /// Rises whenever a background scan changed the library. It begins at the
    /// time of the start, so that it rises over a restart too.
    pub changes: Arc<AtomicU64>,
}

/// When the watcher looks by itself.
#[derive(Clone, Copy)]
struct Looks {
    /// After the start, for what came while Aurora was closed.
    first: Duration,
    /// Between two looks for drives that come and go.
    drives: Duration,
}

const LOOKS: Looks = Looks { first: Duration::from_secs(5), drives: Duration::from_secs(60) };

/// Start the background file watcher.
///
/// Returns a `WatcherHandle` for signaling reconfiguration from endpoints,
/// and a `watch::Sender` for shutdown (dropping it signals stop).
pub fn start_background_watcher(db_path: PathBuf) -> (WatcherHandle, watch::Sender<bool>) {
    start_with(db_path, LOOKS)
}

fn start_with(db_path: PathBuf, looks: Looks) -> (WatcherHandle, watch::Sender<bool>) {
    let (reconfigure_tx, reconfigure_rx) = mpsc::channel::<()>(8);
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let started = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default();
    let changes = Arc::new(AtomicU64::new(started.as_millis() as u64));

    tokio::spawn(watcher_task(db_path, looks, changes.clone(), reconfigure_rx, shutdown_rx));

    (WatcherHandle { reconfigure_tx, changes }, shutdown_tx)
}

/// The main watcher task loop.
///
/// On startup and on each reconfiguration signal:
/// 1. Read active watched folders from DB
/// 2. Register notify watches for each folder (recursive)
/// 3. On file events, run import_scanned_songs for the affected folder
///
/// It scans all of them once after the start, and one whose drive comes back.
async fn watcher_task(
    db_path: PathBuf,
    looks: Looks,
    changes: Arc<AtomicU64>,
    mut reconfigure_rx: mpsc::Receiver<()>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    // Track current debouncer and folder→path mapping
    let mut current_debouncer: Option<Debouncer<notify::RecommendedWatcher>> = None;
    let mut watched_paths: HashMap<PathBuf, i64> = HashMap::new(); // path → folder_id
    let (event_tx, mut event_rx) = mpsc::channel::<DebouncedEventBatch>(64);
    // Folders with nothing in them when last looked at, by id
    let mut away: HashMap<PathBuf, i64> = HashMap::new();
    // A dead network drive hangs: every folder is asked on a thread of its own,
    // and not again before it has answered
    let mut asked: HashSet<PathBuf> = HashSet::new();
    let (answer_tx, mut answer_rx) = mpsc::unbounded_channel::<(PathBuf, bool)>();
    let mut drives = interval_at(Instant::now() + looks.drives, looks.drives);
    drives.set_missed_tick_behavior(MissedTickBehavior::Delay);

    // Initial setup
    match reconfigure_watches(&db_path, &mut current_debouncer, &mut watched_paths, &mut away, event_tx.clone()) {
        Ok(()) => println!("Background watcher initialized with {} folders", watched_paths.len()),
        Err(e) => println!("Background watcher init failed: {}", e),
    }
    let catch_up = event_tx.clone();
    tokio::spawn(async move {
        sleep(looks.first).await;
        let _ = catch_up.send(DebouncedEventBatch::Rescan).await;
    });

    loop {
        tokio::select! {
            // Reconfiguration signal from endpoint
            _ = reconfigure_rx.recv() => {
                if let Err(e) = reconfigure_watches(&db_path, &mut current_debouncer, &mut watched_paths, &mut away, event_tx.clone()) {
                    println!("Watcher reconfiguration failed: {}", e);
                }
            }
            // File event from notify
            events = event_rx.recv() => {
                match events {
                    Some(batch) => {
                        let folders = folders_waiting(&batch, &mut event_rx, &watched_paths, &songs_of(&db_path));
                        scan_folders(&db_path, folders, &changes).await;
                    }
                    None => break, // Channel closed
                }
            }
            _ = drives.tick() => {
                for path in watched_paths.keys().chain(away.keys()) {
                    if asked.insert(path.clone()) {
                        let (path, answer_tx) = (path.clone(), answer_tx.clone());
                        std::thread::spawn(move || {
                            let there = holds_something(&path);
                            let _ = answer_tx.send((path, there));
                        });
                    }
                }
            }
            Some((path, there)) = answer_rx.recv() => {
                asked.remove(&path);
                if !there {
                    if let Some(&id) = watched_paths.get(&path) {
                        away.insert(path, id);
                    }
                } else if let (Some(id), Some(debouncer)) = (away.remove(&path), &mut current_debouncer) {
                    // the watch of before went with the drive
                    let _ = debouncer.watcher().unwatch(&path);
                    watched_paths.remove(&path);
                    let folder = path.to_string_lossy().to_string();
                    if watch_folder(debouncer, &path, id) {
                        watched_paths.insert(path, id);
                    }
                    scan_folders(&db_path, HashMap::from([(id, folder)]), &changes).await;
                }
            }
            // Shutdown signal
            _ = shutdown_rx.changed() => {
                if *shutdown_rx.borrow() {
                    println!("Background watcher shutting down");
                    break;
                }
            }
        }
    }
}

/// Re-read active folders from DB and re-register notify watches.
fn reconfigure_watches(
    db_path: &Path,
    debouncer: &mut Option<Debouncer<notify::RecommendedWatcher>>,
    watched_paths: &mut HashMap<PathBuf, i64>,
    away: &mut HashMap<PathBuf, i64>,
    event_tx: mpsc::Sender<DebouncedEventBatch>,
) -> anyhow::Result<()> {
    // Read active folders from DB
    let conn = aurora_core::db::open_and_migrate(db_path)?;
    let active_folders = queries::list_active_watched_folders(&conn)?;
    drop(conn);

    // Drop old debouncer (stops all watches)
    *debouncer = None;
    watched_paths.clear();
    away.clear();

    // Create new debouncer with 2s quiet window. A file or folder that is only
    // opened is no news: a scan opens every folder and would call for the next.
    let changes_only = notify::Config::default().with_event_kinds(EventKindMask::CORE);
    let mut deb = notify_debouncer_mini::new_debouncer_opt::<_, notify::RecommendedWatcher>(
        notify_debouncer_mini::Config::default()
            .with_timeout(Duration::from_secs(2))
            .with_notify_config(changes_only),
        move |events: Result<DebouncedEventBatch, notify::Error>| {
            if let Ok(events) = events {
                let _ = event_tx.blocking_send(events);
            }
        },
    )?;

    // Register watches for each active folder
    for (folder_id, folder_path) in &active_folders {
        let path = PathBuf::from(folder_path);
        if !holds_something(&path) {
            away.insert(path.clone(), *folder_id);
        }
        if path.is_dir() {
            if watch_folder(&mut deb, &path, *folder_id) {
                watched_paths.insert(path, *folder_id);
            }
        } else {
            println!("Watched folder is not there: {}", folder_path);
        }
    }

    *debouncer = Some(deb);
    Ok(())
}

fn watch_folder(debouncer: &mut Debouncer<notify::RecommendedWatcher>, path: &Path, id: i64) -> bool {
    match debouncer.watcher().watch(path, notify::RecursiveMode::Recursive) {
        Ok(()) => println!("Watching folder {} (id={})", path.display(), id),
        Err(e) => {
            println!("Failed to watch folder {}: {}", path.display(), e);
            return false;
        }
    }
    true
}

/// A drive that is not connected leaves no folder, or an empty one to mount it on.
fn holds_something(path: &Path) -> bool {
    std::fs::read_dir(path).is_ok_and(|mut entries| matches!(entries.next(), Some(Ok(_))))
}

/// Tells whether the library has songs below a folder that is gone.
fn songs_of(db_path: &Path) -> impl Fn(&Path) -> bool {
    let conn = std::cell::LazyCell::new(|| aurora_core::db::open_and_migrate(db_path).ok());
    move |folder| (*conn).as_ref().is_some_and(|c| has_songs_below(c, folder).unwrap_or(false))
}

/// The watched folders a batch of events calls for scanning, by folder id: those
/// with a changed audio file or subfolder, or all of them when events were lost.
/// A file written into a subfolder the moment it appears, or a whole folder
/// moved in or out, is only announced as the subfolder.
fn folders_to_scan(
    batch: &DebouncedEventBatch,
    watched_paths: &HashMap<PathBuf, i64>,
    had_songs: &dyn Fn(&Path) -> bool,
) -> HashMap<i64, String> {
    let all = |(path, &id): (&PathBuf, &i64)| (id, path.to_string_lossy().to_string());
    match batch {
        DebouncedEventBatch::Rescan => watched_paths.iter().map(all).collect(),
        DebouncedEventBatch::Events(events) => events
            .iter()
            .filter(|e| !is_kept_by_aurora(&e.path))
            .filter_map(|e| {
                let (folder, id) = watched_paths.iter().find(|(path, _)| e.path.starts_with(path))?;
                let subfolder = || match e.path.try_exists() {
                    Ok(true) => e.path.is_dir(),
                    Ok(false) => had_songs(&e.path),
                    Err(_) => false,
                };
                (is_audio_file(&e.path) || (e.path != *folder && subfolder())).then_some((folder, id))
            })
            .map(all)
            .collect(),
        _ => HashMap::new(),
    }
}

/// The folders `first` and all batches that came during the last scan call for:
/// one scan answers them all.
fn folders_waiting(
    first: &DebouncedEventBatch,
    event_rx: &mut mpsc::Receiver<DebouncedEventBatch>,
    watched_paths: &HashMap<PathBuf, i64>,
    had_songs: &dyn Fn(&Path) -> bool,
) -> HashMap<i64, String> {
    let mut folders = folders_to_scan(first, watched_paths, had_songs);
    while let Ok(more) = event_rx.try_recv() {
        folders.extend(folders_to_scan(&more, watched_paths, had_songs));
    }
    folders
}

/// Import what is new in these folders, and raise `changes` if that was anything.
async fn scan_folders(db_path: &Path, folders: HashMap<i64, String>, changes: &AtomicU64) {
    // Import each affected folder on a blocking thread
    for (_, folder_path) in folders {
        let db_path = db_path.to_path_buf();
        let folder_path_clone = folder_path.clone();

        let result = tokio::task::spawn_blocking(move || {
            let conn = aurora_core::db::open_and_migrate(&db_path)?;
            aurora_core::scanner::db::import_scanned_songs(&conn, &folder_path_clone, None, None, None)
        })
        .await;

        // a scan that failed may have brought some in before
        if !matches!(&result, Ok(Ok(scan)) if !scan.changed_library()) {
            changes.fetch_add(1, Ordering::Relaxed);
        }
        match result {
            Ok(Ok(scan_result)) => {
                if scan_result.imported > 0 || scan_result.replaced > 0 {
                    println!(
                        "Background import for folder {}: imported={}, replaced={}, skipped={}",
                        folder_path,
                        scan_result.imported,
                        scan_result.replaced,
                        scan_result.skipped,
                    );
                }
            }
            Ok(Err(e)) => {
                println!("Background import failed for folder {}: {}", folder_path, e);
            }
            Err(e) => {
                println!("Background import task panicked for folder {}: {}", folder_path, e);
            }
        }
    }
}

/// Check if a file path has a supported audio extension.
fn is_audio_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| {
            let ext_lower = format!(".{}", ext.to_lowercase());
            SUPPORTED_EXTENSIONS.contains(&ext_lower.as_str())
        })
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use aurora_core::scanner::db::KEPT_FOLDER;
    use notify_debouncer_mini::{DebouncedEvent, DebouncedEventKind};

    #[test]
    fn lost_events_call_for_every_watched_folder() {
        let watched = HashMap::from([(PathBuf::from("/a"), 1), (PathBuf::from("/b"), 2)]);
        let all = folders_to_scan(&DebouncedEventBatch::Rescan, &watched, &|_| false);
        assert_eq!(all, HashMap::from([(1, "/a".to_string()), (2, "/b".to_string())]));
        let none = folders_to_scan(&DebouncedEventBatch::Events(Vec::new()), &watched, &|_| false);
        assert!(none.is_empty());
    }

    #[test]
    fn a_new_subfolder_calls_for_its_watched_folder() {
        let root = tempfile::tempdir().unwrap();
        let sub = root.path().join("album");
        std::fs::create_dir(&sub).unwrap();
        let watched = HashMap::from([(root.path().to_path_buf(), 1)]);
        let changed = |path: &Path| {
            let event = DebouncedEvent::new(path.to_path_buf(), DebouncedEventKind::Any);
            folders_to_scan(&DebouncedEventBatch::Events(vec![event]), &watched, &|p| p.ends_with("Vol. 2")).len()
        };
        assert_eq!(changed(&sub), 1);
        assert_eq!(changed(root.path()), 0);
        assert_eq!(changed(&root.path().join("cover.jpg")), 0);
        assert_eq!(changed(&root.path().join(KEPT_FOLDER).join("a.m4a")), 0);
        // gone: a folder that had songs, and one more temporary file
        assert_eq!(changed(&root.path().join("Vol. 2")), 1);
        assert_eq!(changed(&root.path().join("a.part")), 0);
    }

    #[test]
    fn all_that_came_during_a_scan_calls_for_one_more() {
        let watched = HashMap::from([(PathBuf::from("/a"), 1), (PathBuf::from("/b"), 2)]);
        let batch = |n: usize| {
            let event = DebouncedEvent::new(PathBuf::from(format!("/a/{n}.mp3")), DebouncedEventKind::Any);
            DebouncedEventBatch::Events(vec![event])
        };
        let (tx, mut rx) = mpsc::channel(64);
        (1..10).for_each(|n| tx.try_send(batch(n)).unwrap());

        let folders = folders_waiting(&batch(0), &mut rx, &watched, &|_| false);

        assert_eq!(folders, HashMap::from([(1, "/a".to_string())]));
        assert!(rx.try_recv().is_err(), "nothing is left to scan again for");
    }

    /// A database that watches `folder`, as the server keeps it.
    fn watching(folder: &Path) -> (tempfile::TempDir, PathBuf) {
        let data = tempfile::tempdir().unwrap();
        let db_path = data.path().join("aurora.db");
        let conn = aurora_core::db::open_and_migrate(&db_path).unwrap();
        let folder = aurora_core::paths::strip_verbatim_prefix(&folder.canonicalize().unwrap().to_string_lossy());
        queries::insert_watched_folder(&conn, &folder).unwrap();
        (data, db_path)
    }

    fn put_song(file: &Path) {
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, aurora_core::scanner::db::create_minimal_wav()).unwrap();
    }

    fn ask<T: aurora_core::rusqlite::types::FromSql>(db_path: &Path, sql: &str) -> T {
        let conn = aurora_core::db::open_and_migrate(db_path).unwrap();
        conn.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    /// Waits until `sql` answers `wanted`.
    async fn comes_to(db_path: &Path, sql: &str, wanted: i64) {
        for _ in 0..150 {
            if ask::<i64>(db_path, sql) == wanted {
                return;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("{sql} is {}, not {wanted}", ask::<i64>(db_path, sql));
    }

    const SONGS: &str = "SELECT COUNT(*) FROM songs WHERE missing_since IS NULL";
    const LAST_LOOK: &str = "SELECT last_scan_at FROM watched_folders";

    #[tokio::test]
    async fn a_scan_does_not_call_for_the_next_one() {
        let music = tempfile::tempdir().unwrap();
        put_song(&music.path().join("album/a.wav"));
        let (_data, db_path) = watching(music.path());
        let (_handle, _stop) = start_with(db_path.clone(), Looks { first: NEVER, drives: NEVER });
        tokio::time::sleep(Duration::from_millis(500)).await;
        put_song(&music.path().join("album/b.wav"));
        comes_to(&db_path, SONGS, 2).await;
        // the songs are there a moment before the time of the look
        comes_to(&db_path, "SELECT COUNT(last_scan_at) FROM watched_folders", 1).await;

        // the writing itself may call for one more; then twice the quiet window goes by without any
        let (begun, mut since) = (Instant::now(), Instant::now());
        let mut last: String = ask(&db_path, LAST_LOOK);
        while since.elapsed() < Duration::from_secs(4) {
            assert!(begun.elapsed() < Duration::from_secs(12), "one scan calls for the next");
            tokio::time::sleep(Duration::from_millis(100)).await;
            let now: String = ask(&db_path, LAST_LOOK);
            if now != last {
                (last, since) = (now, Instant::now());
            }
        }
    }

    const NEVER: Duration = Duration::from_secs(3600);
    const SOON: Duration = Duration::from_millis(200);

    #[tokio::test]
    async fn what_came_while_aurora_was_closed_is_there_soon_after_the_start() {
        let music = tempfile::tempdir().unwrap();
        put_song(&music.path().join("album/a.wav"));
        let (_data, db_path) = watching(music.path());

        let (_handle, _stop) = start_with(db_path.clone(), Looks { first: SOON, drives: NEVER });

        comes_to(&db_path, SONGS, 1).await;
    }

    #[tokio::test]
    async fn a_drive_that_comes_later_is_read_and_watched() {
        let place = tempfile::tempdir().unwrap();
        let drive = place.path().join("drive");
        std::fs::create_dir(&drive).unwrap();
        let (_data, db_path) = watching(&drive);
        std::fs::remove_dir(&drive).unwrap();
        let (_handle, _stop) = start_with(db_path.clone(), Looks { first: NEVER, drives: SOON });
        sleep(SOON * 3).await;

        // it comes with all that is on it
        put_song(&place.path().join("elsewhere/album/a.wav"));
        std::fs::rename(place.path().join("elsewhere"), &drive).unwrap();
        comes_to(&db_path, SONGS, 1).await;

        put_song(&drive.join("album/b.wav"));
        comes_to(&db_path, SONGS, 2).await;
    }

    #[tokio::test]
    async fn a_drive_that_goes_hides_nothing_and_is_read_when_it_is_back() {
        let place = tempfile::tempdir().unwrap();
        let (drive, unplugged) = (place.path().join("drive"), place.path().join("unplugged"));
        put_song(&drive.join("album/a.wav"));
        let (_data, db_path) = watching(&drive);
        let (_handle, _stop) = start_with(db_path.clone(), Looks { first: SOON, drives: SOON });
        comes_to(&db_path, SONGS, 1).await;

        // an open handle of the watch keeps the folder itself where it is on Windows
        std::fs::create_dir(&unplugged).unwrap();
        std::fs::rename(drive.join("album"), unplugged.join("album")).unwrap();
        sleep(Duration::from_secs(5)).await;
        assert_eq!(ask::<i64>(&db_path, SONGS), 1);

        put_song(&unplugged.join("album/b.wav"));
        std::fs::rename(unplugged.join("album"), drive.join("album")).unwrap();
        comes_to(&db_path, SONGS, 2).await;
    }

    #[tokio::test]
    async fn an_album_moved_away_leaves_the_lists_and_comes_back() {
        let music = tempfile::tempdir().unwrap();
        let away = tempfile::tempdir().unwrap();
        put_song(&music.path().join("Vol. 1/a.wav"));
        put_song(&music.path().join("Vol. 2/b.wav"));
        let (_data, db_path) = watching(music.path());
        let (_handle, _stop) = start_with(db_path.clone(), Looks { first: SOON, drives: NEVER });
        comes_to(&db_path, SONGS, 2).await;

        std::fs::rename(music.path().join("Vol. 2"), away.path().join("Vol. 2")).unwrap();
        comes_to(&db_path, SONGS, 1).await;

        std::fs::rename(away.path().join("Vol. 2"), music.path().join("Vol. 2")).unwrap();
        comes_to(&db_path, SONGS, 2).await;
        assert_eq!(ask::<i64>(&db_path, "SELECT COUNT(*) FROM songs"), 2);
    }

    #[tokio::test]
    async fn the_number_rises_with_a_change_and_not_with_a_scan_that_found_nothing() {
        let music = tempfile::tempdir().unwrap();
        put_song(&music.path().join("a.wav"));
        let (_data, db_path) = watching(music.path());
        let folder = || HashMap::from([(1, music.path().to_string_lossy().to_string())]);
        let changes = AtomicU64::new(7);
        let number = || changes.load(Ordering::Relaxed);

        scan_folders(&db_path, folder(), &changes).await;
        assert_eq!(number(), 8, "a new song");
        scan_folders(&db_path, folder(), &changes).await;
        assert_eq!(number(), 8, "nothing new");
        put_song(&music.path().join("b.wav"));
        std::fs::remove_file(music.path().join("a.wav")).unwrap();
        scan_folders(&db_path, folder(), &changes).await;
        assert_eq!(number(), 9);
        std::fs::remove_file(music.path().join("b.wav")).unwrap();
        put_song(&music.path().join("c.wav"));
        scan_folders(&db_path, folder(), &changes).await;
        assert_eq!(number(), 10);
        scan_folders(&db_path, folder(), &changes).await;
        assert_eq!(number(), 10, "a song that is gone is news once");
    }
}
