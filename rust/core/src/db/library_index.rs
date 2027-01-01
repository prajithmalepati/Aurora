//! The whole library as columns: what the Mix wall filters in the window.
//!
//! Read-only: five queries in one read transaction, none per song.

use std::collections::{BTreeMap, HashSet};

use rusqlite::{Connection, Result, Row};
use serde::Serialize;

use crate::genres;

#[derive(Debug, Default, Serialize)]
pub struct LibraryIndex {
    pub songs: SongColumns,
    pub tags: Vec<Named>,
    pub playlists: Vec<Named>,
    /// Genres of these songs, in small letters, that are another one in another language or spelling, and that one.
    pub genres: BTreeMap<String, String>,
}

/// One entry per song that is not missing, in id order. `None` is unknown.
#[derive(Debug, Default, Serialize)]
pub struct SongColumns {
    pub id: Vec<i64>,
    pub title: Vec<Option<String>>,
    pub artist: Vec<Option<String>>,
    pub album: Vec<Option<String>>,
    pub album_artist: Vec<Option<String>>,
    pub year: Vec<Option<i64>>,
    pub genre: Vec<Option<String>>,
    /// Seconds.
    pub duration: Vec<Option<i64>>,
    pub art: Vec<Option<String>>,
    pub artwork_url: Vec<Option<String>>,
    pub source: Vec<Option<String>>,
    pub color: Vec<Option<String>>,
    pub disc: Vec<Option<i64>>,
    pub track: Vec<Option<i64>>,
    pub tags: Vec<Vec<i64>>,
    pub playlists: Vec<Vec<i64>>,
}

#[derive(Debug, Serialize)]
pub struct Named {
    pub id: i64,
    pub name: String,
}

const SONGS: &str = "SELECT id, NULLIF(title, ''), NULLIF(artist, ''), NULLIF(album, ''), \
     NULLIF(album_artist, ''), NULLIF(CAST(year AS INTEGER), 0), NULLIF(genre, ''), CAST(duration AS INTEGER), \
     NULLIF(album_art_path, ''), NULLIF(artwork_url, ''), NULLIF(source, ''), \
     NULLIF(dominant_color, ''), NULLIF(CAST(disc_number AS INTEGER), 0), \
     NULLIF(CAST(track_number AS INTEGER), 0) \
     FROM songs WHERE missing_since IS NULL ORDER BY id";

pub fn library_index(conn: &Connection) -> Result<LibraryIndex> {
    // Dropped without a commit: nothing is written, all reads see one snapshot.
    #[expect(clippy::disallowed_methods, reason = "it only reads")]
    let tx = conn.unchecked_transaction()?;
    let mut songs = read_songs(&tx)?;
    songs.tags = read_links(
        &tx,
        "SELECT song_id, tag_id FROM song_tags ORDER BY song_id, tag_id",
        &songs.id,
    )?;
    songs.playlists = read_links(
        &tx,
        "SELECT song_id, playlist_id FROM playlist_songs ORDER BY song_id, playlist_id",
        &songs.id,
    )?;
    Ok(LibraryIndex {
        tags: read_named(&tx, "SELECT id, name FROM tags ORDER BY name, id")?,
        playlists: read_named(&tx, "SELECT id, name FROM playlists ORDER BY name, id")?,
        genres: called_otherwise(&songs.genre),
        songs,
    })
}

fn called_otherwise(texts: &[Option<String>]) -> BTreeMap<String, String> {
    let texts: HashSet<&str> = texts.iter().flatten().map(String::as_str).collect();
    let genres = texts.into_iter().flat_map(genres::split).map(|genre| (genre.to_lowercase(), genres::one_name(genre)));
    genres.filter(|(genre, one)| genre != one).collect()
}

fn read_songs(conn: &Connection) -> Result<SongColumns> {
    let mut out = SongColumns::default();
    let mut stmt = conn.prepare(SONGS)?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        push_song(&mut out, row)?;
    }
    Ok(out)
}

fn push_song(out: &mut SongColumns, row: &Row) -> Result<()> {
    out.id.push(row.get(0)?);
    out.title.push(row.get(1)?);
    out.artist.push(row.get(2)?);
    out.album.push(row.get(3)?);
    out.album_artist.push(row.get(4)?);
    out.year.push(row.get(5)?);
    out.genre.push(row.get(6)?);
    out.duration.push(row.get(7)?);
    out.art.push(row.get(8)?);
    out.artwork_url.push(row.get(9)?);
    out.source.push(row.get(10)?);
    out.color.push(row.get(11)?);
    out.disc.push(row.get(12)?);
    out.track.push(row.get(13)?);
    Ok(())
}

/// Group `(song_id, other_id)` rows, sorted by song, into one list per entry of
/// `ids` (ascending). Rows of songs that are not listed are skipped.
fn read_links(conn: &Connection, sql: &str, ids: &[i64]) -> Result<Vec<Vec<i64>>> {
    let mut lists = vec![Vec::new(); ids.len()];
    let mut stmt = conn.prepare(sql)?;
    let mut rows = stmt.query([])?;
    let mut at = 0;
    while let Some(row) = rows.next()? {
        let song: i64 = row.get(0)?;
        while at < ids.len() && ids[at] < song {
            at += 1;
        }
        if ids.get(at) == Some(&song) {
            lists[at].push(row.get(1)?);
        }
    }
    Ok(lists)
}

fn read_named(conn: &Connection, sql: &str) -> Result<Vec<Named>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map([], |row| {
        Ok(Named {
            id: row.get(0)?,
            name: row.get(1)?,
        })
    })?;
    rows.collect()
}
