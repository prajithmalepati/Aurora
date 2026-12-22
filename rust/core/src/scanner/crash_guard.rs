//! Remembers which file a scan is reading, so that a file which takes the whole
//! process down (a huge allocation aborts; `catch_unwind` cannot help) is
//! skipped after two strikes, until its size or mtime changes.
//!
//! In `DATA_DIR/cache/scanning/`, each running scan holds a lock on its own
//! `*.reading` file, which names the file being read. The OS drops the lock when
//! the process dies, so an unlocked entry that still names a file is one strike,
//! kept in `<hash>.strikes`. A clean read removes it.
//!
//! Closing the app kills the backend too, and looks the same from here. So the
//! desktop shell says how the last backend ended, and the server calls
//! [`settle_last_exit`] at startup: after a close, leftovers are dropped without
//! a strike; after a crash, or with no shell to say, they count.
//!
//! Nothing is fsynced, and any failure here only means the scan goes on unguarded.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{PoisonError, RwLock};
use std::time::UNIX_EPOCH;

const MAX_STRIKES: u32 = 2;

/// Held shared while a file is read, and alone for a file with a strike: if the
/// process dies then, the blame cannot fall on a bystander a second time.
static IN_FLIGHT: RwLock<()> = RwLock::new(());

pub(crate) fn scanning_dir() -> PathBuf {
    crate::paths::DATA_DIR.join("cache").join("scanning")
}

/// Deal with what dead scans left behind, knowing whether the last backend
/// crashed or was closed. Entries of running scans are left alone. Best effort:
/// creates no directory and reports no error.
pub fn settle_last_exit(crashed: bool) {
    settle(&scanning_dir(), crashed);
}

fn settle(dir: &Path, crashed: bool) {
    let Ok(_gate) = lock_gate(dir) else { return };
    sweep_leftovers(dir, crashed);
}

/// Held by whoever is looking through the entries: one at a time counts them,
/// and none can mistake a new, not yet locked entry for a dead one.
fn lock_gate(dir: &Path) -> io::Result<File> {
    let gate = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("lock"))?;
    gate.lock()?;
    Ok(gate)
}

/// Size and mtime (nanoseconds): a change to either means a different file.
#[derive(Clone, Copy, PartialEq)]
struct Stamp {
    size: u64,
    mtime: u128,
}

impl Stamp {
    fn of(path: &Path) -> Option<Self> {
        let meta = fs::metadata(path).ok()?;
        let mtime = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_nanos();
        Some(Self { size: meta.len(), mtime })
    }
}

/// One scan's entry. `marker` is None when the bookkeeping is unavailable.
pub(crate) struct ReadGuard {
    dir: PathBuf,
    marker: Option<(File, PathBuf)>,
}

impl ReadGuard {
    /// Count what dead scans left behind, then open this scan's entry.
    pub(crate) fn begin(dir: PathBuf) -> Self {
        let marker = open_marker(&dir).ok();
        Self { dir, marker }
    }

    /// Run `read` on `path` with the file noted as being read. Returns None,
    /// without calling `read`, for a file with two strikes.
    pub(crate) fn read<T>(&mut self, path: &Path, read: impl FnOnce() -> T) -> Option<T> {
        let Some((marker, _)) = &mut self.marker else {
            return Some(read());
        };
        let Some(stamp) = Stamp::of(path) else {
            return Some(read());
        };
        let name = path.as_os_str().as_encoded_bytes();
        let record = record_path(&self.dir, name);
        let strikes = strikes(&record);
        if strikes.is_some_and(|(count, of)| count >= MAX_STRIKES && of == stamp) {
            return None;
        }
        let suspect = strikes.is_some_and(|(_, of)| of == stamp);
        let _alone = suspect.then(|| IN_FLIGHT.write().unwrap_or_else(PoisonError::into_inner));
        let _shared = (!suspect).then(|| IN_FLIGHT.read().unwrap_or_else(PoisonError::into_inner));
        let _ = note(marker, stamp, name);
        let value = read();
        let _ = marker.set_len(0);
        if strikes.is_some() {
            let _ = fs::remove_file(&record);
        }
        Some(value)
    }
}

impl Drop for ReadGuard {
    fn drop(&mut self) {
        if let Some((_, path)) = &self.marker {
            let _ = fs::remove_file(path);
        }
    }
}

fn open_marker(dir: &Path) -> io::Result<(File, PathBuf)> {
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);
    fs::create_dir_all(dir)?;
    let _gate = lock_gate(dir)?; // held until this returns
    sweep_leftovers(dir, true);
    let path = dir.join(format!(
        "{}-{}-{}.reading",
        std::process::id(),
        UNIX_EPOCH.elapsed().unwrap_or_default().as_nanos(),
        SEQUENCE.fetch_add(1, Ordering::Relaxed),
    ));
    let marker = File::options().write(true).create_new(true).open(&path)?;
    if let Err(e) = marker.try_lock() {
        let _ = fs::remove_file(&path);
        return Err(e.into());
    }
    Ok((marker, path))
}

/// Remove the entries of scans that are no longer running and, if `strike`, give
/// one to every file they name. One death is one strike, however many of its
/// scans named the file.
fn sweep_leftovers(dir: &Path, strike: bool) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut died_on = HashMap::new();
    for path in entries.flatten().map(|e| e.path()) {
        if path.extension().is_none_or(|e| e != "reading") {
            continue;
        }
        let Ok(mut entry) = File::options().read(true).write(true).open(&path) else {
            continue;
        };
        if entry.try_lock().is_err() {
            continue; // its scan is still running
        }
        let mut bytes = Vec::new();
        // Removed before it is counted: an entry that stays must not count twice.
        if entry.read_to_end(&mut bytes).is_err() || fs::remove_file(&path).is_err() {
            continue;
        }
        if let Some((stamp, name)) = parse_note(&bytes).filter(|_| strike) {
            died_on.insert(name.to_vec(), stamp);
        }
    }
    for (name, stamp) in died_on {
        let record = record_path(dir, &name);
        let before = strikes(&record).filter(|(_, of)| *of == stamp).map_or(0, |(n, _)| n);
        let count = before.saturating_add(1);
        let _ = fs::write(record, format!("{count} {} {}\n", stamp.size, stamp.mtime));
    }
}

/// `<size> <mtime>\n<path>\0`; the final NUL shows the entry is whole.
fn note(marker: &mut File, stamp: Stamp, name: &[u8]) -> io::Result<()> {
    let mut entry = format!("{} {}\n", stamp.size, stamp.mtime).into_bytes();
    entry.extend_from_slice(name);
    entry.push(0);
    marker.rewind()?;
    marker.write_all(&entry)
}

fn parse_note(bytes: &[u8]) -> Option<(Stamp, &[u8])> {
    let bytes = bytes.strip_suffix(&[0])?;
    let end = bytes.iter().position(|&b| b == b'\n')?;
    let (size, mtime) = std::str::from_utf8(&bytes[..end]).ok()?.split_once(' ')?;
    let stamp = Stamp { size: size.parse().ok()?, mtime: mtime.parse().ok()? };
    Some((stamp, &bytes[end + 1..]))
}

fn record_path(dir: &Path, name: &[u8]) -> PathBuf {
    use sha1::{Digest, Sha1};
    dir.join(format!("{}.strikes", crate::hex(&Sha1::digest(name))))
}

/// `<count> <size> <mtime>\n`; a missing or cut-off record counts as none.
fn strikes(record: &Path) -> Option<(u32, Stamp)> {
    let text = fs::read_to_string(record).ok()?;
    let mut fields = text.strip_suffix('\n')?.split(' ');
    let count = fields.next()?.parse().ok()?;
    let size = fields.next()?.parse().ok()?;
    let mtime = fields.next()?.parse().ok()?;
    Some((count, Stamp { size, mtime }))
}

#[cfg(test)]
pub(crate) mod tests;
