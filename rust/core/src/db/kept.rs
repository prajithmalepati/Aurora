//! Lists kept on this computer (`kept_lists`) and the copies made for them (`kept_files`). Only songs of the user's
//! servers are ever kept.

use std::collections::{HashMap, HashSet};

use anyhow::Result;
use md5::{Digest, Md5};
use rusqlite::{Connection, OptionalExtension, Row, params};

use super::queries::{album_members, chrono_now};
use super::servers::id_of;

/// A kept playlist, or a kept album by the name and artist the wall gives it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct List {
    pub id: i64,
    pub playlist_id: Option<i64>,
    pub album: Option<String>,
    pub album_artist: String,
}

/// A song of a server, as a kept list needs it.
#[derive(Debug, Clone, PartialEq)]
pub struct Song {
    pub id: i64,
    pub server_id: i64,
    /// What the server calls it.
    pub remote_id: String,
    pub size: Option<u64>,
    /// Another one when the server's file is another one.
    pub stamp: String,
    /// `mp3`, `flac`; as the server says it, so never part of a path as it is.
    pub format: String,
    /// The server had it no more at the last look.
    pub gone: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Copy {
    pub song_id: i64,
    pub name: String,
    pub stamp: String,
    pub size: u64,
}

/// What the kept lists ask for.
#[derive(Debug, Clone, Default)]
pub struct Wanted {
    /// Every kept list with its songs of servers, in their order.
    pub lists: Vec<(List, Vec<i64>)>,
    /// Those songs, each once, in the order they are to be fetched.
    pub songs: Vec<Song>,
}

const FACTS: &str = "s.id, s.source, s.external_id, s.file_size, s.file_mtime, s.file_format, s.bitrate, \
     s.missing_since IS NOT NULL";
const SERVED: &str = "s.source LIKE 'server:%' AND s.external_id IS NOT NULL";

fn song(r: &Row) -> rusqlite::Result<Option<Song>> {
    let source: String = r.get(1)?;
    let remote_id: String = r.get(2)?;
    let size: Option<i64> = r.get(3)?;
    let mtime: Option<f64> = r.get(4)?;
    let format: Option<String> = r.get(5)?;
    let bitrate: Option<i64> = r.get(6)?;
    let Some(server_id) = id_of(&source) else { return Ok(None) };
    // Cloud storage has a stamp of its own, and its format and bitrate are read later. A music server only tells these.
    let version = match mtime {
        Some(stamp) => format!("{stamp:?}"),
        None => format!("{format:?} {bitrate:?}"),
    };
    let stamp = crate::hex(&Md5::digest(format!("{source}\n{remote_id}\n{size:?}\n{version}")));
    let of_path = remote_id.rsplit_once('.').map(|(_, ending)| ending).filter(|_| mtime.is_some());
    Ok(Some(Song {
        id: r.get(0)?,
        server_id,
        size: size.and_then(|n| u64::try_from(n).ok()).filter(|n| *n > 0),
        stamp,
        format: of_path.map(str::to_string).or(format).unwrap_or_default().to_ascii_lowercase(),
        gone: r.get(7)?,
        remote_id,
    }))
}

pub fn lists(conn: &Connection) -> Result<Vec<List>> {
    let mut stmt = conn.prepare("SELECT id, playlist_id, album, album_artist FROM kept_lists ORDER BY id")?;
    let rows = stmt.query_map([], |r| {
        Ok(List { id: r.get(0)?, playlist_id: r.get(1)?, album: r.get(2)?, album_artist: r.get(3)? })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Whether there is anything to do at all.
pub fn any(conn: &Connection) -> Result<bool> {
    let sql = "SELECT EXISTS(SELECT 1 FROM kept_lists) OR EXISTS(SELECT 1 FROM kept_files)";
    Ok(conn.query_row(sql, [], |r| r.get(0))?)
}

/// Keeping a list that is kept changes nothing.
pub fn keep_playlist(conn: &Connection, playlist_id: i64) -> Result<()> {
    let sql = "INSERT INTO kept_lists (playlist_id, added_at) VALUES (?1, ?2) ON CONFLICT DO NOTHING";
    conn.execute(sql, params![playlist_id, chrono_now()])?;
    Ok(())
}

pub fn keep_album(conn: &Connection, album: &str, artist: &str) -> Result<()> {
    let sql = "INSERT INTO kept_lists (album, album_artist, added_at) VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING";
    conn.execute(sql, params![album, artist, chrono_now()])?;
    Ok(())
}

pub fn stop_keeping(conn: &Connection, list_id: i64) -> Result<bool> {
    Ok(conn.execute("DELETE FROM kept_lists WHERE id = ?1", [list_id])? > 0)
}

fn playlist_songs(conn: &Connection, playlist_id: i64) -> Result<Vec<Song>> {
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT {FACTS} FROM playlist_songs p JOIN songs s ON s.id = p.song_id \
         WHERE p.playlist_id = ?1 AND {SERVED} ORDER BY p.position, p.id"
    ))?;
    let rows = stmt.query_map([playlist_id], song)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?.into_iter().flatten().collect())
}

fn served(conn: &Connection, ids: &[i64]) -> Result<Vec<Song>> {
    let mut stmt = conn.prepare_cached(&format!("SELECT {FACTS} FROM songs s WHERE s.id = ?1 AND {SERVED}"))?;
    let mut out = Vec::new();
    for id in ids {
        out.extend(stmt.query_row([id], song).optional()?.flatten());
    }
    Ok(out)
}

/// What the kept lists ask for now. `before` holds the songs they had: an album that has got another name is still kept.
pub fn wanted(conn: &Connection, before: &HashMap<i64, Vec<i64>>) -> Result<Wanted> {
    let mut out = Wanted::default();
    let mut lists = lists(conn)?;
    let of_albums = lists.iter().any(|l| l.album.is_some());
    // a song the server has lost is no longer on the wall, and its copy is what is left of it
    let albums = if of_albums { [album_members(conn, false)?, album_members(conn, true)?] } else { Default::default() };
    let mut seen = HashSet::new();
    for list in &mut lists {
        let songs = match (list.playlist_id, list.album.clone()) {
            (Some(playlist), _) => playlist_songs(conn, playlist)?,
            (None, Some(album)) => {
                let mut key = (album, list.album_artist.clone());
                if albums.iter().all(|a| !a.contains_key(&key))
                    && let Some(had) = before.get(&list.id).filter(|had| !had.is_empty())
                {
                    match renamed(conn, list.id, had, &albums[0])? {
                        Some(now) => key = now,
                        None => continue,
                    }
                    list.album = Some(key.0.clone());
                    list.album_artist = key.1.clone();
                }
                let mut ids: Vec<i64> = albums.iter().filter_map(|a| a.get(&key)).flatten().copied().collect();
                ids.sort_unstable();
                ids.dedup();
                served(conn, &ids)?
            }
            (None, None) => Vec::new(),
        };
        out.lists.push((list.clone(), songs.iter().map(|s| s.id).collect()));
        out.songs.extend(songs.into_iter().filter(|s| seen.insert(s.id)));
    }
    Ok(out)
}

/// Follows a kept album to the one name its songs have now. One whose songs have all left the library is forgotten.
fn renamed(
    conn: &Connection,
    list_id: i64,
    had: &[i64],
    albums: &HashMap<(String, String), Vec<i64>>,
) -> Result<Option<(String, String)>> {
    let mut now = albums.iter().filter(|(_, songs)| songs.iter().any(|id| had.contains(id))).map(|(key, _)| key);
    let (Some(key), None) = (now.next(), now.next()) else {
        if served(conn, had)?.is_empty() {
            stop_keeping(conn, list_id)?;
        }
        return Ok(None);
    };
    let sql = "UPDATE OR IGNORE kept_lists SET album = ?2, album_artist = ?3 WHERE id = ?1";
    if conn.execute(sql, params![list_id, key.0, key.1])? == 0 {
        // that album is kept already
        stop_keeping(conn, list_id)?;
        return Ok(None);
    }
    Ok(Some(key.clone()))
}

/// The playlists and albums that have songs of a server.
pub fn offer(conn: &Connection) -> Result<(Vec<i64>, Vec<(String, String)>)> {
    let mut stmt = conn.prepare(&format!(
        "SELECT DISTINCT p.playlist_id FROM playlist_songs p JOIN songs s ON s.id = p.song_id \
         WHERE {SERVED} ORDER BY p.playlist_id"
    ))?;
    let playlists = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    let mut stmt = conn.prepare(&format!("SELECT s.id FROM songs s WHERE s.missing_since IS NULL AND {SERVED}"))?;
    let ids = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<HashSet<i64>>>()?;
    let mut albums = Vec::new();
    if !ids.is_empty() {
        let all = album_members(conn, false)?.into_iter();
        albums.extend(all.filter(|(_, songs)| songs.iter().any(|id| ids.contains(id))).map(|(key, _)| key));
        albums.sort();
    }
    Ok((playlists, albums))
}

fn row_to_copy(r: &Row) -> rusqlite::Result<Copy> {
    let size: i64 = r.get(3)?;
    Ok(Copy { song_id: r.get(0)?, name: r.get(1)?, stamp: r.get(2)?, size: size.max(0) as u64 })
}

pub fn copies(conn: &Connection) -> Result<Vec<Copy>> {
    let mut stmt = conn.prepare("SELECT song_id, name, stamp, size FROM kept_files ORDER BY song_id")?;
    let rows = stmt.query_map([], row_to_copy)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The copy of a song, and whether it is of the file the server has now.
pub fn copy(conn: &Connection, song_id: i64) -> Result<Option<(Copy, bool)>> {
    let sql = "SELECT song_id, name, stamp, size FROM kept_files WHERE song_id = ?1";
    let Some(copy) = conn.query_row(sql, [song_id], row_to_copy).optional()? else { return Ok(None) };
    let now = served(conn, &[song_id])?;
    let current = now.first().is_some_and(|s| s.stamp == copy.stamp);
    Ok(Some((copy, current)))
}

/// The songs whose copy is of the file the server has now, and those the server has lost.
pub fn state(conn: &Connection) -> Result<(HashSet<i64>, HashSet<i64>)> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {FACTS}, k.stamp FROM kept_files k JOIN songs s ON s.id = k.song_id WHERE {SERVED}"
    ))?;
    let rows = stmt.query_map([], |r| Ok((song(r)?, r.get::<_, String>(8)?)))?;
    let mut whole = HashSet::new();
    for row in rows {
        if let (Some(song), stamp) = row?
            && song.stamp == stamp
        {
            whole.insert(song.id);
        }
    }
    let mut stmt = conn.prepare(&format!("SELECT s.id FROM songs s WHERE s.missing_since IS NOT NULL AND {SERVED}"))?;
    let gone = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    Ok((whole, gone))
}

/// Bytes of all copies.
pub fn bytes(conn: &Connection) -> Result<u64> {
    let n: i64 = conn.query_row("SELECT COALESCE(SUM(size), 0) FROM kept_files", [], |r| r.get(0))?;
    Ok(n.max(0) as u64)
}

/// Record a copy that lies there whole, in place of an older one.
pub fn set_copy(conn: &Connection, copy: &Copy) -> Result<()> {
    conn.execute(
        "INSERT INTO kept_files (song_id, name, stamp, size, kept_at) VALUES (?1, ?2, ?3, ?4, ?5) \
         ON CONFLICT(song_id) DO UPDATE SET name = ?2, stamp = ?3, size = ?4, kept_at = ?5",
        params![copy.song_id, copy.name, copy.stamp, copy.size as i64, chrono_now()],
    )?;
    Ok(())
}

pub fn forget_copy(conn: &Connection, name: &str) -> Result<()> {
    conn.execute("DELETE FROM kept_files WHERE name = ?1", [name])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn library() -> Connection {
        let conn = crate::db::open_memory().unwrap();
        conn.execute_batch(
            "INSERT INTO servers (id, kind, name, base_url, username, added_at) VALUES (1, 'navidrome', 'n', 'u', 'd', 'x');
             INSERT INTO songs (id, title, artist, album, album_artist, source, external_id, file_size, created_at, updated_at) VALUES
               (1, 'a', 'B', 'One', 'B', 'server:1', 'r1', 10, 'x', 'x'),
               (2, 'b', 'B', 'One', 'B', 'server:1', 'r2', 20, 'x', 'x'),
               (3, 'c', 'B', 'One', 'B', 'local_scan', NULL, 30, 'x', 'x'),
               (4, 'd', 'C', 'Two', 'C', 'addon:x', 'r1', 40, 'x', 'x');
             INSERT INTO playlists (id, name, created_at, updated_at) VALUES (1, 'mixed', 'x', 'x'), (2, 'own', 'x', 'x');
             INSERT INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES
               (1, 4, 0, 'x'), (1, 2, 1, 'x'), (1, 3, 2, 'x'), (1, 1, 3, 'x'), (2, 3, 0, 'x'), (2, 4, 1, 'x');",
        )
        .unwrap();
        conn
    }

    fn ids(w: &Wanted) -> Vec<Vec<i64>> {
        w.lists.iter().map(|(_, songs)| songs.clone()).collect()
    }

    #[test]
    fn only_songs_of_servers_are_offered_and_wanted() {
        let conn = library();
        assert_eq!(offer(&conn).unwrap(), (vec![1], vec![("One".into(), "B".into())]));
        assert!(!any(&conn).unwrap());
        keep_playlist(&conn, 1).unwrap();
        keep_playlist(&conn, 1).unwrap();
        keep_album(&conn, "One", "B").unwrap();
        keep_album(&conn, "One", "B").unwrap();
        let w = wanted(&conn, &HashMap::new()).unwrap();
        assert_eq!(ids(&w), [vec![2, 1], vec![1, 2]]);
        assert_eq!(w.songs.iter().map(|s| s.id).collect::<Vec<_>>(), [2, 1], "each once, in the list's order");
        assert_eq!(w.songs[0].size, Some(20));
    }

    #[test]
    fn a_copy_is_current_until_the_server_s_file_is_another() {
        let conn = library();
        let song = served(&conn, &[1]).unwrap().remove(0);
        let made = Copy { song_id: 1, name: "n".into(), stamp: song.stamp, size: 10 };
        set_copy(&conn, &made).unwrap();
        assert_eq!(copy(&conn, 1).unwrap(), Some((made.clone(), true)));
        assert_eq!(bytes(&conn).unwrap(), 10);
        conn.execute("UPDATE songs SET title = 'typed', genre = 'x' WHERE id = 1", []).unwrap();
        assert!(copy(&conn, 1).unwrap().unwrap().1, "words are not the file");
        conn.execute("UPDATE songs SET file_size = 11 WHERE id = 1", []).unwrap();
        assert!(!copy(&conn, 1).unwrap().unwrap().1);
        assert!(state(&conn).unwrap().0.is_empty());
        forget_copy(&conn, "n").unwrap();
        assert_eq!(copy(&conn, 1).unwrap(), None);
    }

    #[test]
    fn a_song_the_server_has_lost_is_still_wanted() {
        let conn = library();
        keep_album(&conn, "One", "B").unwrap();
        conn.execute("UPDATE songs SET missing_since = 'x' WHERE id IN (1, 2)", []).unwrap();
        let w = wanted(&conn, &HashMap::new()).unwrap();
        assert_eq!(ids(&w), [vec![1, 2]]);
        assert!(w.songs.iter().all(|s| s.gone));
    }

    #[test]
    fn a_kept_album_is_followed_to_its_new_name_and_forgotten_with_its_songs() {
        let conn = library();
        keep_album(&conn, "One", "B").unwrap();
        let before = HashMap::from([(1, vec![1, 2])]);
        conn.execute("UPDATE songs SET album = 'Won' WHERE album = 'One'", []).unwrap();
        let w = wanted(&conn, &before).unwrap();
        assert_eq!((ids(&w), w.lists[0].0.album.as_deref()), (vec![vec![1, 2]], Some("Won")));
        assert_eq!(lists(&conn).unwrap()[0].album.as_deref(), Some("Won"));
        conn.execute("DELETE FROM songs WHERE source = 'server:1'", []).unwrap();
        conn.execute("DELETE FROM songs WHERE id = 3", []).unwrap();
        assert!(wanted(&conn, &before).unwrap().songs.is_empty());
        assert!(lists(&conn).unwrap().is_empty());
    }
}
