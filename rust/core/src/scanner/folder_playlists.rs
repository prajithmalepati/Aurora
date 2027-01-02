//! Playlists that stand for folders: one for every folder that directly holds
//! songs, remembered by `playlists.folder_path`. Songs new to the library go to
//! the end of their folder's playlist; nothing is ever put back, and a folder
//! whose playlist was deleted gets no new one unless asked.
//!
//! The library has one row for equal recordings, so a song may be in a folder's
//! playlist by a copy, while its own file is elsewhere. `playlist_songs.copy_path`
//! names that copy, and the song leaves the playlist with it.

use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use crate::db::queries::chrono_now;

/// The folder of a stored file path.
fn folder_of(file_path: &str) -> String {
    let parent = Path::new(file_path).parent().unwrap_or(Path::new(""));
    parent.to_string_lossy().into_owned()
}

/// The folders under a folder that directly hold audio files.
#[derive(Debug, PartialEq, Eq, serde::Serialize)]
pub struct SongFolders {
    pub folders: usize,
    /// Those that lie in a folder of their own there, as an album lies in its artist's.
    pub nested: usize,
}

/// Reads no file.
pub fn count_song_folders(folder_path: &str) -> Result<SongFolders> {
    let files = super::db::walk_audio_files(folder_path)?;
    let folders: HashSet<_> = files.iter().filter_map(|f| f.parent()).collect();
    let root = Path::new(folder_path).components().count();
    let nested = folders.iter().filter(|f| f.components().count() > root + 1).count();
    Ok(SongFolders { folders: folders.len(), nested })
}

/// A file in a folder and the song it stands for.
struct Found {
    id: i64,
    path: String,
    /// The scan brought the song to this folder.
    new: bool,
}

/// What one scan finds, folder by folder.
pub(crate) struct ScanFolders {
    /// Folders the library already had songs in before the scan.
    known: HashSet<String>,
    found: BTreeMap<String, Vec<Found>>,
}

impl ScanFolders {
    /// Ask before the scan writes anything.
    pub(crate) fn before_scan(conn: &Connection, folder_path: &str) -> rusqlite::Result<Self> {
        let prefix = super::missing::folder_prefix(folder_path);
        let known = conn
            .prepare("SELECT file_path FROM songs WHERE substr(file_path, 1, length(?1)) = ?1")?
            .query_map([prefix], |r| Ok(folder_of(&r.get::<_, String>(0)?)))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Self { known, found: BTreeMap::new() })
    }

    pub(crate) fn add(&mut self, file_path: &str, song_id: i64, new: bool) {
        self.found.entry(folder_of(file_path)).or_default().push(Found { id: song_id, path: file_path.to_string(), new });
    }

    /// Append new songs to the playlists of their folders, and make the missing
    /// ones: all of them if `asked`, else for folders new to the library under a
    /// watched folder that wants them. Returns how many were made.
    pub(crate) fn update_playlists(&self, conn: &Connection, asked: bool) -> Result<usize> {
        let wanted: Vec<String> = conn
            .prepare("SELECT folder_path FROM watched_folders WHERE folder_playlists = 1 AND is_active = 1")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let watched = |folder: &str| wanted.iter().any(|root| Path::new(folder).starts_with(root));
        let now = chrono_now();
        let mut made = 0;
        let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
        for (folder, songs) in &self.found {
            let any_new = songs.iter().any(|s| s.new);
            match playlist_of(conn, folder)? {
                Some(playlist) => {
                    let new = songs.iter().filter(|s| s.new).map(|s| s.id).collect();
                    append(conn, playlist, new, &now)?;
                    note_copies(conn, playlist, folder, songs, &now)?;
                }
                None if asked || (any_new && !self.known.contains(folder) && watched(folder)) => {
                    create(conn, folder, songs, &now)?;
                    made += 1;
                }
                None => {}
            }
        }
        tx.commit()?;
        Ok(made)
    }

    /// Take the songs out of their folder's playlist whose copy there was
    /// deleted. Nothing brings them back, so whatever is not certain stays.
    /// `prefix` is that of the scanned folder, and the scan must have read all of
    /// it. Returns how many went.
    pub(crate) fn drop_deleted_copies(&self, conn: &Connection, prefix: &str) -> rusqlite::Result<usize> {
        let entries: Vec<Entry> = conn
            .prepare(
                "SELECT p.id, p.song_id, p.copy_path, unixepoch(p.added_at), l.folder_path, s.file_path
                 FROM playlist_songs p JOIN playlists l ON l.id = p.playlist_id JOIN songs s ON s.id = p.song_id
                 WHERE l.folder_path IS NOT NULL AND substr(p.copy_path, 1, length(?1)) = ?1",
            )?
            .query_map([prefix], |r| {
                Ok(Entry {
                    id: r.get(0)?,
                    song: r.get(1)?,
                    copy: r.get(2)?,
                    added: r.get(3)?,
                    folder: r.get(4)?,
                    own: r.get(5)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        let below = super::missing::Below::new(conn, prefix)?;
        let mut gone = Vec::new();
        for entry in entries {
            if below.is_gone(Path::new(&entry.copy), entry.added) && !self.may_still_be_there(conn, &entry)? {
                gone.push(entry);
            }
        }
        if gone.is_empty() {
            return Ok(0);
        }

        let mut dropped = 0;
        let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
        for entry in gone {
            let place: Option<(i64, i64)> = tx
                .prepare_cached("DELETE FROM playlist_songs WHERE id = ?1 AND copy_path = ?2 RETURNING playlist_id, position")?
                .query_row(rusqlite::params![entry.id, entry.copy], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            if let Some((playlist, position)) = place {
                crate::db::waiting::close_gap(&tx, playlist, position)?;
                dropped += 1;
            }
        }
        tx.commit()?;
        Ok(dropped)
    }

    /// Whether the folder may hold the song under another name, or be somewhere
    /// else now, although the file `entry.copy` is gone.
    fn may_still_be_there(&self, conn: &Connection, entry: &Entry) -> rusqlite::Result<bool> {
        let folder = Path::new(&entry.folder);
        let in_folder = |path: &str| Path::new(path).parent() == Some(folder);
        if !in_folder(&entry.copy) || entry.own.as_deref().is_some_and(in_folder) {
            return Ok(true);
        }
        let here = self.found.get(&entry.folder).map(Vec::as_slice).unwrap_or_default();
        for found in here {
            // a renamed copy may count as one of another row of the recording
            if found.id == entry.song || same_words(conn, found.id, entry.song)? {
                return Ok(true);
            }
        }
        match std::fs::read_dir(folder) {
            // a file the scan could not read, or that came after it, may be the copy
            Ok(mut files) => Ok(files.any(|file| {
                let Ok(file) = file else { return true };
                let path = file.path();
                super::db::is_supported(&path) && !here.iter().any(|f| Path::new(&f.path) == path)
            })),
            // renamed or moved as a whole: its other songs stay in the playlist too
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let mut files = self.found.values().flatten();
                Ok(files.any(|f| f.id == entry.song && Some(&f.path) != entry.own.as_ref()))
            }
            Err(_) => Ok(true),
        }
    }
}

/// A song in a folder's playlist by a copy.
struct Entry {
    id: i64,
    song: i64,
    copy: String,
    added: Option<i64>,
    folder: String,
    /// The song's own file.
    own: Option<String>,
}

fn same_words(conn: &Connection, a: i64, b: i64) -> rusqlite::Result<bool> {
    conn.prepare_cached(
        "SELECT EXISTS (SELECT 1 FROM songs a JOIN songs b ON b.id = ?2
         WHERE a.id = ?1 AND a.title = b.title AND a.artist = b.artist
         AND COALESCE(a.album_tag, a.album) IS COALESCE(b.album_tag, b.album))",
    )?
    .query_row([a, b], |r| r.get(0))
}

/// Keep `copy_path` true for the songs of a folder's playlist that have a file in
/// `songs`, the files found in that folder. An entry without one gets it only if
/// a scan made the entry: just now, or together with the playlist. Any other may
/// have been added by hand.
fn note_copies(conn: &Connection, playlist: i64, folder: &str, songs: &[Found], now: &str) -> rusqlite::Result<()> {
    let mut entry = conn.prepare_cached(
        "SELECT p.id, p.copy_path, s.file_path, p.added_at IN (?3, l.created_at)
         FROM playlist_songs p JOIN songs s ON s.id = p.song_id JOIN playlists l ON l.id = p.playlist_id
         WHERE p.playlist_id = ?1 AND p.song_id = ?2",
    )?;
    let mut note = conn.prepare_cached("UPDATE playlist_songs SET copy_path = ?1 WHERE id = ?2")?;
    for song in songs {
        let row = entry
            .query_row(rusqlite::params![playlist, song.id, now], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, bool>(3)?,
                ))
            })
            .optional()?;
        let Some((id, copy, own, by_scan)) = row else { continue };
        // the row may write the way to its file differently
        let own_here = own.is_some_and(|own| {
            folder_of(&own) == folder || folder_of(&super::stored_path(Path::new(&own))) == folder
        });
        if own_here {
            if copy.is_some() {
                note.execute(rusqlite::params![None::<String>, id])?;
            }
            continue;
        }
        let outdated = match &copy {
            Some(copy) => matches!(Path::new(copy).try_exists(), Ok(false)),
            None => by_scan,
        };
        if outdated {
            note.execute(rusqlite::params![song.path, id])?;
        }
    }
    Ok(())
}

/// Make a playlist for every folder at or below `path` (in the form the folder
/// tree gives it) that holds files of songs in the library and has none yet.
/// The folder on disk is walked: a song with a second copy there belongs, though
/// the library names the other file. Watched folders below will keep making
/// playlists. Returns how many were made.
pub fn make_folder_playlists(conn: &Connection, path: &str) -> Result<usize> {
    let root = super::stored_path(Path::new(&on_disk(path)));
    let prefix = super::missing::folder_prefix(&root);
    let mut folders: BTreeMap<String, Vec<Found>> = BTreeMap::new();
    for file in super::db::walk_audio_files(&root)? {
        if let Some(id) = super::db::song_of_file(conn, &file, &prefix)? {
            let path = super::stored_path(&file);
            folders.entry(folder_of(&path)).or_default().push(Found { id, path, new: false });
        }
    }

    let now = chrono_now();
    let mut made = 0;
    let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    for (folder, songs) in folders {
        if playlist_of(conn, &folder)?.is_none() {
            create(conn, &folder, &songs, &now)?;
            made += 1;
        }
    }
    let watched: Vec<String> = conn
        .prepare("SELECT folder_path FROM watched_folders")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for folder in watched.iter().filter(|w| Path::new(w).starts_with(&root)) {
        conn.execute("UPDATE watched_folders SET folder_playlists = 1 WHERE folder_path = ?1", [folder])?;
    }
    tx.commit()?;
    Ok(made)
}

/// A folder tree path as the file system takes it: `/C:/x` is `C:/x`, and
/// `/server/share` a share, on Windows.
fn on_disk(tree_path: &str) -> String {
    let rest = tree_path.trim_start_matches('/');
    if !cfg!(windows) {
        format!("/{rest}")
    } else if rest.as_bytes().get(1) == Some(&b':') {
        format!("{rest}/")
    } else {
        format!("//{rest}")
    }
}

fn playlist_of(conn: &Connection, folder: &str) -> rusqlite::Result<Option<i64>> {
    conn.query_row(
        "SELECT id FROM playlists WHERE folder_path = ?1 ORDER BY id LIMIT 1",
        [folder],
        |r| r.get(0),
    )
    .optional()
}

/// The folder's name; if taken, with its parent's in front, then numbered.
fn free_name(conn: &Connection, folder: &str) -> rusqlite::Result<String> {
    let path = Path::new(folder);
    let name_of = |p: &Path| p.file_name().map(|n| n.to_string_lossy().trim().to_string());
    let name = name_of(path).filter(|n| !n.is_empty()).unwrap_or_else(|| folder.to_string());
    let longer = match path.parent().and_then(name_of).filter(|n| !n.is_empty()) {
        Some(parent) => format!("{parent} - {name}"),
        None => name.clone(),
    };
    let taken = |candidate: &str| {
        conn.query_row("SELECT 1 FROM playlists WHERE name = ?1", [candidate], |_| Ok(()))
            .optional()
            .map(|row| row.is_some())
    };
    let mut candidate = name;
    let mut n = 1;
    while taken(&candidate)? {
        candidate = if n == 1 { longer.clone() } else { format!("{longer} {n}") };
        n += 1;
    }
    Ok(candidate)
}

fn create(conn: &Connection, folder: &str, songs: &[Found], now: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO playlists (name, folder_path, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)",
        rusqlite::params![free_name(conn, folder)?, folder, now],
    )?;
    let playlist = conn.last_insert_rowid();
    append(conn, playlist, songs.iter().map(|s| s.id).collect(), now)?;
    note_copies(conn, playlist, folder, songs, now)
}

/// Add the songs after the last one, by track number, then file name.
fn append(conn: &Connection, playlist: i64, ids: Vec<i64>, now: &str) -> rusqlite::Result<()> {
    let mut order = Vec::with_capacity(ids.len());
    let mut stmt = conn.prepare_cached("SELECT disc_number, track_number, file_path FROM songs WHERE id = ?1")?;
    for id in ids {
        let key = stmt
            .query_row([id], |r| {
                let file: Option<String> = r.get(2)?;
                let name = file.as_deref().and_then(|f| Path::new(f).file_name());
                Ok((
                    r.get::<_, Option<i64>>(0)?.unwrap_or(1),
                    r.get::<_, Option<i64>>(1)?.unwrap_or(i64::MAX),
                    name.map(|n| n.to_string_lossy().to_lowercase()),
                ))
            })
            .optional()?;
        // a song replaced or removed since it was found has no row
        if let Some(key) = key {
            order.push((key, id));
        }
    }
    order.sort();
    let mut position: i64 = conn.query_row(
        "SELECT COALESCE(MAX(position), -1) + 1 FROM playlist_songs WHERE playlist_id = ?1",
        [playlist],
        |r| r.get(0),
    )?;
    let mut add = conn.prepare_cached(
        "INSERT OR IGNORE INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (?1, ?2, ?3, ?4)",
    )?;
    for (_, id) in order {
        // a song that is there already takes no place
        position += add.execute(rusqlite::params![playlist, id, position, now])? as i64;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
