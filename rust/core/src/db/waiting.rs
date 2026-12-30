//! Lines of a playlist whose song is not in the library, or not surely. They wait at their place in the list, counted
//! together with the songs, and take it as soon as the song is there.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{LazyLock, Mutex, PoisonError};

use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::matching::{Found, Matcher};
use super::queries::{ImportSong, chrono_now, fitting_trim};
use crate::csv_list::{self, Entry};
use crate::m3u;

/// The song a source outside of the library has for a waiting row; `playlist_missing.outside` as JSON.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Outside {
    /// What the source calls it.
    pub id: String,
    pub cover: Option<String>,
    /// The listener said that it is this one: no search takes its place.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub chosen: bool,
}

struct Row {
    id: i64,
    playlist_id: i64,
    position: i64,
    song: ImportSong,
    refused: Vec<i64>,
    outside: Option<Outside>,
    not_found_at: Option<String>,
}

/// A row that was removed, with all that is needed to put it back.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Removed {
    pub position: i64,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub duration: Option<i64>,
    pub isrc: Option<String>,
    pub mbid: Option<String>,
    /// The path the row had in the file it came from.
    pub line: Option<String>,
    /// The ids of the songs the user said it is not.
    pub refused: Vec<i64>,
    /// Where the song starts and ends in the playlist.
    #[serde(default)]
    pub start_time_ms: i64,
    #[serde(default)]
    pub end_time_ms: i64,
    #[serde(default)]
    pub outside: Option<Outside>,
    #[serde(default)]
    pub not_found_at: Option<String>,
    pub added_at: String,
}

fn outside_of(text: Option<String>) -> Option<Outside> {
    serde_json::from_str(&text?).ok()
}

/// `playlist_missing.refused`: the ids of the songs the user said it is not, with blanks between them.
fn ids_of(refused: Option<&str>) -> Vec<i64> {
    refused.unwrap_or_default().split(' ').filter_map(|id| id.parse().ok()).collect()
}

fn refused_text(ids: &[i64]) -> Option<String> {
    (!ids.is_empty()).then(|| ids.iter().map(i64::to_string).collect::<Vec<_>>().join(" "))
}

fn refused_of(conn: &Connection, row: i64) -> rusqlite::Result<Vec<i64>> {
    let refused: Option<Option<String>> = conn
        .prepare_cached("SELECT refused FROM playlist_missing WHERE id = ?1")?
        .query_row([row], |r| r.get(0))
        .optional()?;
    Ok(ids_of(refused.flatten().as_deref()))
}

/// The songs the user said no to, in whatever playlist.
pub(super) fn refused_songs(conn: &Connection) -> rusqlite::Result<HashSet<i64>> {
    let mut stmt = conn.prepare("SELECT refused FROM playlist_missing WHERE refused IS NOT NULL")?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows.iter().flat_map(|ids| ids_of(Some(ids))).collect())
}

/// A song that takes the place of another is refused where that one was.
pub(crate) fn carry_refused(conn: &Connection, old_id: i64, new_id: i64) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE playlist_missing SET refused = trim(replace(' ' || refused || ' ', ' ' || ?1 || ' ', ' ' || ?2 || ' ')) \
         WHERE instr(' ' || refused || ' ', ' ' || ?1 || ' ')",
        [old_id, new_id],
    )?;
    Ok(())
}

fn rows(conn: &Connection, playlist_id: Option<i64>) -> rusqlite::Result<Vec<Row>> {
    let mut stmt = conn.prepare(
        "SELECT id, playlist_id, position, title, artist, album, duration, isrc, mbid, line, refused, \
         start_time_ms, end_time_ms, outside, not_found_at FROM playlist_missing \
         WHERE ?1 IS NULL OR playlist_id = ?1 ORDER BY playlist_id, position, id",
    )?;
    let rows = stmt.query_map([playlist_id], |r| {
        Ok(Row {
            id: r.get(0)?,
            playlist_id: r.get(1)?,
            position: r.get(2)?,
            song: ImportSong {
                file_path: r.get(9)?,
                title: r.get(3)?,
                artist: r.get(4)?,
                album: r.get(5)?,
                duration: r.get(6)?,
                isrc: r.get(7)?,
                mbid: r.get(8)?,
                trim: (r.get(11)?, r.get(12)?),
            },
            refused: ids_of(r.get::<_, Option<String>>(10)?.as_deref()),
            outside: outside_of(r.get(13)?),
            not_found_at: r.get(14)?,
        })
    })?;
    rows.collect()
}

/// A waiting row and what is kept with it from outside of the library. None when there is no such row any more.
pub fn wanted(conn: &Connection, row: i64) -> Result<Option<(ImportSong, Option<Outside>)>> {
    let playlist = conn.query_row("SELECT playlist_id FROM playlist_missing WHERE id = ?1", [row], |r| r.get(0)).optional()?;
    let Some(playlist) = playlist else { return Ok(None) };
    Ok(rows(conn, Some(playlist))?.into_iter().find(|r| r.id == row).map(|r| (r.song, r.outside)))
}

/// What a search found for a row, or that it found nothing. What the row has meanwhile stays.
pub fn keep_found(conn: &Connection, row: i64, found: Option<&Outside>) -> Result<()> {
    let text = found.map(serde_json::to_string).transpose()?;
    let not_found_at = found.is_none().then(chrono_now);
    conn.execute(
        "UPDATE playlist_missing SET outside = ?2, not_found_at = ?3 WHERE id = ?1 AND outside IS NULL",
        params![row, text, not_found_at],
    )?;
    Ok(())
}

/// The source does not have a row's song any more. One the listener chose stays all the same.
pub fn forget_found(conn: &Connection, row: i64) -> Result<()> {
    if wanted(conn, row)?.is_some_and(|(_, outside)| outside.is_some_and(|song| !song.chosen)) {
        conn.execute("UPDATE playlist_missing SET outside = NULL WHERE id = ?1", [row])?;
    }
    Ok(())
}

/// The songs of `source` that the library has or a playlist waits for.
pub fn outside_songs(conn: &Connection, source: &str) -> Result<Vec<Outside>> {
    let mut saved = conn.prepare("SELECT external_id, artwork_url FROM songs WHERE source = 'addon:' || ?1 AND external_id IS NOT NULL")?;
    let saved = saved.query_map([source], |r| Ok(Outside { id: r.get(0)?, cover: r.get(1)?, chosen: false }))?;
    let mut songs = saved.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut found = conn.prepare("SELECT outside FROM playlist_missing WHERE outside IS NOT NULL")?;
    let found = found.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    songs.extend(found.into_iter().filter_map(outside_of));
    Ok(songs)
}

/// The listener's own choice for a row. False when the playlist has no such row.
pub fn choose(conn: &Connection, playlist_id: i64, row: i64, song: Outside) -> Result<bool> {
    let text = serde_json::to_string(&Outside { chosen: true, ..song })?;
    let changed = conn.execute(
        "UPDATE playlist_missing SET outside = ?3, not_found_at = NULL WHERE id = ?1 AND playlist_id = ?2",
        params![row, playlist_id, text],
    )?;
    Ok(changed > 0)
}

/// How many rows of a playlist wait, and those nothing is known for: first those never asked for.
pub fn to_find(conn: &Connection, playlist_id: i64) -> Result<(usize, Vec<i64>)> {
    let all = rows(conn, Some(playlist_id))?;
    let mut open: Vec<&Row> = all.iter().filter(|row| row.outside.is_none()).collect();
    open.sort_by_key(|row| row.not_found_at.is_some());
    Ok((all.len(), open.iter().map(|row| row.id).collect()))
}

fn lines(rows: &[Row]) -> Vec<ImportSong> {
    rows.iter().map(|r| r.song.clone()).collect()
}

/// What to call a line that is nothing but a path: the file's name without its ending, or the address.
fn name_of(path: &str) -> String {
    let Some(local) = m3u::local_path(path) else { return path.to_string() };
    let name = local.rsplit('/').next().unwrap_or(&local);
    name.rsplit_once('.').map_or(name, |(stem, _)| stem).to_string()
}

pub(super) fn add(conn: &Connection, playlist_id: i64, position: i64, song: &ImportSong, now: &str) -> rusqlite::Result<()> {
    let path = song.file_path.as_deref().filter(|p| !p.is_empty());
    let title = if song.title.is_empty() { path.map(name_of).unwrap_or_default() } else { song.title.clone() };
    conn.prepare_cached(
        "INSERT INTO playlist_missing (playlist_id, position, title, artist, album, duration, isrc, mbid, line, \
         start_time_ms, end_time_ms, added_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
    )?
    .execute(params![
        playlist_id,
        position,
        title,
        song.artist,
        song.album,
        song.duration.map(|d| d.round() as i64),
        song.isrc,
        song.mbid,
        path,
        song.trim.0,
        song.trim.1,
        now
    ])?;
    Ok(())
}

fn taken_by(conn: &Connection, playlist_id: i64) -> rusqlite::Result<HashSet<i64>> {
    conn.prepare_cached("SELECT song_id FROM playlist_songs WHERE playlist_id = ?1")?.query_map([playlist_id], |r| r.get(0))?.collect()
}

/// The waiting rows as the window shows them. `maybe` is a song that may be the one.
pub fn of_playlist(conn: &Connection, playlist_id: i64) -> Result<Vec<Value>> {
    let rows = rows(conn, Some(playlist_id))?;
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let matcher = Matcher::new(conn, &lines(&rows))?;
    let taken = taken_by(conn, playlist_id)?;
    let mut song = conn.prepare("SELECT id, title, artist, album, duration FROM songs WHERE id = ?1")?;
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let maybe = match matcher.find(&row.song, &row.refused, &taken, false) {
            Found::Certain(id) | Found::Unsure(id) if !taken.contains(&id) => song
                .query_row([id], |r| {
                    Ok(json!({
                        "id": r.get::<_, i64>(0)?,
                        "title": r.get::<_, String>(1)?,
                        "artist": r.get::<_, String>(2)?,
                        "album": r.get::<_, Option<String>>(3)?,
                        "duration": r.get::<_, Option<i64>>(4)?,
                    }))
                })
                .optional()?,
            _ => None,
        };
        out.push(json!({
            "id": row.id,
            "position": row.position,
            "title": row.song.title,
            "artist": row.song.artist,
            "album": row.song.album,
            "duration": row.song.duration.map(|d| d as i64),
            "maybe": maybe,
            "outside": row.outside,
            "not_found_at": row.not_found_at,
        }));
    }
    Ok(out)
}

/// The place after the last row of a playlist.
pub(crate) fn end_of(conn: &Connection, playlist_id: i64) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COALESCE(MAX(position), -1) + 1 FROM (SELECT position FROM playlist_songs WHERE playlist_id = ?1 \
         UNION ALL SELECT position FROM playlist_missing WHERE playlist_id = ?1)",
        [playlist_id],
        |r| r.get(0),
    )
}

/// A row at `position` is gone: what stands after it moves up.
pub(crate) fn close_gap(conn: &Connection, playlist_id: i64, position: i64) -> rusqlite::Result<()> {
    for table in ["playlist_songs", "playlist_missing"] {
        conn.execute(
            &format!("UPDATE {table} SET position = position - 1 WHERE playlist_id = ?1 AND position > ?2"),
            [playlist_id, position],
        )?;
    }
    Ok(())
}

/// Makes room for a row at `position`: what stands there and after it moves down.
fn open_gap(conn: &Connection, playlist_id: i64, position: i64) -> rusqlite::Result<()> {
    for table in ["playlist_songs", "playlist_missing"] {
        conn.execute(
            &format!("UPDATE {table} SET position = position + 1 WHERE playlist_id = ?1 AND position >= ?2"),
            [playlist_id, position],
        )?;
    }
    Ok(())
}

/// Songs in the order of `song_ids` around the waiting rows, which stand where `places` (row, place in the whole list) says
/// or where they stood.
pub(super) fn put_in_order(
    tx: &Connection,
    playlist_id: i64,
    song_ids: &[i64],
    places: &[(i64, i64)],
) -> rusqlite::Result<()> {
    let stood: Vec<(Option<i64>, i64)> = tx
        .prepare(
            "SELECT NULL, position, song_id FROM playlist_songs WHERE playlist_id = ?1 \
             UNION ALL SELECT id, position, 0 FROM playlist_missing WHERE playlist_id = ?1 ORDER BY 2, 1",
        )?
        .query_map([playlist_id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let asked: HashMap<i64, i64> = places.iter().copied().collect();
    let mut waiting: Vec<(usize, i64)> = stood
        .iter()
        .enumerate()
        .filter_map(|(at, (row, _))| {
            let row = (*row)?;
            Some((asked.get(&row).map_or(at, |p| usize::try_from(*p).unwrap_or(0)), row))
        })
        .collect();
    waiting.sort_by_key(|(at, _)| *at);

    let mut waiting = waiting.into_iter().peekable();
    let mut songs = song_ids.iter();
    let mut set_song = tx.prepare("UPDATE playlist_songs SET position = ?1 WHERE playlist_id = ?2 AND song_id = ?3")?;
    let mut set_row = tx.prepare("UPDATE playlist_missing SET position = ?1 WHERE id = ?2")?;
    for place in 0.. {
        let here = waiting.next_if(|(at, _)| *at <= place);
        if let Some((_, row)) = here {
            set_row.execute([place as i64, row])?;
        } else if let Some(song) = songs.next() {
            set_song.execute([place as i64, playlist_id, *song])?;
        } else if let Some((_, row)) = waiting.next() {
            set_row.execute([place as i64, row])?;
        } else {
            break;
        }
    }
    Ok(())
}

/// Gives the row's place to the song. False when the row or the song is gone, or the playlist has the song already; the
/// row has nothing more to wait for then either.
fn place(tx: &Connection, row: i64, song: i64, now: &str) -> rusqlite::Result<bool> {
    let place: Option<(i64, i64, i64, i64)> = tx
        .prepare_cached(
            "DELETE FROM playlist_missing WHERE id = ?1 AND EXISTS (SELECT 1 FROM songs WHERE id = ?2) \
             RETURNING playlist_id, position, start_time_ms, end_time_ms",
        )?
        .query_row([row, song], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .optional()?;
    let Some((playlist, position, start, end)) = place else { return Ok(false) };
    let duration = tx.query_row("SELECT duration FROM songs WHERE id = ?1", [song], |r| r.get(0))?;
    let (start, end) = fitting_trim((start, end), duration);
    let placed = tx
        .prepare_cached(
            "INSERT OR IGNORE INTO playlist_songs (playlist_id, song_id, position, added_at, start_time_ms, end_time_ms) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        )?
        .execute(params![playlist, song, position, now, start, end])?
        > 0;
    if !placed {
        close_gap(tx, playlist, position)?;
    }
    Ok(placed)
}

/// Tries every waiting row again and gives its place to the song it certainly means. Returns how many found theirs.
pub fn settle(conn: &Connection) -> Result<usize> {
    let rows = rows(conn, None)?;
    if rows.is_empty() {
        return Ok(0);
    }
    let matcher = Matcher::new(conn, &lines(&rows))?;
    let mut lists: BTreeMap<i64, HashSet<i64>> = BTreeMap::new();
    let mut certain = Vec::new();
    for row in &rows {
        let taken = match lists.entry(row.playlist_id) {
            std::collections::btree_map::Entry::Occupied(e) => e.into_mut(),
            std::collections::btree_map::Entry::Vacant(e) => e.insert(taken_by(conn, row.playlist_id)?),
        };
        if let Found::Certain(song) = matcher.find(&row.song, &row.refused, taken, false) {
            taken.insert(song);
            certain.push((row.id, song));
        }
    }
    if certain.is_empty() {
        return Ok(0);
    }
    let now = chrono_now();
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let mut placed = 0;
    for (row, song) in certain {
        // the user may have said no since the rows were read
        if refused_of(&tx, row)?.contains(&song) {
            continue;
        }
        placed += usize::from(place(&tx, row, song, &now)?);
    }
    tx.commit()?;
    Ok(placed)
}

/// Songs that found their place since the window was last told, by library.
static PLACED: LazyLock<Mutex<HashMap<String, usize>>> = LazyLock::new(Default::default);

/// [`settle`] after songs came in or their tags were read. What brought them in has worked, so nothing here fails it.
/// Returns how many found their place.
pub fn settle_after_change(conn: &Connection) -> usize {
    match settle(conn) {
        Ok(0) => 0,
        Ok(n) => {
            println!("Playlists: {n} waiting songs found their place");
            let library = conn.path().unwrap_or_default().to_string();
            *PLACED.lock().unwrap_or_else(PoisonError::into_inner).entry(library).or_default() += n;
            n
        }
        Err(e) => {
            eprintln!("Playlists: waiting songs could not be looked for: {e}");
            0
        }
    }
}

/// How many found their place since this was last asked.
pub fn take_placed(conn: &Connection) -> usize {
    let library = conn.path().unwrap_or_default();
    PLACED.lock().unwrap_or_else(PoisonError::into_inner).remove(library).unwrap_or(0)
}

/// The user's answer to "Is it this one?". False when the playlist has no such row, or the song is gone.
pub fn answer(conn: &Connection, playlist_id: i64, row: i64, song: i64, yes: bool) -> Result<bool> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let refused: Option<Option<String>> = tx
        .query_row("SELECT refused FROM playlist_missing WHERE id = ?1 AND playlist_id = ?2", [row, playlist_id], |r| r.get(0))
        .optional()?;
    let song_there: bool = tx.query_row("SELECT EXISTS (SELECT 1 FROM songs WHERE id = ?1)", [song], |r| r.get(0))?;
    let (Some(refused), true) = (refused, song_there) else { return Ok(false) };
    if yes {
        place(&tx, row, song, &chrono_now())?;
    } else {
        let mut refused = ids_of(refused.as_deref());
        if !refused.contains(&song) {
            refused.push(song);
        }
        tx.execute("UPDATE playlist_missing SET refused = ?2 WHERE id = ?1", params![row, refused_text(&refused)])?;
    }
    tx.commit()?;
    Ok(true)
}

/// The row as it was, for [`restore`]. None when the playlist has no such row.
pub fn remove(conn: &Connection, playlist_id: i64, row: i64) -> Result<Option<Removed>> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let removed = tx
        .prepare(
            "DELETE FROM playlist_missing WHERE id = ?1 AND playlist_id = ?2 \
             RETURNING position, title, artist, album, duration, isrc, mbid, line, refused, \
             start_time_ms, end_time_ms, added_at, outside, not_found_at",
        )?
        .query_row([row, playlist_id], |r| {
            Ok(Removed {
                position: r.get(0)?,
                title: r.get(1)?,
                artist: r.get(2)?,
                album: r.get(3)?,
                duration: r.get(4)?,
                isrc: r.get(5)?,
                mbid: r.get(6)?,
                line: r.get(7)?,
                refused: ids_of(r.get::<_, Option<String>>(8)?.as_deref()),
                start_time_ms: r.get(9)?,
                end_time_ms: r.get(10)?,
                added_at: r.get(11)?,
                outside: outside_of(r.get(12)?),
                not_found_at: r.get(13)?,
            })
        })
        .optional()?;
    if let Some(removed) = &removed {
        close_gap(&tx, playlist_id, removed.position)?;
    }
    tx.commit()?;
    Ok(removed)
}

/// Puts a removed row back at its place, or at the end of a list that has become shorter. Returns its new id, None when
/// the playlist is gone or makes its own list.
pub fn restore(conn: &Connection, playlist_id: i64, row: &Removed) -> Result<Option<i64>> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let takes_rows: bool = tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM playlists WHERE id = ?1) \
         AND NOT EXISTS (SELECT 1 FROM smart_playlist_definitions WHERE playlist_id = ?1)",
        [playlist_id],
        |r| r.get(0),
    )?;
    if !takes_rows {
        return Ok(None);
    }
    let position = row.position.clamp(0, end_of(&tx, playlist_id)?);
    open_gap(&tx, playlist_id, position)?;
    tx.execute(
        "INSERT INTO playlist_missing \
         (playlist_id, position, title, artist, album, duration, isrc, mbid, line, refused, \
         start_time_ms, end_time_ms, added_at, outside, not_found_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
        params![
            playlist_id,
            position,
            row.title,
            row.artist,
            row.album,
            row.duration,
            row.isrc,
            row.mbid,
            row.line,
            refused_text(&row.refused),
            row.start_time_ms,
            row.end_time_ms,
            row.added_at,
            row.outside.as_ref().map(serde_json::to_string).transpose()?,
            row.not_found_at
        ],
    )?;
    let id = tx.last_insert_rowid();
    tx.commit()?;
    Ok(Some(id))
}

/// The waiting songs of a playlist as a table. None when nothing waits.
pub fn as_csv(conn: &Connection, playlist_id: i64) -> Result<Option<String>> {
    let entries: Vec<Entry> = rows(conn, Some(playlist_id))?
        .into_iter()
        .map(|Row { song: s, .. }| Entry {
            title: s.title,
            artist: s.artist,
            album: s.album,
            duration: s.duration,
            isrc: s.isrc,
            mbid: s.mbid,
        })
        .collect();
    Ok((!entries.is_empty()).then(|| csv_list::write(&entries)))
}

/// `songs`, a playlist's in their order, with the waiting ones at their places: they wait again where the file is read.
pub fn among(conn: &Connection, playlist_id: i64, songs: Vec<Value>) -> Result<Vec<Value>> {
    let rows = rows(conn, Some(playlist_id))?;
    if rows.is_empty() {
        return Ok(songs);
    }
    let positions: Vec<i64> = conn
        .prepare("SELECT position FROM playlist_songs WHERE playlist_id = ?1 ORDER BY position")?
        .query_map([playlist_id], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut all: Vec<(i64, Value)> = positions.into_iter().zip(songs).collect();
    all.extend(rows.into_iter().map(|Row { position, song: s, .. }| {
        let song = json!({
            "title": s.title, "artist": s.artist, "album": s.album, "duration": s.duration.map(|d| d as i64),
            "file_path": s.file_path, "isrc": s.isrc, "mbid": s.mbid,
            "start_time_ms": s.trim.0, "end_time_ms": s.trim.1,
        });
        (position, song)
    }));
    all.sort_by_key(|(position, _)| *position);
    Ok(all.into_iter().map(|(_, song)| song).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::queries::{self, import_playlist};

    fn song(conn: &Connection, id: i64, title: &str) {
        conn.execute(
            "INSERT INTO songs (id, title, artist, album, duration, file_path, source, created_at, updated_at) \
             VALUES (?1, ?2, 'Mira Vale', 'Harbor', 200, '/m/' || ?1 || '.flac', 'local_scan', 'x', 'x')",
            params![id, title],
        )
        .unwrap();
    }

    fn line(title: &str) -> ImportSong {
        ImportSong { title: title.into(), artist: "Mira Vale".into(), duration: Some(200.0), ..ImportSong::default() }
    }

    /// Songs 1 and 2 of the list "A, b, C, d", where the small ones are missing.
    fn half() -> (Connection, i64) {
        let conn = crate::db::open_memory().unwrap();
        song(&conn, 1, "A");
        song(&conn, 2, "C");
        let list = ["A", "b", "C", "d"].map(line);
        let done = import_playlist(&conn, "P", None, None, None, None, None, &list).unwrap();
        assert_eq!((done.matched, done.unsure, done.unmatched.len()), (2, 0, 2));
        (conn, done.playlist_id)
    }

    /// The whole list in its order: songs by id, waiting rows by title.
    fn order(conn: &Connection, playlist: i64) -> String {
        let mut stmt = conn
            .prepare(
                "SELECT song_id, position FROM playlist_songs WHERE playlist_id = ?1 \
                 UNION ALL SELECT title, position FROM playlist_missing WHERE playlist_id = ?1 ORDER BY 2",
            )
            .unwrap();
        let rows = stmt.query_map([playlist], |r| Ok((r.get::<_, rusqlite::types::Value>(0)?, r.get::<_, i64>(1)?))).unwrap();
        let rows: Vec<String> = rows
            .enumerate()
            .map(|(at, row)| {
                let (what, position) = row.unwrap();
                assert_eq!(position, at as i64, "no gap and no two at one place");
                match what {
                    rusqlite::types::Value::Integer(id) => id.to_string(),
                    rusqlite::types::Value::Text(title) => title,
                    other => panic!("{other:?}"),
                }
            })
            .collect();
        rows.join(" ")
    }

    fn row_of(conn: &Connection, title: &str) -> i64 {
        conn.query_row("SELECT id FROM playlist_missing WHERE title = ?1", [title], |r| r.get(0)).unwrap()
    }

    #[test]
    fn a_missing_song_waits_at_its_place_and_takes_it() {
        let (conn, list) = half();
        assert_eq!(order(&conn, list), "1 b 2 d");
        assert_eq!(settle(&conn).unwrap(), 0);
        song(&conn, 9, "B");
        song(&conn, 10, "D (Remastered 2011)");
        assert_eq!(settle(&conn).unwrap(), 1, "only what is certain");
        assert_eq!(order(&conn, list), "1 9 2 d");
        let shown = of_playlist(&conn, list).unwrap();
        assert_eq!((shown.len(), &shown[0]["maybe"]["id"]), (1, &json!(10)));
        assert_eq!(settle(&conn).unwrap(), 0);
    }

    #[test]
    fn what_was_found_outside_stays_with_its_row() {
        let (conn, list) = half();
        let b = row_of(&conn, "b");
        let found = Outside { id: "aaaaaaaaaa1".into(), cover: None, chosen: false };
        keep_found(&conn, b, None).unwrap();
        assert!(of_playlist(&conn, list).unwrap()[0]["not_found_at"].is_string());
        keep_found(&conn, b, Some(&found)).unwrap();
        assert_eq!(of_playlist(&conn, list).unwrap()[0]["not_found_at"], Value::Null);
        let (song, kept) = wanted(&conn, b).unwrap().unwrap();
        assert_eq!((song.title.as_str(), kept), ("b", Some(found.clone())));
        assert_eq!(of_playlist(&conn, list).unwrap()[0]["outside"]["id"], "aaaaaaaaaa1");

        let removed = remove(&conn, list, b).unwrap().unwrap();
        assert!(wanted(&conn, b).unwrap().is_none());
        let back = restore(&conn, list, &removed).unwrap().unwrap();
        assert_eq!(wanted(&conn, back).unwrap().unwrap().1, Some(found));
        forget_found(&conn, back).unwrap();
        assert_eq!(wanted(&conn, back).unwrap().unwrap().1, None);
    }

    #[test]
    fn the_songs_of_a_source_are_those_of_the_library_and_of_rows() {
        let (conn, _) = half();
        conn.execute("UPDATE songs SET source = 'addon:s', external_id = 'one', artwork_url = 'c' WHERE id = 1", []).unwrap();
        keep_found(&conn, row_of(&conn, "b"), Some(&Outside { id: "two".into(), cover: None, chosen: false })).unwrap();
        let ids = |source| outside_songs(&conn, source).unwrap().into_iter().map(|s| (s.id, s.cover)).collect::<Vec<_>>();
        assert_eq!(ids("s"), [("one".to_string(), Some("c".to_string())), ("two".to_string(), None)]);
        assert_eq!(ids("other").len(), 1);
    }

    #[test]
    fn a_song_the_listener_chose_is_not_replaced_by_a_search() {
        let (conn, list) = half();
        let b = row_of(&conn, "b");
        let song = |id: &str| Outside { id: id.into(), cover: None, chosen: false };
        keep_found(&conn, b, Some(&song("aaaaaaaaaa1"))).unwrap();
        assert!(!choose(&conn, list + 1, b, song("aaaaaaaaaa2")).unwrap(), "a row of another playlist");
        assert!(choose(&conn, list, b, song("aaaaaaaaaa2")).unwrap());
        for found in [Some(&song("aaaaaaaaaa1")), None] {
            keep_found(&conn, b, found).unwrap();
        }
        forget_found(&conn, b).unwrap();
        assert_eq!(wanted(&conn, b).unwrap().unwrap().1, Some(Outside { chosen: true, ..song("aaaaaaaaaa2") }));
    }

    #[test]
    fn rows_never_asked_for_come_before_those_that_were_not_found() {
        let conn = crate::db::open_memory().unwrap();
        let list = import_playlist(&conn, "P", None, None, None, None, None, &["a", "b", "c"].map(line)).unwrap().playlist_id;
        let [a, b, c] = ["a", "b", "c"].map(|title| row_of(&conn, title));
        keep_found(&conn, a, None).unwrap();
        assert_eq!(to_find(&conn, list).unwrap(), (3, vec![b, c, a]));
        keep_found(&conn, b, Some(&Outside { id: "aaaaaaaaaa1".into(), cover: None, chosen: false })).unwrap();
        assert_eq!(to_find(&conn, list).unwrap(), (3, vec![c, a]));
    }

    #[test]
    fn yes_takes_the_song_and_no_never_names_it_again() {
        let (conn, list) = half();
        song(&conn, 9, "B (Remastered 2011)");
        song(&conn, 10, "D (Remastered 2011)");
        let (b, d) = (row_of(&conn, "b"), row_of(&conn, "d"));
        assert!(!answer(&conn, list + 1, b, 9, true).unwrap(), "a row of another playlist");
        assert!(!answer(&conn, list, b, 99, true).unwrap(), "a song that is gone");
        assert!(answer(&conn, list, b, 9, true).unwrap());
        assert!(answer(&conn, list, d, 10, false).unwrap());
        assert_eq!(order(&conn, list), "1 9 2 d");
        assert_eq!(of_playlist(&conn, list).unwrap()[0]["maybe"], Value::Null);
        conn.execute_batch("UPDATE songs SET title = 'D' WHERE id = 10").unwrap();
        assert_eq!(settle(&conn).unwrap(), 0);
    }

    #[test]
    fn the_path_is_kept_beside_the_refused_songs() {
        let conn = crate::db::open_memory().unwrap();
        song(&conn, 1, "Other");
        let list = [ImportSong { file_path: Some("Old/Harbor/7.flac".into()), ..ImportSong::default() }];
        let done = import_playlist(&conn, "P", None, None, None, None, None, &list).unwrap();
        assert_eq!((done.matched, done.unmatched), (0, vec!["Old/Harbor/7.flac".to_string()]));
        let row = row_of(&conn, "7");
        assert!(answer(&conn, done.playlist_id, row, 1, false).unwrap());
        conn.execute_batch("UPDATE songs SET file_path = '/m/Harbor/7.flac'").unwrap();
        assert_eq!(settle(&conn).unwrap(), 0, "it was refused");
        song(&conn, 2, "Low Tide");
        conn.execute_batch("UPDATE songs SET file_path = '/m/x' WHERE id = 1; UPDATE songs SET file_path = '/n/Harbor/7.flac' WHERE id = 2")
            .unwrap();
        assert_eq!(settle(&conn).unwrap(), 1);
    }

    #[test]
    fn adding_removing_and_moving_leave_one_row_at_every_place() {
        let (conn, list) = half();
        song(&conn, 3, "E");
        queries::add_song_to_playlist(&conn, list, 3).unwrap();
        assert_eq!(order(&conn, list), "1 b 2 d 3");
        queries::remove_song_from_playlist(&conn, list, 1).unwrap();
        assert_eq!(order(&conn, list), "b 2 d 3");
        queries::reorder_playlist_songs(&conn, list, &[3, 2], &[]).unwrap();
        assert_eq!(order(&conn, list), "b 3 d 2");
        let (b, d) = (row_of(&conn, "b"), row_of(&conn, "d"));
        queries::reorder_playlist_songs(&conn, list, &[2, 3], &[(b, 1), (d, 3)]).unwrap();
        assert_eq!(order(&conn, list), "2 b 3 d");
        queries::reorder_playlist_songs(&conn, list, &[2, 3], &[(b, 0), (d, 99)]).unwrap();
        assert_eq!(order(&conn, list), "b 2 3 d");
        assert_eq!(remove(&conn, list + 1, b).unwrap(), None);
        assert!(remove(&conn, list, b).unwrap().is_some());
        assert_eq!(order(&conn, list), "2 3 d");
    }

    #[test]
    fn a_removed_row_comes_back_to_its_place() {
        let conn = crate::db::open_memory().unwrap();
        song(&conn, 1, "A");
        song(&conn, 2, "C");
        song(&conn, 3, "E");
        let lines = ["x", "A", "y", "C", "z"].map(line);
        let list = import_playlist(&conn, "P", None, None, None, None, None, &lines).unwrap().playlist_id;
        let other = import_playlist(&conn, "Q", None, None, None, None, None, &lines).unwrap().playlist_id;
        assert_eq!(order(&conn, list), "x 1 y 2 z");
        for (title, without) in [("x", "1 y 2 z"), ("y", "x 1 2 z"), ("z", "x 1 y 2")] {
            let id: i64 = conn
                .query_row("SELECT id FROM playlist_missing WHERE title = ?1 AND playlist_id = ?2", params![title, list], |r| r.get(0))
                .unwrap();
            let row = remove(&conn, list, id).unwrap().unwrap();
            assert_eq!(order(&conn, list), without);
            let new = restore(&conn, list, &row).unwrap().unwrap();
            assert_eq!(order(&conn, list), "x 1 y 2 z");
            assert_eq!(remove(&conn, list, new).unwrap().unwrap(), row, "nothing of the row is lost");
            restore(&conn, list, &row).unwrap().unwrap();
        }
        assert_eq!(order(&conn, other), "x 1 y 2 z", "another playlist is left alone");
    }

    #[test]
    fn start_and_end_wait_with_the_row() {
        let conn = crate::db::open_memory().unwrap();
        let trimmed = ImportSong { trim: (1500, 9000), ..line("A") };
        let list = import_playlist(&conn, "P", None, None, None, None, None, &[trimmed]).unwrap().playlist_id;
        let row = remove(&conn, list, row_of(&conn, "A")).unwrap().unwrap();
        restore(&conn, list, &row).unwrap().unwrap();
        let saved = among(&conn, list, Vec::new()).unwrap();
        assert_eq!((&saved[0]["start_time_ms"], &saved[0]["end_time_ms"]), (&json!(1500), &json!(9000)));
        song(&conn, 1, "A");
        assert_eq!(settle(&conn).unwrap(), 1);
        let trim = conn.query_row("SELECT start_time_ms, end_time_ms FROM playlist_songs", [], |r| Ok((r.get(0)?, r.get(1)?)));
        assert_eq!(trim.unwrap(), (1500i64, 9000i64));
    }

    #[test]
    fn a_row_comes_back_to_a_list_that_changed_meanwhile() {
        let (conn, list) = half();
        song(&conn, 3, "E");
        let b = remove(&conn, list, row_of(&conn, "b")).unwrap().unwrap();
        queries::add_song_to_playlist(&conn, list, 3).unwrap();
        restore(&conn, list, &b).unwrap().unwrap();
        assert_eq!(order(&conn, list), "1 b 2 d 3");

        let d = remove(&conn, list, row_of(&conn, "d")).unwrap().unwrap();
        for id in [1, 2, 3] {
            queries::remove_song_from_playlist(&conn, list, id).unwrap();
        }
        restore(&conn, list, &d).unwrap().unwrap();
        assert_eq!(order(&conn, list), "b d", "the end of a shorter list");

        conn.execute("DELETE FROM playlists WHERE id = ?1", [list]).unwrap();
        assert_eq!(restore(&conn, list, &d).unwrap(), None);
        let left: i64 = conn.query_row("SELECT COUNT(*) FROM playlist_missing", [], |r| r.get(0)).unwrap();
        assert_eq!(left, 0);
    }

    #[test]
    fn a_smart_playlist_takes_no_row() {
        let (conn, list) = half();
        let b = remove(&conn, list, row_of(&conn, "b")).unwrap().unwrap();
        conn.execute(
            "INSERT INTO smart_playlist_definitions (playlist_id, query, created_at, updated_at) VALUES (?1, '{}', 'x', 'x')",
            [list],
        )
        .unwrap();
        assert_eq!(restore(&conn, list, &b).unwrap(), None);
        assert_eq!(order(&conn, list), "1 2 d");
    }

    #[test]
    fn a_refused_song_stays_refused_when_the_row_comes_back() {
        let (conn, list) = half();
        song(&conn, 9, "B (Remastered 2011)");
        let b = row_of(&conn, "b");
        assert!(answer(&conn, list, b, 9, false).unwrap());
        let row = remove(&conn, list, b).unwrap().unwrap();
        assert_eq!(row.refused, [9]);
        let new = restore(&conn, list, &row).unwrap().unwrap();
        let shown = of_playlist(&conn, list).unwrap();
        assert_eq!((&shown[0]["id"], &shown[0]["maybe"]), (&json!(new), &Value::Null));
        conn.execute_batch("UPDATE songs SET title = 'B' WHERE id = 9").unwrap();
        assert_eq!(settle(&conn).unwrap(), 0);
    }

    #[test]
    fn a_song_the_playlist_got_by_hand_ends_the_waiting() {
        let (conn, list) = half();
        song(&conn, 9, "B");
        queries::add_song_to_playlist(&conn, list, 9).unwrap();
        assert_eq!(settle(&conn).unwrap(), 0);
        assert_eq!(order(&conn, list), "1 2 d 9");
    }

    #[test]
    fn the_number_is_told_once() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open_and_migrate(&dir.path().join("a.db")).unwrap();
        import_playlist(&conn, "P", None, None, None, None, None, &[line("A")]).unwrap();
        song(&conn, 1, "A");
        settle_after_change(&conn);
        assert_eq!((take_placed(&conn), take_placed(&conn)), (1, 0));
    }

    /// Starts `work` on a connection of its own while another one holds an open change, `meanwhile`, to the list
    /// "1 b 2 d" (song 3 is in the library only), then lets that one finish. Returns the order after both.
    fn beside(meanwhile: &str, work: fn(&Connection, i64)) -> String {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.db");
        let conn = crate::db::open_and_migrate(&path).unwrap();
        song(&conn, 1, "A");
        song(&conn, 2, "C");
        song(&conn, 3, "E");
        let lines = ["A", "b", "C", "d"].map(line);
        let list = import_playlist(&conn, "P", None, None, None, None, None, &lines).unwrap().playlist_id;
        song(&conn, 9, "B");
        conn.execute_batch("BEGIN IMMEDIATE").unwrap();
        conn.execute_batch(meanwhile).unwrap();
        let other = crate::db::open_and_migrate(&path).unwrap();
        let working = std::thread::spawn(move || work(&other, list));
        std::thread::sleep(std::time::Duration::from_millis(400));
        conn.execute_batch("COMMIT").unwrap();
        working.join().unwrap();
        order(&conn, list)
    }

    const FIRST_GOES: &str = "DELETE FROM playlist_songs WHERE song_id = 1; \
         UPDATE playlist_songs SET position = position - 1; UPDATE playlist_missing SET position = position - 1;";

    #[test]
    fn a_song_is_added_at_the_end_another_connection_left() {
        let order = beside(FIRST_GOES, |conn, list| assert_eq!(queries::add_song_to_playlist(conn, list, 3).unwrap(), 3));
        assert_eq!(order, "b 2 d 3");
    }

    #[test]
    fn a_song_is_removed_from_where_another_connection_left_it() {
        let order = beside(FIRST_GOES, |conn, list| queries::remove_song_from_playlist(conn, list, 2).unwrap());
        assert_eq!(order, "b d");
    }

    #[test]
    fn a_no_given_while_songs_are_placed_counts() {
        let no = "UPDATE playlist_missing SET refused = '9' WHERE title = 'b'";
        assert_eq!(beside(no, |conn, _| assert_eq!(settle(conn).unwrap(), 0)), "1 b 2 d");
        let yes = |conn: &Connection, list: i64| assert!(answer(conn, list, row_of(conn, "b"), 9, true).unwrap());
        assert_eq!(beside(no, yes), "1 9 2 d", "the user's yes is the last word");
    }

    #[test]
    fn fifty_thousand_songs_and_a_thousand_waiting_rows() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open_and_migrate(&dir.path().join("big.db")).unwrap();
        let tx = conn.unchecked_transaction().unwrap();
        for i in 1..=50_000 {
            song(&tx, i, &format!("Song number {i}"));
        }
        tx.commit().unwrap();
        let wanted: Vec<ImportSong> = (0..1_000)
            .map(|i| ImportSong { file_path: Some(format!("E:\\Music\\Old\\w{i}.flac")), ..line(&format!("Waiting number {i}")) })
            .collect();
        let list = import_playlist(&conn, "Big", None, None, None, None, None, &wanted).unwrap().playlist_id;
        let timed = |what: &str, work: &dyn Fn() -> usize| {
            let start = std::time::Instant::now();
            let n = work();
            let took = start.elapsed();
            // past the capture of the test harness, so that the log says how long it took
            use std::io::Write;
            let _ = writeln!(std::io::stderr(), "50,000 songs, 1,000 waiting, {what}: {took:?}");
            assert!(took.as_secs_f64() < 5.0, "{what}: {took:?}");
            n
        };
        assert_eq!(timed("none found", &|| settle(&conn).unwrap()), 0);
        assert_eq!(timed("shown", &|| of_playlist(&conn, list).unwrap().len()), 1_000);
        conn.execute_batch("UPDATE songs SET title = 'Waiting number ' || (id - 1) WHERE id <= 1000").unwrap();
        assert_eq!(timed("all found", &|| settle(&conn).unwrap()), 1_000);
    }
}
