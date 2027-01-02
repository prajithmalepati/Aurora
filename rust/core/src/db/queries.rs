//! Database query functions.
//!
//! All functions take a `&Connection` and return typed results.
//! No HTTP dependencies — pure DB access.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use anyhow::Result;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior};

use crate::db::search::Found;
use crate::filter;
use crate::scanner::artists::cut;
use crate::serializer;

// ── Song queries ──────────────────────────────────────────────────────────

/// Base SELECT for songs with GROUP_CONCAT tags + playlists.
const SONG_SELECT: &str = r#"
SELECT
    s.id, s.title, s.artist, s.album, s.duration,
    s.file_path, s.file_format, s.album_art_path, s.source,
    s.bitrate, s.sample_rate, s.bit_depth, s.file_size,
    s.waveform_peaks, s.dominant_color, s.dominant_color_2,
    s.replaygain_track_gain, s.replaygain_track_peak,
    s.replaygain_album_gain, s.replaygain_album_peak,
    s.artists, s.featured_artists,
    s.stream_url, s.stream_url_expires_at, s.artwork_url,
    GROUP_CONCAT(DISTINCT t.name) AS tags,
    GROUP_CONCAT(DISTINCT p.id || ':' || replace(p.name, ',', char(31))) AS playlists,
    s.created_at, s.updated_at,
    s.year, s.genre, s.track_number, s.disc_number, s.album_artist,
    COALESCE((SELECT x.play_count FROM aurora_ext x WHERE x.song_id = s.id), 0) AS play_count,
    (SELECT x.last_played_at FROM aurora_ext x WHERE x.song_id = s.id) AS last_played_at,
    s.user_edits IS NOT NULL AS edited,
    CASE WHEN s.missing_since IS NULL THEN 0 WHEN s.missing_since = 'heard' THEN s.external_id ELSE 1 END AS missing
FROM songs s
LEFT JOIN song_tags st ON s.id = st.song_id
LEFT JOIN tags t ON st.tag_id = t.id
LEFT JOIN playlist_songs ps ON s.id = ps.song_id
LEFT JOIN playlists p ON ps.playlist_id = p.id
"#;

/// `SONG_SELECT` for lists, which do not send the peaks: without them a row is small, and a long list does not carry
/// ten kilobytes a song through SQLite and into memory to throw it away.
fn list_select() -> String {
    SONG_SELECT.replacen("s.waveform_peaks,", "NULL,", 1)
}

const COUNT_SONGS: &str = "SELECT COUNT(*) AS total FROM songs s";

/// Allowed sort fields → SQL expressions.
fn sort_column(sort: &str) -> &'static str {
    match sort {
        "title" => "s.title COLLATE NOCASE",
        "artist" => "s.artist COLLATE NOCASE",
        "album" => "s.album COLLATE NOCASE",
        "duration" => "s.duration",
        "created_at" => "s.created_at",
        "file_format" => "s.file_format COLLATE NOCASE",
        "year" => "s.year",
        "play_count" => "play_count",
        "last_played_at" => "julianday(last_played_at)",
        _ => "s.title COLLATE NOCASE",
    }
}

/// Row index constants for the SONG_SELECT columns.
/// These MUST match the column order in SONG_SELECT exactly.
mod col {
    pub(crate) const ID: usize = 0;
    pub(crate) const TITLE: usize = 1;
    pub(crate) const ARTIST: usize = 2;
    pub(crate) const ALBUM: usize = 3;
    pub(crate) const DURATION: usize = 4;
    pub(crate) const FILE_PATH: usize = 5;
    pub(crate) const FILE_FORMAT: usize = 6;
    pub(crate) const ALBUM_ART_PATH: usize = 7;
    pub(crate) const SOURCE: usize = 8;
    pub(crate) const BITRATE: usize = 9;
    pub(crate) const SAMPLE_RATE: usize = 10;
    pub(crate) const BIT_DEPTH: usize = 11;
    pub(crate) const FILE_SIZE: usize = 12;
    pub(crate) const WAVEFORM_PEAKS: usize = 13;
    pub(crate) const DOMINANT_COLOR: usize = 14;
    pub(crate) const DOMINANT_COLOR_2: usize = 15;
    pub(crate) const REPLAYGAIN_TRACK_GAIN: usize = 16;
    pub(crate) const REPLAYGAIN_TRACK_PEAK: usize = 17;
    pub(crate) const REPLAYGAIN_ALBUM_GAIN: usize = 18;
    pub(crate) const REPLAYGAIN_ALBUM_PEAK: usize = 19;
    pub(crate) const ARTISTS: usize = 20;
    pub(crate) const FEATURED_ARTISTS: usize = 21;
    pub(crate) const STREAM_URL: usize = 22;
    pub(crate) const STREAM_URL_EXPIRES_AT: usize = 23;
    pub(crate) const ARTWORK_URL: usize = 24;
    pub(crate) const TAGS: usize = 25;
    pub(crate) const PLAYLISTS: usize = 26;
    pub(crate) const CREATED_AT: usize = 27;
    pub(crate) const UPDATED_AT: usize = 28;
    /// First of the v2.1 fields appended by `push_v21_fields`.
    pub(crate) const V21_FIELDS: usize = 29;
}

/// What the `missing` column of a song says.
enum Standing<'a> {
    Here,
    /// its file is gone, or its server no longer has it
    Gone,
    /// it was heard from outside and never was in the library; its source knows it by this
    Heard(&'a str),
}

impl<'a> Standing<'a> {
    fn read(row: &'a rusqlite::Row, at: usize) -> rusqlite::Result<Self> {
        Ok(match row.get_ref(at)? {
            ValueRef::Text(id) => Self::Heard(std::str::from_utf8(id).unwrap_or_default()),
            ValueRef::Integer(1) => Self::Gone,
            _ => Self::Here,
        })
    }
}

/// `missing_since` of a song that was played from a source and never added: the history keeps it, and everything that
/// shows the library leaves it out, as it does a song whose file is gone.
pub const ONLY_HEARD: &str = "heard";

/// Append the v2.1 song fields (tag metadata and play stats), selected as the
/// last nine columns of SONG_SELECT / PLAYLIST_SONG_SELECT from `first`.
fn push_v21_fields(
    mut song: serde_json::Value,
    row: &rusqlite::Row,
    first: usize,
) -> rusqlite::Result<serde_json::Value> {
    if let Some(obj) = song.as_object_mut() {
        obj.insert("year".into(), row.get::<_, Option<i64>>(first)?.into());
        obj.insert("genre".into(), row.get::<_, Option<String>>(first + 1)?.into());
        obj.insert("track_number".into(), row.get::<_, Option<i64>>(first + 2)?.into());
        obj.insert("disc_number".into(), row.get::<_, Option<i64>>(first + 3)?.into());
        obj.insert("album_artist".into(), row.get::<_, Option<String>>(first + 4)?.into());
        obj.insert("play_count".into(), row.get::<_, i64>(first + 5)?.into());
        obj.insert("last_played_at".into(), row.get::<_, Option<String>>(first + 6)?.into());
        // there only when something was typed for this song
        if row.get::<_, bool>(first + 7)? {
            obj.insert("edited".into(), true.into());
        }
        // nothing for most
        match Standing::read(row, first + 8)? {
            Standing::Here => {}
            Standing::Gone => {
                obj.insert("missing".into(), true.into());
            }
            Standing::Heard(id) => {
                obj.insert("guest".into(), true.into());
                obj.insert("external_id".into(), id.into());
            }
        }
    }
    Ok(song)
}

/// Serialize a rusqlite Row into the canonical song JSON.
fn row_to_song(row: &rusqlite::Row, include_peaks: bool) -> rusqlite::Result<serde_json::Value> {
    let song = serializer::song_to_json(
        row.get(col::ID)?,
        row.get::<_, String>(col::TITLE)?.as_str(),
        row.get::<_, String>(col::ARTIST)?.as_str(),
        row.get::<_, Option<String>>(col::ALBUM)?.as_deref(),
        row.get(col::DURATION)?,
        row.get::<_, Option<String>>(col::FILE_PATH)?.as_deref(),
        row.get::<_, Option<String>>(col::FILE_FORMAT)?.as_deref(),
        row.get::<_, Option<String>>(col::ALBUM_ART_PATH)?
            .as_deref(),
        row.get::<_, String>(col::SOURCE)?.as_str(),
        row.get(col::BITRATE)?,
        row.get(col::SAMPLE_RATE)?,
        row.get(col::BIT_DEPTH)?,
        row.get(col::FILE_SIZE)?,
        row.get::<_, Option<String>>(col::WAVEFORM_PEAKS)?
            .as_deref(),
        row.get::<_, Option<String>>(col::DOMINANT_COLOR)?
            .as_deref(),
        row.get::<_, Option<String>>(col::DOMINANT_COLOR_2)?
            .as_deref(),
        row.get(col::REPLAYGAIN_TRACK_GAIN)?,
        row.get(col::REPLAYGAIN_TRACK_PEAK)?,
        row.get(col::REPLAYGAIN_ALBUM_GAIN)?,
        row.get(col::REPLAYGAIN_ALBUM_PEAK)?,
        row.get::<_, Option<String>>(col::ARTISTS)?.as_deref(),
        row.get::<_, Option<String>>(col::FEATURED_ARTISTS)?
            .as_deref(),
        row.get::<_, Option<String>>(col::STREAM_URL)?.as_deref(),
        row.get::<_, Option<String>>(col::STREAM_URL_EXPIRES_AT)?
            .as_deref(),
        row.get::<_, Option<String>>(col::ARTWORK_URL)?.as_deref(),
        row.get::<_, Option<String>>(col::TAGS)?.as_deref(),
        row.get::<_, Option<String>>(col::PLAYLISTS)?.as_deref(),
        row.get::<_, String>(col::CREATED_AT)?.as_str(),
        row.get::<_, String>(col::UPDATED_AT)?.as_str(),
        include_peaks,
    );
    push_v21_fields(song, row, col::V21_FIELDS)
}

type SqlParams = Vec<Box<dyn rusqlite::types::ToSql>>;

/// The WHERE clause of the song list, and its parameters. Here `search` is looked for letter by letter, which is only
/// for signs; words go through [`super::search`].
fn list_filter(search: Option<&str>, source: Option<&str>) -> (String, SqlParams) {
    // Build WHERE clause dynamically
    let mut conditions: Vec<String> = vec!["s.missing_since IS NULL".to_string()];
    let mut params: SqlParams = Vec::new();

    if let Some(q) = search.filter(|q| !q.is_ascii()) {
        // LIKE knows the capitals of A to Z only. The two small sigmas are one letter.
        let has = ["title", "album", "artist", "artists", "featured_artists"]
            .map(|column| format!("instr(replace(aurora_lower(s.{column}), 'ς', 'σ'), ?) > 0"));
        conditions.push(format!("({})", has.join(" OR ")));
        let lowered = q.to_lowercase().replace('ς', "σ");
        params.extend(has.iter().map(|_| Box::new(lowered.clone()) as Box<dyn rusqlite::types::ToSql>));
    } else if let Some(q) = search {
        let escaped = q.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
        let pattern = format!("%{}%", escaped);
        conditions.push("(s.title LIKE ? ESCAPE '\\' OR s.album LIKE ? ESCAPE '\\' OR s.artist LIKE ? ESCAPE '\\' OR s.artists LIKE ? ESCAPE '\\' OR s.featured_artists LIKE ? ESCAPE '\\')".to_string());
        params.push(Box::new(pattern.clone()));
        params.push(Box::new(pattern.clone()));
        params.push(Box::new(pattern.clone()));
        params.push(Box::new(pattern.clone()));
        params.push(Box::new(pattern));
    }

    if let Some(src) = source {
        if src == "offline" {
            conditions.push("(s.source IN ('local_scan', 'manual'))".to_string());
        } else if src.starts_with("addon:") || src.starts_with("server:") {
            conditions.push("s.source = ?".to_string());
            params.push(Box::new(src.to_string()));
        }
    }

    (format!(" WHERE {}", conditions.join(" AND ")), params)
}

/// The ids of the whole list `list_songs` pages through, in the same order.
pub fn list_song_ids(
    conn: &Connection,
    search: Option<&str>,
    source: Option<&str>,
    sort: &str,
    order: &str,
) -> Result<Vec<i64>> {
    match found(conn, search, source)? {
        Some(found) if sort == BEST_FIRST => Ok(found.ids),
        Some(found) => ids_in_order(conn, one_of(&found.ids), sort, order, -1, 0),
        None => ids_in_order(conn, list_filter(search, source), sort, order, -1, 0),
    }
}

/// The order of a search by how well each song fits. Without a search it is by title.
pub const BEST_FIRST: &str = "match";

/// The songs a search means; None where nothing is searched for, or only signs.
fn found(conn: &Connection, search: Option<&str>, source: Option<&str>) -> Result<Option<Found>> {
    let Some(typed) = search else { return Ok(None) };
    let (filter, params) = list_filter(None, source);
    let params: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();
    super::search::find(conn, &filter, &params, typed)
}

fn one_of(ids: &[i64]) -> (String, SqlParams) {
    (" WHERE s.id IN (SELECT value FROM json_each(?))".to_string(), vec![Box::new(serde_json::json!(ids).to_string())])
}

/// The ids of the songs that pass `filter`, sorted, from `offset` on; a negative `limit` is all of them.
/// Only what is sorted by is read, so that a page does not cost the whole library's rows.
fn ids_in_order(
    conn: &Connection,
    (where_clause, mut params): (String, SqlParams),
    sort: &str,
    order: &str,
    limit: i64,
    offset: i64,
) -> Result<Vec<i64>> {
    let order_str = if order == "desc" { "DESC" } else { "ASC" };
    // no LIMIT at all for the whole list: SQLite sorts that faster than "LIMIT -1", by a third in a large library
    let window = if limit >= 0 { " LIMIT ? OFFSET ?" } else { "" };
    // the two play stats are columns of their own only so that they can be sorted by
    let sql = format!(
        "SELECT s.id, \
         COALESCE((SELECT x.play_count FROM aurora_ext x WHERE x.song_id = s.id), 0) AS play_count, \
         (SELECT x.last_played_at FROM aurora_ext x WHERE x.song_id = s.id) AS last_played_at \
         FROM songs s{where_clause} ORDER BY {} {order_str}, s.id ASC{window}",
        sort_column(sort),
    );
    if limit >= 0 {
        params.push(Box::new(limit));
        params.push(Box::new(offset));
    }
    let mut stmt = conn.prepare(&sql)?;
    let ids = stmt.query_map(
        rusqlite::params_from_iter(params.iter().map(|p| p.as_ref())),
        |row| row.get(0),
    )?;
    Ok(ids.collect::<rusqlite::Result<_>>()?)
}

/// List songs with optional search, source filter, sort, limit, offset.
/// Returns `(songs_json, total_count)`.
///
/// `source` filter values:
/// - `"offline"` => `source IN ('local_scan','manual')`
/// - `"addon:<id>"`, `"server:<id>"` => exact source match
/// - `None` => no source filter (all songs)
pub fn list_songs(
    conn: &Connection,
    search: Option<&str>,
    source: Option<&str>,
    sort: &str,
    order: &str,
    limit: i64,
    offset: i64,
) -> Result<(Vec<serde_json::Value>, i64)> {
    let page = list_page(conn, search, source, sort, order, limit, offset)?;
    Ok((page.songs, page.total))
}

/// A page of the song list. In a search, a song found by its words has the `line` that was meant.
pub struct ListPage {
    pub songs: Vec<serde_json::Value>,
    pub total: i64,
    /// nothing is written as it was typed; these are close
    pub near: bool,
}

/// [`list_songs`], and what is to be said about a search.
pub fn list_page(
    conn: &Connection,
    search: Option<&str>,
    source: Option<&str>,
    sort: &str,
    order: &str,
    limit: i64,
    offset: i64,
) -> Result<ListPage> {
    if let Some(found) = found(conn, search, source)? {
        let ids = if sort == BEST_FIRST {
            let skip = usize::try_from(offset).unwrap_or(0);
            found.ids.iter().skip(skip).take(usize::try_from(limit).unwrap_or(usize::MAX)).copied().collect()
        } else {
            ids_in_order(conn, one_of(&found.ids), sort, order, limit, offset)?
        };
        let mut songs = get_songs_by_ids(conn, &ids)?;
        for song in &mut songs {
            if let Some(line) = song["id"].as_i64().and_then(|id| found.lines.get(&id)) {
                song["line"] = line.as_str().into();
            }
        }
        return Ok(ListPage { songs, total: found.ids.len() as i64, near: found.near });
    }
    let (where_clause, params) = list_filter(search, source);

    // Count query
    let count_sql = format!("{COUNT_SONGS}{where_clause}");
    let total: i64 = conn.query_row(
        &count_sql,
        rusqlite::params_from_iter(params.iter().map(|p| p.as_ref())),
        |row| row.get(0),
    )?;

    // the page's ids first: joining tags and playlists before the window would do it for every song of the library
    let ids = ids_in_order(conn, (where_clause, params), sort, order, limit, offset)?;

    Ok(ListPage { songs: get_songs_by_ids(conn, &ids)?, total, near: false })
}

/// Get a single song by ID (with waveform_peaks).
pub fn get_song(conn: &Connection, song_id: i64) -> Result<Option<serde_json::Value>> {
    let sql = format!("{SONG_SELECT} WHERE s.id = ?1 GROUP BY s.id");
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query_map([song_id], |row| row_to_song(row, true))?;
    match rows.next() {
        Some(r) => Ok(Some(r?)),
        None => Ok(None),
    }
}

/// Fetch songs by id with one query per chunk of ids (not one per id).
/// Output follows `ids` order, one entry per input id that exists; unknown
/// ids are skipped. Songs are serialized as in `list_songs` (no waveform peaks).
pub fn get_songs_by_ids(conn: &Connection, ids: &[i64]) -> Result<Vec<serde_json::Value>> {
    let mut by_id: std::collections::HashMap<i64, serde_json::Value> =
        std::collections::HashMap::with_capacity(ids.len());
    for chunk in ids.chunks(900) {
        let sql = by_ids_sql(chunk.len());
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(chunk.iter()), |row| {
            Ok((row.get::<_, i64>(col::ID)?, row_to_song(row, false)?))
        })?;
        for r in rows {
            let (id, song) = r?;
            by_id.insert(id, song);
        }
    }
    // each is handed over; one that is asked for twice is copied
    let mut left = std::collections::HashMap::with_capacity(ids.len());
    for id in ids {
        *left.entry(*id).or_insert(0) += 1;
    }
    let mut take = |id: &i64| {
        let times = left.get_mut(id)?;
        *times -= 1;
        if *times == 0 { by_id.remove(id) } else { by_id.get(id).cloned() }
    };
    Ok(ids.iter().filter_map(&mut take).collect())
}

fn by_ids_sql(count: usize) -> String {
    let placeholders = vec!["?"; count].join(",");
    format!("{} WHERE s.id IN ({placeholders}) GROUP BY s.id", list_select())
}

/// Get just the file_path for a song (for stream/bleed-thumb).
pub fn get_song_file_path(conn: &Connection, song_id: i64) -> Result<Option<Option<String>>> {
    // Returns Some(Some(path)) if song exists and has path,
    // Some(None) if song exists but no path, None if song not found.
    let mut stmt = conn.prepare("SELECT file_path FROM songs WHERE id = ?1")?;
    let mut rows = stmt.query_map([song_id], |row| row.get::<_, Option<String>>(0))?;
    match rows.next() {
        Some(r) => Ok(Some(r?)),
        None => Ok(None),
    }
}

/// Create a song. Returns `(id, song_json)`.
pub fn create_song(
    conn: &Connection,
    title: &str,
    artist: &str,
    album: Option<&str>,
    duration: Option<i64>,
    file_path: Option<&str>,
) -> Result<i64> {
    let now = chrono_now();
    match conn.execute(
        "INSERT INTO songs (title, artist, album, duration, file_path, source, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, 'manual', ?6, ?7)",
        rusqlite::params![title, artist, album, duration, file_path, now, now],
    ) {
        Ok(_) => Ok(conn.last_insert_rowid()),
        Err(e) => {
            let msg = e.to_string();
            if msg.contains("UNIQUE constraint failed") && msg.contains("file_path") {
                Err(anyhow::anyhow!("duplicate_file_path"))
            } else {
                Err(e.into())
            }
        }
    }
}

/// Update a song. Returns Ok(true) if updated, Ok(false) if not found.
pub fn update_song(
    conn: &Connection,
    song_id: i64,
    title: Option<&str>,
    artist: Option<&str>,
    album: Option<&str>,
    duration: Option<i64>,
) -> Result<bool> {
    let fields = [("title", title), ("artist", artist), ("album", album)]
        .into_iter()
        .filter_map(|(name, value)| Some((name.to_string(), serde_json::Value::from(value?))))
        .collect();
    // words typed here are marked, so that no later scan or sync writes over them
    match super::edits::edit(conn, &[song_id], &fields) {
        Err(super::edits::EditError::NotFound) => return Ok(false),
        other => other?,
    };
    if let Some(v) = duration {
        conn.execute(
            "UPDATE songs SET duration = ?1, updated_at = ?2 WHERE id = ?3",
            rusqlite::params![v, chrono_now(), song_id],
        )?;
    }
    Ok(true)
}

/// Delete a song. Returns Ok(true) if deleted, Ok(false) if not found.
pub fn delete_song(conn: &Connection, song_id: i64) -> Result<bool> {
    let affected = conn.execute("DELETE FROM songs WHERE id = ?1", [song_id])?;
    Ok(affected > 0)
}

// ── Tag queries ───────────────────────────────────────────────────────────

/// The tag names in what was given, in order and each once: lower case, trimmed, and a comma ends a name.
/// A tag from before with a comma in its name is still one name.
pub fn tag_names(conn: &Connection, given: &[String]) -> rusqlite::Result<Vec<String>> {
    let mut names: Vec<String> = Vec::new();
    for raw in given {
        let whole = raw.to_lowercase().trim().to_string();
        let there = whole.contains(',')
            && conn.query_row("SELECT EXISTS (SELECT 1 FROM tags WHERE name = ?1)", [&whole], |r| r.get::<_, bool>(0))?;
        let pieces: Vec<&str> = if there { vec![whole.as_str()] } else { whole.split(',').map(str::trim).collect() };
        for name in pieces {
            if !name.is_empty() && !names.iter().any(|n| n == name) {
                names.push(name.to_string());
            }
        }
    }
    Ok(names)
}

/// Create a tag, or several with commas between them; those that exist already stay as they are.
/// Returns the id, name and created_at of the first new one, or Err("duplicate_tag") if none is new.
pub fn create_tag(conn: &Connection, name: &str) -> Result<(i64, String, String)> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let names = tag_names(&tx, &[name.to_string()])?;
    if names.is_empty() {
        return Err(anyhow::anyhow!("empty_name"));
    }
    let now = chrono_now();
    let mut first = None;
    for name in names {
        let made = tx.execute(
            "INSERT OR IGNORE INTO tags (name, created_at) VALUES (?1, ?2)",
            rusqlite::params![name, now],
        )? > 0;
        if made && first.is_none() {
            first = Some((tx.last_insert_rowid(), name, now.clone()));
        }
    }
    let first = first.ok_or_else(|| anyhow::anyhow!("duplicate_tag"))?;
    tx.commit()?;
    Ok(first)
}

/// List all tags with song_count, ordered by name ASC. Songs of a removed server are not counted.
pub fn list_tags(conn: &Connection) -> Result<(Vec<serde_json::Value>, i64)> {
    let mut stmt = conn.prepare(
        "SELECT t.id, t.name, COUNT(st.tag_id) AS song_count, t.created_at \
         FROM tags t LEFT JOIN song_tags st ON t.id = st.tag_id \
         AND st.song_id NOT IN (SELECT id FROM songs WHERE source = 'server:0') \
         GROUP BY t.id ORDER BY t.name ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(serde_json::json!({
            "id": row.get::<_, i64>(0)?,
            "name": row.get::<_, String>(1)?,
            "song_count": row.get::<_, i64>(2)?,
            "created_at": row.get::<_, String>(3)?,
        }))
    })?;
    let mut data = Vec::new();
    for r in rows {
        data.push(r?);
    }
    let total = data.len() as i64;
    Ok((data, total))
}

/// Delete a tag. Returns Ok(true) if deleted, Ok(false) if not found.
pub fn delete_tag(conn: &Connection, tag_id: i64) -> Result<bool> {
    let affected = conn.execute("DELETE FROM tags WHERE id = ?1", [tag_id])?;
    Ok(affected > 0)
}

/// Assign tags to a song. Creates tags if they don't exist.
/// Returns Ok(true) if song exists, Ok(false) if not found.
pub fn assign_tags(conn: &Connection, song_id: i64, tag_names: &[String]) -> Result<bool> {
    // Check song exists
    let exists: bool =
        conn.query_row("SELECT COUNT(*) FROM songs WHERE id = ?1", [song_id], |r| {
            r.get::<_, i64>(0)
        })? > 0;
    if !exists {
        return Ok(false);
    }

    super::tag_tidy::tag_songs(conn, &[song_id], tag_names)?;
    Ok(true)
}

/// Remove a tag from a song.
/// Returns Ok("ok"), Err("song_not_found"), Err("tag_not_found"), or Err("link_not_found").
pub fn remove_tag(conn: &Connection, song_id: i64, tag_id: i64) -> Result<()> {
    // Check song
    let song_exists: bool =
        conn.query_row("SELECT COUNT(*) FROM songs WHERE id = ?1", [song_id], |r| {
            r.get::<_, i64>(0)
        })? > 0;
    if !song_exists {
        return Err(anyhow::anyhow!("song_not_found"));
    }
    // Check tag
    let tag_exists: bool =
        conn.query_row("SELECT COUNT(*) FROM tags WHERE id = ?1", [tag_id], |r| {
            r.get::<_, i64>(0)
        })? > 0;
    if !tag_exists {
        return Err(anyhow::anyhow!("tag_not_found"));
    }
    // Check link
    let link_exists: bool = conn.query_row(
        "SELECT COUNT(*) FROM song_tags WHERE song_id = ?1 AND tag_id = ?2",
        rusqlite::params![song_id, tag_id],
        |r| r.get::<_, i64>(0),
    )? > 0;
    if !link_exists {
        return Err(anyhow::anyhow!("link_not_found"));
    }
    conn.execute(
        "DELETE FROM song_tags WHERE song_id = ?1 AND tag_id = ?2",
        rusqlite::params![song_id, tag_id],
    )?;
    Ok(())
}

// ── Filter query ──────────────────────────────────────────────────────────

/// Run a boolean filter query. Returns matching songs with sorted tags,
/// ordered by lowercased title.
///
/// The match is decided in SQL (`filter::sql`); this function then builds each
/// matching row's sorted union tag set (tags + playlist names), the contract
/// the filter API has always had. Songs flagged missing never match.
pub fn filter_songs(conn: &Connection, query: &str) -> Result<Vec<serde_json::Value>> {
    Ok(serde_json::from_slice(&filter_songs_written(conn, query)?.json)?)
}

/// Paging for `filter_songs_page`.
pub struct FilterPage<'a> {
    pub limit: i64,
    pub offset: i64,
    /// One of the `sort_column` names; unknown values fall back to title.
    pub sort: &'a str,
    /// `"desc"` for descending, anything else ascending.
    pub order: &'a str,
}

/// Like `filter_songs`, but sorted and windowed in SQL. Returns the page and
/// the total number of matches.
///
/// Ordering rule: `sort_column(sort)` in `order`, then `s.id ASC` as the
/// tiebreak. Title/artist/album sorts use `COLLATE NOCASE`, which folds ASCII
/// only, so non-ASCII titles can order differently here than in the unpaged
/// Rust sort (which lowercases with Unicode rules).
pub fn filter_songs_page(
    conn: &Connection,
    query: &str,
    page: &FilterPage<'_>,
) -> Result<(Vec<serde_json::Value>, i64)> {
    let (expr, quoted_tags) = filter::parse(query)?;
    filter::sql::register_functions(conn)?;
    let compiled = filter::sql::compile(&expr, &quoted_tags);

    let count_sql = format!(
        "SELECT COUNT(*) FROM songs s{FILTER_JOINS} WHERE {}",
        compiled.where_sql
    );
    let total: i64 = conn.query_row(
        &count_sql,
        rusqlite::params_from_iter(compiled.params.iter()),
        |r| r.get(0),
    )?;

    let order = if page.order == "desc" { "DESC" } else { "ASC" };
    // the page's ids first, as in `list_songs`: tags and playlists are joined for its songs only
    let sql = format!(
        "SELECT s.id, COALESCE(ae.play_count, 0) AS play_count, ae.last_played_at AS last_played_at \
         FROM songs s{FILTER_JOINS} WHERE {} ORDER BY {} {order}, s.id ASC LIMIT ? OFFSET ?",
        compiled.where_sql,
        sort_column(page.sort),
    );
    let mut params = compiled.params;
    params.push(rusqlite::types::Value::Integer(page.limit));
    params.push(rusqlite::types::Value::Integer(page.offset));
    let ids = conn
        .prepare(&sql)?
        .query_map(rusqlite::params_from_iter(params.iter()), |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<i64>>>()?;
    let mut songs = get_songs_by_ids(conn, &ids)?;
    songs.iter_mut().for_each(replace_with_sorted_tag_set);
    Ok((songs, total))
}

/// Extra join the compiled filter predicates reference (`ae`).
const FILTER_JOINS: &str = " LEFT JOIN aurora_ext ae ON ae.song_id = s.id";

/// `SONG_SELECT` with the aurora_ext join moved directly after `songs s`, so
/// terms reading `ae` are resolved before the song x tag x playlist fan-out
/// rather than inside it. The row set is identical (aurora_ext is 1:1 per song).
fn filter_select() -> String {
    list_select().replacen("FROM songs s\n", &format!("FROM songs s{FILTER_JOINS}\n"), 1)
}

/// Replace a song's `tags` with the sorted union of its tag names and
/// playlist names, lowercased (what `build_tag_set` yields).
fn replace_with_sorted_tag_set(song: &mut serde_json::Value) {
    let tags_csv = song.get("tags").and_then(|v| {
        v.as_array().map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str())
                .collect::<Vec<_>>()
                .join(",")
        })
    });
    let tag_set = filter::build_tag_set(tags_csv.as_deref(), playlist_names(song));
    let mut sorted_tags: Vec<String> = tag_set.into_iter().collect();
    sorted_tags.sort();
    song["tags"] = sorted_tags.into();
}

/// The names of the playlists a serialized song is in.
fn playlist_names(song: &serde_json::Value) -> impl Iterator<Item = &str> {
    song["playlists"].as_array().into_iter().flatten().filter_map(|p| p["name"].as_str())
}

/// The original in-memory filter path: every row is materialized and the AST
/// is evaluated per song. Kept only as the oracle the SQL path is diffed
/// against in tests; tag-only queries must agree with `filter_songs`.
#[cfg(test)]
pub(crate) fn filter_songs_in_memory(conn: &Connection, query: &str) -> Result<Vec<serde_json::Value>> {
    let (expr, quoted_tags) = filter::parse(query).map_err(|e| anyhow::anyhow!("{}", e))?;

    let sql = format!("{SONG_SELECT} GROUP BY s.id");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |row| row_to_song(row, false))?;

    let mut results = Vec::new();
    for row_result in rows {
        let mut song = row_result?;

        // Build tag set from the song's own tags + playlist-derived tags
        let tags_csv = song.get("tags").and_then(|v| {
            v.as_array().map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str())
                    .collect::<Vec<_>>()
                    .join(",")
            })
        });
        let tag_set = filter::build_tag_set(tags_csv.as_deref(), playlist_names(&song));

        if filter::evaluate(&expr, &quoted_tags, &tag_set) {
            // Replace tags with sorted set (filter-specific behavior)
            let mut sorted_tags: Vec<String> = tag_set.into_iter().collect();
            sorted_tags.sort();
            song.as_object_mut().unwrap().insert(
                "tags".into(),
                serde_json::Value::Array(
                    sorted_tags
                        .into_iter()
                        .map(serde_json::Value::String)
                        .collect(),
                ),
            );
            results.push(song);
        }
    }

    // Sort by title (case-insensitive)
    results.sort_by(|a, b| {
        let ta = a
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase();
        let tb = b
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase();
        ta.cmp(&tb)
    });

    Ok(results)
}

// ── Playlist queries ────────────────────────────────────────────────────

/// Row constants for PLAYLIST_SONG_SELECT columns.
/// Must match the column order exactly.
#[expect(dead_code, reason = "the whole row is named, not all of it is read by name")]
mod pl_col {
    pub(crate) const ID: usize = 0;
    pub(crate) const TITLE: usize = 1;
    pub(crate) const ARTIST: usize = 2;
    pub(crate) const ALBUM: usize = 3;
    pub(crate) const DURATION: usize = 4;
    pub(crate) const FILE_PATH: usize = 5;
    pub(crate) const FILE_FORMAT: usize = 6;
    pub(crate) const ALBUM_ART_PATH: usize = 7;
    pub(crate) const SOURCE: usize = 8;
    pub(crate) const BITRATE: usize = 9;
    pub(crate) const SAMPLE_RATE: usize = 10;
    pub(crate) const BIT_DEPTH: usize = 11;
    pub(crate) const FILE_SIZE: usize = 12;
    pub(crate) const WAVEFORM_PEAKS: usize = 13;
    pub(crate) const DOMINANT_COLOR: usize = 14;
    pub(crate) const DOMINANT_COLOR_2: usize = 15;
    pub(crate) const REPLAYGAIN_TRACK_GAIN: usize = 16;
    pub(crate) const REPLAYGAIN_TRACK_PEAK: usize = 17;
    pub(crate) const REPLAYGAIN_ALBUM_GAIN: usize = 18;
    pub(crate) const REPLAYGAIN_ALBUM_PEAK: usize = 19;
    pub(crate) const ARTISTS: usize = 20;
    pub(crate) const FEATURED_ARTISTS: usize = 21;
    pub(crate) const STREAM_URL: usize = 22;
    pub(crate) const STREAM_URL_EXPIRES_AT: usize = 23;
    pub(crate) const ARTWORK_URL: usize = 24;
    pub(crate) const TAGS: usize = 25;
    pub(crate) const START_TIME_MS: usize = 26;
    pub(crate) const END_TIME_MS: usize = 27;
    pub(crate) const POSITION: usize = 28;
    /// First of the v2.1 fields appended by `push_v21_fields`.
    pub(crate) const V21_FIELDS: usize = 29;
}

/// SELECT for songs within a playlist context.
/// Uses JOIN (not LEFT JOIN) for playlist_songs, no playlist aggregation.
const PLAYLIST_SONG_SELECT: &str = r#"
SELECT
    s.id, s.title, s.artist, s.album, s.duration,
    s.file_path, s.file_format, s.album_art_path, s.source,
    s.bitrate, s.sample_rate, s.bit_depth, s.file_size,
    NULL, s.dominant_color, s.dominant_color_2,
    s.replaygain_track_gain, s.replaygain_track_peak,
    s.replaygain_album_gain, s.replaygain_album_peak,
    s.artists, s.featured_artists,
    s.stream_url, s.stream_url_expires_at, s.artwork_url,
    GROUP_CONCAT(DISTINCT t.name) AS tags,
    ps.start_time_ms, ps.end_time_ms, ps.position,
    s.year, s.genre, s.track_number, s.disc_number, s.album_artist,
    COALESCE((SELECT x.play_count FROM aurora_ext x WHERE x.song_id = s.id), 0) AS play_count,
    (SELECT x.last_played_at FROM aurora_ext x WHERE x.song_id = s.id) AS last_played_at,
    s.user_edits IS NOT NULL AS edited,
    CASE WHEN s.missing_since IS NULL THEN 0 WHEN s.missing_since = 'heard' THEN s.external_id ELSE 1 END AS missing,
    s.album_tag AS album_tag
FROM songs s
JOIN playlist_songs ps ON s.id = ps.song_id
LEFT JOIN song_tags st ON s.id = st.song_id
LEFT JOIN tags t ON st.tag_id = t.id
"#;

/// Serialize a playlist_songs JOIN row into the song-in-playlist JSON.
fn row_to_playlist_song(row: &rusqlite::Row) -> rusqlite::Result<serde_json::Value> {
    let song = serializer::song_to_playlist_json(
        row.get(pl_col::ID)?,
        row.get::<_, String>(pl_col::TITLE)?.as_str(),
        row.get::<_, String>(pl_col::ARTIST)?.as_str(),
        row.get::<_, Option<String>>(pl_col::ALBUM)?.as_deref(),
        row.get(pl_col::DURATION)?,
        row.get::<_, Option<String>>(pl_col::FILE_PATH)?.as_deref(),
        row.get::<_, Option<String>>(pl_col::FILE_FORMAT)?
            .as_deref(),
        row.get::<_, Option<String>>(pl_col::ALBUM_ART_PATH)?
            .as_deref(),
        row.get::<_, String>(pl_col::SOURCE)?.as_str(),
        row.get(pl_col::BITRATE)?,
        row.get(pl_col::SAMPLE_RATE)?,
        row.get(pl_col::BIT_DEPTH)?,
        row.get(pl_col::FILE_SIZE)?,
        row.get::<_, Option<String>>(pl_col::DOMINANT_COLOR)?
            .as_deref(),
        row.get::<_, Option<String>>(pl_col::DOMINANT_COLOR_2)?
            .as_deref(),
        row.get(pl_col::REPLAYGAIN_TRACK_GAIN)?,
        row.get(pl_col::REPLAYGAIN_TRACK_PEAK)?,
        row.get(pl_col::REPLAYGAIN_ALBUM_GAIN)?,
        row.get(pl_col::REPLAYGAIN_ALBUM_PEAK)?,
        row.get::<_, Option<String>>(pl_col::ARTISTS)?.as_deref(),
        row.get::<_, Option<String>>(pl_col::FEATURED_ARTISTS)?
            .as_deref(),
        row.get::<_, Option<String>>(pl_col::STREAM_URL)?.as_deref(),
        row.get::<_, Option<String>>(pl_col::STREAM_URL_EXPIRES_AT)?
            .as_deref(),
        row.get::<_, Option<String>>(pl_col::ARTWORK_URL)?.as_deref(),
        row.get::<_, Option<String>>(pl_col::TAGS)?.as_deref(),
        row.get(pl_col::START_TIME_MS)?,
        row.get(pl_col::END_TIME_MS)?,
        row.get(pl_col::POSITION)?,
    );
    push_v21_fields(song, row, pl_col::V21_FIELDS)
}

/// Typed failure for the playlist / smart-playlist query functions.
/// The HTTP layer matches on the variant; `Display` is only used for logs
/// and the generic 500 body (`Db`).
#[derive(Debug, thiserror::Error)]
pub enum PlaylistError {
    #[error("playlist_not_found")]
    NotFound,
    #[error("song_not_found")]
    SongNotFound,
    #[error("smart_playlist")]
    IsSmart,
    #[error("manual_playlist")]
    IsManual,
    #[error("duplicate_name")]
    DuplicateName,
    #[error("duplicate")]
    DuplicateSong,
    #[error("empty_name")]
    EmptyName,
    #[error("not_in_playlist")]
    NotInPlaylist,
    #[error("id_mismatch")]
    IdMismatch,
    #[error("invalid_timing")]
    InvalidTiming,
    #[error("invalid_query: {0}")]
    InvalidQuery(String),
    #[error(transparent)]
    Db(#[from] rusqlite::Error),
}

fn is_unique_violation(e: &rusqlite::Error) -> bool {
    matches!(
        e,
        rusqlite::Error::SqliteFailure(f, _)
            if f.extended_code.get() == rusqlite::ffi::SQLITE_CONSTRAINT_UNIQUE
    )
}

/// List all manual playlists with song_count, ordered by name ASC.
/// Smart playlists (rows with a `smart_playlist_definitions` row) are excluded.
pub fn list_playlists(conn: &Connection) -> Result<Vec<serde_json::Value>> {
    let mut stmt = conn.prepare(
        "SELECT p.id, p.name, p.color, p.emoji, p.image_url, \
         p.crossfade_enabled, p.crossfade_duration_s, \
         COUNT(ps.song_id) AS song_count, \
         p.dominant_color, p.dominant_color_2, p.created_at, p.updated_at, p.crossfade_curve, \
         (SELECT COUNT(*) FROM playlist_missing m WHERE m.playlist_id = p.id), \
         COUNT(o.song_id) \
         FROM playlists p LEFT JOIN playlist_songs ps ON p.id = ps.playlist_id LEFT JOIN sought o ON o.song_id = ps.song_id \
         WHERE p.id NOT IN (SELECT playlist_id FROM smart_playlist_definitions) \
         GROUP BY p.id ORDER BY p.name ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        let mut playlist = serializer::playlist_to_json(
            row.get(0)?,
            &row.get::<_, String>(1)?,
            row.get::<_, Option<String>>(2)?.as_deref(),
            row.get::<_, Option<String>>(3)?.as_deref(),
            row.get::<_, Option<String>>(4)?.as_deref(),
            row.get(5)?,
            row.get(6)?,
            row.get(7)?,
            row.get::<_, Option<String>>(8)?.as_deref(),
            row.get::<_, Option<String>>(9)?.as_deref(),
            &row.get::<_, String>(10)?,
            &row.get::<_, String>(11)?,
            row.get::<_, Option<String>>(12)?.as_deref(),
        );
        // there only for a playlist that waits for songs, or has some that a source plays
        for (key, at) in [("waiting_count", 13), ("sought_count", 14)] {
            let count: i64 = row.get(at)?;
            if count > 0 {
                playlist[key] = count.into();
            }
        }
        Ok(playlist)
    })?;
    let mut data = Vec::new();
    for r in rows {
        data.push(r?);
    }
    Ok(data)
}

/// Get a single playlist with its songs ordered by position.
pub fn get_playlist(conn: &Connection, playlist_id: i64) -> Result<Option<serde_json::Value>> {
    let Some(mut map) = playlist_head(conn, playlist_id)? else { return Ok(None) };
    let songs = conn
        .prepare(&playlist_songs_sql())?
        .query_map([playlist_id], row_to_playlist_song)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    map.insert("song_count".into(), songs.len().into());
    map.insert("songs".into(), serde_json::Value::Array(songs));
    Ok(Some(serde_json::Value::Object(map)))
}

fn playlist_songs_sql() -> String {
    format!("{PLAYLIST_SONG_SELECT} WHERE ps.playlist_id = ?1 GROUP BY s.id ORDER BY ps.position ASC")
}

/// What `get_playlist` says about a playlist besides its songs and their number.
fn playlist_head(conn: &Connection, playlist_id: i64) -> Result<Option<serde_json::Map<String, serde_json::Value>>> {
    let meta = conn.query_row(
        "SELECT id, name, color, emoji, image_url, \
         crossfade_enabled, crossfade_duration_s, \
         dominant_color, dominant_color_2, created_at, updated_at, crossfade_curve \
         FROM playlists WHERE id = ?1",
        [playlist_id],
        |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<i64>>(5)?,
                row.get::<_, Option<i64>>(6)?,
                row.get::<_, Option<String>>(7)?,
                row.get::<_, Option<String>>(8)?,
                row.get::<_, String>(9)?,
                row.get::<_, String>(10)?,
                row.get::<_, Option<String>>(11)?,
            ))
        },
    );
    let (id, name, color, emoji, image_url, ce, cd, dc, dc2, created_at, updated_at, curve) = match meta {
        Ok(v) => v,
        Err(rusqlite::Error::QueryReturnedNoRows) => return Ok(None),
        Err(e) => return Err(e.into()),
    };

    let mut map = serde_json::Map::new();
    map.insert("id".into(), serde_json::json!(id));
    map.insert("name".into(), serde_json::json!(name));
    map.insert("color".into(), serde_json::json!(color));
    map.insert("emoji".into(), serde_json::json!(emoji));
    map.insert("image_url".into(), serde_json::json!(image_url));
    map.insert("crossfade_enabled".into(), serde_json::json!(ce));
    map.insert("crossfade_duration_s".into(), serde_json::json!(cd));
    if let Some(curve) = curve {
        map.insert("crossfade_curve".into(), serde_json::json!(curve));
    }
    map.insert("dominant_color".into(), serde_json::json!(dc));
    map.insert("dominant_color_2".into(), serde_json::json!(dc2));
    let waiting = super::waiting::of_playlist(conn, playlist_id)?;
    if !waiting.is_empty() {
        map.insert("waiting".into(), serde_json::Value::Array(waiting));
    }
    map.insert("created_at".into(), serde_json::json!(created_at));
    map.insert("updated_at".into(), serde_json::json!(updated_at));
    Ok(Some(map))
}

/// The shapes a fade can have (the window's `CURVES`).
pub const FADE_CURVES: [&str; 4] = ["equalpower", "linear", "overlap", "lagged"];

/// Create a playlist. Returns Ok(id) or Err("duplicate_name").
pub fn create_playlist(
    conn: &Connection,
    name: &str,
    color: Option<&str>,
    emoji: Option<&str>,
) -> Result<i64, PlaylistError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(PlaylistError::EmptyName);
    }
    let now = chrono_now();
    match conn.execute(
        "INSERT INTO playlists (name, color, emoji, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![name, color, emoji, now, now],
    ) {
        Ok(_) => Ok(conn.last_insert_rowid()),
        Err(e) if is_unique_violation(&e) => Err(PlaylistError::DuplicateName),
        Err(e) => Err(e.into()),
    }
}

/// Update a playlist. Returns Ok(true) if updated, Ok(false) if not found.
#[expect(clippy::too_many_arguments, reason = "one for each column")]
pub fn update_playlist(
    conn: &Connection,
    playlist_id: i64,
    name: Option<&str>,
    color: Option<&str>,
    emoji: Option<&str>,
    crossfade_enabled: Option<Option<i64>>,
    crossfade_duration_s: Option<Option<i64>>,
    crossfade_curve: Option<Option<&str>>,
) -> Result<bool, PlaylistError> {
    // Check existence
    let exists: bool = conn.query_row(
        "SELECT COUNT(*) FROM playlists WHERE id = ?1",
        [playlist_id],
        |r| r.get::<_, i64>(0),
    )? > 0;
    if !exists {
        return Ok(false);
    }
    // Smart playlists are edited through /api/smart-playlists only
    if is_smart_playlist(conn, playlist_id)? {
        return Err(PlaylistError::IsSmart);
    }

    let now = chrono_now();
    let mut sets = Vec::new();
    let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
    let mut idx = 1usize;

    if let Some(v) = name {
        sets.push(format!("name = ?{idx}"));
        params.push(Box::new(v.trim().to_string()));
        idx += 1;
    }
    if let Some(v) = color {
        sets.push(format!("color = ?{idx}"));
        // empty = no colour of its own
        params.push(Box::new((!v.is_empty()).then(|| v.to_string())));
        idx += 1;
    }
    if let Some(v) = emoji {
        sets.push(format!("emoji = ?{idx}"));
        params.push(Box::new(if v.is_empty() {
            None::<String>
        } else {
            Some(v.to_string())
        }));
        idx += 1;
    }
    if let Some(ce) = crossfade_enabled {
        sets.push(format!("crossfade_enabled = ?{idx}"));
        params.push(Box::new(ce));
        idx += 1;
    }
    if let Some(cd) = crossfade_duration_s {
        sets.push(format!("crossfade_duration_s = ?{idx}"));
        params.push(Box::new(cd));
        idx += 1;
    }
    if let Some(curve) = crossfade_curve {
        sets.push(format!("crossfade_curve = ?{idx}"));
        params.push(Box::new(curve.map(str::to_string)));
        idx += 1;
    }
    sets.push(format!("updated_at = ?{idx}"));
    params.push(Box::new(now));
    idx += 1;

    let sql = format!("UPDATE playlists SET {} WHERE id = ?{idx}", sets.join(", "));
    params.push(Box::new(playlist_id));
    conn.execute(
        &sql,
        rusqlite::params_from_iter(params.iter().map(|p| p.as_ref())),
    )
    .map_err(|e| {
        if is_unique_violation(&e) {
            PlaylistError::DuplicateName
        } else {
            e.into()
        }
    })?;
    Ok(true)
}

/// Delete a playlist. Returns Ok(true) if deleted, Ok(false) if not found,
/// Err(IsSmart) for a smart playlist.
pub fn delete_playlist(conn: &Connection, playlist_id: i64) -> Result<bool, PlaylistError> {
    if is_smart_playlist(conn, playlist_id)? {
        return Err(PlaylistError::IsSmart);
    }
    let tx = crate::db::write_tx(conn)?;
    super::sought::go_with(&tx, playlist_id)?;
    let affected = tx.execute("DELETE FROM playlists WHERE id = ?1", [playlist_id])?;
    tx.commit()?;
    Ok(affected > 0)
}

/// What became of many songs that were to go into a playlist.
#[derive(Debug, Default, PartialEq, serde::Serialize)]
pub struct AddedSongs {
    pub added: usize,
    pub already_there: Vec<i64>,
    pub not_found: Vec<i64>,
}

/// Whether songs can be put into this playlist by hand.
fn takes_songs(conn: &Connection, playlist_id: i64) -> Result<(), PlaylistError> {
    let pl_exists: bool = conn.query_row(
        "SELECT COUNT(*) FROM playlists WHERE id = ?1",
        [playlist_id],
        |r| r.get::<_, i64>(0),
    )? > 0;
    if !pl_exists {
        return Err(PlaylistError::NotFound);
    }
    // Reject smart playlists — they have dynamic membership
    if is_smart_playlist(conn, playlist_id)? {
        return Err(PlaylistError::IsSmart);
    }
    Ok(())
}

/// Put one song at `position`, the end of a playlist that takes songs.
fn put_song(conn: &Connection, playlist_id: i64, song_id: i64, position: i64) -> Result<(), PlaylistError> {
    // Check song exists
    let song_exists: bool =
        conn.query_row("SELECT COUNT(*) FROM songs WHERE id = ?1", [song_id], |r| {
            r.get::<_, i64>(0)
        })? > 0;
    if !song_exists {
        return Err(PlaylistError::SongNotFound);
    }
    // Check not already in playlist
    let dup: bool = conn.query_row(
        "SELECT COUNT(*) FROM playlist_songs WHERE playlist_id = ?1 AND song_id = ?2",
        rusqlite::params![playlist_id, song_id],
        |r| r.get::<_, i64>(0),
    )? > 0;
    if dup {
        return Err(PlaylistError::DuplicateSong);
    }
    conn.execute(
        "INSERT INTO playlist_songs (playlist_id, song_id, position, added_at, start_time_ms, end_time_ms) \
         VALUES (?1, ?2, ?3, ?4, 0, 0)",
        rusqlite::params![playlist_id, song_id, position, chrono_now()],
    )?;
    Ok(())
}

/// Add a song to a playlist.
/// Returns Ok(new_position), Err("playlist_not_found"), Err("song_not_found"), or Err("duplicate").
pub fn add_song_to_playlist(conn: &Connection, playlist_id: i64, song_id: i64) -> Result<i64, PlaylistError> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    takes_songs(&tx, playlist_id)?;
    let new_pos = super::waiting::end_of(&tx, playlist_id)?;
    put_song(&tx, playlist_id, song_id, new_pos)?;
    tx.commit()?;
    Ok(new_pos)
}

/// Add many songs to a playlist, in this order, each as [`add_song_to_playlist`] does. Songs that are
/// there already or do not exist are passed over; any other error adds none.
pub fn add_songs_to_playlist(conn: &Connection, playlist_id: i64, song_ids: &[i64]) -> Result<AddedSongs, PlaylistError> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let done = put_songs(&tx, playlist_id, song_ids)?;
    tx.commit()?;
    Ok(done)
}

/// Create a playlist with these songs, or nothing at all.
pub fn create_playlist_with(conn: &Connection, name: &str, song_ids: &[i64]) -> Result<(i64, AddedSongs), PlaylistError> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let id = create_playlist(&tx, name, None, None)?;
    let done = put_songs(&tx, id, song_ids)?;
    tx.commit()?;
    Ok((id, done))
}

fn put_songs(conn: &Connection, playlist_id: i64, song_ids: &[i64]) -> Result<AddedSongs, PlaylistError> {
    takes_songs(conn, playlist_id)?;
    let mut position = super::waiting::end_of(conn, playlist_id)?;
    let mut done = AddedSongs::default();
    for &id in song_ids {
        match put_song(conn, playlist_id, id, position) {
            Ok(()) => {
                done.added += 1;
                position += 1;
            }
            Err(PlaylistError::DuplicateSong) => done.already_there.push(id),
            Err(PlaylistError::SongNotFound) => done.not_found.push(id),
            Err(e) => return Err(e),
        }
    }
    Ok(done)
}

/// Remove a song from a playlist and recompact positions.
/// Returns Ok(()), Err("playlist_not_found"), Err("song_not_found"), or Err("not_in_playlist").
pub fn remove_song_from_playlist(conn: &Connection, playlist_id: i64, song_id: i64) -> Result<(), PlaylistError> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    // Check playlist
    let pl_exists: bool = tx.query_row(
        "SELECT COUNT(*) FROM playlists WHERE id = ?1",
        [playlist_id],
        |r| r.get::<_, i64>(0),
    )? > 0;
    if !pl_exists {
        return Err(PlaylistError::NotFound);
    }
    // Reject smart playlists — they have dynamic membership
    if is_smart_playlist(&tx, playlist_id)? {
        return Err(PlaylistError::IsSmart);
    }
    // Check song
    let song_exists: bool =
        tx.query_row("SELECT COUNT(*) FROM songs WHERE id = ?1", [song_id], |r| {
            r.get::<_, i64>(0)
        })? > 0;
    if !song_exists {
        return Err(PlaylistError::SongNotFound);
    }
    // Get position
    let position: Option<i64> = tx
        .query_row(
            "SELECT position FROM playlist_songs WHERE playlist_id = ?1 AND song_id = ?2",
            rusqlite::params![playlist_id, song_id],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    let position = match position {
        Some(p) => p,
        None => return Err(PlaylistError::NotInPlaylist),
    };
    // Delete + recompact
    tx.execute(
        "DELETE FROM playlist_songs WHERE playlist_id = ?1 AND song_id = ?2",
        rusqlite::params![playlist_id, song_id],
    )?;
    super::waiting::close_gap(&tx, playlist_id, position)?;
    tx.commit()?;
    Ok(())
}

/// Remove many songs from a playlist in one go. Songs that are not in it are passed over; returns those that were.
pub fn remove_songs_from_playlist(conn: &Connection, playlist_id: i64, song_ids: &[i64]) -> Result<Vec<i64>, PlaylistError> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    takes_songs(&tx, playlist_id)?;
    let mut removed = Vec::new();
    for id in song_ids {
        let place = "DELETE FROM playlist_songs WHERE playlist_id = ?1 AND song_id = ?2 RETURNING position";
        let position: Option<i64> =
            tx.prepare_cached(place)?.query_row([playlist_id, *id], |row| row.get(0)).optional()?;
        removed.extend(position.map(|position| (position, *id)));
    }
    // from the end, so that the places of those still to be closed are right
    removed.sort_unstable();
    for (position, _) in removed.iter().rev() {
        super::waiting::close_gap(&tx, playlist_id, *position)?;
    }
    tx.commit()?;
    Ok(removed.into_iter().map(|(_, id)| id).collect())
}

/// Reorder songs in a playlist: `song_ids` names each of them once. `waiting` says at which place of the whole list, songs
/// and waiting rows together, a waiting row stands; one that is not named keeps its place.
/// Returns Ok(()), Err("playlist_not_found"), or Err("id_mismatch").
pub fn reorder_playlist_songs(conn: &Connection, playlist_id: i64, song_ids: &[i64], waiting: &[(i64, i64)]) -> Result<(), PlaylistError> {
    // from before the first read, so that no other writer changes the list in between
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)?;
    // Check playlist
    let pl_exists: bool = conn.query_row(
        "SELECT COUNT(*) FROM playlists WHERE id = ?1",
        [playlist_id],
        |r| r.get::<_, i64>(0),
    )? > 0;
    if !pl_exists {
        return Err(PlaylistError::NotFound);
    }
    // Reject smart playlists — they have dynamic membership
    if is_smart_playlist(conn, playlist_id)? {
        return Err(PlaylistError::IsSmart);
    }
    // Get current song ids
    let mut stmt = conn
        .prepare("SELECT song_id FROM playlist_songs WHERE playlist_id = ?1 ORDER BY position")?;
    let current: Vec<i64> = stmt
        .query_map([playlist_id], |r| r.get(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;

    let current_set: std::collections::HashSet<i64> = current.iter().copied().collect();
    let new_set: std::collections::HashSet<i64> = song_ids.iter().copied().collect();
    if song_ids.len() != current.len() || current_set != new_set {
        return Err(PlaylistError::IdMismatch);
    }

    super::waiting::put_in_order(&tx, playlist_id, song_ids, waiting)?;
    tx.commit()?;
    Ok(())
}

/// Update timing for a song in a playlist.
/// Returns Ok((start_time_ms, end_time_ms)), Err("not_in_playlist"), or Err("invalid_timing").
pub fn update_song_timing(
    conn: &Connection,
    playlist_id: i64,
    song_id: i64,
    start_time_ms: i64,
    end_time_ms: i64,
) -> Result<(i64, i64), PlaylistError> {
    // Validate timing
    if start_time_ms < 0 || end_time_ms < 0 {
        return Err(PlaylistError::InvalidTiming);
    }
    if start_time_ms > 0 && end_time_ms > 0 && start_time_ms >= end_time_ms {
        return Err(PlaylistError::InvalidTiming);
    }
    // Check playlist exists (needed for smart playlist guard ordering)
    let pl_exists: bool = conn.query_row(
        "SELECT COUNT(*) FROM playlists WHERE id = ?1",
        [playlist_id],
        |r| r.get::<_, i64>(0),
    )? > 0;
    if !pl_exists {
        return Err(PlaylistError::NotInPlaylist);
    }
    // Reject smart playlists — they have dynamic membership
    if is_smart_playlist(conn, playlist_id)? {
        return Err(PlaylistError::IsSmart);
    }
    // Check link exists
    let link_exists: bool = conn.query_row(
        "SELECT COUNT(*) FROM playlist_songs WHERE playlist_id = ?1 AND song_id = ?2",
        rusqlite::params![playlist_id, song_id],
        |r| r.get::<_, i64>(0),
    )? > 0;
    if !link_exists {
        return Err(PlaylistError::NotInPlaylist);
    }
    let duration: Option<i64> =
        conn.query_row("SELECT duration FROM songs WHERE id = ?1", [song_id], |r| r.get(0))?;
    // 0 is a length nobody could read
    let length = duration.filter(|d| *d > 0).map(|d| d * 1000);
    if length.is_some_and(|length| start_time_ms >= length) {
        return Err(PlaylistError::InvalidTiming);
    }
    // 0 stands for the end of the song
    let final_end = length.map_or(end_time_ms, |length| end_time_ms.min(length));
    conn.execute(
        "UPDATE playlist_songs SET start_time_ms = ?1, end_time_ms = ?2 WHERE playlist_id = ?3 AND song_id = ?4",
        rusqlite::params![start_time_ms, final_end, playlist_id, song_id],
    )?;
    Ok((start_time_ms, final_end))
}

/// Update a playlist's image_url, dominant_color, dominant_color_2.
pub fn update_playlist_image(
    conn: &Connection,
    playlist_id: i64,
    image_url: Option<&str>,
    dominant_color: Option<&str>,
    dominant_color_2: Option<&str>,
) -> Result<bool> {
    let now = chrono_now();
    let affected = conn.execute(
        "UPDATE playlists SET image_url = ?1, dominant_color = ?2, dominant_color_2 = ?3, updated_at = ?4 WHERE id = ?5",
        rusqlite::params![image_url, dominant_color, dominant_color_2, now, playlist_id],
    )?;
    Ok(affected > 0)
}

/// Get playlist info for image operations.
pub fn get_playlist_image_info(
    conn: &Connection,
    playlist_id: i64,
) -> Result<Option<Option<String>>> {
    // Returns Some(Some(image_url)) if playlist exists and has image,
    // Some(None) if playlist exists but no image, None if playlist not found.
    let mut stmt = conn.prepare("SELECT image_url FROM playlists WHERE id = ?1")?;
    let mut rows = stmt.query_map([playlist_id], |row| row.get::<_, Option<String>>(0))?;
    match rows.next() {
        Some(r) => Ok(Some(r?)),
        None => Ok(None),
    }
}

/// Get playlist metadata for export.
pub fn get_playlist_for_export(
    conn: &Connection,
    playlist_id: i64,
) -> Result<Option<(serde_json::Value, Vec<serde_json::Value>)>> {
    let meta = conn.query_row(
        "SELECT id, name, color, emoji, crossfade_enabled, crossfade_duration_s, crossfade_curve FROM playlists WHERE id = ?1",
        [playlist_id],
        |row| {
            Ok((
                row.get::<_, String>(1)?,  // name
                row.get::<_, Option<String>>(2)?,  // color
                row.get::<_, Option<String>>(3)?,  // emoji
                row.get::<_, Option<i64>>(4)?,  // crossfade_enabled
                row.get::<_, Option<i64>>(5)?,  // crossfade_duration_s
                row.get::<_, Option<String>>(6)?,  // crossfade_curve
            ))
        },
    );
    let (name, color, emoji, ce, cd, curve) = match meta {
        Ok(v) => v,
        Err(rusqlite::Error::QueryReturnedNoRows) => return Ok(None),
        Err(e) => return Err(e.into()),
    };

    // Fetch songs
    let sql = format!(
        "{PLAYLIST_SONG_SELECT} WHERE ps.playlist_id = ?1 GROUP BY s.id ORDER BY ps.position ASC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let song_rows = stmt.query_map([playlist_id], |row| {
        // For export, we need a simplified song shape
        Ok(serde_json::json!({
            "title": row.get::<_, String>(pl_col::TITLE)?,
            "artist": row.get::<_, String>(pl_col::ARTIST)?,
            // as the file says it, which is how another library knows the song
            "album": row.get::<_, Option<String>>("album_tag")?.or(row.get(pl_col::ALBUM)?),
            "duration": row.get::<_, Option<i64>>(pl_col::DURATION)?,
            "file_path": row.get::<_, Option<String>>(pl_col::FILE_PATH)?,
            "file_format": row.get::<_, Option<String>>(pl_col::FILE_FORMAT)?,
            "tags": serializer::parse_tags(row.get::<_, Option<String>>(pl_col::TAGS)?.as_deref()),
            "start_time_ms": row.get::<_, i64>(pl_col::START_TIME_MS)?,
            "end_time_ms": row.get::<_, i64>(pl_col::END_TIME_MS)?,
        }))
    })?;
    let mut songs = Vec::new();
    for r in song_rows {
        songs.push(r?);
    }

    let mut playlist_meta = serde_json::json!({
        "name": name,
        "color": color,
        "emoji": emoji,
        "crossfade_enabled": ce,
        "crossfade_duration_s": cd,
    });
    if let Some(curve) = curve {
        playlist_meta["crossfade_curve"] = curve.into();
    }
    Ok(Some((playlist_meta, songs)))
}

/// One song as a playlist file names it.
#[derive(Debug, Clone, Default)]
pub struct ImportSong {
    /// None for a song without a file: it is found by the rest.
    pub file_path: Option<String>,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub duration: Option<f64>,
    pub isrc: Option<String>,
    pub mbid: Option<String>,
    /// Where it starts and ends in the playlist, in ms; 0 for the song's own.
    pub trim: (i64, i64),
    pub facts: Facts,
}

/// What some lists say of a song beside what it is known by.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct Facts {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album_artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub year: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disc: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub track: Option<i64>,
}

impl From<crate::csv_list::Entry> for ImportSong {
    fn from(e: crate::csv_list::Entry) -> Self {
        ImportSong {
            title: e.title,
            artist: e.artist,
            album: e.album,
            duration: e.duration,
            isrc: e.isrc,
            mbid: e.mbid,
            facts: e.facts,
            ..Default::default()
        }
    }
}

/// What became of a list that was brought in.
#[derive(Debug)]
pub struct Imported {
    pub playlist_id: i64,
    pub name: String,
    pub matched: usize,
    /// The lines that wait for their song, by path or by name.
    pub unmatched: Vec<String>,
    /// How many of them have a song that may be theirs.
    pub unsure: usize,
    /// How many of them a source plays.
    pub outside: usize,
    /// What [`super::brought_in::take_back`] knows the playlist by, as long as nobody changes it.
    pub stamp: String,
}

/// The trim as this song can be played with it, or none: a playlist file may
/// have been written for a longer recording. `duration` is in seconds.
pub(super) fn fitting_trim((start, end): (i64, i64), duration: Option<i64>) -> (i64, i64) {
    let length = duration.filter(|d| *d > 0).map(|d| d * 1000);
    let end = length.map_or(end, |length| end.min(length));
    // 0 stands for the end of the song
    let last = if end > 0 { Some(end) } else { length };
    if start < 0 || end < 0 || last.is_some_and(|last| start >= last) { (0, 0) } else { (start, end) }
}

/// How many songs of each list [`import_playlist`] would find in the library now.
pub fn look_at_lists(conn: &Connection, lists: &[Vec<ImportSong>]) -> Result<Vec<usize>> {
    use super::matching::{Found, Matcher};
    let matcher = Matcher::new(conn, &lists.concat())?;
    let here = lists.iter().map(|songs| {
        let mut seen = std::collections::HashSet::new();
        for song in songs {
            if let Found::Certain(id) = matcher.find(song, &[], &seen, true) {
                seen.insert(id);
            }
        }
        seen.len()
    });
    Ok(here.collect())
}

/// Whether there is a playlist of this name.
pub fn playlist_named(conn: &Connection, name: &str) -> rusqlite::Result<bool> {
    conn.query_row("SELECT EXISTS (SELECT 1 FROM playlists WHERE name = ?1)", [name], |r| r.get(0))
}

/// Import: create a playlist with the songs its lines certainly mean. The other lines wait at their places.
#[expect(clippy::too_many_arguments, reason = "one for each column")]
pub fn import_playlist(
    conn: &Connection,
    name: &str,
    color: Option<&str>,
    emoji: Option<&str>,
    crossfade_enabled: Option<i64>,
    crossfade_duration_s: Option<i64>,
    crossfade_curve: Option<&str>,
    songs: &[ImportSong],
) -> Result<Imported> {
    use super::matching::{Found, Matcher};
    enum Place<'a> {
        Song(i64, (i64, i64)),
        Waiting(&'a ImportSong),
    }
    let matcher = Matcher::new(conn, songs)?;
    let mut seen = std::collections::HashSet::new();
    let mut places = Vec::with_capacity(songs.len());
    let mut unmatched = Vec::new();
    let mut unsure = 0;
    let mut told = Vec::new();
    for song in songs.iter().filter(|s| s.file_path.is_some() || !s.title.is_empty()) {
        let found = matcher.find(song, &[], &seen, true);
        if let Found::Certain(id) = found {
            told.push((id, &song.facts));
            if seen.insert(id) {
                places.push(Place::Song(id, song.trim));
            }
            continue;
        }
        unsure += usize::from(matches!(found, Found::Unsure(_)));
        unmatched.push(song.file_path.clone().unwrap_or_else(|| format!("{} - {}", song.artist, song.title)));
        places.push(Place::Waiting(song));
    }

    // Handle name collision
    let mut final_name = name.trim().to_string();
    let mut suffix = 1i64;
    loop {
        if !playlist_named(conn, &final_name)? {
            break;
        }
        final_name = format!("{} ({})", name.trim(), suffix);
        suffix += 1;
    }

    let now = chrono_now();
    // thousands of rows, each on its own, would each wait for the disk
    let tx = crate::db::write_tx(conn)?;
    tx.execute(
        "INSERT INTO playlists (name, color, emoji, crossfade_enabled, crossfade_duration_s, crossfade_curve, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
        rusqlite::params![final_name, color, emoji, crossfade_enabled, crossfade_duration_s, crossfade_curve, now],
    )?;
    let playlist_id = tx.last_insert_rowid();

    for (pos, place) in places.iter().enumerate() {
        match place {
            Place::Song(id, trim) => {
                let duration = tx.query_row("SELECT duration FROM songs WHERE id = ?1", [*id], |r| r.get(0))?;
                let (start, end) = fitting_trim(*trim, duration);
                tx.execute(
                    "INSERT INTO playlist_songs (playlist_id, song_id, position, added_at, start_time_ms, end_time_ms) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    rusqlite::params![playlist_id, id, pos as i64, now, start, end],
                )?;
            }
            Place::Waiting(song) => super::waiting::add(&tx, playlist_id, pos as i64, song, &now)?,
        }
    }
    {
        // a song without a file knows only what lists say of it
        let mut learn = tx.prepare(
            "UPDATE songs SET album_artist = COALESCE(album_artist, ?2), year = COALESCE(year, ?3), \
             disc_number = COALESCE(disc_number, ?4), track_number = COALESCE(track_number, ?5) \
             WHERE id = ?1 AND id IN (SELECT song_id FROM sought)",
        )?;
        for (id, facts) in told.into_iter().filter(|(_, facts)| **facts != Facts::default()) {
            learn.execute(rusqlite::params![id, facts.album_artist, facts.year, facts.disc, facts.track])?;
        }
    }
    let outside = super::sought::take_in(&tx)?;

    let stamp = super::brought_in::stamp(&tx, playlist_id)?;
    tx.commit()?;
    Ok(Imported { playlist_id, name: final_name, matched: seen.len(), unmatched, unsure, outside, stamp })
}

/// Update only dominant_color + dominant_color_2 for a playlist (backfill helper).
pub fn update_playlist_dominant_colors(
    conn: &Connection,
    playlist_id: i64,
    dominant_color: Option<&str>,
    dominant_color_2: Option<&str>,
) -> Result<()> {
    conn.execute(
        "UPDATE playlists SET dominant_color = ?1, dominant_color_2 = ?2 WHERE id = ?3",
        rusqlite::params![dominant_color, dominant_color_2, playlist_id],
    )?;
    Ok(())
}

// ── Folder queries ─────────────────────────────────────────────────────

/// Build a folder tree entry from accumulated data.
fn build_folder_json(
    path: &str,
    all_paths: &std::collections::BTreeMap<String, i64>,
    children_of: &std::collections::BTreeMap<String, Vec<String>>,
) -> serde_json::Value {
    let name = std::path::Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string());
    let count = all_paths.get(path).copied().unwrap_or(0);

    let mut item = serde_json::json!({
        "name": name,
        "path": path,
        "song_count": count,
    });

    if let Some(children) = children_of.get(path) {
        let mut subs: Vec<serde_json::Value> = children
            .iter()
            .map(|c| build_folder_json(c, all_paths, children_of))
            .collect();
        subs.sort_by(|a, b| {
            let na = a["name"].as_str().unwrap_or("").to_lowercase();
            let nb = b["name"].as_str().unwrap_or("").to_lowercase();
            na.cmp(&nb)
        });
        if !subs.is_empty() {
            item["subfolders"] = subs.into();
        }
    }

    item
}

/// List the folder tree built from songs' file_path directories.
/// Returns `(tree_array_value, total_folders, total_songs)`.
/// Songs with `file_path = NULL` and songs of the user's server are excluded.
pub fn list_folder_tree(conn: &Connection) -> Result<(serde_json::Value, i64, i64)> {
    let mut stmt = conn
        .prepare("SELECT file_path FROM songs WHERE file_path IS NOT NULL AND file_path != '' AND missing_since IS NULL AND source NOT LIKE 'server:%'")?;
    let rows: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;

    // Count songs per directory
    let mut dir_counts: std::collections::BTreeMap<String, i64> = std::collections::BTreeMap::new();
    for fp in &rows {
        let fp = crate::paths::normalize_path(fp);
        if let Some(parent) = std::path::Path::new(&fp).parent() {
            let dir = parent.to_string_lossy().to_string();
            if !dir.is_empty() {
                *dir_counts.entry(dir).or_insert(0) += 1;
            }
        }
    }

    // Accumulate counts for all ancestor paths
    let mut all_paths: std::collections::BTreeMap<String, i64> = std::collections::BTreeMap::new();
    for (dir_path, &count) in &dir_counts {
        let mut acc = String::new();
        for part in dir_path.split('/').filter(|p| !p.is_empty()) {
            acc = if acc.is_empty() {
                format!("/{}", part)
            } else {
                format!("{}/{}", acc, part)
            };
            *all_paths.entry(acc.clone()).or_insert(0) += count;
        }
    }

    // Build parent-child relationships
    let mut children_of: std::collections::BTreeMap<String, Vec<String>> =
        std::collections::BTreeMap::new();
    let mut roots: Vec<String> = Vec::new();
    for path in all_paths.keys() {
        let parent = std::path::Path::new(path)
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();
        if parent.is_empty() || !all_paths.contains_key(&parent) {
            roots.push(path.clone());
        } else {
            children_of.entry(parent).or_default().push(path.clone());
        }
    }

    // Build JSON
    let mut folders: Vec<serde_json::Value> = roots
        .iter()
        .map(|r| build_folder_json(r, &all_paths, &children_of))
        .collect();
    folders.sort_by(|a, b| {
        let na = a["name"].as_str().unwrap_or("").to_lowercase();
        let nb = b["name"].as_str().unwrap_or("").to_lowercase();
        na.cmp(&nb)
    });

    let total_folders = all_paths.len() as i64;
    let total_songs: i64 = dir_counts.values().sum();

    Ok((
        serde_json::Value::Array(folders),
        total_folders,
        total_songs,
    ))
}

/// `songs.file_path` in the form the folder tree gives paths: forward slashes,
/// no Windows verbatim prefix (char(92) is the backslash), a leading '/'.
const TREE_PATH_COLUMN: &str = "('/' || LTRIM( \
    CASE WHEN REPLACE(s.file_path, char(92), '/') LIKE '//?/%' \
        THEN SUBSTR(REPLACE(s.file_path, char(92), '/'), 5) \
        ELSE REPLACE(s.file_path, char(92), '/') \
    END, '/'))";

/// A folder path in the form of [`TREE_PATH_COLUMN`], without a trailing '/'.
fn tree_path(path: &str) -> String {
    let path = crate::paths::normalize_path(path);
    format!("/{}", path.trim_matches('/'))
}

/// What a folder's prefix compare ignores: letter case, on Windows only.
const PATH_CASE: &str = if cfg!(windows) { "COLLATE NOCASE" } else { "" };

/// A song whose file is in a folder or below it.
pub struct SongBelow {
    pub id: i64,
    pub file_path: String,
    /// The path from the folder, separated by '/'.
    pub below: String,
    pub size: Option<i64>,
    pub mtime: Option<f64>,
}

pub fn songs_below(conn: &Connection, folder: &str) -> rusqlite::Result<Vec<SongBelow>> {
    let prefix = format!("{}/", tree_path(folder).trim_end_matches('/'));
    let sql = format!(
        "SELECT s.id, s.file_path, substr({TREE_PATH_COLUMN}, length(?1) + 1), s.file_size, s.file_mtime
         FROM songs s WHERE substr({TREE_PATH_COLUMN}, 1, length(?1)) = ?1 {PATH_CASE}"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([prefix], |r| {
        Ok(SongBelow { id: r.get(0)?, file_path: r.get(1)?, below: r.get(2)?, size: r.get(3)?, mtime: r.get(4)? })
    })?;
    rows.collect()
}

/// Playlists that stand for `folder` or one below it: id, folder, path from
/// `folder` (empty for the folder itself).
pub fn playlist_folders_below(conn: &Connection, folder: &str) -> rusqlite::Result<Vec<(i64, String, String)>> {
    let prefix = format!("{}/", tree_path(folder).trim_end_matches('/'));
    // the column the tree form is made from is called file_path
    let sql = format!(
        "SELECT s.id, s.file_path, substr({TREE_PATH_COLUMN} || '/', length(?1) + 1)
         FROM (SELECT id, folder_path AS file_path FROM playlists) s
         WHERE substr({TREE_PATH_COLUMN} || '/', 1, length(?1)) = ?1 {PATH_CASE}"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([prefix], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    rows.collect()
}

/// A song of the user's server belongs to no folder here.
const OWN_FILE: &str = "s.source NOT LIKE 'server:%'";

/// How many songs have their file in `folder` or below it.
fn count_songs_under(conn: &Connection, folder: &str) -> rusqlite::Result<i64> {
    let prefix = format!("{}/", tree_path(folder).trim_end_matches('/'));
    // not LIKE: it ignores case, and only Windows takes `Rock` and `rock` for one folder
    let sql = format!(
        "SELECT COUNT(*) FROM songs s WHERE s.missing_since IS NULL AND {OWN_FILE} \
         AND substr({TREE_PATH_COLUMN}, 1, length(?1)) = ?1 {PATH_CASE}"
    );
    conn.prepare_cached(&sql)?.query_row([prefix], |row| row.get(0))
}

/// List songs within a specific folder path.
/// Returns `(songs, total)`. Songs serialized WITHOUT peaks (list payload).
/// The column is normalized so that backslash-stored and leading-slash-less paths match.
pub fn list_folder_songs(
    conn: &Connection,
    path: &str,
    recursive: bool,
    limit: i64,
    offset: i64,
) -> Result<(Vec<serde_json::Value>, i64)> {
    let prefix = format!("{}/", tree_path(path));
    // not LIKE, which ignores case: only Windows takes `Rock` and `rock` for one folder
    let mut where_clause = format!(
        "s.missing_since IS NULL AND {OWN_FILE} AND substr({TREE_PATH_COLUMN}, 1, length(?1)) = ?1 {PATH_CASE}"
    );
    if !recursive {
        where_clause += &format!(" AND instr(substr({TREE_PATH_COLUMN}, length(?1) + 1), '/') = 0");
    }

    let total: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM songs s WHERE {where_clause}"),
        [&prefix],
        |row| row.get(0),
    )?;

    let mut stmt = conn.prepare(&format!(
        "SELECT s.id FROM songs s WHERE {where_clause} ORDER BY s.title COLLATE NOCASE ASC, s.id ASC LIMIT ?2 OFFSET ?3"
    ))?;
    let ids = stmt
        .query_map(rusqlite::params![prefix, limit, offset], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<i64>>>()?;

    Ok((get_songs_by_ids(conn, &ids)?, total))
}

// ── Album queries ──────────────────────────────────────────────────────

/// One album as the wall shows it: its name, the artist it is named with, and its songs.
struct Album {
    name: String,
    artist: String,
    songs: Vec<AlbumMember>,
}

struct AlbumMember {
    id: i64,
    artist: String,
    /// as the song has it, which the wall may not go by
    album_artist: Option<String>,
    duration: i64,
    cover: Option<String>,
    color: Option<String>,
    year: Option<i64>,
    /// when it came into the library
    added: Option<String>,
    /// source and cover address of a song of the user's server
    served: Option<(String, String)>,
}

const VARIOUS: &str = "Various Artists";

/// The artist of a song without those featured on it: "A feat. B" and "A (ft. B)" are by A.
fn main_artist(artist: &str) -> &str {
    let lower = artist.to_ascii_lowercase();
    let cut = ["feat. ", "ft. ", "featuring "]
        .iter()
        .flat_map(|word| lower.match_indices(word).map(|(at, _)| at))
        .filter(|&at| at > 0 && matches!(lower.as_bytes()[at - 1], b' ' | b'(' | b'['))
        .min();
    let Some(at) = cut else { return artist };
    let main = artist[..at].trim_end_matches([' ', '(', '[']);
    if main.is_empty() { artist } else { main }
}

/// Where songs without an album artist have to be to be one album: their folder, on disk or in cloud storage, or their
/// source where they have none. Paths of Windows have backslashes.
fn album_place(file_path: Option<&str>, source: &str, external_id: Option<&str>) -> String {
    if let Some(path) = file_path.filter(|p| !p.is_empty()) {
        return format!("folder:{}", &path[..path.rfind(['/', '\\']).unwrap_or(0)]);
    }
    // a song of cloud storage has its path there as its id
    let folder = external_id.filter(|_| source.starts_with("server:")).and_then(|id| id.rsplit_once('/'));
    format!("source:{source}/{}", folder.map_or("", |(folder, _)| folder))
}

/// The albums of the library, or those of one name. This alone says which songs are one album:
/// - songs with an album artist: by album name and that artist. "A, B" is the album of "A": a source names the words'
///   writer with one song of a film and not with the next;
/// - songs without one: those of one album name in one folder. Their artist is the one they all have (featured artists
///   aside), or whom they all name first, else "Various Artists". Where the folder's songs of that name that do have an album artist all name the
///   same one, they join it;
/// - songs released from a film (`of_film`): their album artist is that of the single, so it counts only if a person
///   typed it. The others join the songs of that very album in their folder, else they are one album wherever they lie;
/// - songs without an album: by their artist, featured artists aside.
///
/// With `gone`, songs marked missing count too.
fn albums(conn: &Connection, only: Option<&str>, gone: bool) -> Result<Vec<Album>> {
    let mut stmt = conn.prepare(
        "SELECT id, COALESCE(album, 'Unknown Album'), artist, \
         json_type(user_edits, '$.album_artist') IS NOT NULL, file_path, source, \
         COALESCE(duration, 0), NULLIF(album_art_path, ''), dominant_color, COALESCE(album, '') <> '', \
         external_id, CASE WHEN source LIKE 'server:%' OR source LIKE 'addon:%' THEN artwork_url END, NULLIF(album_artist, ''), \
         album_tag, NULLIF(CAST(year AS INTEGER), 0), created_at \
         FROM songs WHERE (?2 OR missing_since IS NULL) AND (?1 IS NULL OR COALESCE(album, 'Unknown Album') = ?1) ORDER BY id",
    )?;
    let mut rows = stmt.query(rusqlite::params![only, gone])?;
    let mut found: BTreeMap<(String, String), Vec<AlbumMember>> = BTreeMap::new();
    // by album name and place: the album artists named there, and the songs there that name none
    let mut named: HashMap<(String, String), BTreeSet<String>> = HashMap::new();
    let mut unnamed: HashMap<(String, String), Vec<AlbumMember>> = HashMap::new();
    let mut singles: HashMap<(String, String), Vec<AlbumMember>> = HashMap::new();
    while let Some(row) = rows.next()? {
        let name: String = row.get(1)?;
        let from_film = row.get::<_, Option<String>>(13)?.is_some_and(|tag| crate::album_name::of_film(&tag).is_some());
        let of_album: Option<String> = row.get(12)?;
        let typed: bool = row.get(3)?;
        let album_artist = of_album.clone().filter(|_| typed || !from_film);
        let source: String = row.get(5)?;
        let member = AlbumMember {
            id: row.get(0)?,
            artist: row.get(2)?,
            album_artist: of_album,
            duration: row.get(6)?,
            cover: row.get(7)?,
            color: row.get(8)?,
            year: row.get(14)?,
            added: row.get(15)?,
            served: row.get::<_, Option<String>>(11)?.map(|url| (source.clone(), url)),
        };
        let has_album: bool = row.get(9)?;
        let place = || -> rusqlite::Result<String> {
            let (path, id): (Option<String>, Option<String>) = (row.get(4)?, row.get(10)?);
            Ok(album_place(path.as_deref(), &source, id.as_deref()))
        };
        match album_artist {
            Some(artist) => {
                if has_album && !from_film {
                    named.entry((name.clone(), place()?)).or_default().insert(artist.clone());
                }
                found.entry((name, artist)).or_default().push(member);
            }
            None if from_film => singles.entry((name, place()?)).or_default().push(member),
            None if has_album => unnamed.entry((name, place()?)).or_default().push(member),
            None => found.entry((name, main_artist(&member.artist).to_string())).or_default().push(member),
        }
    }
    let mut films: HashMap<String, Vec<AlbumMember>> = HashMap::new();
    for (key, songs) in singles {
        if unnamed.contains_key(&key) || named.get(&key).is_some_and(|artists| artists.len() == 1) {
            unnamed.entry(key).or_default().extend(songs);
        } else {
            films.entry(key.0).or_default().extend(songs);
        }
    }
    let common_artist = |songs: &[AlbumMember]| {
        let Some(one) = songs.first().map(|song| main_artist(&song.artist)) else { return VARIOUS.to_string() };
        if songs.iter().all(|s| main_artist(&s.artist) == one) {
            return one.to_string();
        }
        // the album of Ava, who sings one of its songs with Ben
        let alone = |artist: &str| cut(artist).into_iter().next().unwrap_or_default();
        let first = alone(one);
        if songs.iter().all(|s| alone(&s.artist) == first) { first } else { VARIOUS.to_string() }
    };
    for (name, songs) in films {
        found.entry((name, common_artist(&songs))).or_default().extend(songs);
    }
    for (key, songs) in unnamed {
        let artist = match named.get(&key) {
            Some(artists) if artists.len() == 1 => artists.iter().next().cloned(),
            _ => None,
        };
        let artist = artist.unwrap_or_else(|| common_artist(&songs));
        // two folders that come to the same name and artist are one tile: nothing could tell them apart
        found.entry((key.0, artist)).or_default().extend(songs);
    }
    // in order of the artist, so "A" stands before "A, B"
    let keys: Vec<(String, String)> = found.keys().cloned().collect();
    for (at, (name, artist)) in keys.iter().enumerate() {
        let of_name = keys[..at].iter().rev().take_while(|(n, _)| n == name);
        let first = of_name.filter(|(_, a)| artist.strip_prefix(a.as_str()).is_some_and(|more| more.starts_with(", "))).last();
        if let Some(first) = first
            && let Some(songs) = found.remove(&keys[at])
        {
            found.entry(first.clone()).or_default().extend(songs);
        }
    }
    let mut albums: Vec<Album> = found
        .into_iter()
        .map(|((name, artist), mut songs)| {
            songs.sort_by_key(|s| s.id);
            Album { name, artist, songs }
        })
        .collect();
    // as SQLite's NOCASE orders them, and stable within one name
    albums.sort_by_cached_key(|a| a.name.to_ascii_lowercase());
    Ok(albums)
}

/// The albums as the wall names them, by name and artist, with the ids of their songs.
pub fn album_members(conn: &Connection, gone: bool) -> Result<HashMap<(String, String), Vec<i64>>> {
    let members = albums(conn, None, gone)?.into_iter();
    Ok(members.map(|a| ((a.name, a.artist), a.songs.iter().map(|s| s.id).collect())).collect())
}

/// The songs of an album in its own order: disc, track, title; those without a number after those with one.
const ALBUM_ORDER: &str = "NULLIF(CAST(s.disc_number AS INTEGER), 0) NULLS LAST, \
     NULLIF(CAST(s.track_number AS INTEGER), 0) NULLS LAST, s.title COLLATE NOCASE, s.id";

/// The ids of the songs of every album, each album's in its own order, in the order of `list_albums`.
pub fn list_album_song_ids(conn: &Connection) -> Result<(Vec<serde_json::Value>, i64)> {
    let mut stmt = conn.prepare(&format!("SELECT s.id FROM songs s WHERE s.missing_since IS NULL ORDER BY {ALBUM_ORDER}"))?;
    let ids = stmt.query_map([], |row| row.get(0))?.collect::<std::result::Result<Vec<i64>, _>>()?;
    let place: HashMap<i64, usize> = ids.into_iter().enumerate().map(|(at, id)| (id, at)).collect();
    let data: Vec<serde_json::Value> = albums(conn, None, false)?
        .into_iter()
        .map(|album| {
            let mut ids: Vec<i64> = album.songs.iter().map(|s| s.id).collect();
            ids.sort_by_key(|id| place.get(id));
            serde_json::json!({ "album_name": album.name, "album_artist": album.artist, "song_ids": ids })
        })
        .collect();
    let total = data.len() as i64;
    Ok((data, total))
}

/// List all albums with aggregated metadata, sorted by album_name ASC. The year is the latest among an album's songs,
/// and it was added when the newest of them was.
pub fn list_albums(conn: &Connection) -> Result<(Vec<serde_json::Value>, i64)> {
    let data: Vec<serde_json::Value> = albums(conn, None, false)?
        .into_iter()
        .map(|album| {
            let pictured = album.songs.iter().find(|s| s.cover.is_some()).or_else(|| album.songs.first());
            let mut shown = serde_json::json!({
                "album_name": album.name,
                "album_artist": album.artist,
                "song_count": album.songs.len(),
                "total_duration": album.songs.iter().map(|s| s.duration).sum::<i64>(),
                "cover_art_path": pictured.and_then(|s| s.cover.as_ref()),
                "dominant_color": pictured.and_then(|s| s.color.as_ref()),
                "year": album.songs.iter().filter_map(|s| s.year).max(),
                "added": album.songs.iter().filter_map(|s| s.added.as_ref()).max(),
            });
            // an album without a file's cover has the one of the server or the source its songs are from
            let served = album.songs.iter().find_map(|s| s.served.as_ref());
            if let Some((source, artwork_url)) = served.filter(|_| shown["cover_art_path"].is_null()) {
                shown["source"] = source.as_str().into();
                shown["artwork_url"] = artwork_url.as_str().into();
            }
            shown
        })
        .collect();
    let total = data.len() as i64;
    Ok((data, total))
}

/// Get the songs of an album, by its name and an artist: the album of that name the wall names with that artist, else
/// the one that holds a song with that artist or album artist. Returns the artist the wall names it with, and the songs.
/// Without an artist, every song of that name, and no artist.
/// Uses COALESCE for NULL album -> "Unknown Album".
/// Returns songs in the order disc, track, title; those without a number after those with one.
pub fn get_album_songs(
    conn: &Connection,
    album_name: &str,
    artist: Option<&str>,
) -> Result<(Option<String>, Vec<serde_json::Value>)> {
    let sql = format!(
        "{} WHERE s.missing_since IS NULL AND COALESCE(s.album, 'Unknown Album') = ?1 GROUP BY s.id \
         ORDER BY {ALBUM_ORDER}",
        list_select()
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([album_name], |row| row_to_song(row, false))?;
    let mut songs = rows.collect::<std::result::Result<Vec<_>, _>>()?;
    let Some(artist) = artist else { return Ok((None, songs)) };
    let all = albums(conn, Some(album_name), false)?;
    let album = all
        .iter()
        .find(|a| a.artist == artist)
        .or_else(|| {
            let by = |s: &AlbumMember| s.artist == artist || s.album_artist.as_deref() == Some(artist);
            all.iter().find(|a| a.songs.iter().any(by))
        });
    let ids: HashSet<i64> = album.iter().flat_map(|a| a.songs.iter().map(|s| s.id)).collect();
    songs.retain(|song| song["id"].as_i64().is_some_and(|id| ids.contains(&id)));
    Ok((album.map(|a| a.artist.clone()), songs))
}

/// Current UTC time in ISO format.
/// Uses Howard Hinnant's `days_from_civil` inverse algorithm for correct
/// year/month/day conversion from epoch days.
pub fn chrono_now() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("the clock is past 1970");
    let secs = now.as_secs();
    let days = (secs / 86400) as i64;
    let time_of_day = secs % 86400;
    let hours = time_of_day / 3600;
    let minutes = (time_of_day % 3600) / 60;
    let seconds = time_of_day % 60;

    // Hinnant's civil_from_days inverse (~15 lines, no dependency)
    // https://howardhinnant.github.io/date_algorithms.html
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u32;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };

    let subsec_micros = now.subsec_micros();

    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:06}+00:00",
        y, m, d, hours, minutes, seconds, subsec_micros
    )
}

/// Addon-specific timestamp: second-precision with Z suffix.
/// Used by addon queries (insert_addon, update_addon_success/failure, expires_at).
/// Do NOT use for song timestamps — those use chrono_now() (micros+offset).
pub fn chrono_now_z() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("the clock is past 1970");
    let secs = now.as_secs();
    let days = (secs / 86400) as i64;
    let time_of_day = secs % 86400;
    let hours = time_of_day / 3600;
    let minutes = (time_of_day % 3600) / 60;
    let seconds = time_of_day % 60;

    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u32;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };

    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        y, m, d, hours, minutes, seconds
    )
}

// ── Addon queries ────────────────────────────────────────────────────────

/// Serialize a rusqlite Row into addon JSON.
fn row_to_addon(row: &rusqlite::Row) -> rusqlite::Result<serde_json::Value> {
    Ok(serde_json::json!({
        "id": row.get::<_, String>(0)?,
        "base_url": row.get::<_, String>(1)?,
        "name": row.get::<_, Option<String>>(2)?,
        "version": row.get::<_, Option<String>>(3)?,
        "enabled": row.get::<_, i64>(4)? != 0,
        "fail_count": row.get::<_, i64>(5)?,
        "last_ok_at": row.get::<_, Option<String>>(6)?,
        "last_fail_at": row.get::<_, Option<String>>(7)?,
        "at_home": row.get::<_, i64>(8)? != 0,
    }))
}

/// The user said yes to this add-on's address on the home network.
pub fn set_addon_at_home(conn: &Connection, addon_id: &str) -> Result<()> {
    conn.execute("UPDATE addons SET at_home = 1 WHERE id = ?1", [addon_id])?;
    Ok(())
}

/// Insert a new addon. Returns Ok(()) or Err on duplicate.
pub fn insert_addon(
    conn: &Connection,
    id: &str,
    base_url: &str,
    name: Option<&str>,
    version: Option<&str>,
    manifest_json: &str,
) -> Result<()> {
    let now = chrono_now_z();
    conn.execute(
        "INSERT INTO addons (id, base_url, name, version, manifest_json, enabled, added_at, last_ok_at, fail_count) \
         VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?7, 0)",
        rusqlite::params![id, base_url, name, version, manifest_json, now, now],
    )?;
    Ok(())
}

/// The row of a source Aurora brings along: new and switched off, or as this version names it.
pub fn settle_source(
    conn: &Connection,
    id: &str,
    base_url: &str,
    name: &str,
    version: &str,
    manifest_json: &str,
) -> Result<()> {
    conn.execute(
        "INSERT INTO addons (id, base_url, name, version, manifest_json, enabled, added_at, fail_count) \
         VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, 0) \
         ON CONFLICT DO UPDATE SET name = excluded.name, version = excluded.version, manifest_json = excluded.manifest_json \
         WHERE addons.base_url = excluded.base_url",
        rusqlite::params![id, base_url, name, version, manifest_json, chrono_now_z()],
    )?;
    Ok(())
}

/// Takes the sources out of the list that are not among `places`; `begins` is how the place of every source begins.
pub fn keep_sources(conn: &Connection, begins: &str, places: &[String]) -> Result<()> {
    let places = serde_json::to_string(places)?;
    conn.execute(
        "DELETE FROM addons WHERE substr(base_url, 1, length(?1)) = ?1 AND base_url NOT IN (SELECT value FROM json_each(?2))",
        [begins, &places],
    )?;
    Ok(())
}

/// Which of an add-on's tracks are in the library: song ids by the add-on's own.
pub fn saved_tracks(
    conn: &Connection,
    addon_id: &str,
    external_ids: &[&str],
) -> Result<std::collections::HashMap<String, i64>> {
    let mut stmt = conn.prepare("SELECT id FROM songs WHERE source = ?1 AND external_id = ?2 AND missing_since IS NOT 'heard'")?;
    let source = format!("addon:{addon_id}");
    let mut saved = std::collections::HashMap::new();
    for external_id in external_ids {
        if let Some(id) = stmt.query_row([source.as_str(), *external_id], |row| row.get(0)).optional()? {
            saved.insert(external_id.to_string(), id);
        }
    }
    Ok(saved)
}

/// List all addons. Returns JSON array.
pub fn list_addons(conn: &Connection) -> Result<Vec<serde_json::Value>> {
    let mut stmt = conn.prepare(
        "SELECT id, base_url, name, version, enabled, fail_count, last_ok_at, last_fail_at, at_home \
         FROM addons ORDER BY added_at DESC",
    )?;
    let rows = stmt.query_map([], row_to_addon)?;
    let mut addons = Vec::new();
    for r in rows {
        addons.push(r?);
    }
    Ok(addons)
}

/// Get a single addon by ID.
pub fn get_addon(conn: &Connection, addon_id: &str) -> Result<Option<serde_json::Value>> {
    let mut stmt = conn.prepare(
        "SELECT id, base_url, name, version, enabled, fail_count, last_ok_at, last_fail_at, at_home \
         FROM addons WHERE id = ?1",
    )?;
    let mut rows = stmt.query_map([addon_id], row_to_addon)?;
    match rows.next() {
        Some(r) => Ok(Some(r?)),
        None => Ok(None),
    }
}

/// Get a single addon by base_url (for duplicate checking).
pub fn get_addon_by_base_url(
    conn: &Connection,
    base_url: &str,
) -> Result<Option<serde_json::Value>> {
    let mut stmt = conn.prepare(
        "SELECT id, base_url, name, version, enabled, fail_count, last_ok_at, last_fail_at, at_home \
         FROM addons WHERE base_url = ?1",
    )?;
    let mut rows = stmt.query_map([base_url], row_to_addon)?;
    match rows.next() {
        Some(r) => Ok(Some(r?)),
        None => Ok(None),
    }
}

/// Get full addon row (including manifest_json) for proxy operations.
pub fn get_addon_full(
    conn: &Connection,
    addon_id: &str,
) -> Result<Option<(serde_json::Value, String)>> {
    let mut stmt = conn.prepare(
        "SELECT id, base_url, name, version, enabled, fail_count, last_ok_at, last_fail_at, at_home, manifest_json \
         FROM addons WHERE id = ?1",
    )?;
    let mut rows = stmt.query_map([addon_id], |row| {
        let addon = row_to_addon(row)?;
        let manifest: String = row.get(9)?;
        Ok((addon, manifest))
    })?;
    match rows.next() {
        Some(r) => Ok(Some(r?)),
        None => Ok(None),
    }
}

/// Toggle addon enabled state. Returns Ok(false) if not found.
pub fn toggle_addon(conn: &Connection, addon_id: &str, enabled: bool) -> Result<bool> {
    let affected = conn.execute(
        "UPDATE addons SET enabled = ?1 WHERE id = ?2",
        rusqlite::params![if enabled { 1i32 } else { 0i32 }, addon_id],
    )?;
    Ok(affected > 0)
}

/// Delete an addon. Returns Ok(false) if not found.
pub fn delete_addon(conn: &Connection, addon_id: &str) -> Result<bool> {
    let affected = conn.execute("DELETE FROM addons WHERE id = ?1", [addon_id])?;
    Ok(affected > 0)
}

/// Record a successful proxy request — reset fail_count, update last_ok_at.
pub fn update_addon_success(conn: &Connection, addon_id: &str) -> Result<()> {
    let now = chrono_now_z();
    conn.execute(
        "UPDATE addons SET fail_count = 0, last_ok_at = ?1 WHERE id = ?2",
        rusqlite::params![now, addon_id],
    )?;
    Ok(())
}

/// Record a failed proxy request — increment fail_count, update last_fail_at.
pub fn update_addon_failure(conn: &Connection, addon_id: &str) -> Result<()> {
    let now = chrono_now_z();
    conn.execute(
        "UPDATE addons SET fail_count = fail_count + 1, last_fail_at = ?1 WHERE id = ?2",
        rusqlite::params![now, addon_id],
    )?;
    Ok(())
}

/// Save an addon track as a song. Returns Ok(song_id) or Err on duplicate.
#[expect(clippy::too_many_arguments, reason = "one for each column")]
pub fn save_addon_track(
    conn: &Connection,
    addon_id: &str,
    title: &str,
    artist: &str,
    album: Option<&str>,
    duration: Option<i64>,
    external_id: &str,
    stream_url: &str,
    stream_url_expires_at: Option<&str>,
    artwork_url: Option<&str>,
) -> Result<i64> {
    let now = chrono_now();
    let source = format!("addon:{addon_id}");

    if let Some((id, only_heard)) = at_source(conn, &source, external_id)? {
        if !only_heard {
            return Err(anyhow::anyhow!("duplicate_addon_track"));
        }
        // it comes into the library with the plays it has
        conn.execute("UPDATE songs SET missing_since = NULL, created_at = ?2, updated_at = ?2 WHERE id = ?1", rusqlite::params![id, now])?;
        return Ok(id);
    }

    // Default expiry: 1 hour from now if not provided
    let expires_at = stream_url_expires_at
        .map(|s| s.to_string())
        .unwrap_or_else(|| {
            let ts = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("the clock is past 1970")
                .as_secs()
                + 3600;
            let days = (ts / 86400) as i64;
            let time_of_day = ts % 86400;
            let hours = time_of_day / 3600;
            let minutes = (time_of_day % 3600) / 60;
            let seconds = time_of_day % 60;
            let z = days + 719468;
            let era = if z >= 0 { z } else { z - 146096 } / 146097;
            let doe = (z - era * 146097) as u32;
            let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
            let y = yoe as i64 + era * 400;
            let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
            let mp = (5 * doy + 2) / 153;
            let d = doy - (153 * mp + 2) / 5 + 1;
            let m = if mp < 10 { mp + 3 } else { mp - 9 };
            let y = if m <= 2 { y + 1 } else { y };
            format!(
                "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
                y, m, d, hours, minutes, seconds
            )
        });

    conn.execute(
        "INSERT INTO songs (title, artist, album, duration, source, external_id, \
         stream_url, stream_url_expires_at, artwork_url, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        rusqlite::params![
            title,
            artist,
            album,
            duration,
            source,
            external_id,
            stream_url,
            expires_at,
            artwork_url,
            now,
            now
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

/// The song a source calls `external_id`, and whether it was only heard.
fn at_source(conn: &Connection, source: &str, external_id: &str) -> rusqlite::Result<Option<(i64, bool)>> {
    conn.query_row(
        "SELECT id, missing_since IS ?3 FROM songs WHERE source = ?1 AND external_id = ?2 ORDER BY missing_since IS NOT NULL, id LIMIT 1",
        rusqlite::params![source, external_id, ONLY_HEARD],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
}

/// A song that plays from a source and is in no library.
pub struct HeardSong<'a> {
    pub title: &'a str,
    pub artist: &'a str,
    pub album: Option<&'a str>,
    pub duration: Option<i64>,
    pub external_id: &'a str,
    pub artwork_url: Option<&'a str>,
}

/// The id under which the history knows a song that is heard from a source. One that is in the library is that one.
pub fn song_heard(conn: &Connection, addon_id: &str, song: &HeardSong) -> Result<i64> {
    let source = format!("addon:{addon_id}");
    if let Some((id, _)) = at_source(conn, &source, song.external_id)? {
        return Ok(id);
    }
    let who = crate::scanner::artists::credit(song.artist);
    conn.execute(
        "INSERT INTO songs (title, artist, artists, album, duration, source, external_id, artwork_url, missing_since, created_at, updated_at) \
         VALUES (?1, ?2, ?3, aurora_album(?4), ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
        rusqlite::params![
            song.title,
            who.shown,
            serde_json::to_string(&who.each)?,
            song.album,
            song.duration,
            source,
            song.external_id,
            song.artwork_url,
            ONLY_HEARD,
            chrono_now()
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

/// Get song info needed for stream resolution.
/// Returns (file_path, stream_url, stream_url_expires_at, source, external_id).
#[expect(clippy::type_complexity, reason = "one for each column")]
pub fn get_song_resolve_info(
    conn: &Connection,
    song_id: i64,
) -> Result<
    Option<(
        Option<String>,
        Option<String>,
        Option<String>,
        String,
        Option<String>,
    )>,
> {
    let mut stmt = conn.prepare(
        "SELECT file_path, stream_url, stream_url_expires_at, source, external_id \
         FROM songs WHERE id = ?1",
    )?;
    let mut rows = stmt.query_map([song_id], |row| {
        Ok((
            row.get::<_, Option<String>>(0)?,
            row.get::<_, Option<String>>(1)?,
            row.get::<_, Option<String>>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, Option<String>>(4)?,
        ))
    })?;
    match rows.next() {
        Some(r) => Ok(Some(r?)),
        None => Ok(None),
    }
}

/// Update a song's stream URL and expiry.
pub fn update_song_stream_url(
    conn: &Connection,
    song_id: i64,
    stream_url: &str,
    expires_at: &str,
) -> Result<()> {
    conn.execute(
        "UPDATE songs SET stream_url = ?1, stream_url_expires_at = ?2 WHERE id = ?3",
        rusqlite::params![stream_url, expires_at, song_id],
    )?;
    Ok(())
}

// ── Watched folder queries ──────────────────────────────────────────────

/// List all watched folders ordered by created_at DESC.
pub fn list_watched_folders(conn: &Connection) -> Result<Vec<serde_json::Value>> {
    let mut stmt = conn.prepare_cached(
        "SELECT id, folder_path, is_active, last_scan_at, created_at, folder_playlists FROM watched_folders ORDER BY created_at DESC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(serde_json::json!({
            "id": row.get::<_, i64>(0)?,
            "folder_path": row.get::<_, String>(1)?,
            "is_active": row.get::<_, i64>(2)? != 0,
            "last_scan_at": row.get::<_, Option<String>>(3)?,
            "created_at": row.get::<_, String>(4)?,
            "folder_playlists": row.get::<_, i64>(5)? != 0,
        }))
    })?;
    let mut data = Vec::new();
    for r in rows {
        let mut folder = r?;
        let path = folder["folder_path"].as_str().unwrap_or_default();
        folder["song_count"] = count_songs_under(conn, path)?.into();
        data.push(folder);
    }
    Ok(data)
}

/// Get a watched folder by path. Returns (id, is_active) or None.
pub fn get_watched_folder_by_path(conn: &Connection, path: &str) -> Result<Option<(i64, bool)>> {
    conn.query_row(
        "SELECT id, is_active FROM watched_folders WHERE folder_path = ?1",
        [path],
        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)? != 0)),
    )
    .optional()
    .map_err(Into::into)
}

/// Reactivate a watched folder (set is_active = 1).
pub fn reactivate_watched_folder(conn: &Connection, folder_id: i64) -> Result<()> {
    conn.execute(
        "UPDATE watched_folders SET is_active = 1 WHERE id = ?1",
        [folder_id],
    )?;
    Ok(())
}

/// Insert a new watched folder. Returns the new row ID.
pub fn insert_watched_folder(conn: &Connection, path: &str) -> Result<i64> {
    conn.execute(
        "INSERT INTO watched_folders (folder_path) VALUES (?1)",
        [path],
    )?;
    Ok(conn.last_insert_rowid())
}

/// Whether the folders in a watched folder get playlists.
pub fn set_watched_folder_playlists(conn: &Connection, folder_id: i64, wanted: bool) -> Result<()> {
    conn.execute(
        "UPDATE watched_folders SET folder_playlists = ?1 WHERE id = ?2",
        rusqlite::params![wanted, folder_id],
    )?;
    Ok(())
}

pub fn watched_folder_exists(conn: &Connection, folder_id: i64) -> Result<bool> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM watched_folders WHERE id = ?1",
        [folder_id],
        |row| row.get(0),
    )?;
    Ok(count > 0)
}

/// Delete a watched folder by ID.
pub fn delete_watched_folder(conn: &Connection, folder_id: i64) -> Result<()> {
    conn.execute("DELETE FROM watched_folders WHERE id = ?1", [folder_id])?;
    Ok(())
}

/// Get the folder path for a watched folder by ID.
pub fn get_watched_folder_path(conn: &Connection, folder_id: i64) -> Result<Option<String>> {
    conn.query_row(
        "SELECT folder_path FROM watched_folders WHERE id = ?1",
        [folder_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(Into::into)
}

/// A watched folder was read to its end just now.
pub fn watched_folder_was_read(conn: &Connection, folder_path: &str) -> Result<()> {
    conn.execute(
        "UPDATE watched_folders SET last_scan_at = ?1 WHERE folder_path = ?2",
        [chrono_now().as_str(), folder_path],
    )?;
    Ok(())
}

/// List active watched folders for the background watcher.
/// Returns (id, folder_path) pairs.
pub fn list_active_watched_folders(conn: &Connection) -> Result<Vec<(i64, String)>> {
    let mut stmt =
        conn.prepare_cached("SELECT id, folder_path FROM watched_folders WHERE is_active = 1")?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
    })?;
    let mut data = Vec::new();
    for r in rows {
        data.push(r?);
    }
    Ok(data)
}

// ── Smart Playlist Definitions ────────────────────────────────────────

/// Create a smart playlist atomically: inserts a backing `playlists` row,
/// then inserts the definition row. On any failure, the transaction is
/// rolled back so no orphan playlists remain.
///
/// Returns Ok(id) on success, or EmptyName / DuplicateName / InvalidQuery.
pub fn create_smart_playlist(
    conn: &Connection,
    name: &str,
    color: Option<&str>,
    emoji: Option<&str>,
    query: &str,
) -> Result<i64, PlaylistError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(PlaylistError::EmptyName);
    }
    let query = query.trim();
    if query.is_empty() {
        return Err(PlaylistError::InvalidQuery("empty query".to_string()));
    }
    // Validate query through the Rust filter parser
    if let Err(e) = crate::filter::parse(query) {
        return Err(PlaylistError::InvalidQuery(e.to_string()));
    }

    let now = chrono_now();

    // Atomic: BEGIN IMMEDIATE → insert playlist → insert definition → COMMIT.
    // Any failure (including COMMIT) rolls back before returning.
    conn.execute_batch("BEGIN IMMEDIATE")?;
    let result = (|| -> Result<i64, PlaylistError> {
        conn.execute(
            "INSERT INTO playlists (name, color, emoji, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![name, color, emoji, now, now],
        )
        .map_err(|e| {
            if is_unique_violation(&e) {
                PlaylistError::DuplicateName
            } else {
                e.into()
            }
        })?;
        let playlist_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO smart_playlist_definitions (playlist_id, query, created_at, updated_at) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params![playlist_id, query, now, now],
        )?;
        conn.execute_batch("COMMIT")?;
        Ok(playlist_id)
    })();
    if result.is_err() {
        let _ = conn.execute_batch("ROLLBACK");
    }
    result
}

/// List all smart playlists as definition representations, ordered by name.
pub fn list_smart_playlists(conn: &Connection) -> Result<Vec<serde_json::Value>> {
    let mut stmt = conn.prepare(
        "SELECT p.id, p.name, p.color, p.emoji, p.image_url, sp.query, sp.created_at, sp.updated_at
         FROM smart_playlist_definitions sp
         JOIN playlists p ON p.id = sp.playlist_id
         ORDER BY p.name ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(serde_json::json!({
            "id": row.get::<_, i64>(0)?,
            "name": row.get::<_, String>(1)?,
            "color": row.get::<_, Option<String>>(2)?,
            "emoji": row.get::<_, Option<String>>(3)?,
            "image_url": row.get::<_, Option<String>>(4)?,
            "query": row.get::<_, String>(5)?,
            "created_at": row.get::<_, String>(6)?,
            "updated_at": row.get::<_, String>(7)?,
        }))
    })?;
    let mut data = Vec::new();
    for r in rows {
        data.push(r?);
    }
    Ok(data)
}

/// Get a single smart playlist definition by ID.
/// Returns Ok(None) if the ID is absent or refers to a manual playlist.
pub fn get_smart_playlist(conn: &Connection, playlist_id: i64) -> Result<Option<serde_json::Value>> {
    let result = conn.query_row(
        "SELECT p.id, p.name, p.color, p.emoji, p.image_url, sp.query, sp.created_at, sp.updated_at
         FROM smart_playlist_definitions sp
         JOIN playlists p ON p.id = sp.playlist_id
         WHERE sp.playlist_id = ?1",
        [playlist_id],
        |row| {
            Ok(serde_json::json!({
                "id": row.get::<_, i64>(0)?,
                "name": row.get::<_, String>(1)?,
                "color": row.get::<_, Option<String>>(2)?,
                "emoji": row.get::<_, Option<String>>(3)?,
                "image_url": row.get::<_, Option<String>>(4)?,
                "query": row.get::<_, String>(5)?,
                "created_at": row.get::<_, String>(6)?,
                "updated_at": row.get::<_, String>(7)?,
            }))
        },
    );
    match result {
        Ok(v) => Ok(Some(v)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// Update a smart playlist. Only supplied fields are changed.
/// If `query` is provided, it must be non-empty and valid.
/// Returns Ok(true) if updated, Ok(false) if not found or not a smart playlist.
pub fn update_smart_playlist(
    conn: &Connection,
    playlist_id: i64,
    name: Option<&str>,
    color: Option<Option<&str>>,
    emoji: Option<Option<&str>>,
    query: Option<&str>,
) -> Result<bool, PlaylistError> {
    // Check it's a smart playlist
    let exists: bool = conn.query_row(
        "SELECT COUNT(*) FROM smart_playlist_definitions WHERE playlist_id = ?1",
        [playlist_id],
        |r| r.get::<_, i64>(0),
    )? > 0;
    if !exists {
        return Ok(false);
    }

    // Validate name if provided
    if name.is_some_and(|n| n.trim().is_empty()) {
        return Err(PlaylistError::EmptyName);
    }

    // Validate query if provided
    if let Some(q) = query {
        let q = q.trim();
        if q.is_empty() {
            return Err(PlaylistError::InvalidQuery("empty query".to_string()));
        }
        if let Err(e) = crate::filter::parse(q) {
            return Err(PlaylistError::InvalidQuery(e.to_string()));
        }
    }

    let now = chrono_now();

    // Atomic: BEGIN IMMEDIATE → update playlist → update definition → COMMIT.
    // Any failure (including COMMIT) rolls back before returning.
    conn.execute_batch("BEGIN IMMEDIATE")?;
    let result = (|| -> Result<(), PlaylistError> {
        // Update playlist fields if provided
        let mut pl_sets = Vec::new();
        let mut pl_params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
        let mut idx = 1usize;

        if let Some(n) = name {
            pl_sets.push(format!("name = ?{idx}"));
            pl_params.push(Box::new(n.trim().to_string()));
            idx += 1;
        }
        if let Some(c) = color {
            pl_sets.push(format!("color = ?{idx}"));
            pl_params.push(Box::new(c.map(|s| s.to_string())));
            idx += 1;
        }
        if let Some(e) = emoji {
            pl_sets.push(format!("emoji = ?{idx}"));
            pl_params.push(Box::new(e.map(|s| s.to_string())));
            idx += 1;
        }

        if !pl_sets.is_empty() {
            pl_sets.push(format!("updated_at = ?{idx}"));
            pl_params.push(Box::new(now.clone()));
            idx += 1;

            let sql = format!("UPDATE playlists SET {} WHERE id = ?{idx}", pl_sets.join(", "));
            pl_params.push(Box::new(playlist_id));
            conn.execute(
                &sql,
                rusqlite::params_from_iter(pl_params.iter().map(|p| p.as_ref())),
            )
            .map_err(|e| {
                if is_unique_violation(&e) {
                    PlaylistError::DuplicateName
                } else {
                    e.into()
                }
            })?;
        }

        // Update definition query if provided
        if let Some(q) = query {
            conn.execute(
                "UPDATE smart_playlist_definitions SET query = ?1, updated_at = ?2 WHERE playlist_id = ?3",
                rusqlite::params![q.trim(), now, playlist_id],
            )?;
        } else if pl_sets.is_empty() {
            // Nothing to update — but still touch updated_at on the definition
            conn.execute(
                "UPDATE smart_playlist_definitions SET updated_at = ?1 WHERE playlist_id = ?2",
                rusqlite::params![now, playlist_id],
            )?;
        }

        conn.execute_batch("COMMIT")?;
        Ok(())
    })();
    match result {
        Ok(()) => Ok(true),
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}

/// Delete a smart playlist. The FK cascade removes the definition row.
/// Returns Ok(true) if deleted, Ok(false) if not found or not a smart playlist.
/// Returns Err(IsManual) if the ID refers to a manual playlist.
pub fn delete_smart_playlist(conn: &Connection, playlist_id: i64) -> Result<bool, PlaylistError> {
    // Check if it's a smart playlist
    let is_smart: bool = conn.query_row(
        "SELECT COUNT(*) FROM smart_playlist_definitions WHERE playlist_id = ?1",
        [playlist_id],
        |r| r.get::<_, i64>(0),
    )? > 0;

    if !is_smart {
        // Check if it exists as a manual playlist
        let is_manual: bool = conn.query_row(
            "SELECT COUNT(*) FROM playlists WHERE id = ?1",
            [playlist_id],
            |r| r.get::<_, i64>(0),
        )? > 0;
        if is_manual {
            return Err(PlaylistError::IsManual);
        }
        return Ok(false);
    }

    // Delete the backing playlist — FK cascade removes the definition
    let affected = conn.execute("DELETE FROM playlists WHERE id = ?1", [playlist_id])?;
    Ok(affected > 0)
}

/// Resolve a smart playlist: load its stored query and run the filter engine.
/// Returns `Ok(None)` if the ID is absent or refers to a manual playlist.
/// Returns `Err` if the stored query cannot be parsed (degraded state).
pub fn resolve_smart_playlist(conn: &Connection, playlist_id: i64) -> Result<Option<Written>> {
    use rusqlite::OptionalExtension;

    let query: Option<String> = conn
        .query_row(
            "SELECT query FROM smart_playlist_definitions WHERE playlist_id = ?1",
            [playlist_id],
            |r| r.get(0),
        )
        .optional()?;
    query.map(|query| filter_songs_written(conn, &query)).transpose()
}

/// Like `resolve_smart_playlist`, but sorted and windowed in SQL; also returns
/// the total match count. `Ok(None)` if the ID is absent or not smart.
pub fn resolve_smart_playlist_page(
    conn: &Connection,
    playlist_id: i64,
    page: &FilterPage<'_>,
) -> Result<Option<(Vec<serde_json::Value>, i64)>> {
    let query: Option<String> = conn
        .query_row(
            "SELECT query FROM smart_playlist_definitions WHERE playlist_id = ?1",
            [playlist_id],
            |r| r.get(0),
        )
        .optional()?;
    match query {
        Some(q) => Ok(Some(filter_songs_page(conn, &q, page)?)),
        None => Ok(None),
    }
}

/// Check if a playlist_id is a smart playlist.
/// Returns Ok(true) if smart, Ok(false) if manual or nonexistent.
fn is_smart_playlist(conn: &Connection, playlist_id: i64) -> rusqlite::Result<bool> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM smart_playlist_definitions WHERE playlist_id = ?1",
        [playlist_id],
        |r| r.get(0),
    )?;
    Ok(count > 0)
}

mod written;
pub use written::{Written, filter_songs_written, playlist_written, songs_by_ids_written};

#[cfg(test)]
mod same_answers;

#[cfg(test)]
mod tests {
    use super::*;

    /// Helper: open an in-memory DB with the songs table.
    fn test_db() -> rusqlite::Connection {
        crate::db::open_memory().unwrap()
    }

    fn insert_song(conn: &rusqlite::Connection, id: i64, file_path: &str) {
        conn.execute(
            "INSERT INTO songs (id, title, artist, file_path, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, '', '')",
            rusqlite::params![id, format!("Song {}", id), "Test", file_path],
        )
        .unwrap();
    }

    #[test]
    fn an_album_of_songs_from_youtube_has_the_picture_of_one_of_them() {
        let conn = test_db();
        conn.execute_batch(
            "INSERT INTO songs (id, title, artist, album, source, external_id, artwork_url, created_at, updated_at) VALUES
               (1, 'One', 'A', 'Harbor', 'addon:youtube', 'x', NULL, '', ''),
               (2, 'Two', 'A', 'Harbor', 'addon:youtube', 'y', 'https://pictures.test/harbor.jpg', '', '')",
        )
        .unwrap();
        let (albums, _) = list_albums(&conn).unwrap();
        assert_eq!((&albums[0]["source"], &albums[0]["artwork_url"]), (&"addon:youtube".into(), &"https://pictures.test/harbor.jpg".into()));
    }

    #[test]
    fn a_soundtrack_is_one_album_whatever_else_its_songs_say() {
        let conn = test_db();
        conn.execute_batch(
            r#"INSERT INTO songs (id, title, artist, album, album_tag, album_artist, source, external_id, created_at, updated_at) VALUES
               (1, 'One', 'X', 'Harbor', NULL, 'Mira', 'addon:youtube', 'a', '', ''),
               (2, 'Two', 'Y', 'Harbor', 'Harbor (Original Motion Picture Soundtrack)', 'Mira', 'addon:youtube', 'b', '', ''),
               (3, 'Three', 'Z', 'Harbor', NULL, 'Mira, Ola', 'addon:youtube', 'c', '', ''),
               (4, 'Four', 'Z', 'Harbor', 'Four (From "Harbor")', 'Z', 'addon:youtube', 'd', '', ''),
               (5, 'Five', 'Miraculous', 'Harbor', NULL, 'Miraculous', 'addon:youtube', 'e', '', '')"#,
        )
        .unwrap();
        let found: Vec<(String, Vec<i64>)> = albums(&conn, None, false)
            .unwrap()
            .into_iter()
            .map(|a| (a.artist, a.songs.iter().map(|s| s.id).collect()))
            .collect();
        // a single of a film joins where one album alone has its name
        assert_eq!(found, [("Mira".into(), vec![1, 2, 3]), ("Miraculous".into(), vec![5]), ("Z".into(), vec![4])]);
    }

    #[test]
    fn test_folder_tree_unix_paths() {
        let conn = test_db();
        insert_song(&conn, 1, "/music/rock/song1.mp3");
        insert_song(&conn, 2, "/music/rock/song2.mp3");
        insert_song(&conn, 3, "/music/anime/song3.mp3");

        let (tree, _total_folders, total_songs) = list_folder_tree(&conn).unwrap();
        assert_eq!(total_songs, 3);
        let arr = tree.as_array().unwrap();
        // Single root: /music
        assert_eq!(arr.len(), 1);
        assert_eq!(arr[0]["name"], "music");
        assert_eq!(arr[0]["path"], "/music");
        // Two children: anime, rock
        let subs = arr[0]["subfolders"].as_array().unwrap();
        assert_eq!(subs.len(), 2);
    }

    #[test]
    fn test_folder_tree_windows_backslash_paths() {
        let conn = test_db();
        // Simulate paths stored with backslashes
        insert_song(&conn, 1, r"D:\music\rock\song1.mp3");
        insert_song(&conn, 2, r"D:\music\anime\song2.mp3");

        let (tree, _, total_songs) = list_folder_tree(&conn).unwrap();
        assert_eq!(total_songs, 2);
        let arr = tree.as_array().unwrap();
        // Should create a D: root
        assert_eq!(arr.len(), 1);
        assert_eq!(arr[0]["name"], "D:");
        assert_eq!(arr[0]["path"], "/D:");
        let subs = arr[0]["subfolders"].as_array().unwrap();
        assert_eq!(subs.len(), 1);
        assert_eq!(subs[0]["name"], "music");
    }

    #[test]
    fn test_folder_tree_windows_verbatim_prefix_stripped() {
        let conn = test_db();
        // Simulate paths stored with \\?\ prefix (Rust canonicalize on Windows)
        insert_song(&conn, 1, r"\\?\D:\Music\OP\song1.mp3");
        insert_song(&conn, 2, r"\\?\D:\Music\Rock\song2.mp3");

        let (tree, _, total_songs) = list_folder_tree(&conn).unwrap();
        assert_eq!(total_songs, 2);
        let arr = tree.as_array().unwrap();
        // After stripping \\?\, paths become D:/Music/...
        // So root should be D: (not ? or \\)
        assert_eq!(arr.len(), 1);
        assert_eq!(arr[0]["name"], "D:");
        assert_eq!(arr[0]["path"], "/D:");
        let subs = arr[0]["subfolders"].as_array().unwrap();
        assert_eq!(subs.len(), 1);
        assert_eq!(subs[0]["name"], "Music");
    }

    #[test]
    fn test_folder_tree_mixed_path_formats() {
        let conn = test_db();
        // Mix of old (no drive letter) and new (with drive letter) paths
        insert_song(&conn, 1, "/music/rock/song1.mp3");
        insert_song(&conn, 2, r"D:\Music\OP\song2.mp3");

        let (tree, _, total_songs) = list_folder_tree(&conn).unwrap();
        assert_eq!(total_songs, 2);
        let arr = tree.as_array().unwrap();
        // Should have two roots: /music and D:
        assert_eq!(arr.len(), 2);
        let names: Vec<&str> = arr.iter().map(|r| r["name"].as_str().unwrap()).collect();
        assert!(names.contains(&"music"));
        assert!(names.contains(&"D:"));
    }

    #[test]
    fn test_folder_tree_windows_forward_slash() {
        let conn = test_db();
        // Paths already normalized to forward slashes (with drive letter)
        insert_song(&conn, 1, "D:/Music/OP/song1.mp3");
        insert_song(&conn, 2, "D:/Music/Rock/song2.mp3");

        let (tree, _, total_songs) = list_folder_tree(&conn).unwrap();
        assert_eq!(total_songs, 2);
        let arr = tree.as_array().unwrap();
        assert_eq!(arr.len(), 1);
        assert_eq!(arr[0]["name"], "D:");
        assert_eq!(arr[0]["path"], "/D:");
    }

    /// Regression: list_folder_songs must match stored paths that still
    /// carry the Windows verbatim prefix (\\?\).  The folder tree strips
    /// this prefix via normalize_path, so the query path is clean — the
    /// SQL normalization in list_folder_songs must do the same.
    #[test]
    fn test_list_folder_songs_strips_verbatim_prefix() {
        let conn = test_db();
        // Simulate stale rows stored with \\?\ prefix (Rust canonicalize on Windows)
        insert_song(&conn, 1, r"\\?\D:\Music\OP\song1.mp3");
        insert_song(&conn, 2, r"\\?\D:\Music\OP\song2.mp3");
        insert_song(&conn, 3, r"\\?\D:\Music\Rock\song3.mp3");

        // Query with clean path (as the folder tree would emit)
        let (songs, total) = list_folder_songs(&conn, "D:/Music/OP", true, 100, 0).unwrap();
        assert_eq!(total, 2, "Should match 2 songs under D:/Music/OP");
        assert_eq!(songs.len(), 2);
    }

    /// Non-recursive variant must also strip verbatim prefix.
    #[test]
    fn test_list_folder_songs_strips_verbatim_prefix_non_recursive() {
        let conn = test_db();
        insert_song(&conn, 1, r"\\?\D:\Music\OP\song1.mp3");
        insert_song(&conn, 2, r"\\?\D:\Music\OP\Sub\song2.mp3");

        // Non-recursive: only direct children, not deeper subfolders
        let (songs, total) = list_folder_songs(&conn, "D:/Music/OP", false, 100, 0).unwrap();
        assert_eq!(total, 1, "Non-recursive should match only direct children");
        assert_eq!(songs.len(), 1);
    }

    // ── Source filter tests ──────────────────────────────────────────────

    fn insert_song_with_source(
        conn: &rusqlite::Connection,
        id: i64,
        title: &str,
        source: &str,
    ) {
        conn.execute(
            "INSERT INTO songs (id, title, artist, source, file_path, created_at, updated_at) \
             VALUES (?1, ?2, 'Test', ?3, ?4, '', '')",
            rusqlite::params![id, title, source, format!("/music/{}.mp3", id)],
        )
        .unwrap();
    }

    #[test]
    fn test_list_songs_no_source_filter_returns_all() {
        let conn = test_db();
        insert_song_with_source(&conn, 1, "Local Song", "local_scan");
        insert_song_with_source(&conn, 2, "Manual Song", "manual");
        insert_song_with_source(&conn, 3, "Addon Song", "addon:spotify");

        let (songs, total) = list_songs(&conn, None, None, "title", "asc", 100, 0).unwrap();
        assert_eq!(total, 3);
        assert_eq!(songs.len(), 3);
    }

    #[test]
    fn test_list_songs_source_filter_offline() {
        let conn = test_db();
        insert_song_with_source(&conn, 1, "Local Song", "local_scan");
        insert_song_with_source(&conn, 2, "Manual Song", "manual");
        insert_song_with_source(&conn, 3, "Addon Song", "addon:spotify");

        let (songs, total) =
            list_songs(&conn, None, Some("offline"), "title", "asc", 100, 0).unwrap();
        assert_eq!(total, 2, "offline should match local_scan and manual");
        assert_eq!(songs.len(), 2);
        let titles: Vec<&str> = songs.iter().map(|s| s["title"].as_str().unwrap()).collect();
        assert!(titles.contains(&"Local Song"));
        assert!(titles.contains(&"Manual Song"));
    }
    #[test]
    fn test_list_songs_source_filter_addon() {
        let conn = test_db();
        insert_song_with_source(&conn, 1, "Spotify Song", "addon:spotify");
        insert_song_with_source(&conn, 2, "Tidal Song", "addon:tidal");
        insert_song_with_source(&conn, 3, "Local Song", "local_scan");

        let (songs, total) = list_songs(&conn, None, Some("addon:spotify"), "title", "asc", 100, 0).unwrap();
        assert_eq!(total, 1);
        assert_eq!(songs[0]["title"], "Spotify Song");
    }

    #[test]
    fn test_list_songs_source_filter_combined_with_search() {
        let conn = test_db();
        insert_song_with_source(&conn, 1, "Rock Anthem", "local_scan");
        insert_song_with_source(&conn, 2, "Rock Ballad", "addon:spotify");
        insert_song_with_source(&conn, 3, "Pop Hit", "manual");

        let (songs, total) = list_songs(&conn, Some("Rock"), Some("offline"), "title", "asc", 100, 0).unwrap();
        assert_eq!(total, 1, "search 'Rock' + offline should match only 'Rock Anthem'");
        assert_eq!(songs[0]["title"], "Rock Anthem");
    }

    #[test]
    fn test_list_songs_source_filter_with_pagination() {
        let conn = test_db();
        for i in 1..=5 {
            insert_song_with_source(&conn, i, &format!("Song {}", i), "addon:spotify");
        }
        insert_song_with_source(&conn, 6, "Local Song", "local_scan");

        // Page 1: 3 addon songs
        let (songs, total) = list_songs(&conn, None, Some("addon:spotify"), "title", "asc", 3, 0).unwrap();
        assert_eq!(total, 5, "total should be 5 addon songs");
        assert_eq!(songs.len(), 3);

        // Page 2: remaining 2 addon songs
        let (songs2, _) = list_songs(&conn, None, Some("addon:spotify"), "title", "asc", 3, 3).unwrap();
        assert_eq!(songs2.len(), 2);
    }

    /// A server's song has no file. A row that names one all the same is still
    /// not part of any folder.
    #[test]
    fn server_songs_stay_out_of_the_folder_tree_and_its_counts() {
        let conn = test_db();
        insert_song(&conn, 1, "/music/a.mp3");
        insert_song(&conn, 2, "/music/b.mp3");
        insert_song(&conn, 3, "/music/sub/c.mp3");
        conn.execute("UPDATE songs SET source = 'server:1' WHERE id > 1", []).unwrap();
        conn.execute("INSERT INTO watched_folders (folder_path) VALUES ('/music')", []).unwrap();

        let (tree, folders, songs) = list_folder_tree(&conn).unwrap();
        assert_eq!((folders, songs), (1, 1), "{tree}");
        for recursive in [true, false] {
            let (data, total) = list_folder_songs(&conn, "/music", recursive, 10, 0).unwrap();
            assert_eq!((total, data.len()), (1, 1), "recursive: {recursive}");
        }
        assert_eq!(list_watched_folders(&conn).unwrap()[0]["song_count"], 1);
    }

    #[test]
    fn search_knows_no_capitals_in_any_script() {
        let conn = test_db();
        for (id, column, value) in [
            (1, "title", "Été"),
            (2, "album", "Бах"),
            (3, "artist", "Άρης"),
            (4, "artists", "[\"Østby\"]"),
            (5, "featured_artists", "[\"Æther\"]"),
            (6, "title", "ΟΔΟΣ"),
            (7, "title", "50% été"),
        ] {
            insert_song(&conn, id, &format!("/m/{id}.mp3"));
            conn.execute(&format!("UPDATE songs SET {column} = ?1 WHERE id = ?2"), rusqlite::params![value, id]).unwrap();
        }
        for (search, found) in [
            ("été", vec![1, 7]),
            ("ÉTÉ", vec![1, 7]),
            ("бах", vec![2]),
            ("БАХ", vec![2]),
            ("άρης", vec![3]),
            ("ΆΡΗΣ", vec![3]),
            ("ØSTBY", vec![4]),
            ("æther", vec![5]),
            // a sigma at the end of a word is another letter only when small
            ("οδος", vec![6]),
            ("οδοσ", vec![6]),
            ("0% É", vec![7]),
            ("_été", vec![1, 7]),
            ("_", vec![]),
            // an accent left out, and two words in any order
            ("ete", vec![1, 7]),
            ("ete 50", vec![7]),
            ("%", vec![7]),
            ("song", vec![2, 3, 4, 5]),
        ] {
            let mut ids = list_song_ids(&conn, Some(search), None, "title", "asc").unwrap();
            ids.sort();
            assert_eq!(ids, found, "{search}");
            let (songs, total) = list_songs(&conn, Some(search), None, "title", "asc", 50, 0).unwrap();
            assert_eq!((songs.len(), total), (found.len(), found.len() as i64), "{search}");
        }
    }

    fn names_of_tags(conn: &rusqlite::Connection) -> Vec<String> {
        list_tags(conn).unwrap().0.iter().map(|t| t["name"].as_str().unwrap().to_string()).collect()
    }

    #[test]
    fn a_comma_ends_the_name_of_a_new_tag() {
        let conn = test_db();
        insert_song(&conn, 1, "/m/1.mp3");
        let (_, name, _) = create_tag(&conn, " B, a,,b ").unwrap();
        assert_eq!((name.as_str(), names_of_tags(&conn)), ("b", vec!["a".to_string(), "b".to_string()]));
        assert_eq!(create_tag(&conn, "a, b").unwrap_err().to_string(), "duplicate_tag");
        assert_eq!(create_tag(&conn, " , ").unwrap_err().to_string(), "empty_name");
        // one of them is new
        assert_eq!(create_tag(&conn, "a, c").unwrap().1, "c");
        assign_tags(&conn, 1, &["C, D".to_string(), "d".to_string()]).unwrap();
        assert_eq!(get_song(&conn, 1).unwrap().unwrap()["tags"], serde_json::json!(["c", "d"]));
    }

    #[test]
    fn a_tag_that_has_a_comma_already_stays_one() {
        let conn = test_db();
        insert_song(&conn, 1, "/m/1.mp3");
        conn.execute("INSERT INTO tags (name, created_at) VALUES ('road, trip', 'then')", []).unwrap();
        assert_eq!(create_tag(&conn, "Road, Trip").unwrap_err().to_string(), "duplicate_tag");
        assign_tags(&conn, 1, &["Road, Trip".to_string()]).unwrap();
        assert_eq!(names_of_tags(&conn), ["road, trip"]);
    }

    /// Playlist 1 with songs 1 to 3 of a minute each, in that order.
    fn playlist_of_three() -> rusqlite::Connection {
        let conn = test_db();
        create_playlist(&conn, "P", None, None).unwrap();
        for id in 1..=3 {
            insert_song(&conn, id, &format!("/m/{id}.mp3"));
            conn.execute("UPDATE songs SET duration = 60 WHERE id = ?1", [id]).unwrap();
            add_song_to_playlist(&conn, 1, id).unwrap();
        }
        conn
    }

    fn places(conn: &rusqlite::Connection) -> Vec<(i64, i64)> {
        conn.prepare("SELECT song_id, position FROM playlist_songs WHERE playlist_id = 1 ORDER BY position, song_id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    #[test]
    fn many_songs_go_to_the_end_in_their_order() {
        let conn = playlist_of_three();
        for id in 4..=6 {
            insert_song(&conn, id, &format!("/m/{id}.mp3"));
        }
        let done = add_songs_to_playlist(&conn, 1, &[6, 2, 99, 4, 6]).unwrap();
        assert_eq!(done, AddedSongs { added: 2, already_there: vec![2, 6], not_found: vec![99] });
        assert_eq!(places(&conn), [(1, 0), (2, 1), (3, 2), (6, 3), (4, 4)]);
        assert!(matches!(add_songs_to_playlist(&conn, 9, &[5]), Err(PlaylistError::NotFound)));
        let smart = create_smart_playlist(&conn, "S", None, None, "played:0").unwrap();
        assert!(matches!(add_songs_to_playlist(&conn, smart, &[5]), Err(PlaylistError::IsSmart)));
    }

    #[test]
    fn many_songs_are_added_together_or_not_at_all() {
        let conn = playlist_of_three();
        for id in 4..=5 {
            insert_song(&conn, id, &format!("/m/{id}.mp3"));
        }
        conn.execute_batch(
            "CREATE TRIGGER no_room BEFORE INSERT ON playlist_songs WHEN NEW.song_id = 5 BEGIN SELECT RAISE(ABORT, 'full'); END",
        )
        .unwrap();
        assert!(add_songs_to_playlist(&conn, 1, &[4, 5]).is_err());
        assert_eq!(places(&conn), [(1, 0), (2, 1), (3, 2)]);
        assert!(create_playlist_with(&conn, "New", &[4, 5]).is_err());
        assert_eq!(list_playlists(&conn).unwrap().len(), 1);
        let (id, done) = create_playlist_with(&conn, "New", &[4, 1]).unwrap();
        assert_eq!((id, done.added), (2, 2));
    }

    #[test]
    fn an_order_that_does_not_name_every_song_once_changes_nothing() {
        let conn = playlist_of_three();
        for ids in [&[1, 1, 2, 3][..], &[3, 2], &[3, 2, 1, 4], &[1, 1, 2], &[]] {
            let refused = reorder_playlist_songs(&conn, 1, ids, &[]);
            assert!(matches!(refused, Err(PlaylistError::IdMismatch)), "{ids:?}: {refused:?}");
            assert_eq!(places(&conn), [(1, 0), (2, 1), (3, 2)], "{ids:?}");
        }
        reorder_playlist_songs(&conn, 1, &[3, 1, 2], &[]).unwrap();
        assert_eq!(places(&conn), [(3, 0), (1, 1), (2, 2)]);
    }

    #[test]
    fn an_order_that_fails_halfway_leaves_the_old_one() {
        let conn = playlist_of_three();
        conn.execute_batch(
            "CREATE TRIGGER no_room BEFORE UPDATE ON playlist_songs WHEN NEW.song_id = 1
             BEGIN SELECT RAISE(ABORT, 'full'); END",
        )
        .unwrap();
        assert!(matches!(reorder_playlist_songs(&conn, 1, &[3, 1, 2], &[]), Err(PlaylistError::Db(_))));
        assert_eq!(places(&conn), [(1, 0), (2, 1), (3, 2)]);
        assert!(conn.is_autocommit());
    }

    #[test]
    fn a_trim_before_the_start_is_refused() {
        let conn = playlist_of_three();
        for (start, end) in [(-5, 10), (0, -10), (-5, 0)] {
            let refused = update_song_timing(&conn, 1, 1, start, end);
            assert!(matches!(refused, Err(PlaylistError::InvalidTiming)), "{start} to {end}: {refused:?}");
        }
        assert_eq!(update_song_timing(&conn, 1, 1, 10_000, 90_000).unwrap(), (10_000, 60_000));
    }

    #[test]
    fn a_trim_past_the_end_is_refused() {
        let conn = playlist_of_three();
        for (start, end) in [(60_000, 0), (70_000, 0), (70_000, 80_000)] {
            let refused = update_song_timing(&conn, 1, 1, start, end);
            assert!(matches!(refused, Err(PlaylistError::InvalidTiming)), "{start} to {end}: {refused:?}");
        }
        assert_eq!(update_song_timing(&conn, 1, 1, 59_000, 0).unwrap(), (59_000, 0));
        for unknown in ["NULL", "0"] {
            conn.execute(&format!("UPDATE songs SET duration = {unknown} WHERE id = 1"), []).unwrap();
            assert_eq!(update_song_timing(&conn, 1, 1, 70_000, 80_000).unwrap(), (70_000, 80_000));
        }
    }
}
