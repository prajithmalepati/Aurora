//! Lists kept on this computer (`kept_lists`) and the copies made for them (`kept_files`). Only songs of the user's
//! servers are ever kept.

use std::collections::{BTreeSet, HashMap, HashSet};

use anyhow::Result;
use md5::{Digest, Md5};
use rusqlite::{Connection, OptionalExtension, Row, Transaction, TransactionBehavior, params};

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

/// An album by the name and artist the wall gives it.
pub type AlbumKey = (String, String);

const FACTS: &str = "s.id, s.source, s.external_id, s.file_size, s.file_mtime, s.file_format, s.bitrate, \
     s.missing_since IS NOT NULL";
const SERVED: &str = "s.source LIKE 'server:%' AND s.source <> 'server:0' AND s.external_id IS NOT NULL";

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

/// What the kept lists ask for now. A kept album is followed when its name changes, by the songs it had at the last look.
pub fn wanted(conn: &Connection) -> Result<Wanted> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let out = wanted_in(&tx)?;
    tx.commit()?;
    Ok(out)
}

fn wanted_in(conn: &Connection) -> Result<Wanted> {
    let mut albums = Albums::default();
    let kept_albums: Vec<List> = lists(conn)?.into_iter().filter(|l| l.album.is_some()).collect();
    if !kept_albums.is_empty() {
        albums = Albums { wall: album_members(conn, false)?, all: album_members(conn, true)?, whole: state(conn)?.0 };
    }
    for list in &kept_albums {
        follow(conn, list, &albums.wall)?;
    }
    let mut out = Wanted::default();
    let mut seen = HashSet::new();
    for list in lists(conn)? {
        let songs = match list.playlist_id {
            Some(playlist) => playlist_songs(conn, playlist)?,
            None => {
                let songs = album_songs(conn, &list, &albums)?;
                if songs.is_empty() {
                    stop_keeping(conn, list.id)?;
                    continue;
                }
                without_replaced(conn, songs, &albums.whole)?
            }
        };
        out.lists.push((list, songs.iter().map(|s| s.id).collect()));
        out.songs.extend(songs.into_iter().filter(|s| seen.insert(s.id)));
    }
    Ok(out)
}

#[derive(Default)]
struct Albums {
    /// As the wall shows them.
    wall: HashMap<AlbumKey, Vec<i64>>,
    /// With the songs marked missing.
    all: HashMap<AlbumKey, Vec<i64>>,
    /// The songs with a copy of the file the server has now.
    whole: HashSet<i64>,
}

fn key_of(list: &List) -> AlbumKey {
    (list.album.clone().unwrap_or_default(), list.album_artist.clone())
}

/// Whether the wall shows a song of a server under this name.
fn on_the_wall(conn: &Connection, wall: &HashMap<AlbumKey, Vec<i64>>, key: &AlbumKey) -> Result<bool> {
    Ok(!served(conn, wall.get(key).map_or(&[], Vec::as_slice))?.is_empty())
}

fn remembered(conn: &Connection, list_id: i64) -> Result<BTreeSet<i64>> {
    let mut stmt = conn.prepare_cached("SELECT song_id FROM kept_songs WHERE list_id = ?1")?;
    Ok(stmt.query_map([list_id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
}

/// Gives a kept album whose name is no longer on the wall the one name its songs have there now.
fn follow(conn: &Connection, list: &List, wall: &HashMap<AlbumKey, Vec<i64>>) -> Result<()> {
    if on_the_wall(conn, wall, &key_of(list))? {
        return Ok(());
    }
    let had = remembered(conn, list.id)?;
    let mut now = wall.iter().filter(|(_, songs)| songs.iter().any(|id| had.contains(id))).map(|(key, _)| key);
    let (Some(key), None) = (now.next(), now.next()) else { return Ok(()) };
    let sql = "UPDATE OR IGNORE kept_lists SET album = ?2, album_artist = ?3 WHERE id = ?1";
    if conn.execute(sql, params![list.id, key.0, key.1])? == 0 {
        // that album is kept already, and takes over the songs
        conn.execute(
            "INSERT OR IGNORE INTO kept_songs (list_id, song_id) SELECT l.id, k.song_id FROM kept_lists l, kept_songs k \
             WHERE l.album = ?2 AND l.album_artist = ?3 AND k.list_id = ?1",
            params![list.id, key.0, key.1],
        )?;
        stop_keeping(conn, list.id)?;
    }
    Ok(())
}

/// The songs of a kept album, which are remembered: those of its name, and of those it had the missing ones, or all while
/// none on the wall has the name.
fn album_songs(conn: &Connection, list: &List, albums: &Albums) -> Result<Vec<Song>> {
    let key = key_of(list);
    let named = on_the_wall(conn, &albums.wall, &key)?;
    let had = remembered(conn, list.id)?;
    let mut ids: BTreeSet<i64> = [&albums.wall, &albums.all].iter().filter_map(|a| a.get(&key)).flatten().copied().collect();
    let before: Vec<i64> = had.iter().copied().collect();
    ids.extend(served(conn, &before)?.iter().filter(|s| s.gone || !named).map(|s| s.id));
    let songs = served(conn, &ids.into_iter().collect::<Vec<_>>())?;
    let now: BTreeSet<i64> = songs.iter().map(|s| s.id).collect();
    for id in had.difference(&now) {
        conn.execute("DELETE FROM kept_songs WHERE list_id = ?1 AND song_id = ?2", [list.id, *id])?;
    }
    for id in now.difference(&had) {
        conn.execute("INSERT INTO kept_songs (list_id, song_id) VALUES (?1, ?2)", [list.id, *id])?;
    }
    Ok(songs)
}

/// Without the missing songs whose place on the album another one has taken that is copied already. One without a track
/// number has no place to go by.
fn without_replaced(conn: &Connection, mut songs: Vec<Song>, whole: &HashSet<i64>) -> Result<Vec<Song>> {
    if songs.iter().all(|s| !s.gone) {
        return Ok(songs);
    }
    let mut stmt = conn.prepare_cached(
        "SELECT NULLIF(CAST(disc_number AS INTEGER), 0), CAST(track_number AS INTEGER), title FROM songs \
         WHERE id = ?1 AND CAST(track_number AS INTEGER) > 0",
    )?;
    let mut place = |id: i64| {
        let row = |r: &Row| Ok((r.get::<_, Option<i64>>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?.to_lowercase()));
        stmt.query_row([id], row).optional()
    };
    let mut taken = HashSet::new();
    for song in songs.iter().filter(|s| !s.gone && whole.contains(&s.id)) {
        taken.extend(place(song.id)?);
    }
    let mut replaced = HashSet::new();
    for song in songs.iter().filter(|s| s.gone) {
        if place(song.id)?.is_some_and(|p| taken.contains(&p)) {
            replaced.insert(song.id);
        }
    }
    songs.retain(|s| !replaced.contains(&s.id));
    Ok(songs)
}

/// The playlists and albums that have songs of a server.
pub fn offer(conn: &Connection) -> Result<(Vec<i64>, Vec<AlbumKey>)> {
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

/// Record a copy that lies there whole, in place of an older one.
pub fn set_copy(conn: &Connection, copy: &Copy) -> Result<()> {
    conn.execute(
        "INSERT INTO kept_files (song_id, name, stamp, size, kept_at) VALUES (?1, ?2, ?3, ?4, ?5) \
         ON CONFLICT(song_id) DO UPDATE SET name = ?2, stamp = ?3, size = ?4, kept_at = ?5",
        params![copy.song_id, copy.name, copy.stamp, copy.size as i64, chrono_now()],
    )?;
    Ok(())
}

/// The song has another address, and its file is the same: the copy is of the file the server has now.
pub(super) fn same_file(conn: &Connection, song_id: i64) -> Result<()> {
    for song in served(conn, &[song_id])? {
        conn.execute("UPDATE kept_files SET stamp = ?2 WHERE song_id = ?1", params![song_id, song.stamp])?;
    }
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
        let w = wanted(&conn).unwrap();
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
        let w = wanted(&conn).unwrap();
        assert_eq!(ids(&w), [vec![1, 2]]);
        assert!(w.songs.iter().all(|s| s.gone));
    }

    fn name(w: &Wanted) -> Option<&str> {
        w.lists[0].0.album.as_deref()
    }

    /// The album "One" is kept and was looked at.
    fn kept_album() -> Connection {
        let conn = library();
        keep_album(&conn, "One", "B").unwrap();
        assert_eq!(ids(&wanted(&conn).unwrap()), [vec![1, 2]]);
        conn
    }

    fn have_copy(conn: &Connection, id: i64) {
        let song = served(conn, &[id]).unwrap().remove(0);
        set_copy(conn, &Copy { song_id: id, name: format!("n{id}"), stamp: song.stamp, size: 10 }).unwrap();
    }

    #[test]
    fn a_kept_album_is_followed_to_its_new_name() {
        for renamed in ["album = 'One'", "source = 'server:1'"] {
            let conn = kept_album();
            conn.execute(&format!("UPDATE songs SET album = 'Won' WHERE {renamed}"), []).unwrap();
            for _ in 0..2 {
                let w = wanted(&conn).unwrap();
                assert_eq!((ids(&w), name(&w)), (vec![vec![1, 2]], Some("Won")), "{renamed}");
            }
            assert_eq!(lists(&conn).unwrap()[0].album.as_deref(), Some("Won"));
        }
    }

    #[test]
    fn a_missing_song_does_not_hinder_a_new_name_and_stays() {
        let conn = kept_album();
        conn.execute_batch(
            "UPDATE songs SET missing_since = 'x' WHERE id = 2; UPDATE songs SET album = 'Won' WHERE id = 1;",
        )
        .unwrap();
        for _ in 0..2 {
            let w = wanted(&conn).unwrap();
            assert_eq!((ids(&w), name(&w)), (vec![vec![1, 2]], Some("Won")));
        }
    }

    #[test]
    fn an_album_that_fell_into_two_names_keeps_its_own_and_its_songs() {
        let conn = kept_album();
        conn.execute_batch("UPDATE songs SET album = 'Won' WHERE id = 1; UPDATE songs SET album = 'Wan' WHERE id = 2;").unwrap();
        for _ in 0..2 {
            let w = wanted(&conn).unwrap();
            assert_eq!((ids(&w), name(&w)), (vec![vec![1, 2]], Some("One")));
        }
        conn.execute("UPDATE songs SET album = 'Won' WHERE id = 2", []).unwrap();
        let w = wanted(&conn).unwrap();
        assert_eq!((ids(&w), name(&w)), (vec![vec![1, 2]], Some("Won")));
    }

    #[test]
    fn an_album_whose_songs_are_all_missing_keeps_them() {
        let conn = kept_album();
        conn.execute("UPDATE songs SET missing_since = 'x', album = 'Won' WHERE source = 'server:1'", []).unwrap();
        for _ in 0..2 {
            let w = wanted(&conn).unwrap();
            assert_eq!((ids(&w), name(&w)), (vec![vec![1, 2]], Some("One")));
        }
    }

    #[test]
    fn an_album_whose_songs_have_left_the_library_is_forgotten() {
        let conn = kept_album();
        conn.execute("DELETE FROM songs WHERE source = 'server:1'", []).unwrap();
        assert!(wanted(&conn).unwrap().lists.is_empty());
        assert!(lists(&conn).unwrap().is_empty());
    }

    #[test]
    fn two_kept_albums_that_become_one_are_one_list_with_all_songs() {
        let conn = library();
        conn.execute("UPDATE songs SET album = 'Won' WHERE id = 1", []).unwrap();
        conn.execute(
            "INSERT INTO songs (id, title, artist, album, album_artist, source, external_id, created_at, updated_at) \
             VALUES (5, 'e', 'B', 'One', 'B', 'server:1', 'r5', 'x', 'x')",
            [],
        )
        .unwrap();
        keep_album(&conn, "Won", "B").unwrap();
        keep_album(&conn, "One", "B").unwrap();
        assert_eq!(ids(&wanted(&conn).unwrap()), [vec![1], vec![2, 5]]);
        conn.execute_batch(
            "UPDATE songs SET missing_since = 'x' WHERE id = 5; UPDATE songs SET album = 'Won' WHERE id = 2;",
        )
        .unwrap();
        for _ in 0..2 {
            let w = wanted(&conn).unwrap();
            assert_eq!((ids(&w), name(&w)), (vec![vec![1, 2, 5]], Some("Won")));
        }
    }

    #[test]
    fn a_missing_song_goes_once_the_one_in_its_place_has_a_whole_copy() {
        let conn = kept_album();
        have_copy(&conn, 1);
        conn.execute_batch(
            "UPDATE songs SET track_number = 7 WHERE id = 1; UPDATE songs SET missing_since = 'x' WHERE id = 1;
             INSERT INTO songs (id, title, artist, album, album_artist, track_number, source, external_id, file_size, created_at, updated_at)
               VALUES (6, 'A', 'B', 'One', 'B', 7, 'server:1', 'new', 10, 'x', 'x');",
        )
        .unwrap();
        assert_eq!(ids(&wanted(&conn).unwrap()), [vec![1, 2, 6]], "the new one has no copy yet");
        have_copy(&conn, 6);
        for other in ["track_number = 8", "disc_number = 2", "title = 'Z'", "file_size = 11"] {
            conn.execute_batch(&format!("SAVEPOINT s; UPDATE songs SET {other} WHERE id = 6")).unwrap();
            let there = wanted_in(&conn).unwrap();
            assert_eq!(ids(&there), [vec![1, 2, 6]], "{other}");
            conn.execute_batch("ROLLBACK TO s; RELEASE s").unwrap();
        }
        assert_eq!(ids(&wanted(&conn).unwrap()), [vec![2, 6]]);
        forget_copy(&conn, "n6").unwrap();
        assert_eq!(ids(&wanted(&conn).unwrap()), [vec![1, 2, 6]], "the new copy was not whole after all");
        have_copy(&conn, 6);
        conn.execute("UPDATE songs SET track_number = NULL WHERE id IN (1, 6)", []).unwrap();
        assert_eq!(ids(&wanted(&conn).unwrap()), [vec![1, 2, 6]], "without a number nothing says it is the same");
    }
}
