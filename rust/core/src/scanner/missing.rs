//! Missing-file tracking: rows whose file vanished from a scanned folder are
//! flagged with `missing_since` (never deleted, so user tags survive) and
//! unflagged when the file shows up again.

use rusqlite::{Connection, TransactionBehavior};
use std::io::ErrorKind;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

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

/// Whether the file was deleted, alone or with its folder, and is not only out
/// of reach: every step up from it says "not there", up to a folder that can be
/// listed. A dead drive gives an error, an unmounted one leaves an empty folder:
/// that one was last changed before its songs came (`added`, in seconds), one
/// that somebody emptied after. If `root` itself is not there or empty, nothing
/// is known.
fn is_gone(file: &Path, root: &Path, added: Option<i64>) -> bool {
    for step in file.ancestors().take_while(|step| step.starts_with(root)) {
        // a link that leads nowhere is there: what it leads to may come back
        match step.symlink_metadata() {
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Ok(_) if step != file => {
                return match std::fs::read_dir(step).map(|mut entries| entries.next()) {
                    Ok(Some(Ok(_))) => true,
                    Ok(None) if step != root => added.zip(super::file_mtime(step)).is_some_and(|(a, b)| b > a as f64),
                    _ => false,
                };
            }
            _ => return false,
        }
    }
    false
}

/// Tells which files below a scanned folder are gone.
pub(super) struct Below {
    scanned: String,
    watched: Vec<String>,
}

impl Below {
    /// `prefix` as [`folder_prefix`] gives it.
    pub(super) fn new(conn: &Connection, prefix: &str) -> rusqlite::Result<Self> {
        let watched = conn
            .prepare("SELECT folder_path FROM watched_folders WHERE is_active = 1")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Self { scanned: prefix.to_string(), watched })
    }

    /// See [`is_gone`]. A watched folder below may be a drive of its own: if it
    /// is not there, its files stay, whatever folder above it was scanned.
    pub(super) fn is_gone(&self, file: &Path, added: Option<i64>) -> bool {
        let scanned = Path::new(&self.scanned);
        let below = self.watched.iter().map(Path::new).filter(|w| w.starts_with(scanned) && file.starts_with(w));
        is_gone(file, below.max_by_key(|w| w.components().count()).unwrap_or(scanned), added)
    }
}

/// Whether the library has songs below `folder`, or copies of songs that brought
/// them into its playlist. The folder need not exist any more.
pub fn has_songs_below(conn: &Connection, folder: &Path) -> rusqlite::Result<bool> {
    let folder = folder.to_string_lossy();
    // all paths that begin with the folder and a separator, by the index
    let after = char::from(std::path::MAIN_SEPARATOR as u8 + 1);
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM songs WHERE file_path > ?1 AND file_path < ?2 AND missing_since IS NULL)
             OR EXISTS (SELECT 1 FROM playlist_songs WHERE copy_path > ?1 AND copy_path < ?2)",
        [format!("{folder}{}", std::path::MAIN_SEPARATOR), format!("{folder}{after}")],
        |r| r.get(0),
    )
}

/// Flag rows under `folder_path` whose file is gone, and clear the flag
/// on rows whose file exists again. Returns how many rows that changed.
/// Songs of the user's server are marked by its sync only.
/// `seen` are files a scan has just come across: the disk is not asked about them again.
/// Opens its own short IMMEDIATE transaction; call it outside one.
pub(super) fn mark_missing_under(
    conn: &Connection,
    folder_path: &str,
    seen: &[PathBuf],
    now: &str,
) -> rusqlite::Result<usize> {
    let prefix = folder_prefix(folder_path);

    let rows: Vec<(i64, String, Option<String>, Option<i64>)> = conn
        .prepare(
            "SELECT id, file_path, missing_since, unixepoch(created_at) FROM songs
             WHERE file_path IS NOT NULL AND source NOT LIKE 'server:%'
               AND substr(file_path, 1, length(?1)) = ?1",
        )?
        .query_map([&prefix], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
        .collect::<rusqlite::Result<_>>()?;

    let below = Below::new(conn, &prefix)?;
    let seen: HashSet<&Path> = seen.iter().map(PathBuf::as_path).collect();

    // Filesystem checks first, with no write lock held; the short write
    // transaction below only applies the outcome.
    let mut to_flag: Vec<i64> = Vec::new();
    let mut to_clear: Vec<i64> = Vec::new();
    for (id, path, missing_since, added) in rows {
        let p = Path::new(&path);
        match if seen.contains(p) { Ok(true) } else { p.try_exists() } {
            Ok(true) => {
                if missing_since.is_some() {
                    to_clear.push(id);
                }
            }
            // A dead mount or unreadable directory must not hide songs.
            Ok(false) if missing_since.is_none() && below.is_gone(p, added) => to_flag.push(id),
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

    /// Songs as a scan stored them, without files; gives back what is flagged.
    struct Rows {
        conn: Connection,
        prefix: String,
    }

    impl Rows {
        fn new(folder: &Path, songs: &[&str]) -> Self {
            let conn = crate::db::open_memory().unwrap();
            let prefix = folder_prefix(folder.to_str().unwrap());
            for song in songs {
                let path = format!("{prefix}{}", song.replace('/', std::path::MAIN_SEPARATOR_STR));
                conn.execute(
                    "INSERT INTO songs (title, artist, file_path, created_at, updated_at) VALUES (?1, 'a', ?2, '', '')",
                    [*song, path.as_str()],
                )
                .unwrap();
            }
            Rows { conn, prefix }
        }

        fn mark(&self) -> Vec<String> {
            mark_missing_under(&self.conn, &self.prefix, &[], "now").unwrap();
            self.conn
                .prepare("SELECT title FROM songs WHERE missing_since IS NOT NULL ORDER BY title")
                .unwrap()
                .query_map([], |r| r.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap()
        }
    }

    fn put(file: std::path::PathBuf) {
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, b"x").unwrap();
    }

    #[test]
    fn the_songs_of_a_deleted_album_are_flagged_until_it_comes_back() {
        let conn = crate::db::open_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let (one, two) = (dir.path().join("Artist/One"), dir.path().join("Artist/Two"));
        for (album, song) in [(&one, "a.wav"), (&one, "b.wav"), (&two, "c.wav")] {
            std::fs::create_dir_all(album).unwrap();
            std::fs::write(album.join(song), wav()).unwrap();
        }
        let scan = || import_scanned_songs(&conn, dir.path().to_str().unwrap(), None, None, None).unwrap();
        let titles = |missing: &str| -> Vec<String> {
            conn.prepare(&format!("SELECT title FROM songs WHERE missing_since IS {missing} ORDER BY title"))
                .unwrap()
                .query_map([], |r| r.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap()
        };
        scan();
        let elsewhere = tempfile::tempdir().unwrap();
        let kept = elsewhere.path().join("One");
        std::fs::create_dir(&kept).unwrap();
        for song in ["a.wav", "b.wav"] {
            std::fs::rename(one.join(song), kept.join(song)).unwrap();
        }
        std::fs::remove_dir(&one).unwrap();

        assert_eq!(scan().marked, 2);
        assert_eq!((titles("NOT NULL"), titles("NULL")), (vec!["a".to_string(), "b".into()], vec!["c".to_string()]));

        std::fs::create_dir(&one).unwrap();
        for song in ["a.wav", "b.wav"] {
            std::fs::rename(kept.join(song), one.join(song)).unwrap();
        }
        assert_eq!(scan().marked, 2);
        assert_eq!(titles("NULL"), ["a", "b", "c"]);
    }

    #[test]
    fn an_empty_mount_point_hides_nothing() {
        let dir = tempfile::tempdir().unwrap();
        put(dir.path().join("here/a.mp3"));
        std::fs::create_dir(dir.path().join("usb")).unwrap();
        let rows = Rows::new(dir.path(), &["here/a.mp3", "usb/b.mp3", "usb/Album/CD 1/c.mp3"]);
        assert!(rows.mark().is_empty());
        put(dir.path().join("usb/other.txt"));
        assert_eq!(rows.mark(), ["usb/Album/CD 1/c.mp3", "usb/b.mp3"]);
    }

    #[test]
    fn a_folder_emptied_since_its_songs_came_hides_them() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("Artist")).unwrap();
        let rows = Rows::new(dir.path(), &["Artist/a.mp3", "Artist/Album/b.mp3"]);
        let came = |when: &str| rows.conn.execute("UPDATE songs SET created_at = ?1", [when]).unwrap();
        came("2999-01-01T00:00:00.123456+00:00");
        assert!(rows.mark().is_empty(), "the folder is older than its songs: something was mounted there");
        came("2020-01-01T00:00:00.123456+00:00");
        assert_eq!(rows.mark(), ["Artist/Album/b.mp3", "Artist/a.mp3"]);
    }

    #[test]
    fn a_folder_that_is_gone_or_empty_hides_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let music = dir.path().join("Music");
        put(dir.path().join("beside.txt"));
        std::fs::create_dir(&music).unwrap();
        let rows = Rows::new(&music, &["a.mp3", "Album/b.mp3"]);
        assert!(rows.mark().is_empty(), "empty");
        std::fs::remove_dir(&music).unwrap();
        assert!(rows.mark().is_empty(), "gone");
    }

    #[test]
    fn a_watched_drive_below_the_scanned_folder_hides_nothing_when_it_is_gone() {
        let dir = tempfile::tempdir().unwrap();
        put(dir.path().join("here/a.mp3"));
        let rows = Rows::new(dir.path(), &["usb/Album/b.mp3", "deleted/c.mp3"]);
        crate::db::queries::insert_watched_folder(&rows.conn, &format!("{}usb", rows.prefix)).unwrap();
        assert_eq!(rows.mark(), ["deleted/c.mp3"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_a_drive_that_is_not_connected_hides_nothing() {
        let dir = tempfile::tempdir().unwrap();
        put(dir.path().join("here/a.mp3"));
        std::os::unix::fs::symlink("/nonexistent/drive", dir.path().join("usb")).unwrap();
        assert!(Rows::new(dir.path(), &["usb/b.mp3"]).mark().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn an_unreadable_folder_hides_nothing() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let locked = dir.path().join("locked");
        put(locked.join("here.mp3"));
        let rows = Rows::new(dir.path(), &["locked/b.mp3", "locked/Album/c.mp3"]);
        let mode = |mode| std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(mode)).unwrap();
        // neither entered nor listed, then entered but not listed
        for closed in [0o000, 0o100] {
            mode(closed);
            // root reads everything
            if std::fs::read_dir(&locked).is_err() {
                assert!(rows.mark().is_empty(), "{closed:o}");
            }
        }
        mode(0o700);
        assert_eq!(rows.mark().len(), 2);
    }

    #[test]
    fn songs_below_a_folder_are_found_without_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let rows = Rows::new(dir.path(), &["Vol. 2/CD 1/a.mp3", "Rock 2/b.mp3"]);
        let below = |folder: &str| {
            has_songs_below(&rows.conn, Path::new(&format!("{}{folder}", rows.prefix))).unwrap()
        };
        assert!(below("Vol. 2"));
        assert!(!below("Rock"));
        assert!(!below("download.part"));
        // a folder of second copies has no song of its own
        assert!(!below("Copies"));
        rows.conn
            .execute_batch(
                "INSERT INTO playlists (name, created_at, updated_at) VALUES ('p', '', '');
                 INSERT INTO playlist_songs (playlist_id, song_id, added_at) VALUES (1, 1, '');",
            )
            .unwrap();
        let copy = format!("{}Copies{}a.mp3", rows.prefix, std::path::MAIN_SEPARATOR);
        rows.conn.execute("UPDATE playlist_songs SET copy_path = ?1", [copy]).unwrap();
        assert!(below("Copies"));
    }

    #[test]
    fn what_cannot_be_known_is_not_flagged_and_unparseable_file_unflagged() {
        let conn = crate::db::open_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().to_str().unwrap();
        let sub = dir.path().join("empty_dir");
        std::fs::create_dir(&sub).unwrap();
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
        let in_empty_dir = ins("empty_dir/x.wav", None);
        let returned = ins("junk.wav", Some("2020"));
        let deleted = ins("deleted.wav", None);

        mark_missing_under(&conn, folder, &[], "now").unwrap();
        let m = |id: i64| -> Option<String> {
            conn.query_row("SELECT missing_since FROM songs WHERE id=?1", [id], |r| r.get(0)).unwrap()
        };
        assert_eq!(m(in_empty_dir), None, "perhaps an unmounted drive: leave alone");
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

        assert_eq!(mark_missing_under(&conn, dir.path().to_str().unwrap(), &[], "now").unwrap(), 0);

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
