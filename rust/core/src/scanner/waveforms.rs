//! Waveforms, made once the scans are done and out of everybody's way.
//!
//! A waveform needs the whole song decoded, which takes many times as long as reading its tags, and only the trim
//! editor draws it. So a scan leaves `waveform_peaks` empty, and a thread fills it in afterwards. The editor does not
//! wait for its turn: `GET /songs/{id}/waveform` makes the one it needs.
//!
//! `waveform_peaks` is NULL while a file has not been looked at, and `[]` when it has no waveform to give.

use std::panic::AssertUnwindSafe;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};

use super::crash_guard::{ReadGuard, scanning_dir};
use super::peaks::{extract_peaks, peaks_of};

const BINS: usize = 1000;
/// Written together; also how much work a scan that begins has to wait for.
const BATCH: i64 = 32;
/// What an earlier run left over waits until the app has started.
const AFTER_START: Duration = Duration::from_secs(20);

struct Work {
    scans: usize,
    /// Songs may have come in since the last look.
    asked: bool,
}

static WORK: Mutex<Work> = Mutex::new(Work { scans: 0, asked: false });
static CHANGED: Condvar = Condvar::new();

fn work() -> MutexGuard<'static, Work> {
    WORK.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Held by a scan: no waveform is begun meanwhile, and the end of it asks for those of its songs.
pub(super) struct Scanning(());

impl Scanning {
    pub(super) fn begin() -> Self {
        work().scans += 1;
        Self(())
    }
}

impl Drop for Scanning {
    fn drop(&mut self) {
        let mut work = work();
        work.scans -= 1;
        work.asked = true;
        CHANGED.notify_all();
    }
}

fn wait_for_scans() {
    drop(CHANGED.wait_while(work(), |w| w.scans > 0).unwrap_or_else(PoisonError::into_inner));
}

/// A song as it was when its file was chosen: if a scan changes it meanwhile, the waveform is of another file.
pub struct Song {
    id: i64,
    path: String,
    mtime: Option<f64>,
}

const WAITING: &str = "waveform_peaks IS NULL AND file_path IS NOT NULL AND source NOT LIKE 'server:%' \
     AND missing_since IS NULL";

fn song(row: &Row) -> rusqlite::Result<Song> {
    Ok(Song { id: row.get(0)?, path: row.get(1)?, mtime: row.get(2)? })
}

/// The waveform in the library, `None` within when there is none; `None` for an unknown song.
pub fn stored(conn: &Connection, id: i64) -> rusqlite::Result<Option<Option<String>>> {
    conn.query_row("SELECT waveform_peaks FROM songs WHERE id = ?1", [id], |r| r.get(0)).optional()
}

/// The song, if its waveform is still to be made.
pub fn waiting(conn: &Connection, id: i64) -> rusqlite::Result<Option<Song>> {
    conn.query_row(&format!("SELECT id, file_path, file_mtime FROM songs WHERE id = ?1 AND {WAITING}"), [id], song)
        .optional()
}

fn next_batch(conn: &Connection, after: i64) -> rusqlite::Result<Vec<Song>> {
    conn.prepare_cached(&format!(
        "SELECT id, file_path, file_mtime FROM songs WHERE id > ?1 AND {WAITING} ORDER BY id LIMIT ?2"
    ))?
    .query_map(params![after, BATCH], song)?
    .collect()
}

/// The waveform as it is stored. `None` when the file is not there: its drive may come back.
pub fn make(path: &Path) -> Option<String> {
    make_with(&mut ReadGuard::begin(scanning_dir()), path)
}

/// The bars of a song that is held in memory.
pub fn of_bytes(sound: Vec<u8>) -> Option<Vec<f32>> {
    let sound = Box::new(std::io::Cursor::new(sound));
    std::panic::catch_unwind(AssertUnwindSafe(|| peaks_of(sound, None, BINS))).ok().flatten()
}

fn make_with(guard: &mut ReadGuard, path: &Path) -> Option<String> {
    if !path.is_file() {
        return None;
    }
    let read = || std::panic::catch_unwind(|| extract_peaks(&path.to_string_lossy(), BINS)).ok().flatten();
    let peaks = guard.read(path, read).flatten().unwrap_or_default();
    // a bar is at most some hundred pixels high: three digits, and half the bytes in every row
    let bars: Vec<String> = peaks.iter().map(|p| format!("{}", (p * 1000.0).round() / 1000.0)).collect();
    Some(format!("[{}]", bars.join(",")))
}

pub fn store(conn: &Connection, song: &Song, waveform: &str) -> rusqlite::Result<()> {
    conn.prepare_cached(
        "UPDATE songs SET waveform_peaks = ?1 \
         WHERE id = ?2 AND file_path = ?3 AND file_mtime IS ?4 AND waveform_peaks IS NULL",
    )?
    .execute(params![waveform, song.id, song.path, song.mtime])?;
    Ok(())
}

/// A quarter of the processor, and even that only when nobody else wants it.
fn workers() -> usize {
    (std::thread::available_parallelism().map_or(1, usize::from) / 4).clamp(1, 4)
}

/// Every waveform still to be made. Returns how many were stored.
fn make_all(conn: &Connection) -> rusqlite::Result<usize> {
    let (mut after, mut stored) = (0, 0);
    loop {
        wait_for_scans();
        let songs = next_batch(conn, after)?;
        let Some(last) = songs.last() else { return Ok(stored) };
        after = last.id;

        let made: Mutex<Vec<(usize, String)>> = Mutex::default();
        let next = AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for _ in 0..workers().min(songs.len()) {
                scope.spawn(|| {
                    step_back();
                    let mut guard = ReadGuard::begin(scanning_dir());
                    loop {
                        let i = next.fetch_add(1, Ordering::Relaxed);
                        let Some(song) = songs.get(i) else { break };
                        if let Some(waveform) = make_with(&mut guard, Path::new(&song.path)) {
                            made.lock().unwrap_or_else(PoisonError::into_inner).push((i, waveform));
                        }
                    }
                });
            }
        });

        let made = made.into_inner().unwrap_or_else(PoisonError::into_inner);
        let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
        for (i, waveform) in &made {
            store(conn, &songs[*i], waveform)?;
        }
        tx.commit()?;
        stored += made.len();
        crate::db::leave_a_turn();
    }
}

/// Start the thread that makes them, for as long as the server runs.
pub fn start(db_path: PathBuf) {
    std::thread::spawn(move || {
        let early = CHANGED.wait_timeout_while(work(), AFTER_START, |w| !w.asked);
        drop(early.unwrap_or_else(PoisonError::into_inner));
        loop {
            work().asked = false;
            match crate::db::open_and_migrate(&db_path).and_then(|conn| Ok(make_all(&conn)?)) {
                Ok(0) => {}
                Ok(n) => println!("Waveforms: {n} made"),
                Err(e) => eprintln!("Waveforms: stopped until the next scan: {e}"),
            }
            drop(CHANGED.wait_while(work(), |w| !w.asked).unwrap_or_else(PoisonError::into_inner));
        }
    });
}

/// This thread gets the processor and the disk only when nothing else asks for them.
#[cfg(windows)]
fn step_back() {
    use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_MODE_BACKGROUND_BEGIN};
    // SAFETY: the handle is this thread's own and needs no closing.
    unsafe { SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN) };
}

/// This thread gets the processor and the disk only when nothing else asks for them.
#[cfg(any(target_os = "linux", target_os = "android"))]
fn step_back() {
    // SAFETY: two calls with plain numbers; on Linux the priority is the thread's, not the program's.
    unsafe { libc::setpriority(libc::PRIO_PROCESS, libc::gettid() as libc::id_t, 19) };
}

#[cfg(not(any(windows, target_os = "linux", target_os = "android")))]
fn step_back() {}

#[cfg(test)]
mod tests;
