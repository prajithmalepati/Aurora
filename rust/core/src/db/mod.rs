//! Database connection, schema, and migration ladder.
//!
//! Versions 1–5 are those of the Python backend (git tag `python-backend`).
//! From version 6 on they are Rust-only: such a database is not readable by
//! v2.0.0 or by the Python backend. Before upgrading a v1–v5 file,
//! `open_and_migrate` writes a `<db>.pre-v6.bak` copy (`.pre-v6.2.bak`, … if
//! that name is taken), which is the way back; a v6 file is copied to
//! `<db>.pre-v7.bak` the same way, a v7 or v8 file to `<db>.pre-v9.bak`, a
//! v9 file to `<db>.pre-v10.bak`, a v10 file to `<db>.pre-v11.bak`, a
//! v11 file to `<db>.pre-v12.bak`, a v12 file to `<db>.pre-v13.bak`, and a
//! v13 file to `<db>.pre-v14.bak`.
#![expect(clippy::disallowed_methods, reason = "databases are opened here, and nowhere else")]

pub mod brought_in;
pub mod edits;
pub mod first_covers;
pub mod goes_with;
pub mod history;
pub mod kept;
pub mod library_index;
pub mod looking_back;
pub mod lyrics;
mod matching;
mod migrations;
mod path_finder;
pub mod queries;
pub mod scrobble;
pub mod search;
pub mod servers;
pub mod sought;
pub mod tag_io;
pub mod tag_tidy;
pub mod take_along;
pub mod videos;
pub mod waiting;

use anyhow::{Context, Result};
use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::{Duration, Instant};

/// Where the one-time copy of a pre-v6 database is written. When that name is
/// taken by a file that is not a usable backup, `.pre-v6.2.bak`,
/// `.pre-v6.3.bak`, … are used instead.
pub fn pre_v6_backup_path(db_path: &Path) -> PathBuf {
    numbered_backup_path(db_path, 6, 1)
}

/// Name of the `n`th copy taken before a database was brought to `version`.
fn numbered_backup_path(db_path: &Path, version: i64, n: u32) -> PathBuf {
    let mut name = db_path.file_name().unwrap_or_default().to_os_string();
    if n == 1 {
        name.push(format!(".pre-v{version}.bak"));
    } else {
        name.push(format!(".pre-v{version}.{n}.bak"));
    }
    db_path.with_file_name(name)
}

/// Upper bound on backup names, so a broken directory cannot loop forever.
const MAX_BACKUPS: u32 = 1000;

/// An existing file counts as this database's backup only when it is a sound,
/// non-empty database older than `before`, at least as new as the database and
/// its WAL, with the same songs and playlists as `library`, the open database: a
/// newer copy may be of a library that lay here before.
fn is_current_backup(bak: &Path, library: &Connection, db_path: &Path, before: i64) -> bool {
    let modified = |p: &Path| std::fs::metadata(p).and_then(|m| m.modified()).ok();
    // Empty files are skipped unopened: they include another process's
    // reservation, which Windows could not rename over while it is open.
    if !std::fs::metadata(bak).is_ok_and(|m| m.is_file() && m.len() > 0) {
        return false;
    }
    let (Some(bak_time), Some(db_time)) = (modified(bak), modified(db_path)) else {
        return false;
    };
    let mut wal = db_path.as_os_str().to_os_string();
    wal.push("-wal");
    let wal = PathBuf::from(wal);
    // Merely reading a WAL database creates an empty -wal, which holds no data.
    let wal_is_newer = std::fs::metadata(&wal).is_ok_and(|m| m.len() > 0)
        && modified(&wal).is_none_or(|t| t > bak_time);
    if db_time > bak_time || wal_is_newer {
        return false;
    }
    let holds = |db: &Connection| -> rusqlite::Result<[Option<i64>; 4]> {
        db.query_row(
            "SELECT (SELECT COUNT(*) FROM songs), (SELECT MAX(id) FROM songs), \
             (SELECT COUNT(*) FROM playlists), (SELECT MAX(id) FROM playlists)",
            [],
            |r| Ok([r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?]),
        )
    };
    let check = || -> rusqlite::Result<bool> {
        let conn =
            Connection::open_with_flags(bak, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
        let objects: i64 =
            conn.query_row("SELECT COUNT(*) FROM sqlite_master", [], |r| r.get(0))?;
        let health: String = conn.pragma_query_value(None, "quick_check", |r| r.get(0))?;
        Ok(version < before && objects > 0 && health == "ok" && holds(&conn)? == holds(library)?)
    };
    check().unwrap_or(false)
}

/// Before an existing older database (any version before this one, or an unversioned file that
/// already has tables) is upgraded, make sure a backup of it exists. A failed
/// backup aborts the open: no backup, no migration.
fn backup_before_upgrade(conn: &Connection, db_path: &Path) -> Result<()> {
    let version: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    let before = match version {
        1..=5 => 6,
        7 => 9,
        old if (1..migrations::CURRENT_VERSION).contains(&old) => old + 1,
        0 => {
            let objects: i64 =
                conn.query_row("SELECT COUNT(*) FROM sqlite_master", [], |r| r.get(0))?;
            if objects == 0 {
                return Ok(());
            }
            6
        }
        _ => return Ok(()),
    };
    write_backup(conn, db_path, before)
}

/// Reuse a current backup, or write a new one with `VACUUM INTO` (consistent
/// under WAL, unlike a file copy). Existing files are never overwritten or
/// removed. The copy is built under a per-process temporary name, and the final
/// name is reserved with `create_new` before the rename, so no hard links are
/// needed and nothing is clobbered.
fn write_backup(conn: &Connection, db_path: &Path, before: i64) -> Result<()> {
    static ATTEMPT: AtomicU32 = AtomicU32::new(0);

    let first = numbered_backup_path(db_path, before, 1);
    let fail = |what: &str| {
        format!(
            "could not write the pre-upgrade backup {} ({what}) — the database was not upgraded",
            first.display()
        )
    };

    let mut n = 1;
    loop {
        let bak = numbered_backup_path(db_path, before, n);
        if bak.symlink_metadata().is_err() {
            break;
        }
        if is_current_backup(&bak, conn, db_path, before) {
            return Ok(());
        }
        n += 1;
        anyhow::ensure!(n <= MAX_BACKUPS, fail("no free backup name"));
    }

    clear_leftovers(db_path);
    let mut tmp = first.clone().into_os_string();
    tmp.push(format!(
        ".{}-{}.tmp",
        std::process::id(),
        ATTEMPT.fetch_add(1, Ordering::Relaxed)
    ));
    let tmp = PathBuf::from(tmp);
    // Only a dead process that had our id can have left this behind.
    let _ = std::fs::remove_file(&tmp);

    let publish = || -> Result<()> {
        let target = tmp.to_str().with_context(|| fail("path is not valid UTF-8"))?;
        conn.execute("VACUUM INTO ?1", [target])
            .with_context(|| fail("copy failed"))?;
        let copied: i64 = Connection::open(&tmp)
            .and_then(|c| c.pragma_query_value(None, "user_version", |r| r.get(0)))
            .with_context(|| fail("the copy is unreadable"))?;
        if copied >= before {
            // Another process migrated first; this copy is not a backup.
            return Ok(());
        }
        for n in n..=MAX_BACKUPS {
            let bak = numbered_backup_path(db_path, before, n);
            match std::fs::File::options().write(true).create_new(true).open(&bak) {
                Ok(reservation) => drop(reservation),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e).with_context(|| fail("reserving the name failed")),
            }
            return std::fs::rename(&tmp, &bak)
                .inspect_err(|_| {
                    let _ = std::fs::remove_file(&bak);
                })
                .with_context(|| fail("rename failed"));
        }
        anyhow::bail!(fail("no free backup name"))
    };
    let result = publish();
    let _ = std::fs::remove_file(&tmp);
    result
}

/// Copies that were cut off, as by a computer switched off meanwhile, are as
/// large as the library. A young one may still be being written.
fn clear_leftovers(db_path: &Path) {
    const OLD: std::time::Duration = std::time::Duration::from_secs(60 * 60);
    let Some(folder) = db_path.parent() else { return };
    let ours = format!("{}.pre-v", db_path.file_name().unwrap_or_default().to_string_lossy());
    for file in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        let name = file.file_name().to_string_lossy().into_owned();
        let age = file.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
        if name.starts_with(&ours) && name.ends_with(".tmp") && age.is_some_and(|a| a > OLD) {
            let _ = std::fs::remove_file(file.path());
        }
    }
}

/// A scanned song carries ten kilobytes of peaks, and every search walks past them. Mapped, those pages are not
/// copied: at 20,000 songs a word is found in 24 ms instead of 141. The price: a read error of the disk ends the
/// server instead of one request, and the app starts it again. 1 GiB; what lies beyond is read as before.
const MAPPED: &str = "PRAGMA mmap_size = 1073741824;";

/// Open (or create) the Aurora database at `db_path`, run the INIT_SQL,
/// apply the migration ladder, and return the connection.
///
/// INIT_SQL only creates what is not there; the ladder stamps user_version.
pub fn open_and_migrate(db_path: &Path) -> Result<Connection> {
    // A fresh install has no data directory, and Connection::open does not
    // create parent directories.
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("failed to create data directory {}", parent.display()))?;
    }

    let existed = db_path.is_file();
    let mut conn = Connection::open(db_path)
        .with_context(|| format!("failed to open DB at {}", db_path.display()))?;

    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    wait_for_others(&mut conn)?;
    // Registered once per connection: redefining a function expires every
    // prepared statement on it.
    crate::filter::sql::register_functions(&conn)?;
    conn.execute_batch(MAPPED)?;

    // Back up an older database before INIT_SQL (which already writes to it)
    if existed {
        backup_before_upgrade(&conn, db_path)?;
    }

    // INIT_SQL — create all tables (idempotent via IF NOT EXISTS)
    conn.execute_batch(migrations::INIT_SQL)?;

    // Migration ladder
    migrations::run_migrations(&conn)?;

    Ok(conn)
}

/// A write waits for a job that holds the database.
static SOMEONE_WAITS: AtomicBool = AtomicBool::new(false);

/// Up to 5 s for the database, as `busy_timeout` would, and [`leave_a_turn`] hears of it.
fn wait_for_others(conn: &mut Connection) -> Result<()> {
    let mut since = Instant::now();
    conn.busy_handler(Some(move |tries: i32| {
        if tries == 0 {
            since = Instant::now();
        }
        SOMEONE_WAITS.store(true, Ordering::Relaxed);
        std::thread::sleep(Duration::from_millis(10));
        since.elapsed() < Duration::from_secs(5)
    }))?;
    Ok(())
}

/// For a job that writes one batch after the other: SQLite keeps no line, and a job that takes the database back at
/// once may win until the write that waits gives up.
pub(crate) fn leave_a_turn() {
    if SOMEONE_WAITS.swap(false, Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(40));
    }
}

/// Open an existing DB read-only (for health/read proofs).
/// Does NOT run migrations — use open_and_migrate for init.
pub fn open_readonly(db_path: &Path) -> Result<Connection> {
    let conn = Connection::open_with_flags(db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .with_context(|| format!("failed to open DB (ro) at {}", db_path.display()))?;

    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    conn.execute_batch("PRAGMA busy_timeout = 5000;")?;
    conn.execute_batch(MAPPED)?;
    // Registered once per connection: redefining a function expires every
    // prepared statement on it.
    crate::filter::sql::register_functions(&conn)?;

    Ok(conn)
}

/// A transaction that writes. It has the write lock from the start: one that reads first fails when another connection,
/// such as the scanner's, writes in between.
pub fn write_tx(conn: &Connection) -> rusqlite::Result<rusqlite::Transaction<'_>> {
    rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
}

/// Open an in-memory DB, run INIT_SQL + migrations, return connection.
/// Used for golden test harness.
pub fn open_memory() -> Result<Connection> {
    let conn = Connection::open_in_memory()?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    conn.execute_batch("PRAGMA busy_timeout = 5000;")?;
    // Registered once per connection: redefining a function expires every
    // prepared statement on it.
    crate::filter::sql::register_functions(&conn)?;
    conn.execute_batch(migrations::INIT_SQL)?;
    migrations::run_migrations(&conn)?;
    Ok(conn)
}

#[cfg(test)]
mod turn_tests {
    use super::*;
    use rusqlite::{Transaction, TransactionBehavior};

    /// How many batches of a job, whose next one is always ready, each of ten writes had to wait for at most.
    #[test]
    fn a_write_does_not_wait_for_a_job_of_many_batches() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("aurora.db");
        let job = open_and_migrate(&path).unwrap();
        let writer = open_and_migrate(&path).unwrap();
        let (batches, done) = (AtomicU32::new(0), AtomicBool::new(false));
        let waited: Vec<rusqlite::Result<u32>> = std::thread::scope(|scope| {
            let (batches, done) = (&batches, &done);
            scope.spawn(move || {
                while !done.load(Ordering::Relaxed) {
                    let tx = Transaction::new_unchecked(&job, TransactionBehavior::Immediate).unwrap();
                    std::thread::sleep(Duration::from_millis(40));
                    tx.commit().unwrap();
                    batches.fetch_add(1, Ordering::Relaxed);
                    leave_a_turn();
                }
            });
            let waited = (0..10)
                .map(|_| {
                    std::thread::sleep(Duration::from_millis(15));
                    let before = batches.load(Ordering::Relaxed);
                    writer.execute_batch("BEGIN IMMEDIATE; COMMIT;")?;
                    Ok(batches.load(Ordering::Relaxed) - before)
                })
                .collect();
            done.store(true, Ordering::Relaxed);
            waited
        });
        assert!(waited.iter().all(|w| matches!(w, Ok(0..=4))), "{waited:?}");
    }
}
