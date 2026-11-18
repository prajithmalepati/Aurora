//! Database connection, schema, and migration ladder.
//!
//! Versions 1–5 match backend/app/database.py (the retired Python reference).
//! Version 6 is Rust-only: a v6 database is not readable by v2.0.0 or by the
//! Python backend. Before upgrading a v1–v5 file, `open_and_migrate` writes a
//! `<db>.pre-v6.bak` copy, which is the way back.

pub mod history;
pub mod lyrics;
mod migrations;
pub mod queries;
pub mod scrobble;
pub mod tag_io;

use anyhow::{Context, Result};
use rusqlite::Connection;
use std::path::{Path, PathBuf};

/// Where the one-time copy of a pre-v6 database is written.
pub fn pre_v6_backup_path(db_path: &Path) -> PathBuf {
    let mut name = db_path.file_name().unwrap_or_default().to_os_string();
    name.push(".pre-v6.bak");
    db_path.with_file_name(name)
}

/// Before the first v6 open of an existing older database (v1–v5, or an
/// unversioned file that already has tables), copy it with `VACUUM INTO`
/// (consistent under WAL, unlike a file copy). The copy is written to a
/// temporary name and renamed into place only when complete, so a file under
/// the final name is always a finished backup; when one exists the step is
/// skipped. A failed backup aborts the open: no backup, no migration.
fn backup_before_v6(conn: &Connection, db_path: &Path) -> Result<()> {
    let version: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    let needs_backup = match version {
        1..=5 => true,
        0 => {
            let objects: i64 =
                conn.query_row("SELECT COUNT(*) FROM sqlite_master", [], |r| r.get(0))?;
            objects > 0
        }
        _ => false,
    };
    if !needs_backup {
        return Ok(());
    }
    let bak = pre_v6_backup_path(db_path);
    if bak.is_file() {
        return Ok(());
    }
    let mut tmp = bak.clone().into_os_string();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    let fail = |what: &str| {
        format!(
            "could not write the pre-upgrade backup {} ({what}) — the database was not upgraded",
            bak.display()
        )
    };
    if tmp.is_file() {
        std::fs::remove_file(&tmp).with_context(|| fail("removing a partial earlier attempt"))?;
    }
    let target = tmp.to_str().with_context(|| fail("path is not valid UTF-8"))?;
    if let Err(e) = conn.execute("VACUUM INTO ?1", [target]) {
        if tmp.is_file() {
            let _ = std::fs::remove_file(&tmp);
        }
        return Err(anyhow::Error::from(e).context(fail("copy failed")));
    }
    std::fs::rename(&tmp, &bak).with_context(|| fail("rename failed"))?;
    Ok(())
}

/// Open (or create) the Aurora database at `db_path`, run the INIT_SQL,
/// apply the migration ladder, and return the connection.
///
/// Mirrors Python `init_db()` exactly: creates parent directories (Python
/// `DATA_DIR.mkdir(parents=True, exist_ok=True)`), runs INIT_SQL
/// (CREATE TABLE IF NOT EXISTS), then the forward migration ladder, then
/// stamps user_version.
pub fn open_and_migrate(db_path: &Path) -> Result<Connection> {
    // Python mirror: DATA_DIR.mkdir(parents=True, exist_ok=True) runs before
    // init_db().  Without this, a fresh install (or an uninstall that cleaned
    // the data directory tree) fails — rusqlite's Connection::open does not
    // create parent directories.
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("failed to create data directory {}", parent.display()))?;
    }

    let existed = db_path.is_file();
    let conn = Connection::open(db_path)
        .with_context(|| format!("failed to open DB at {}", db_path.display()))?;

    // Pragmas — must match Python get_db()
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    conn.execute_batch("PRAGMA busy_timeout = 5000;")?;
    // Registered once per connection: redefining a function expires every
    // prepared statement on it.
    crate::filter::sql::register_functions(&conn)?;

    // Back up an older database before INIT_SQL (which already writes to it)
    if existed {
        backup_before_v6(&conn, db_path)?;
    }

    // INIT_SQL — create all tables (idempotent via IF NOT EXISTS)
    conn.execute_batch(migrations::INIT_SQL)?;

    // Migration ladder
    migrations::run_migrations(&conn)?;

    Ok(conn)
}

/// Open an existing DB read-only (for health/read proofs).
/// Does NOT run migrations — use open_and_migrate for init.
pub fn open_readonly(db_path: &Path) -> Result<Connection> {
    let conn = Connection::open_with_flags(db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .with_context(|| format!("failed to open DB (ro) at {}", db_path.display()))?;

    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    conn.execute_batch("PRAGMA busy_timeout = 5000;")?;
    // Registered once per connection: redefining a function expires every
    // prepared statement on it.
    crate::filter::sql::register_functions(&conn)?;

    Ok(conn)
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
