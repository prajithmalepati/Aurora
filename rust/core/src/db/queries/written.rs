//! Long lists of songs, written as JSON while SQLite gives the rows. With a tree of values in between, a list of
//! 14,000 songs took three times as long. The same fields as `song_to_json` and `song_to_playlist_json` give.

use std::collections::HashMap;
use std::ops::Range;

use rusqlite::{Connection, Row};
use serde::Serialize;
use serde::de::IgnoredAny;

use super::{Result, col, filter, pl_col};

/// Songs as the text of a JSON array.
pub struct Written {
    pub json: Vec<u8>,
    pub count: usize,
}

/// Whose row it is, which decides what follows the fields all have.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum Kind {
    Library,
    /// as `Library`, with the names of its playlists among its tags, all in lower case and sorted
    Filtered,
    Playlist,
}

fn value(out: &mut Vec<u8>, of: impl Serialize) {
    serde_json::to_writer(out, &of).expect("nothing can go wrong writing plain values to memory");
}

fn field(out: &mut Vec<u8>, name: &str, of: impl Serialize) {
    key(out, name);
    value(out, of);
}

fn key(out: &mut Vec<u8>, name: &str) {
    out.push(if out.last() == Some(&b'{') { b' ' } else { b',' });
    out.push(b'"');
    out.extend_from_slice(name.as_bytes());
    out.extend_from_slice(b"\":");
}

/// A list that is kept as JSON: passed on as it is, or null where it cannot be read.
fn kept_json(out: &mut Vec<u8>, name: &str, text: Option<&str>) {
    let good = text.filter(|text| serde_json::from_str::<IgnoredAny>(text).is_ok());
    key(out, name);
    out.extend_from_slice(good.unwrap_or("null").as_bytes());
}

#[derive(Serialize)]
struct List<'a> {
    id: i64,
    name: &'a str,
}

fn tags_of(csv: Option<&str>) -> Vec<&str> {
    let mut tags = Vec::new();
    for tag in csv.unwrap_or_default().split(',').map(str::trim) {
        if !tag.is_empty() && !tags.contains(&tag) {
            tags.push(tag);
        }
    }
    tags
}

fn lists_of(csv: Option<&str>) -> Vec<List<'_>> {
    let mut lists: Vec<List> = Vec::new();
    for item in csv.unwrap_or_default().split(',') {
        let Some((id, name)) = item.split_once(':') else { continue };
        let Ok(id) = id.trim().parse() else { continue };
        if !lists.iter().any(|list| list.id == id) {
            lists.push(List { id, name: name.trim() });
        }
    }
    lists
}

pub(super) fn write_song(out: &mut Vec<u8>, row: &Row, kind: Kind) -> rusqlite::Result<()> {
    let text = |i: usize| -> rusqlite::Result<Option<&str>> { Ok(row.get_ref(i)?.as_str_or_null()?) };
    let sure = |i: usize| -> rusqlite::Result<&str> { Ok(row.get_ref(i)?.as_str()?) };
    let whole = |i: usize| row.get::<_, Option<i64>>(i);
    let real = |i: usize| row.get::<_, Option<f64>>(i);

    out.push(b'{');
    field(out, "id", row.get::<_, i64>(col::ID)?);
    field(out, "title", sure(col::TITLE)?);
    field(out, "artist", sure(col::ARTIST)?);
    field(out, "album", text(col::ALBUM)?);
    kept_json(out, "artists", text(col::ARTISTS)?);
    kept_json(out, "featured_artists", text(col::FEATURED_ARTISTS)?);
    field(out, "duration", whole(col::DURATION)?);
    field(out, "file_path", text(col::FILE_PATH)?);
    field(out, "file_format", text(col::FILE_FORMAT)?);
    field(out, "album_art_path", text(col::ALBUM_ART_PATH)?.filter(|path| !path.is_empty()));
    field(out, "source", sure(col::SOURCE)?);
    field(out, "bitrate", whole(col::BITRATE)?);
    field(out, "sample_rate", whole(col::SAMPLE_RATE)?);
    field(out, "bit_depth", whole(col::BIT_DEPTH)?);
    field(out, "file_size", whole(col::FILE_SIZE)?);
    field(out, "dominant_color", text(col::DOMINANT_COLOR)?);
    field(out, "dominant_color_2", text(col::DOMINANT_COLOR_2)?);
    field(out, "replaygain_track_gain", real(col::REPLAYGAIN_TRACK_GAIN)?);
    field(out, "replaygain_track_peak", real(col::REPLAYGAIN_TRACK_PEAK)?);
    field(out, "replaygain_album_gain", real(col::REPLAYGAIN_ALBUM_GAIN)?);
    field(out, "replaygain_album_peak", real(col::REPLAYGAIN_ALBUM_PEAK)?);
    field(out, "stream_url", text(col::STREAM_URL)?);
    field(out, "stream_url_expires_at", text(col::STREAM_URL_EXPIRES_AT)?);
    field(out, "artwork_url", text(col::ARTWORK_URL)?);

    let tags = tags_of(text(col::TAGS)?);
    let lists = if kind == Kind::Playlist { Vec::new() } else { lists_of(text(col::PLAYLISTS)?) };
    if kind == Kind::Filtered {
        let names = tags.iter().copied().chain(lists.iter().map(|list| list.name));
        let mut all: Vec<String> = names.filter(|name| !name.is_empty()).map(str::to_lowercase).collect();
        all.sort_unstable();
        all.dedup();
        field(out, "tags", all);
    } else {
        field(out, "tags", tags);
    }
    field(out, "playlists", lists);
    let later = if kind == Kind::Playlist {
        field(out, "created_at", "");
        field(out, "updated_at", "");
        field(out, "start_time_ms", row.get::<_, i64>(pl_col::START_TIME_MS)?);
        field(out, "end_time_ms", row.get::<_, i64>(pl_col::END_TIME_MS)?);
        field(out, "position", row.get::<_, i64>(pl_col::POSITION)?);
        pl_col::V21_FIELDS
    } else {
        field(out, "created_at", sure(col::CREATED_AT)?);
        field(out, "updated_at", sure(col::UPDATED_AT)?);
        field(out, "start_time_ms", 0);
        field(out, "end_time_ms", 0);
        field(out, "position", ());
        col::V21_FIELDS
    };
    // as `push_v21_fields`
    field(out, "year", whole(later)?);
    field(out, "genre", text(later + 1)?);
    field(out, "track_number", whole(later + 2)?);
    field(out, "disc_number", whole(later + 3)?);
    field(out, "album_artist", text(later + 4)?);
    field(out, "play_count", row.get::<_, i64>(later + 5)?);
    field(out, "last_played_at", text(later + 6)?);
    if row.get::<_, bool>(later + 7)? {
        field(out, "edited", true);
    }
    if row.get::<_, bool>(later + 8)? {
        field(out, "missing", true);
    }
    out.push(b'}');
    Ok(())
}

/// The array of these parts of `all`, in this order.
fn array(all: &[u8], parts: impl Iterator<Item = Range<usize>>) -> Written {
    let mut json = Vec::with_capacity(all.len() + 2);
    let mut count = 0;
    json.push(b'[');
    for part in parts {
        if count > 0 {
            json.push(b',');
        }
        json.extend_from_slice(&all[part]);
        count += 1;
    }
    json.push(b']');
    Written { json, count }
}

/// All songs that match `query`, in the order of their titles: lower case by Unicode's rules, then id.
pub fn filter_songs_written(conn: &Connection, query: &str) -> Result<Written> {
    let (expr, quoted_tags) = filter::parse(query)?;
    filter::sql::register_functions(conn)?;
    let compiled = filter::sql::compile(&expr, &quoted_tags);
    let mut stmt =
        conn.prepare(&format!("{} WHERE {} GROUP BY s.id", super::filter_select(), compiled.where_sql))?;
    let mut rows = stmt.query(rusqlite::params_from_iter(compiled.params.iter()))?;
    let mut all = Vec::new();
    let mut parts = Vec::new();
    while let Some(row) = rows.next()? {
        let begins = all.len();
        write_song(&mut all, row, Kind::Filtered)?;
        parts.push((row.get_ref(col::TITLE)?.as_str()?.to_lowercase(), begins..all.len()));
    }
    parts.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(array(&all, parts.into_iter().map(|(_, part)| part)))
}

/// As `get_songs_by_ids`.
pub fn songs_by_ids_written(conn: &Connection, ids: &[i64]) -> Result<Written> {
    let mut all = Vec::new();
    let mut parts = HashMap::with_capacity(ids.len());
    for chunk in ids.chunks(900) {
        let mut stmt = conn.prepare(&super::by_ids_sql(chunk.len()))?;
        let mut rows = stmt.query(rusqlite::params_from_iter(chunk))?;
        while let Some(row) = rows.next()? {
            let begins = all.len();
            write_song(&mut all, row, Kind::Library)?;
            parts.insert(row.get::<_, i64>(col::ID)?, begins..all.len());
        }
    }
    Ok(array(&all, ids.iter().filter_map(|id| parts.get(id).cloned())))
}

/// As `get_playlist`: what is said about the list, and apart from it its songs.
pub fn playlist_written(
    conn: &Connection,
    playlist_id: i64,
) -> Result<Option<(serde_json::Map<String, serde_json::Value>, Written)>> {
    let Some(mut head) = super::playlist_head(conn, playlist_id)? else { return Ok(None) };
    let mut stmt = conn.prepare(&super::playlist_songs_sql())?;
    let mut rows = stmt.query([playlist_id])?;
    let mut json = vec![b'['];
    let mut count = 0;
    while let Some(row) = rows.next()? {
        if count > 0 {
            json.push(b',');
        }
        write_song(&mut json, row, Kind::Playlist)?;
        count += 1;
    }
    json.push(b']');
    head.insert("song_count".into(), count.into());
    Ok(Some((head, Written { json, count })))
}

impl Written {
    /// The songs as one more field, `songs`, of an object that has others.
    pub fn within(self, head: &serde_json::Map<String, serde_json::Value>) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.json.len() + 1024);
        value(&mut out, head);
        out.pop();
        key(&mut out, "songs");
        out.extend_from_slice(&self.json);
        out.push(b'}');
        out
    }
}
