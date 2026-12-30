//! A few covers without the list they belong to, which can be twenty thousand long rows: the first of a playlist, for
//! its picture in the side bar, and some of the whole library, for the ground.

use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, Row, params_from_iter};
use serde_json::{Value, json};
use std::collections::HashSet;

use crate::filter;

/// The window shows three. It may take two of these for the same album, by names it knows from the whole library.
const ENOUGH: usize = 8;

const COLUMNS: &str = "s.id, s.title, s.artist, s.album, s.album_artist, s.album_art_path, s.artwork_url, s.source";
const HAS_COVER: &str = "(s.album_art_path IS NOT NULL OR s.artwork_url IS NOT NULL)";

type Text = Option<String>;

/// The song as the window needs it to show its cover, and whose cover that is.
fn read(row: &Row) -> rusqlite::Result<(Value, String)> {
    let id: i64 = row.get(0)?;
    let [title, artist, album, album_artist, file, address, source]: [Text; 7] = [
        row.get(1)?,
        row.get(2)?,
        row.get(3)?,
        row.get(4)?,
        row.get(5)?,
        row.get(6)?,
        row.get(7)?,
    ];
    let by = album_artist.as_ref().filter(|name| !name.is_empty()).or(artist.as_ref());
    let whose = match album.as_ref().filter(|name| !name.is_empty()) {
        Some(album) => format!("{}\0{album}", by.map_or("", |name| name)),
        None => format!("song {id}"),
    };
    let song = json!({
        "id": id, "title": title, "artist": artist, "album": album, "album_artist": album_artist,
        "album_art_path": file, "artwork_url": address, "source": source,
    });
    Ok((song, whose))
}

/// Covers of songs a playlist waits for, as the source that plays them has them. None while it is switched off.
fn of_waiting(conn: &Connection, playlist_id: i64) -> Result<Vec<Value>> {
    let mut stmt = conn.prepare_cached(
        "SELECT -m.id, m.title, m.artist, m.album, NULL, NULL, json_extract(m.outside, '$.cover'), 'addon:' || a.id \
         FROM playlist_missing m JOIN addons a ON a.enabled = 1 AND a.base_url LIKE 'builtin:%' \
         WHERE m.playlist_id = ?1 AND json_extract(m.outside, '$.cover') IS NOT NULL ORDER BY m.position LIMIT ?2",
    )?;
    let covers = stmt.query_map((playlist_id, ENOUGH as i64), |row| Ok(read(row)?.0))?.collect::<rusqlite::Result<_>>()?;
    Ok(covers)
}

/// Covers of a playlist put together by hand, in its order: those of its own songs first.
pub fn of_playlist(conn: &Connection, playlist_id: i64) -> Result<Vec<Value>> {
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT {COLUMNS} FROM playlist_songs ps JOIN songs s ON s.id = ps.song_id \
         WHERE ps.playlist_id = ?1 AND {HAS_COVER} ORDER BY ps.position"
    ))?;
    let mut rows = stmt.query([playlist_id])?;
    let mut seen = HashSet::new();
    let mut covers = Vec::new();
    while let Some(row) = rows.next()? {
        let (song, whose) = read(row)?;
        if seen.insert(whose) {
            covers.push(song);
            if covers.len() == ENOUGH {
                return Ok(covers);
            }
        }
    }
    covers.extend(of_waiting(conn, playlist_id)?);
    covers.truncate(ENOUGH);
    Ok(covers)
}

/// Up to `most` covers from all over the library, each picture once. The same library gives the same ones, and a song
/// more changes few of them.
pub fn of_library(conn: &Connection, most: usize) -> Result<Vec<Value>> {
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT {COLUMNS} FROM songs s WHERE {HAS_COVER} AND s.missing_since IS NULL \
         GROUP BY COALESCE(NULLIF(s.album_art_path, ''), s.artwork_url) HAVING s.id = MIN(s.id) \
         ORDER BY (s.id * 2654435761) % 4294967296 LIMIT ?1"
    ))?;
    let covers = stmt.query_map([most as i64], |row| Ok(read(row)?.0))?.collect::<rusqlite::Result<_>>()?;
    Ok(covers)
}

/// Covers of a smart playlist, in the order `filter_songs` gives its songs. None if there is no such smart playlist.
pub fn of_smart_playlist(conn: &Connection, playlist_id: i64) -> Result<Option<Vec<Value>>> {
    let rule: Option<String> = conn
        .query_row("SELECT query FROM smart_playlist_definitions WHERE playlist_id = ?1", [playlist_id], |r| r.get(0))
        .optional()?;
    let Some(rule) = rule else { return Ok(None) };
    let (expr, quoted_tags) = filter::parse(&rule)?;
    filter::sql::register_functions(conn)?;
    let compiled = filter::sql::compile(&expr, &quoted_tags);
    let mut found = conn
        .prepare(&format!(
            "SELECT s.id, s.title FROM songs s LEFT JOIN aurora_ext ae ON ae.song_id = s.id \
             WHERE ({}) AND {HAS_COVER}",
            compiled.where_sql
        ))?
        .query_map(params_from_iter(compiled.params.iter()), |r| Ok((r.get::<_, String>(1)?.to_lowercase(), r.get(0)?)))?
        .collect::<rusqlite::Result<Vec<(String, i64)>>>()?;
    found.sort_unstable();

    let mut one = conn.prepare_cached(&format!("SELECT {COLUMNS} FROM songs s WHERE s.id = ?1"))?;
    let mut seen = HashSet::new();
    let mut covers = Vec::new();
    for (_, id) in found {
        let (song, whose) = one.query_row([id], read)?;
        if seen.insert(whose) {
            covers.push(song);
            if covers.len() == ENOUGH {
                break;
            }
        }
    }
    Ok(Some(covers))
}
