//! Missing-file tracking: rows whose file vanished from a scanned folder are
//! flagged with `missing_since` (never deleted, so user tags survive) and
//! unflagged when the file shows up again.

use rusqlite::{Connection, TransactionBehavior};

/// Row-path prefix (folder plus separator) for a scanned folder.
pub fn folder_prefix(folder_path: &str) -> String {
    let folder = std::fs::canonicalize(folder_path)
        .map(|p| crate::paths::strip_verbatim_prefix(&p.to_string_lossy()))
        .unwrap_or_else(|_| folder_path.to_string());
    // Stored paths use the platform separator (backslashes on Windows)
    format!(
        "{}{}",
        folder.trim_end_matches(['/', '\\']),
        std::path::MAIN_SEPARATOR
    )
}

/// Flag rows under `folder_path` whose file is definitely gone (the file
/// reports absent while its parent directory is listable), and clear the flag
/// on rows whose file exists again. Returns how many rows that changed.
/// Songs of the user's server are marked by its sync only.
/// Opens its own short IMMEDIATE transaction; call it outside one.
pub fn mark_missing_under(
    conn: &Connection,
    folder_path: &str,
    now: &str,
) -> rusqlite::Result<usize> {
    let prefix = folder_prefix(folder_path);

    let rows: Vec<(i64, String, Option<String>)> = conn
        .prepare(
            "SELECT id, file_path, missing_since FROM songs
             WHERE file_path IS NOT NULL AND source NOT LIKE 'server:%'
               AND substr(file_path, 1, length(?1)) = ?1",
        )?
        .query_map([&prefix], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?;

    // Filesystem checks first, with no write lock held; the short write
    // transaction below only applies the outcome.
    let mut to_flag: Vec<i64> = Vec::new();
    let mut to_clear: Vec<i64> = Vec::new();
    for (id, path, missing_since) in rows {
        let p = std::path::Path::new(&path);
        match p.try_exists() {
            Ok(true) => {
                if missing_since.is_some() {
                    to_clear.push(id);
                }
            }
            Ok(false) if missing_since.is_none() => {
                // A dead mount or unreadable directory must not hide songs.
                let parent_listable = p
                    .parent()
                    .is_some_and(|d| std::fs::read_dir(d).is_ok());
                if parent_listable {
                    to_flag.push(id);
                }
            }
            _ => {}
        }
    }

    let mut marked = 0;
    if !to_flag.is_empty() || !to_clear.is_empty() {
        let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
        for id in to_clear {
            marked += tx.execute("UPDATE songs SET missing_since = NULL WHERE id = ?1", [id])?;
        }
        for id in to_flag {
            marked += tx.execute(
                "UPDATE songs SET missing_since = ?1 WHERE id = ?2",
                rusqlite::params![now, id],
            )?;
        }
        tx.commit()?;
    }
    Ok(marked)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scanner::db::import_scanned_songs;

    fn wav() -> Vec<u8> {
        let mut v = Vec::new();
        let data = vec![0u8; 8000];
        v.extend_from_slice(b"RIFF");
        v.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
        v.extend_from_slice(b"WAVEfmt ");
        v.extend_from_slice(&16u32.to_le_bytes());
        v.extend_from_slice(&1u16.to_le_bytes());
        v.extend_from_slice(&1u16.to_le_bytes());
        v.extend_from_slice(&8000u32.to_le_bytes());
        v.extend_from_slice(&16000u32.to_le_bytes());
        v.extend_from_slice(&2u16.to_le_bytes());
        v.extend_from_slice(&16u16.to_le_bytes());
        v.extend_from_slice(b"data");
        v.extend_from_slice(&(data.len() as u32).to_le_bytes());
        v.extend_from_slice(&data);
        v
    }

    #[test]
    fn deleted_file_is_flagged_then_cleared_and_hidden_from_lists() {
        let conn = crate::db::open_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.wav");
        let b = dir.path().join("b.wav");
        std::fs::write(&a, wav()).unwrap();
        std::fs::write(&b, wav()).unwrap();
        let folder = dir.path().to_str().unwrap();
        import_scanned_songs(&conn, folder, None, None, None).unwrap();

        let missing = |c: &Connection| -> i64 {
            c.query_row("SELECT COUNT(*) FROM songs WHERE missing_since IS NOT NULL", [], |r| r.get(0)).unwrap()
        };
        assert_eq!(missing(&conn), 0);

        // another folder's scan must not touch these rows
        std::fs::write(other.path().join("o.wav"), wav()).unwrap();
        std::fs::remove_file(&a).unwrap();
        import_scanned_songs(&conn, other.path().to_str().unwrap(), None, None, None).unwrap();
        assert_eq!(missing(&conn), 0);

        let saved = std::fs::read(&b).unwrap();
        let changed = || import_scanned_songs(&conn, folder, None, None, None).unwrap().changed_library();
        assert!(changed());
        assert!(!changed(), "nothing new since");
        assert_eq!(missing(&conn), 1);
        let (rows, total) = crate::db::queries::list_songs(&conn, None, None, "title", "asc", 50, 0).unwrap();
        assert_eq!(total, 2); // b.wav and o.wav
        assert_eq!(rows.len(), 2);

        // reappears: flag cleared
        std::fs::write(&a, saved).unwrap();
        assert!(changed());
        assert!(!changed());
        assert_eq!(missing(&conn), 0);
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM songs", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 3, "rows are never deleted");
    }

    #[test]
    fn unlistable_parent_not_flagged_and_unparseable_file_unflagged() {
        let conn = crate::db::open_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().to_str().unwrap();
        let sub = dir.path().join("gone_dir");
        let junk = dir.path().join("junk.wav");
        std::fs::write(&junk, b"not audio").unwrap();
        let ins = |path: &str, missing: Option<&str>| {
            // as the scanner stores it: absolute, without the Windows verbatim prefix
            let path = std::fs::canonicalize(dir.path()).unwrap().join(path);
            let path = crate::paths::strip_verbatim_prefix(&path.to_string_lossy());
            conn.execute(
                "INSERT INTO songs (title, artist, file_path, created_at, updated_at, missing_since)
                 VALUES ('t', ?1, ?1, '', '', ?2)",
                rusqlite::params![path, missing],
            )
            .unwrap();
            conn.last_insert_rowid()
        };
        let in_gone_dir = ins("gone_dir/x.wav", None);
        let returned = ins("junk.wav", Some("2020"));
        let deleted = ins("deleted.wav", None);
        assert!(!sub.exists());

        mark_missing_under(&conn, folder, "now").unwrap();
        let m = |id: i64| -> Option<String> {
            conn.query_row("SELECT missing_since FROM songs WHERE id=?1", [id], |r| r.get(0)).unwrap()
        };
        assert_eq!(m(in_gone_dir), None, "parent not listable: leave alone");
        assert_eq!(m(returned), None, "file exists again: flag cleared");
        assert_eq!(m(deleted).as_deref(), Some("now"));
    }

    /// Whether a server's song is gone is for its sync to say, not a folder scan.
    #[test]
    fn a_folder_scan_neither_marks_nor_unmarks_a_server_song() {
        let conn = crate::db::open_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let here = dir.path().join("here.wav");
        std::fs::write(&here, wav()).unwrap();
        let prefix = folder_prefix(dir.path().to_str().unwrap());
        for (file, missing) in [("gone.wav", None), ("here.wav", Some("then"))] {
            conn.execute(
                "INSERT INTO songs (title, artist, source, file_path, missing_since, created_at, updated_at)
                 VALUES (?1, 'A', 'server:1', ?2, ?3, 'x', 'x')",
                rusqlite::params![file, format!("{prefix}{file}"), missing],
            )
            .unwrap();
        }

        assert_eq!(mark_missing_under(&conn, dir.path().to_str().unwrap(), "now").unwrap(), 0);

        let marks: Vec<Option<String>> = conn
            .prepare("SELECT missing_since FROM songs ORDER BY id")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(marks, [None, Some("then".to_string())]);
    }
}
