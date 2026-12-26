//! Playlists that stand for folders: one for every folder that directly holds
//! songs, remembered by `playlists.folder_path`. Songs new to the library go to
//! the end of their folder's playlist; nothing is ever put back, and a folder
//! whose playlist was deleted gets no new one unless asked.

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

/// How many folders under `folder_path` directly hold audio files. Reads no file.
pub fn count_song_folders(folder_path: &str) -> Result<usize> {
    let files = super::db::walk_audio_files(folder_path)?;
    let folders: HashSet<_> = files.iter().filter_map(|f| f.parent()).collect();
    Ok(folders.len())
}

/// What one scan finds, folder by folder.
pub(crate) struct ScanFolders {
    /// Folders the library already had songs in before the scan.
    known: HashSet<String>,
    /// Each folder's songs, and whether the scan added them to the library.
    found: BTreeMap<String, Vec<(i64, bool)>>,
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
        self.found.entry(folder_of(file_path)).or_default().push((song_id, new));
    }

    /// The song `old` now goes by `new`.
    pub(crate) fn rename(&mut self, old: i64, new: i64) {
        let songs = self.found.values_mut().flatten();
        songs.filter(|s| s.0 == old).for_each(|s| s.0 = new);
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
            let any_new = songs.iter().any(|&(_, new)| new);
            match playlist_of(conn, folder)? {
                Some(playlist) => {
                    let new = songs.iter().filter(|s| s.1).map(|s| s.0).collect();
                    append(conn, playlist, new, &now)?;
                }
                None if asked || (any_new && !self.known.contains(folder) && watched(folder)) => {
                    let all = songs.iter().map(|s| s.0).collect();
                    create(conn, folder, all, &now)?;
                    made += 1;
                }
                None => {}
            }
        }
        tx.commit()?;
        Ok(made)
    }
}

/// Make a playlist for every folder at or below `path` (in the form the folder
/// tree gives it) that holds files of songs in the library and has none yet.
/// The folder on disk is walked: a song with a second copy there belongs, though
/// the library names the other file. Watched folders below will keep making
/// playlists. Returns how many were made.
pub fn make_folder_playlists(conn: &Connection, path: &str) -> Result<usize> {
    let root = super::stored_path(Path::new(&on_disk(path)));
    let prefix = super::missing::folder_prefix(&root);
    let mut folders: BTreeMap<String, Vec<i64>> = BTreeMap::new();
    for file in super::db::walk_audio_files(&root)? {
        if let Some(id) = super::db::song_of_file(conn, &file, &prefix)? {
            folders.entry(folder_of(&super::stored_path(&file))).or_default().push(id);
        }
    }

    let now = chrono_now();
    let mut made = 0;
    let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    for (folder, ids) in folders {
        if playlist_of(conn, &folder)?.is_none() {
            create(conn, &folder, ids, &now)?;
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

fn create(conn: &Connection, folder: &str, ids: Vec<i64>, now: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO playlists (name, folder_path, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)",
        rusqlite::params![free_name(conn, folder)?, folder, now],
    )?;
    append(conn, conn.last_insert_rowid(), ids, now)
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
