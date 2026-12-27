//! A watched folder that was renamed or moved: its songs and folder playlists
//! follow it. A row only ever gets another path; none is added or removed.

use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

use super::db::namesakes;
use crate::db::queries;

#[derive(Debug)]
pub enum MoveError {
    UnknownFolder,
    StillThere,
    Db(rusqlite::Error),
}

impl From<rusqlite::Error> for MoveError {
    fn from(e: rusqlite::Error) -> Self {
        MoveError::Db(e)
    }
}

#[derive(Debug)]
pub struct Moved {
    /// The watched row that now stands for the folder.
    pub id: i64,
    pub is_active: bool,
    pub songs: usize,
}

/// One path to rewrite.
struct Change {
    id: i64,
    old: String,
    new: String,
}

/// The watched folder `id` is now at `new_root`, a folder in stored form. All
/// files are looked at first; then one transaction writes what was found.
pub fn move_watched_folder(conn: &Connection, id: i64, new_root: &str) -> Result<Moved, MoveError> {
    let old_root = watched_path(conn, id)?.ok_or(MoveError::UnknownFolder)?;
    // an old place that cannot be asked about, like a share that was replaced, is no reason to refuse
    if matches!(Path::new(&old_root).try_exists(), Ok(true)) {
        return Err(MoveError::StillThere);
    }
    let songs = song_changes(conn, &old_root, new_root)?;
    let playlists = playlist_changes(conn, &old_root, new_root)?;
    let copies = copy_changes(conn, new_root, &playlists)?;
    apply(conn, id, &old_root, new_root, &songs, &playlists, &copies)
}

fn watched_path(conn: &Connection, id: i64) -> rusqlite::Result<Option<String>> {
    conn.query_row("SELECT folder_path FROM watched_folders WHERE id = ?1", [id], |r| r.get(0)).optional()
}

/// The same place below `root` as `below`, which is separated by '/'.
fn place(root: &str, below: &str) -> PathBuf {
    below.split('/').filter(|part| !part.is_empty()).fold(PathBuf::from(root), |path, part| path.join(part))
}

/// `path` in stored form, unless a link leads it out of `root`.
fn stored_below(root: &str, path: &Path) -> Option<String> {
    let stored = super::stored_path(path);
    Path::new(&stored).starts_with(root).then_some(stored)
}

fn song_changes(conn: &Connection, old_root: &str, new_root: &str) -> rusqlite::Result<Vec<Change>> {
    let mut changes = Vec::new();
    for song in queries::songs_below(conn, old_root)? {
        let file = place(new_root, &song.below);
        // the scan passes links by, so a row must not point at one
        let Ok(meta) = std::fs::symlink_metadata(&file) else { continue };
        if !meta.is_file() {
            continue;
        }
        let Some(new) = stored_below(new_root, &file) else { continue };
        if is_the_song(conn, &song, &file, meta.len())? {
            changes.push(Change { id: song.id, old: song.file_path, new });
        }
    }
    Ok(changes)
}

/// A file of the same name may be another song. Size and time show a file that
/// was only moved; else its tags must say it is the recording the row has.
fn is_the_song(conn: &Connection, song: &queries::SongBelow, file: &Path, size: u64) -> rusqlite::Result<bool> {
    let same_time = song.mtime.zip(super::file_mtime(file)).is_some_and(|(a, b)| (a - b).abs() < 1.0);
    if same_time && song.size == i64::try_from(size).ok() {
        return Ok(true);
    }
    let path = file.to_string_lossy();
    let Some(found) = std::panic::catch_unwind(|| super::read_metadata(&path, false)).ok().flatten() else {
        return Ok(false);
    };
    let rows = namesakes(conn, &found.title, &found.artist)?;
    Ok(rows.iter().any(|row| row.id == song.id && row.same_recording(&found)))
}

fn playlist_changes(conn: &Connection, old_root: &str, new_root: &str) -> rusqlite::Result<Vec<Change>> {
    let mut changes = Vec::new();
    for (id, old, below) in queries::playlist_folders_below(conn, old_root)? {
        let folder = place(new_root, &below);
        if !folder.is_dir() {
            continue;
        }
        if let Some(new) = stored_below(new_root, &folder) {
            changes.push(Change { id, old, new });
        }
    }
    Ok(changes)
}

/// The copies that brought songs into these playlists, where they are in the new place.
fn copy_changes(conn: &Connection, new_root: &str, playlists: &[Change]) -> rusqlite::Result<Vec<Change>> {
    let mut changes = Vec::new();
    let mut copies = conn.prepare("SELECT id, copy_path FROM playlist_songs WHERE playlist_id = ?1 AND copy_path IS NOT NULL")?;
    for list in playlists {
        let rows = copies.query_map([list.id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
        for row in rows {
            let (id, old) = row?;
            let Some(name) = Path::new(&old).file_name() else { continue };
            let file = Path::new(&list.new).join(name);
            if !std::fs::symlink_metadata(&file).is_ok_and(|meta| meta.is_file()) {
                continue;
            }
            if let Some(new) = stored_below(new_root, &file) {
                changes.push(Change { id, old, new });
            }
        }
    }
    Ok(changes)
}

/// Paths that name one file on this system compare equal.
fn key(path: &str) -> String {
    if cfg!(windows) { path.to_ascii_lowercase() } else { path.to_string() }
}

fn apply(
    conn: &Connection,
    id: i64,
    old_root: &str,
    new_root: &str,
    songs: &[Change],
    playlists: &[Change],
    copies: &[Change],
) -> Result<Moved, MoveError> {
    let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    if watched_path(&tx, id)?.as_deref() != Some(old_root) {
        return Err(MoveError::UnknownFolder);
    }

    let mut taken: HashSet<String> = tx
        .prepare("SELECT file_path FROM songs WHERE file_path IS NOT NULL")?
        .query_map([], |r| r.get::<_, String>(0))?
        .map(|path| path.map(|p| key(&p)))
        .collect::<rusqlite::Result<_>>()?;
    let mut moved = 0;
    {
        let mut update = tx.prepare("UPDATE songs SET file_path = ?1, missing_since = NULL WHERE id = ?2 AND file_path = ?3")?;
        for song in songs {
            if taken.insert(key(&song.new)) {
                moved += update.execute(rusqlite::params![song.new, song.id, song.old])?;
            }
        }
    }

    for list in playlists {
        // a folder has one playlist: if the new place has its own, both stay as they are
        tx.execute(
            "UPDATE playlists SET folder_path = ?1 WHERE id = ?2 AND folder_path = ?3
             AND NOT EXISTS (SELECT 1 FROM playlists WHERE folder_path = ?1)",
            rusqlite::params![list.new, list.id, list.old],
        )?;
    }
    for copy in copies {
        let folder = Path::new(&copy.new).parent().map(|p| p.to_string_lossy().into_owned());
        tx.execute(
            "UPDATE playlist_songs SET copy_path = ?1 WHERE id = ?2 AND copy_path = ?3
             AND playlist_id IN (SELECT id FROM playlists WHERE folder_path = ?4)",
            rusqlite::params![copy.new, copy.id, copy.old, folder],
        )?;
    }

    let other: Option<i64> = tx
        .query_row("SELECT id FROM watched_folders WHERE folder_path = ?1 AND id <> ?2", rusqlite::params![new_root, id], |r| r.get(0))
        .optional()?;
    let kept = match other {
        Some(other) => {
            tx.execute(
                "UPDATE watched_folders SET
                   folder_playlists = MAX(folder_playlists, (SELECT folder_playlists FROM watched_folders WHERE id = ?2)),
                   is_active = MAX(is_active, (SELECT is_active FROM watched_folders WHERE id = ?2))
                 WHERE id = ?1",
                [other, id],
            )?;
            tx.execute("DELETE FROM watched_folders WHERE id = ?1", [id])?;
            other
        }
        None => {
            tx.execute("UPDATE watched_folders SET folder_path = ?1 WHERE id = ?2", rusqlite::params![new_root, id])?;
            id
        }
    };
    let is_active = tx.query_row("SELECT is_active FROM watched_folders WHERE id = ?1", [kept], |r| Ok(r.get::<_, i64>(0)? != 0))?;
    tx.commit()?;
    Ok(Moved { id: kept, is_active, songs: moved })
}
