//! The user's own music servers and their songs, which are ordinary `songs`
//! rows with `source = "server:<id>"`, the server's song id in `external_id`
//! and no file.

use std::collections::{HashMap, HashSet};

use anyhow::Result;
use rusqlite::types::Value;
use rusqlite::{
    Connection, OptionalExtension, Row, Transaction, TransactionBehavior, params, params_from_iter,
};

use super::queries::{ImportSong, chrono_now};
use super::{edits, kept, waiting};
use crate::scanner::analysis::Look;
use crate::scanner::remote::{Art, FileTags};
use crate::subsonic::RemoteSong;
use crate::webdav::names::Named;

#[derive(Debug, Clone, serde::Serialize)]
pub struct Server {
    pub id: i64,
    pub kind: String,
    pub name: String,
    pub base_url: String,
    /// Where the same server answers when `base_url` cannot be reached.
    pub second_url: Option<String>,
    pub username: String,
    pub added_at: String,
    pub last_sync_at: Option<String>,
    pub last_error: Option<String>,
    pub song_count: i64,
    /// Those of them not marked missing.
    pub present_count: i64,
    /// Minutes between two looks while Aurora is open; `None` is an hour, 0 only by hand.
    pub look_every: Option<i64>,
    /// Songs the last complete look did not find and did not mark.
    pub held_back: i64,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct Counts {
    pub added: usize,
    pub updated: usize,
    pub unchanged: usize,
    /// Were marked missing and are back.
    pub restored: usize,
}

/// What removing a server takes out of the library.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct Footprint {
    pub songs: i64,
    /// Tag assignments on those songs.
    pub tags: i64,
    pub playlist_entries: i64,
    /// Lines in the history.
    pub plays: i64,
}

/// The `songs.source` of songs whose server was removed: what the listener did with them waits here until a server has
/// them again. No server has the id 0.
pub const REMOVED: &str = "server:0";

/// The `songs.source` of a server's songs.
pub fn source_of(id: i64) -> String {
    format!("server:{id}")
}

/// The server id in a `songs.source`.
pub fn id_of(source: &str) -> Option<i64> {
    source.strip_prefix("server:")?.parse().ok()
}

pub fn insert(conn: &Connection, kind: &str, name: &str, base_url: &str, username: &str) -> Result<i64> {
    conn.execute(
        "INSERT INTO servers (kind, name, base_url, username, added_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![kind, name, base_url, username, chrono_now()],
    )?;
    Ok(conn.last_insert_rowid())
}

const SELECT: &str = "SELECT id, kind, name, base_url, username, added_at, last_sync_at, last_error, \
     (SELECT COUNT(*) FROM songs WHERE source = 'server:' || servers.id), \
     (SELECT COUNT(*) FROM songs WHERE source = 'server:' || servers.id AND missing_since IS NULL), \
     look_every, held_back, second_url FROM servers";

fn server(r: &Row) -> rusqlite::Result<Server> {
    Ok(Server {
        id: r.get(0)?,
        kind: r.get(1)?,
        name: r.get(2)?,
        base_url: r.get(3)?,
        username: r.get(4)?,
        added_at: r.get(5)?,
        last_sync_at: r.get(6)?,
        last_error: r.get(7)?,
        song_count: r.get(8)?,
        present_count: r.get(9)?,
        look_every: r.get(10)?,
        held_back: r.get(11)?,
        second_url: r.get(12)?,
    })
}

/// Change what a server is; its id and songs stay.
pub fn update(conn: &Connection, id: i64, kind: &str, name: &str, base_url: &str, username: &str) -> Result<()> {
    conn.execute(
        "UPDATE servers SET kind = ?2, name = ?3, base_url = ?4, username = ?5 WHERE id = ?1",
        params![id, kind, name, base_url, username],
    )?;
    Ok(())
}

pub fn set_second_url(conn: &Connection, id: i64, url: Option<&str>) -> Result<()> {
    conn.execute("UPDATE servers SET second_url = ?2 WHERE id = ?1", params![id, url])?;
    Ok(())
}

/// A song as its server named it at the last look.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KnownSong {
    pub id: String,
    pub title: String,
    pub duration: Option<i64>,
}

/// Up to `n` songs of a server, by which it is known again.
pub fn known_songs(conn: &Connection, id: i64, n: usize) -> Result<Vec<KnownSong>> {
    let title = edits::said("title");
    let mut stmt = conn.prepare(&format!(
        "SELECT external_id, {title}, duration FROM songs \
         WHERE source = ?1 AND missing_since IS NULL AND external_id IS NOT NULL ORDER BY random() LIMIT ?2"
    ))?;
    let rows = stmt.query_map(params![source_of(id), n as i64], |r| {
        Ok(KnownSong { id: r.get(0)?, title: r.get(1)?, duration: r.get(2)? })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn get(conn: &Connection, id: i64) -> Result<Option<Server>> {
    Ok(conn.query_row(&format!("{SELECT} WHERE id = ?1"), [id], server).optional()?)
}

/// Where a server is and who signs in there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    pub kind: String,
    pub base_url: String,
    pub username: String,
    pub second_url: Option<String>,
}

/// Like `get`, without counting the songs.
pub fn place(conn: &Connection, id: i64) -> Result<Option<Place>> {
    let mut stmt = conn.prepare_cached("SELECT kind, base_url, username, second_url FROM servers WHERE id = ?1")?;
    let found = stmt.query_row([id], |r| {
        Ok(Place { kind: r.get(0)?, base_url: r.get(1)?, username: r.get(2)?, second_url: r.get(3)? })
    });
    Ok(found.optional()?)
}

pub fn list(conn: &Connection) -> Result<Vec<Server>> {
    let mut stmt = conn.prepare(&format!("{SELECT} ORDER BY id"))?;
    let rows = stmt.query_map([], server)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn exists(conn: &Connection, base_url: &str, username: &str) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM servers WHERE base_url = ?1 AND username = ?2)",
        [base_url, username],
        |r| r.get(0),
    )?)
}

/// The song columns a sync owns, in the order `values` gives them.
const COLUMNS: &str = "title, artist, artists, album, album_artist, duration, year, genre, track_number, \
     disc_number, file_format, bitrate, sample_rate, bit_depth, file_size, artwork_url, \
     replaygain_track_gain, replaygain_track_peak, replaygain_album_gain, replaygain_album_peak, album_tag";

fn values(server_id: i64, s: &RemoteSong) -> Vec<Value> {
    let text = |v: &Option<String>| v.clone().map_or(Value::Null, Value::Text);
    let int = |v: Option<i64>| v.map_or(Value::Null, Value::Integer);
    let real = |v: Option<f64>| v.map_or(Value::Null, Value::Real);
    let artists = (!s.artists.is_empty()).then(|| serde_json::json!(s.artists).to_string());
    let cover = s.cover_id.as_deref().and_then(|c| cover_path(server_id, c));
    vec![
        Value::Text(s.title.clone()),
        Value::Text(s.artist.clone()),
        text(&artists),
        text(&s.album),
        text(&s.album_artist),
        int(s.duration),
        int(s.year),
        text(&s.genre),
        int(s.track_number),
        int(s.disc_number),
        text(&s.format),
        int(s.bitrate),
        int(s.sample_rate),
        int(s.bit_depth),
        int(s.size),
        text(&cover),
        real(s.replaygain_track_gain),
        real(s.replaygain_track_peak),
        real(s.replaygain_album_gain),
        real(s.replaygain_album_peak),
        text(&s.album),
    ]
}

/// Aurora's own address for a cover, with the id as one path segment. An id
/// that would change the path (`.`, `..`) gives none.
fn cover_path(server_id: i64, cover_id: &str) -> Option<String> {
    if matches!(cover_id, "." | "..") {
        return None;
    }
    let mut out = format!("/api/servers/{server_id}/cover/");
    for b in cover_id.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    Some(out)
}

/// A write lock from the start: a deferred transaction that reads first fails
/// when another connection (the scanner) writes in between.
pub fn write_tx(conn: &Connection) -> rusqlite::Result<Transaction<'_>> {
    Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
}

/// Add or update one batch in a single short transaction.
pub fn upsert_songs(conn: &Connection, server_id: i64, songs: &[RemoteSong]) -> Result<Counts> {
    let tx = write_tx(conn)?;
    let source = source_of(server_id);
    let now = chrono_now();
    let n = COLUMNS.split(',').count();
    let marks: Vec<String> = (1..=n).map(|i| format!("?{i}")).collect();
    let columns: Vec<(&str, &str)> = COLUMNS.split(',').map(str::trim).zip(marks.iter().map(String::as_str)).collect();
    // what a person typed stays; the rest is taken from the server
    let owned: Vec<String> = columns.iter().map(|(c, v)| edits::kept(c, v)).collect();
    let new: Vec<String> = columns.iter().map(|(c, v)| edits::taken(c, v)).collect();
    let (owned, new, says) = (owned.join(", "), new.join(", "), edits::file_says(columns));
    // ?n+1 is the time, ?n+2 the source, ?n+3 the server's song id.
    let (time, src, ext) = (n + 1, n + 2, n + 3);
    let mut counts = Counts::default();
    {
        let mut restore = tx.prepare_cached(
            "UPDATE songs SET missing_since = NULL \
             WHERE source = ?1 AND external_id = ?2 AND missing_since IS NOT NULL",
        )?;
        let mut update = tx.prepare(&format!(
            "UPDATE songs SET ({COLUMNS}, user_edits, updated_at) = ({owned}, {says}, ?{time}) \
             WHERE source = ?{src} AND external_id = ?{ext} \
             AND (({COLUMNS}) IS NOT ({owned}) OR user_edits IS NOT {says})"
        ))?;
        let mut known =
            tx.prepare_cached("SELECT EXISTS(SELECT 1 FROM songs WHERE source = ?1 AND external_id = ?2)")?;
        let mut insert = tx.prepare(&format!(
            "INSERT INTO songs ({COLUMNS}, created_at, updated_at, source, external_id, metadata_version) \
             VALUES ({new}, ?{time}, ?{time}, ?{src}, ?{ext}, 1)"
        ))?;
        // apart from the rest: a server that begins to name them has not changed its songs
        let mut known_by = tx.prepare(
            "UPDATE songs SET (isrc, mbid) = (?3, ?4) \
             WHERE source = ?1 AND external_id = ?2 AND (isrc, mbid) IS NOT (?3, ?4)",
        )?;
        for song in songs {
            counts.restored += restore.execute(params![source, song.id])?;
            let mut row = values(server_id, song);
            row.extend([Value::Text(now.clone()), Value::Text(source.clone()), Value::Text(song.id.clone())]);
            if update.execute(params_from_iter(&row))? > 0 {
                counts.updated += 1;
            } else if known.query_row(params![source, song.id], |r| r.get::<_, bool>(0))? {
                counts.unchanged += 1;
            } else {
                insert.execute(params_from_iter(&row))?;
                counts.added += 1;
            }
            known_by.execute(params![source, song.id, song.isrc, song.mbid])?;
        }
    }
    tx.commit()?;
    Ok(counts)
}

// ── Songs of cloud storage ──
// Their `external_id` is a path, `file_size` and `file_mtime` tell whether the
// file has changed, and `metadata_version` 0 means its tags are still to be read.

/// One audio file as the listing shows it.
#[derive(Debug, Clone, PartialEq)]
pub struct FileSong {
    pub path: String,
    pub named: Named,
    pub size: Option<i64>,
    /// Stands for the ETag or date.
    pub stamp: f64,
}

/// A date or ETag as a number `file_mtime` holds exactly.
pub fn stamp_of(text: &str) -> f64 {
    use sha1::{Digest, Sha1};
    let hash = Sha1::digest(text.as_bytes());
    let mut first = [0u8; 8];
    first[2..].copy_from_slice(&hash[..6]);
    u64::from_be_bytes(first) as f64
}

/// What a changed file loses until it is read again: the old cover goes with the old content.
const CHANGED: &str = "metadata_version = 0, album_art_path = NULL, dominant_color = NULL, dominant_color_2 = NULL, \
     bleed_thumb = NULL";

/// Add new files under what their paths say. A changed file keeps its tags
/// until they are read again; an unchanged one is left alone.
pub fn upsert_files(conn: &Connection, server_id: i64, files: &[FileSong]) -> Result<Counts> {
    let tx = write_tx(conn)?;
    let source = source_of(server_id);
    let now = chrono_now();
    let mut counts = Counts::default();
    {
        let mut restore = tx.prepare(
            "UPDATE songs SET missing_since = NULL \
             WHERE source = ?1 AND external_id = ?2 AND missing_since IS NOT NULL",
        )?;
        let mut update = tx.prepare(&format!(
            "UPDATE songs SET file_size = ?3, file_mtime = ?4, {CHANGED}, updated_at = ?5 \
             WHERE source = ?1 AND external_id = ?2 AND (file_size IS NOT ?3 OR file_mtime IS NOT ?4)"
        ))?;
        let mut known = tx.prepare("SELECT EXISTS(SELECT 1 FROM songs WHERE source = ?1 AND external_id = ?2)")?;
        let mut insert = tx.prepare(&format!(
            "INSERT INTO songs (title, artist, album, album_tag, track_number, file_format, file_size, file_mtime, \
             created_at, updated_at, source, external_id, metadata_version) \
             VALUES (?1, ?2, {}, {}, ?4, ?5, ?6, ?7, ?8, ?8, ?9, ?10, 0)",
            edits::taken("album", "?3"),
            edits::taken("album_tag", "?3")
        ))?;
        for f in files {
            counts.restored += restore.execute(params![source, f.path])?;
            if update.execute(params![source, f.path, f.size, f.stamp, now])? > 0 {
                counts.updated += 1;
            } else if known.query_row(params![source, f.path], |r| r.get::<_, bool>(0))? {
                counts.unchanged += 1;
            } else {
                let n = &f.named;
                insert.execute(params![
                    n.title, n.artist, n.album, n.track_number, n.format, f.size, f.stamp, now, source, f.path
                ])?;
                counts.added += 1;
            }
        }
    }
    tx.commit()?;
    Ok(counts)
}

/// A file of cloud storage still to be looked at.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unread {
    pub id: i64,
    pub path: String,
    pub size: Option<i64>,
}

fn files_where(conn: &Connection, server_id: i64, condition: &str) -> Result<Vec<Unread>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT id, external_id, file_size FROM songs \
         WHERE source = ?1 AND missing_since IS NULL AND external_id IS NOT NULL AND {condition} ORDER BY id"
    ))?;
    let rows = stmt.query_map([source_of(server_id)], |r| {
        Ok(Unread { id: r.get(0)?, path: r.get(1)?, size: r.get(2)? })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Files whose tags are still to be read.
pub fn unread(conn: &Connection, server_id: i64) -> Result<Vec<Unread>> {
    files_where(conn, server_id, "metadata_version = 0")
}

/// Files without a cover.
pub fn without_art(conn: &Connection, server_id: i64) -> Result<Vec<Unread>> {
    files_where(conn, server_id, "album_art_path IS NULL")
}

pub fn set_art(conn: &Connection, song_id: i64, art: &Art) -> Result<()> {
    let Look { color, color_2, thumb, region: (x, y, w, h) } = &art.look;
    conn.execute(
        "UPDATE songs SET album_art_path = ?2, dominant_color = ?3, dominant_color_2 = ?4, bleed_thumb = ?5, \
         bleed_region_x = ?6, bleed_region_y = ?7, bleed_region_w = ?8, bleed_region_h = ?9 WHERE id = ?1",
        params![song_id, art.file, color, color_2, thumb, x, y, w, h],
    )?;
    Ok(())
}

/// What a file of cloud storage has for a cover.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cover {
    pub id: i64,
    pub path: String,
    pub album: Option<String>,
    pub has_art: bool,
    /// Its large picture was fetched and could not be kept.
    pub lost: bool,
}

pub fn covers(conn: &Connection, server_id: i64) -> Result<Vec<Cover>> {
    let mut stmt = conn.prepare(
        "SELECT id, external_id, COALESCE(album_tag, album), album_art_path IS NOT NULL, metadata_version = 2 FROM songs \
         WHERE source = ?1 AND missing_since IS NULL AND external_id IS NOT NULL ORDER BY id",
    )?;
    let rows = stmt.query_map([source_of(server_id)], |r| {
        Ok(Cover { id: r.get(0)?, path: r.get(1)?, album: r.get(2)?, has_art: r.get(3)?, lost: r.get(4)? })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Give song `to` the cover song `from` has.
pub fn copy_art(conn: &Connection, from: i64, to: i64) -> Result<()> {
    conn.execute(
        "UPDATE songs SET (album_art_path, dominant_color, dominant_color_2, bleed_thumb, bleed_region_x, \
         bleed_region_y, bleed_region_w, bleed_region_h) = (SELECT album_art_path, dominant_color, \
         dominant_color_2, bleed_thumb, bleed_region_x, bleed_region_y, bleed_region_w, bleed_region_h \
         FROM songs WHERE id = ?1) WHERE id = ?2",
        params![from, to],
    )?;
    Ok(())
}

/// Record that the large picture of a file could not be kept, so that it is not
/// fetched again for its folder.
pub fn lose_cover(conn: &Connection, song_id: i64) -> Result<()> {
    conn.execute("UPDATE songs SET metadata_version = 2 WHERE id = ?1", [song_id])?;
    Ok(())
}

/// Keep what a file said, over what its path said, and count it as read. `None`
/// for a file that cannot be read: it keeps its names until it changes.
pub fn set_tags(conn: &Connection, song_id: i64, tags: Option<&FileTags>) -> Result<()> {
    let tx = write_tx(conn)?;
    if let Some(t) = tags {
        let json = |names: &[String]| (!names.is_empty()).then(|| serde_json::json!(names).to_string());
        let (track_gain, track_peak, album_gain, album_peak) = t.replaygain;
        // a file without this tag keeps what its path says, which is not what a person typed
        let or_path = |v: &str, column: &str| format!("COALESCE({v}, {})", edits::said(column));
        let words = [
            ("title", or_path("?2", "title")),
            ("artist", or_path("?3", "artist")),
            ("artists", "?4".into()),
            ("featured_artists", "?5".into()),
            ("album", or_path("?6", "album")),
            ("album_tag", or_path("?6", "album")),
            ("album_artist", "?7".into()),
            ("year", "?9".into()),
            ("genre", "?10".into()),
            ("track_number", or_path("?11", "track_number")),
            ("disc_number", "?12".into()),
        ];
        let sets: String = words.iter().map(|(c, v)| format!("{c} = {}, ", edits::kept(c, v))).collect();
        let says = edits::file_says(words.iter().map(|(c, v)| (*c, v.as_str())));
        tx.execute(
            &format!(
                "UPDATE songs SET {sets}user_edits = {says}, duration = ?8, bitrate = ?13, sample_rate = ?14, \
                 bit_depth = ?15, file_format = COALESCE(?16, file_format), replaygain_track_gain = ?17, \
                 replaygain_track_peak = ?18, replaygain_album_gain = ?19, replaygain_album_peak = ?20, \
                 updated_at = ?21, isrc = ?22, mbid = ?23 WHERE id = ?1"
            ),
            params![
                song_id,
                t.title,
                t.artist,
                json(&t.artists),
                t.featured_artists.as_deref().and_then(json),
                t.album,
                t.album_artist,
                t.duration,
                t.year,
                t.genre,
                t.track_number,
                t.disc_number,
                t.bitrate,
                t.sample_rate,
                t.bit_depth,
                t.format,
                track_gain,
                track_peak,
                album_gain,
                album_peak,
                chrono_now(),
                t.isrc,
                t.mbid
            ],
        )?;
    }
    tx.execute("UPDATE songs SET metadata_version = 1 WHERE id = ?1", [song_id])?;
    tx.commit()?;
    Ok(())
}

/// What to do when a complete pass did not find a large part of the songs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Gone {
    /// Mark none of them until the user has decided.
    HoldBack,
    /// The user has said yes.
    Mark,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Marked {
    pub missing: usize,
    pub held_back: usize,
}

/// Up to this many songs may go at once, however small the library.
const FEW: usize = 20;

/// More than a few, and more than a fifth of the songs that were there.
fn too_many(gone: usize, present: usize) -> bool {
    gone > FEW && gone * 5 > present
}

/// The newest song of the library, for [`added_since`].
pub fn newest(conn: &Connection) -> Result<i64> {
    Ok(conn.query_row("SELECT COALESCE(MAX(id), 0) FROM songs", [], |r| r.get(0))?)
}

/// How many songs of a server came after `newest` and are still rows of their own.
pub fn added_since(conn: &Connection, server_id: i64, newest: i64) -> Result<usize> {
    let sql = "SELECT COUNT(*) FROM songs WHERE source = ?1 AND id > ?2";
    let n: i64 = conn.query_row(sql, params![source_of(server_id), newest], |r| r.get(0))?;
    Ok(n as usize)
}

/// What a song is known by when its address has changed.
struct Known {
    id: i64,
    address: Option<String>,
    cover: Option<String>,
    size: Option<i64>,
    /// Only files of cloud storage have one.
    stamp: Option<f64>,
    /// Title, artist and album as the server says them, in small letters.
    words: [Option<String>; 3],
    disc: Option<i64>,
    track: Option<i64>,
    duration: Option<i64>,
}

fn same_file(s: &Known) -> Option<String> {
    let size = s.size.filter(|n| *n > 0)?;
    // storage that gives neither ETag nor date says nothing here
    let stamp = s.stamp.filter(|stamp| *stamp != stamp_of(""))?;
    Some(format!("{size} {stamp:?}"))
}

fn same_name(s: &Known) -> Option<String> {
    let size = s.size.filter(|n| *n > 0 && s.stamp.is_some())?;
    Some(format!("{size} {}", s.address.as_deref()?.rsplit('/').next()?))
}

fn same_song(s: &Known) -> Option<String> {
    let duration = s.duration.filter(|n| *n > 0 && s.stamp.is_none())?;
    Some(format!("{:?} {:?} {:?} {duration}", s.words, s.disc, s.track))
}

/// The songs by their key; `None` where several have the same.
fn by_key(songs: &[Known], key: fn(&Known) -> Option<String>) -> HashMap<String, Option<&Known>> {
    let mut out = HashMap::new();
    for song in songs {
        if let Some(key) = key(song) {
            out.entry(key).and_modify(|s| *s = None).or_insert(Some(song));
        }
    }
    out
}

/// The songs of a server that nothing of the listener's points at, in whatever table. What is kept on this computer
/// is noted by Aurora itself, in the middle of a pass too, and follows the lists.
fn untouched(conn: &Connection, source: &str) -> Result<HashSet<i64>> {
    let nowhere: Vec<String> = conn
        .prepare(
            "SELECT 'AND id NOT IN (SELECT ' || f.\"from\" || ' FROM ' || m.name || ')' \
             FROM sqlite_master m, pragma_foreign_key_list(m.name) f WHERE m.type = 'table' AND f.\"table\" = 'songs' \
             AND m.name NOT IN ('kept_songs', 'kept_files')",
        )?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let sql = format!("SELECT id FROM songs WHERE source = ?1 AND user_edits IS NULL {}", nowhere.join(" "));
    let mut ids: HashSet<i64> = conn.prepare(&sql)?.query_map([source], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    for id in waiting::refused_songs(conn)? {
        ids.remove(&id);
    }
    Ok(ids)
}

fn known(conn: &Connection, source: &str) -> Result<Vec<Known>> {
    let [title, artist, album, disc, track] =
        ["title", "artist", "album", "disc_number", "track_number"].map(edits::said);
    let mut stmt = conn.prepare(&format!(
        "SELECT id, external_id, artwork_url, file_size, file_mtime, {title}, {artist}, {album}, \
         CAST({disc} AS INTEGER), CAST({track} AS INTEGER), duration FROM songs WHERE source = ?1"
    ))?;
    let songs = stmt.query_map([source], |r| {
        let word = |i: usize| Ok::<_, rusqlite::Error>(r.get::<_, Option<String>>(i)?.map(|w| w.to_lowercase()));
        Ok(Known {
            id: r.get(0)?,
            address: r.get(1)?,
            cover: r.get(2)?,
            size: r.get(3)?,
            stamp: r.get(4)?,
            words: [word(5)?, word(6)?, word(7)?],
            disc: r.get(8)?,
            track: r.get(9)?,
            duration: r.get(10)?,
        })
    })?;
    Ok(songs.collect::<rusqlite::Result<_>>()?)
}

/// A song that is gone takes the address of a new one that is surely the same, and the new row goes: tags, playlists
/// and plays stay with their song. Where more than one could be meant, nothing is guessed.
fn follow_moved(conn: &Connection, server_id: i64, seen: &HashSet<String>) -> Result<()> {
    let source = source_of(server_id);
    let (mut new, mut gone): (Vec<Known>, Vec<Known>) = known(conn, &source)?
        .into_iter()
        .partition(|s| s.address.as_ref().is_some_and(|a| seen.contains(a)));
    if gone.is_empty() {
        return Ok(());
    }
    let free = untouched(conn, &source)?;
    let (copied, _) = kept::state(conn)?;
    new.retain(|s| free.contains(&s.id));

    let now = chrono_now();
    let mut remove = conn.prepare("DELETE FROM songs WHERE id = ?1")?;
    let mut take = conn.prepare(
        "UPDATE songs SET external_id = ?2, artwork_url = ?3, file_size = ?4, file_mtime = ?5, missing_since = NULL, \
         updated_at = ?6 WHERE id = ?1",
    )?;
    let mut read_again = conn.prepare(&format!("UPDATE songs SET {CHANGED} WHERE id = ?1"))?;
    for key in [same_file, same_name, same_song] {
        let mut done = HashSet::new();
        let found = by_key(&new, key);
        for (key, old) in by_key(&gone, key) {
            let (Some(old), Some(Some(new))) = (old, found.get(&key)) else { continue };
            // a twin that was there before is not where the song went
            if new.id < old.id {
                continue;
            }
            remove.execute([new.id])?;
            take.execute(params![old.id, new.address, new.cover, new.size, new.stamp, now])?;
            if old.stamp != new.stamp {
                read_again.execute([old.id])?;
            } else if copied.contains(&old.id) && old.size.is_some() && old.size == new.size {
                kept::same_file(conn, old.id)?;
            }
            done.extend([old.id, new.id]);
        }
        gone.retain(|s| !done.contains(&s.id));
        new.retain(|s| !done.contains(&s.id));
    }
    Ok(())
}

/// Everything that hangs on a song, for another row of the same song.
pub(super) struct HandOver {
    moves: Vec<String>,
    refused: HashSet<i64>,
}

impl HandOver {
    pub(super) fn new(conn: &Connection) -> rusqlite::Result<Self> {
        // that a playlist brought the one in says nothing about the other
        let moves = conn
            .prepare(
                "SELECT 'UPDATE OR IGNORE ' || m.name || ' SET ' || f.\"from\" || ' = ?2 WHERE ' || f.\"from\" || ' = ?1' \
                 FROM sqlite_master m, pragma_foreign_key_list(m.name) f WHERE m.type = 'table' AND f.\"table\" = 'songs' AND m.name <> 'sought'",
            )?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Self { moves, refused: waiting::refused_songs(conn)? })
    }

    /// Tags, playlists, plays and typed words of `old` go to `new`, and `old` goes.
    pub(super) fn all(&self, conn: &Connection, old: i64, new: i64) -> Result<()> {
        // first: new words forget the lyrics looked up by the old ones
        edits::add_missing(conn, old, new)?;
        // plays of both count; what one of the two alone has is moved with the rest
        conn.prepare_cached(
            "UPDATE aurora_ext SET play_count = aurora_ext.play_count + o.play_count, \
             last_played_at = NULLIF(MAX(IFNULL(aurora_ext.last_played_at, ''), IFNULL(o.last_played_at, '')), '') \
             FROM (SELECT * FROM aurora_ext WHERE song_id = ?1) AS o WHERE aurora_ext.song_id = ?2",
        )?
        .execute([old, new])?;
        for one in &self.moves {
            conn.prepare_cached(one)?.execute([old, new])?;
        }
        // lists that have the new one already
        let twice: Vec<(i64, i64)> = conn
            .prepare_cached("DELETE FROM playlist_songs WHERE song_id = ?1 RETURNING playlist_id, position")?
            .query_map([old], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        for (playlist, position) in twice {
            waiting::close_gap(conn, playlist, position)?;
        }
        if self.refused.contains(&old) {
            waiting::carry_refused(conn, old, new)?;
        }
        conn.prepare_cached("DELETE FROM songs WHERE id = ?1")?.execute([old])?;
        Ok(())
    }
}

/// What the listener did with songs of a removed server goes to the songs of `source` that are surely the same and that
/// `there` says yes to. Where more than one could be meant, nothing is guessed and it waits on.
fn come_back(conn: &Connection, source: &str, there: impl Fn(&Known) -> bool) -> Result<()> {
    let mut left = known(conn, REMOVED)?;
    if left.is_empty() {
        return Ok(());
    }
    let mut back = known(conn, source)?;
    back.retain(there);
    let hand_over = HandOver::new(conn)?;
    for key in [same_file, same_name, same_song] {
        let mut done = HashSet::new();
        let found = by_key(&back, key);
        for (key, old) in by_key(&left, key) {
            let (Some(old), Some(Some(new))) = (old, found.get(&key)) else { continue };
            hand_over.all(conn, old.id, new.id)?;
            done.extend([old.id, new.id]);
        }
        left.retain(|s| !done.contains(&s.id));
        back.retain(|s| !done.contains(&s.id));
    }
    Ok(())
}

/// Mark the songs not in `seen`, or none when they are too many; those that only
/// moved are not among them. Call only after a complete pass.
pub fn mark_missing(conn: &Connection, server_id: i64, seen: &HashSet<String>, gone: Gone) -> Result<Marked> {
    let tx = write_tx(conn)?;
    follow_moved(&tx, server_id, seen)?;
    come_back(&tx, &source_of(server_id), |s| s.address.as_ref().is_some_and(|a| seen.contains(a)))?;
    let (missing, present) = {
        let mut stmt = tx.prepare(
            "SELECT id, external_id FROM songs WHERE source = ?1 AND missing_since IS NULL",
        )?;
        let rows = stmt.query_map([source_of(server_id)], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?))
        })?;
        let all = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        let present = all.len();
        let missing: Vec<i64> = all
            .into_iter()
            .filter(|(_, ext)| ext.as_ref().is_none_or(|e| !seen.contains(e)))
            .map(|(id, _)| id)
            .collect();
        (missing, present)
    };
    let hold = gone == Gone::HoldBack && too_many(missing.len(), present);
    let out = if hold {
        Marked { missing: 0, held_back: missing.len() }
    } else {
        Marked { missing: missing.len(), held_back: 0 }
    };
    tx.execute("UPDATE servers SET held_back = ?2 WHERE id = ?1", params![server_id, out.held_back as i64])?;
    if !hold {
        let now = chrono_now();
        let mut mark = tx.prepare("UPDATE songs SET missing_since = ?1 WHERE id = ?2")?;
        for id in &missing {
            mark.execute(params![now, id])?;
        }
    }
    tx.commit()?;
    Ok(out)
}

/// How often a server is looked at by itself, in minutes; 0 is never.
pub fn set_look_every(conn: &Connection, id: i64, minutes: i64) -> Result<bool> {
    Ok(conn.execute("UPDATE servers SET look_every = ?2 WHERE id = ?1", [id, minutes])? > 0)
}

/// Record the outcome of a sync; `None` is success.
pub fn finish_sync(conn: &Connection, id: i64, error: Option<&str>) -> Result<()> {
    conn.execute(
        "UPDATE servers SET last_error = ?2, \
         last_sync_at = CASE WHEN ?2 IS NULL THEN ?3 ELSE last_sync_at END WHERE id = ?1",
        params![id, error, chrono_now()],
    )?;
    Ok(())
}

/// Record a sync that could not read everything: it does not count as one.
pub fn finish_incomplete(conn: &Connection, id: i64) -> Result<()> {
    conn.execute("UPDATE servers SET last_error = NULL WHERE id = ?1", [id])?;
    Ok(())
}

pub fn footprint(conn: &Connection, id: i64) -> Result<Footprint> {
    let count = |sql: &str| conn.query_row(sql, [source_of(id)], |r| r.get(0));
    Ok(Footprint {
        songs: count("SELECT COUNT(*) FROM songs WHERE source = ?1")?,
        tags: count("SELECT COUNT(*) FROM song_tags WHERE song_id IN (SELECT id FROM songs WHERE source = ?1)")?,
        playlist_entries: count(
            "SELECT COUNT(*) FROM playlist_songs WHERE song_id IN (SELECT id FROM songs WHERE source = ?1)",
        )?,
        plays: count("SELECT COUNT(*) FROM play_events WHERE song_id IN (SELECT id FROM songs WHERE source = ?1)")?,
    })
}

fn leave_waiting(conn: &Connection, id: i64) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare(
        "SELECT p.playlist_id, p.position, s.title, s.artist, COALESCE(s.album_tag, s.album), s.duration, s.isrc, s.mbid, \
         p.start_time_ms, p.end_time_ms FROM playlist_songs p JOIN songs s ON s.id = p.song_id WHERE s.source = ?1",
    )?;
    let mut rows = stmt.query([source_of(id)])?;
    let now = chrono_now();
    while let Some(r) = rows.next()? {
        let song = ImportSong {
            file_path: None,
            title: r.get(2)?,
            artist: r.get(3)?,
            album: r.get(4)?,
            duration: r.get(5)?,
            isrc: r.get(6)?,
            mbid: r.get(7)?,
            trim: (r.get(8)?, r.get(9)?),
            ..ImportSong::default()
        };
        waiting::add(conn, r.get(0)?, r.get(1)?, &song, &now)?;
    }
    Ok(())
}

/// Remove the server and its songs. In playlists each song leaves a waiting row at its place. A song the listener did
/// something with stays as a row of [`REMOVED`], for [`come_back`].
pub fn delete(conn: &Connection, id: i64) -> Result<bool> {
    let tx = write_tx(conn)?;
    let source = source_of(id);
    // what waits from an earlier time goes along: two rows of one song would never be told apart again
    come_back(&tx, &source, |_| true)?;
    leave_waiting(&tx, id)?;
    tx.execute("DELETE FROM playlist_songs WHERE song_id IN (SELECT id FROM songs WHERE source = ?1)", [&source])?;
    {
        let mut remove = tx.prepare("DELETE FROM songs WHERE id = ?1")?;
        for song in untouched(&tx, &source)? {
            remove.execute([song])?;
        }
    }
    // a file of cloud storage is known again by its name too, which only its path has
    tx.execute(
        "UPDATE songs SET source = ?2, external_id = IIF(file_mtime IS NULL, NULL, external_id), artwork_url = NULL, \
         missing_since = COALESCE(missing_since, ?3) WHERE source = ?1",
        params![source, REMOVED, chrono_now()],
    )?;
    for table in ["kept_songs", "kept_files"] {
        let sql = format!("DELETE FROM {table} WHERE song_id IN (SELECT id FROM songs WHERE source = ?1)");
        tx.execute(&sql, [REMOVED])?;
    }
    let removed = tx.execute("DELETE FROM servers WHERE id = ?1", [id])?;
    tx.commit()?;
    Ok(removed > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn song(id: &str, title: &str) -> RemoteSong {
        RemoteSong {
            id: id.into(),
            title: title.into(),
            artist: "A".into(),
            artists: vec!["A".into(), "B".into()],
            album: Some("Al".into()),
            duration: Some(100),
            format: Some("flac".into()),
            cover_id: Some("al 1/x".into()),
            ..RemoteSong::default()
        }
    }

    fn setup() -> (Connection, i64) {
        let conn = crate::db::open_memory().unwrap();
        let id = insert(&conn, "navidrome", "Home", "http://h:4533", "demo").unwrap();
        (conn, id)
    }

    fn text(conn: &Connection, sql: &str) -> String {
        conn.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn upsert_adds_then_updates_only_what_changed() {
        let (conn, id) = setup();
        let first = [song("1", "One"), song("2", "Two")];
        assert_eq!(upsert_songs(&conn, id, &first).unwrap(), Counts { added: 2, ..Counts::default() });
        assert_eq!(upsert_songs(&conn, id, &first).unwrap(), Counts { unchanged: 2, ..Counts::default() });
        conn.execute_batch("UPDATE songs SET updated_at = 'old'").unwrap();
        let next = [song("1", "One"), song("2", "Two (remaster)")];
        assert_eq!(
            upsert_songs(&conn, id, &next).unwrap(),
            Counts { updated: 1, unchanged: 1, ..Counts::default() }
        );
        assert_eq!(text(&conn, "SELECT updated_at FROM songs WHERE external_id = '1'"), "old");
        assert_ne!(text(&conn, "SELECT updated_at FROM songs WHERE external_id = '2'"), "old");
        assert_eq!(text(&conn, "SELECT title FROM songs WHERE external_id = '2'"), "Two (remaster)");

        let row = "SELECT source || '|' || IFNULL(file_path, 'none') || '|' || file_format || '|' || artists \
                   || '|' || artwork_url FROM songs WHERE external_id = '1'";
        assert_eq!(
            text(&conn, row),
            format!(r#"server:{id}|none|flac|["A","B"]|/api/servers/{id}/cover/al%201%2Fx"#)
        );
        // The ordinary song listing reads these rows.
        let (songs, total) =
            crate::db::queries::list_songs(&conn, None, Some(&source_of(id)), "title", "asc", 10, 0).unwrap();
        assert_eq!((total, songs.len()), (2, 2));
        assert_eq!(get(&conn, id).unwrap().unwrap().song_count, 2);
    }

    #[test]
    fn what_a_recording_is_known_by_is_kept_and_counts_as_no_change() {
        let (conn, id) = setup();
        upsert_songs(&conn, id, &[song("1", "One")]).unwrap();
        let known = RemoteSong { isrc: Some("USABC1100001".into()), mbid: Some("m".into()), ..song("1", "One") };
        assert_eq!(upsert_songs(&conn, id, &[known]).unwrap(), Counts { unchanged: 1, ..Counts::default() });
        assert_eq!(text(&conn, "SELECT isrc || mbid FROM songs"), "USABC1100001m");
    }

    #[test]
    fn the_source_filter_keeps_servers_apart() {
        let (conn, id) = setup();
        let other = insert(&conn, "gonic", "Other", "http://o", "demo").unwrap();
        upsert_songs(&conn, id, &[song("1", "One")]).unwrap();
        upsert_songs(&conn, other, &[song("1", "Same id, other server")]).unwrap();
        for (source, n) in [(Some(source_of(id)), 1), (Some(source_of(other)), 1), (Some("offline".into()), 0), (None, 2)] {
            let (_, total) =
                crate::db::queries::list_songs(&conn, None, source.as_deref(), "title", "asc", 10, 0).unwrap();
            assert_eq!(total, n, "{source:?}");
        }
    }

    #[test]
    fn missing_songs_are_marked_kept_and_restored() {
        let (conn, id) = setup();
        upsert_songs(&conn, id, &[song("1", "One"), song("2", "Two")]).unwrap();
        conn.execute_batch(
            "INSERT INTO tags (name, created_at) VALUES ('t', 'x');
             INSERT INTO song_tags (song_id, tag_id) SELECT id, 1 FROM songs WHERE external_id = '2';
             INSERT INTO playlists (name, created_at, updated_at) VALUES ('P', 'x', 'x');
             INSERT INTO playlist_songs (playlist_id, song_id, position, added_at)
               SELECT 1, id, 0, 'x' FROM songs WHERE external_id = '2';
             INSERT INTO play_events (song_id, started_at, listened_ms) SELECT id, 100, 60000 FROM songs;
             INSERT INTO songs (title, artist, source, created_at, updated_at) VALUES ('local', 'A', 'manual', 'x', 'x');",
        )
        .unwrap();
        let seen: HashSet<String> = ["1".to_string()].into();
        assert_eq!(mark_missing(&conn, id, &seen, Gone::HoldBack).unwrap().missing, 1);
        assert_eq!(mark_missing(&conn, id, &seen, Gone::HoldBack).unwrap().missing, 0, "marked once");
        assert_eq!(text(&conn, "SELECT group_concat(title) FROM songs WHERE missing_since IS NOT NULL"), "Two");
        assert_eq!(footprint(&conn, id).unwrap(), Footprint { songs: 2, tags: 1, playlist_entries: 1, plays: 2 });

        let back = upsert_songs(&conn, id, &[song("2", "Two")]).unwrap();
        assert_eq!(back, Counts { unchanged: 1, restored: 1, ..Counts::default() });

        assert!(delete(&conn, id).unwrap());
        assert!(!delete(&conn, id).unwrap());
        assert_eq!(text(&conn, "SELECT group_concat(title) FROM songs WHERE source <> 'server:0'"), "local");
        assert_eq!(footprint(&conn, id).unwrap(), Footprint::default());
    }

    #[test]
    fn a_removed_server_leaves_gray_rows_that_fill_when_it_is_back() {
        let (conn, id) = setup();
        let coded = RemoteSong { isrc: Some("USABC1100001".into()), mbid: Some("m".into()), ..song("2", "Two") };
        upsert_songs(&conn, id, &[song("1", "One"), coded.clone()]).unwrap();
        conn.execute_batch(
            "INSERT INTO songs (id, title, artist, source, created_at, updated_at) VALUES (50, 'local', 'A', 'manual', 'x', 'x');
             INSERT INTO playlists (name, created_at, updated_at) VALUES ('P', 'x', 'x'), ('Q', 'x', 'x');
             INSERT INTO playlist_missing (playlist_id, position, title, artist, added_at) VALUES (1, 1, 'gray', 'G', 'x');
             INSERT INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (1, 50, 2, 'x'), (2, 50, 0, 'x');
             INSERT INTO playlist_songs (playlist_id, song_id, position, added_at)
               SELECT 1, id, CASE external_id WHEN '2' THEN 0 ELSE 3 END, 'x' FROM songs WHERE external_id IS NOT NULL;
             INSERT INTO playlist_songs (playlist_id, song_id, position, added_at, start_time_ms, end_time_ms)
               SELECT 2, id, 1, 'x', 1500, 9000 FROM songs WHERE external_id = '1';",
        )
        .unwrap();
        let order = |playlist: i64| {
            let sql = format!(
                "SELECT group_concat(position || ' ' || title, ', ') FROM (
                   SELECT p.position, s.title FROM playlist_songs p JOIN songs s ON s.id = p.song_id WHERE playlist_id = {playlist}
                   UNION ALL SELECT position, title FROM playlist_missing WHERE playlist_id = {playlist} ORDER BY 1)"
            );
            text(&conn, &sql)
        };
        let was = [order(1), order(2)];
        assert_eq!(was, ["0 Two, 1 gray, 2 local, 3 One", "0 local, 1 One"]);
        assert!(delete(&conn, id).unwrap());
        assert_eq!([order(1), order(2)], was);
        let row = "SELECT artist || '|' || album || '|' || duration || '|' || isrc || '|' || mbid FROM playlist_missing WHERE title = 'Two'";
        assert_eq!(text(&conn, row), "A|Al|100|USABC1100001|m");
        assert_eq!(text(&conn, "SELECT group_concat(id) FROM songs"), "50");

        let again = insert(&conn, "navidrome", "Home", "http://h:4533", "demo").unwrap();
        upsert_songs(&conn, again, &[song("1", "One"), coded]).unwrap();
        assert_eq!(crate::db::waiting::settle(&conn).unwrap(), 3);
        assert_eq!([order(1), order(2)], was);
        let trims = "SELECT group_concat(playlist_id || ' ' || start_time_ms || ' ' || end_time_ms) FROM playlist_songs WHERE end_time_ms > 0";
        assert_eq!(text(&conn, trims), "2 1500 9000");
        assert_eq!(text(&conn, "SELECT group_concat(title) FROM playlist_missing"), "gray");
    }

    #[test]
    fn a_large_part_that_is_gone_is_held_back() {
        for (gone, present, held) in
            [(20, 20, false), (21, 21, true), (21, 104, true), (21, 105, false), (180, 900, false), (181, 900, true)]
        {
            assert_eq!(too_many(gone, present), held, "{gone} of {present}");
        }
        let (conn, id) = setup();
        let all: Vec<RemoteSong> = (0..100).map(|n| song(&n.to_string(), "x")).collect();
        upsert_songs(&conn, id, &all).unwrap();
        let first = |n: usize| all[..n].iter().map(|s| s.id.clone()).collect::<HashSet<String>>();
        let record = || {
            let s = get(&conn, id).unwrap().unwrap();
            (s.song_count, s.present_count, s.held_back)
        };
        let held = mark_missing(&conn, id, &first(60), Gone::HoldBack).unwrap();
        assert_eq!((held, record()), (Marked { missing: 0, held_back: 40 }, (100, 100, 40)));
        assert_eq!(mark_missing(&conn, id, &first(100), Gone::HoldBack).unwrap(), Marked::default());
        assert_eq!(record(), (100, 100, 0), "they are back");
        mark_missing(&conn, id, &first(60), Gone::HoldBack).unwrap();
        let few = mark_missing(&conn, id, &first(90), Gone::HoldBack).unwrap();
        assert_eq!((few, record()), (Marked { missing: 10, held_back: 0 }, (100, 90, 0)));
        mark_missing(&conn, id, &first(50), Gone::HoldBack).unwrap();
        let yes = mark_missing(&conn, id, &first(50), Gone::Mark).unwrap();
        assert_eq!((yes, record()), (Marked { missing: 40, held_back: 0 }, (100, 50, 0)));
    }

    fn file(path: &str, size: i64, etag: &str) -> FileSong {
        let named = crate::webdav::names::from_path(path).unwrap();
        FileSong { path: path.into(), named, size: Some(size), stamp: stamp_of(etag) }
    }

    #[test]
    fn a_file_keeps_its_tags_until_it_changes() {
        let (conn, id) = setup();
        let first = [file("Artist/Album/01%20-%20One.flac", 10, "a"), file("two.mp3", 20, "b")];
        assert_eq!(upsert_files(&conn, id, &first).unwrap(), Counts { added: 2, ..Counts::default() });
        let row = "SELECT title || '|' || artist || '|' || IFNULL(album, '-') || '|' || IFNULL(duration, '-') \
                   FROM songs WHERE external_id LIKE 'Artist%'";
        assert_eq!(text(&conn, row), "One|Artist|Album|-");

        let waiting = unread(&conn, id).unwrap();
        assert_eq!(waiting.len(), 2);
        let tags = FileTags { title: Some("Real title".into()), duration: Some(5), ..FileTags::default() };
        set_tags(&conn, waiting[0].id, Some(&tags)).unwrap();
        set_tags(&conn, waiting[1].id, None).unwrap();
        assert!(unread(&conn, id).unwrap().is_empty());
        assert_eq!(text(&conn, row), "Real title|Artist|Album|5");

        assert_eq!(upsert_files(&conn, id, &first).unwrap(), Counts { unchanged: 2, ..Counts::default() });
        assert!(unread(&conn, id).unwrap().is_empty(), "not read again");
        assert_eq!(text(&conn, row), "Real title|Artist|Album|5");

        let next = [file("Artist/Album/01%20-%20One.flac", 10, "new"), file("two.mp3", 21, "b")];
        assert_eq!(upsert_files(&conn, id, &next).unwrap(), Counts { updated: 2, ..Counts::default() });
        assert_eq!(unread(&conn, id).unwrap().len(), 2);
        assert_eq!(text(&conn, row), "Real title|Artist|Album|5", "until they are read");
    }

    /// A pass over cloud storage that has exactly `files`.
    fn look(conn: &Connection, id: i64, files: &[FileSong]) -> Marked {
        upsert_files(conn, id, files).unwrap();
        mark_missing(conn, id, &files.iter().map(|f| f.path.clone()).collect(), Gone::HoldBack).unwrap()
    }

    /// Every song of the library: id, address, and whether it is marked missing.
    fn rows(conn: &Connection) -> String {
        let row = "id || ' ' || external_id || IIF(missing_since IS NULL, '', ' gone')";
        text(conn, &format!("SELECT group_concat({row}, ', ') FROM (SELECT * FROM songs ORDER BY id)"))
    }

    #[test]
    fn a_renamed_folder_keeps_its_songs_and_all_that_is_theirs() {
        let (conn, id) = setup();
        look(&conn, id, &[file("Old/One.flac", 10, "a"), file("Old/Two.flac", 20, "b")]);
        conn.execute_batch(
            "INSERT INTO tags (name, created_at) VALUES ('t', 'x');
             INSERT INTO song_tags (song_id, tag_id) VALUES (1, 1);
             INSERT INTO playlists (name, created_at, updated_at) VALUES ('P', 'x', 'x');
             INSERT INTO playlist_songs (playlist_id, song_id, position, added_at, start_time_ms, end_time_ms) VALUES (1, 1, 0, 'x', 5, 9);
             INSERT INTO play_events (song_id, started_at, listened_ms) VALUES (1, 100, 30000);
             INSERT INTO kept_files (song_id, name, stamp, size, kept_at) VALUES (1, 'n', 's', 10, 'x');
             UPDATE songs SET metadata_version = 1, album_art_path = 'c.png';",
        )
        .unwrap();
        let typed = serde_json::json!({"title": "Typed"});
        let before = edits::edit(&conn, &[1], typed.as_object().unwrap()).unwrap();

        assert_eq!(look(&conn, id, &[file("New/One.flac", 10, "a"), file("New/Two.flac", 20, "b")]), Marked::default());
        assert_eq!(rows(&conn), "1 New/One.flac, 2 New/Two.flac");
        assert!(unread(&conn, id).unwrap().is_empty(), "the files are the same");
        let all = "SELECT s.title || s.album_art_path || p.start_time_ms || p.end_time_ms || t.tag_id || e.started_at || k.name \
                   FROM songs s JOIN playlist_songs p ON p.song_id = s.id JOIN song_tags t ON t.song_id = s.id \
                   JOIN play_events e ON e.song_id = s.id JOIN kept_files k ON k.song_id = s.id";
        assert_eq!(text(&conn, all), "Typedc.png591100n");
        edits::restore(&conn, &before).unwrap();
        assert_eq!(text(&conn, "SELECT title FROM songs WHERE id = 1"), "One", "Undo still finds its song");
    }

    #[test]
    fn a_renamed_file_and_one_moved_and_changed_keep_their_rows() {
        let (conn, id) = setup();
        look(&conn, id, &[file("a.flac", 10, "a"), file("b.flac", 20, "b"), file("c.flac", 30, "c")]);
        conn.execute_batch("UPDATE songs SET metadata_version = 1, album_art_path = 'c.png'").unwrap();
        let next = [file("z.flac", 10, "a"), file("D/b.flac", 20, "new"), file("D/c.flac", 31, "new")];
        assert_eq!(look(&conn, id, &next).missing, 1);
        assert_eq!(rows(&conn), "1 z.flac, 2 D/b.flac, 3 c.flac gone, 6 D/c.flac", "another size is another file");
        let again: Vec<i64> = unread(&conn, id).unwrap().iter().map(|u| u.id).collect();
        assert_eq!(again, [2, 6]);
        assert_eq!(text(&conn, "SELECT group_concat(id) FROM songs WHERE album_art_path IS NULL"), "2,6");
    }

    #[test]
    fn a_kept_copy_follows_the_same_file_and_no_other() {
        let (conn, id) = setup();
        look(&conn, id, &[file("a.flac", 10, "a"), file("b.flac", 20, "b"), file("c.flac", 30, "c")]);
        // the third one was out of date before
        conn.execute_batch("INSERT INTO kept_files (song_id, name, stamp, size, kept_at) SELECT id, id || 'n', 's', file_size, 'x' FROM songs")
            .unwrap();
        for song in [1, 2] {
            kept::same_file(&conn, song).unwrap();
        }
        let current = || [1, 2, 3].map(|song| kept::copy(&conn, song).unwrap().unwrap().1);
        assert_eq!(current(), [true, true, false]);
        let next = [file("D/a.flac", 10, "a"), file("D/b.flac", 20, "new"), file("D/c.flac", 30, "c")];
        upsert_files(&conn, id, &next).unwrap();
        // a look at the kept lists came in between
        conn.execute_batch(
            "INSERT INTO kept_lists (album, added_at) VALUES ('a', 'x');
             INSERT INTO kept_songs SELECT 1, id FROM songs;
             INSERT INTO kept_files (song_id, name, stamp, size, kept_at) SELECT id, id || 'n', 's', 1, 'x' FROM songs WHERE id > 3",
        )
        .unwrap();
        look(&conn, id, &next);
        assert_eq!(rows(&conn), "1 D/a.flac, 2 D/b.flac, 3 D/c.flac");
        assert_eq!(current(), [true, false, false]);
        assert_eq!(text(&conn, "SELECT group_concat(song_id) FROM kept_songs"), "1,2,3");
    }

    #[test]
    fn of_equal_files_none_is_guessed() {
        let (conn, id) = setup();
        look(&conn, id, &[file("a.flac", 10, "a")]);
        assert_eq!(look(&conn, id, &[file("x.flac", 10, "a"), file("y.flac", 10, "a")]).missing, 1);
        assert_eq!(rows(&conn), "1 a.flac gone, 2 x.flac, 3 y.flac");

        let (conn, id) = setup();
        look(&conn, id, &[file("a.flac", 10, "a"), file("b.flac", 10, "a")]);
        assert_eq!(look(&conn, id, &[file("x.flac", 10, "a")]).missing, 2);
        assert_eq!(rows(&conn), "1 a.flac gone, 2 b.flac gone, 3 x.flac");

        // no size, and neither ETag nor date
        let (conn, id) = setup();
        look(&conn, id, &[file("a.flac", 0, "a"), file("b.flac", 10, "")]);
        assert_eq!(look(&conn, id, &[file("x.flac", 0, "a"), file("y.flac", 10, "")]).missing, 2);
    }

    #[test]
    fn a_twin_that_was_there_before_stays_itself() {
        let (conn, id) = setup();
        look(&conn, id, &[file("a.flac", 10, "a"), file("b.flac", 10, "a")]);
        assert_eq!(look(&conn, id, &[file("a.flac", 10, "a")]).missing, 1);
        assert_eq!(rows(&conn), "1 a.flac, 2 b.flac gone");
    }

    #[test]
    fn a_new_row_the_listener_has_touched_stays() {
        for touch in [
            "INSERT INTO tags (name, created_at) VALUES ('t', 'x'); INSERT INTO song_tags (song_id, tag_id) VALUES (2, 1)",
            "INSERT INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (1, 2, 0, 'x')",
            "INSERT INTO play_events (song_id, started_at, listened_ms) VALUES (2, 1, 1)",
            "INSERT INTO aurora_ext (song_id, play_count) VALUES (2, 1)",
            "INSERT INTO lyrics_cache (song_id, source, fetched_at) VALUES (2, 'x', 1)",
            "INSERT INTO playlist_missing (playlist_id, position, title, artist, refused, added_at) VALUES (1, 0, 't', 'a', '7 2', 'x')",
            "UPDATE songs SET user_edits = '{\"title\": \"x\"}' WHERE id = 2",
        ] {
            let (conn, id) = setup();
            conn.execute_batch("INSERT INTO playlists (name, created_at, updated_at) VALUES ('P', 'x', 'x')").unwrap();
            look(&conn, id, &[file("a.flac", 10, "a")]);
            let next = [file("b.flac", 10, "a")];
            upsert_files(&conn, id, &next).unwrap();
            conn.execute_batch(touch).unwrap();
            assert_eq!(look(&conn, id, &next).missing, 1, "{touch}");
            assert_eq!(rows(&conn), "1 a.flac gone, 2 b.flac", "{touch}");
        }
    }

    #[test]
    fn a_music_server_song_is_known_by_all_its_words_and_its_length() {
        let (conn, id) = setup();
        let old = RemoteSong { track_number: Some(1), disc_number: Some(1), ..song("1", "One") };
        let look = |s: RemoteSong| {
            upsert_songs(&conn, id, std::slice::from_ref(&s)).unwrap();
            mark_missing(&conn, id, &[s.id].into(), Gone::HoldBack).unwrap().missing
        };
        look(old.clone());
        let typed = serde_json::json!({"title": "Typed"});
        edits::edit(&conn, &[1], typed.as_object().unwrap()).unwrap();
        let moved = RemoteSong { id: "n".into(), title: "ONE".into(), cover_id: Some("new".into()), size: Some(7), ..old };
        assert_eq!(look(moved.clone()), 0);
        let row = "SELECT id || title || external_id || artwork_url || file_size FROM songs";
        assert_eq!(text(&conn, row), format!("1Typedn/api/servers/{id}/cover/new7"));
        for (n, other) in [
            RemoteSong { artist: "B".into(), ..moved.clone() },
            RemoteSong { album: None, ..moved.clone() },
            RemoteSong { track_number: Some(2), ..moved.clone() },
            RemoteSong { disc_number: Some(2), ..moved.clone() },
            RemoteSong { duration: Some(101), ..moved.clone() },
            RemoteSong { duration: None, ..moved.clone() },
            RemoteSong { duration: None, ..moved },
        ]
        .into_iter()
        .enumerate()
        {
            assert_eq!(look(RemoteSong { id: format!("o{n}"), ..other }), 1, "{n}");
        }
    }

    #[test]
    fn fifty_thousand_songs_with_new_ids() {
        let (conn, id) = setup();
        let all = |prefix: &str| -> Vec<RemoteSong> {
            (0..50_000).map(|n| song(&format!("{prefix}{n}"), &format!("Song {n}"))).collect()
        };
        upsert_songs(&conn, id, &all("a")).unwrap();
        let next = all("b");
        upsert_songs(&conn, id, &next).unwrap();
        let seen = next.into_iter().map(|s| s.id).collect();
        let start = std::time::Instant::now();
        assert_eq!(mark_missing(&conn, id, &seen, Gone::HoldBack).unwrap(), Marked::default());
        let took = start.elapsed();
        assert!(took.as_secs() < 20, "{took:?}");
        assert_eq!(get(&conn, id).unwrap().unwrap().song_count, 50_000);
        assert_eq!(text(&conn, "SELECT MAX(id) || '' FROM songs"), "50000");
    }

    /// The listener gives a song a tag and hears it at `at`.
    fn mark(conn: &Connection, song: i64, tag: &str, at: i64) {
        assert!(crate::db::queries::assign_tags(conn, song, &[tag.to_string()]).unwrap());
        conn.execute_batch(&format!(
            "INSERT INTO play_events (song_id, started_at, listened_ms) VALUES ({song}, {at}, 30000);
             INSERT INTO aurora_ext (song_id, play_count, last_played_at) VALUES ({song}, 1, '{at}')
               ON CONFLICT (song_id) DO UPDATE SET play_count = play_count + 1, last_played_at = '{at}'"
        ))
        .unwrap();
    }

    /// The tags of a song, when it was heard, and how often and when last.
    fn marks(conn: &Connection, song: i64) -> String {
        let all = |what: &str, from: &str| {
            format!("IFNULL((SELECT group_concat(x, ' ') FROM (SELECT {what} AS x FROM {from} = {song} ORDER BY 1)), '-')")
        };
        let tags = all("t.name", "song_tags s JOIN tags t ON t.id = s.tag_id WHERE s.song_id");
        let heard = all("started_at", "play_events WHERE song_id");
        let plays = all("play_count || ' ' || last_played_at", "aurora_ext WHERE song_id");
        text(conn, &format!("SELECT {tags} || '|' || {heard} || '|' || {plays}"))
    }

    fn typed(conn: &Connection, song: i64, fields: serde_json::Value) {
        edits::edit(conn, &[song], fields.as_object().unwrap()).unwrap();
    }

    /// A complete pass over a music server that has exactly `songs`.
    fn pass(conn: &Connection, id: i64, songs: &[RemoteSong]) {
        upsert_songs(conn, id, songs).unwrap();
        mark_missing(conn, id, &songs.iter().map(|s| s.id.clone()).collect(), Gone::HoldBack).unwrap();
    }

    fn add_again(conn: &Connection) -> i64 {
        insert(conn, "navidrome", "Home", "http://new:4533", "demo").unwrap()
    }

    #[test]
    fn a_music_server_that_comes_back_finds_what_the_listener_did_with_its_songs() {
        let (conn, id) = setup();
        pass(&conn, id, &[song("1", "One"), song("2", "Two")]);
        mark(&conn, 1, "calm", 100);
        typed(&conn, 1, serde_json::json!({"title": "Typed", "artist": "Me"}));
        conn.execute_batch(
            "INSERT INTO playlists (name, created_at, updated_at) VALUES ('P', 'x', 'x');
             INSERT INTO playlist_songs (playlist_id, song_id, position, added_at, start_time_ms, end_time_ms)
               VALUES (1, 2, 0, 'x', 0, 0), (1, 1, 1, 'x', 1500, 9000);
             INSERT INTO kept_lists (album, added_at) VALUES ('Al', 'x');
             INSERT INTO kept_songs VALUES (1, 1);
             INSERT INTO kept_files (song_id, name, stamp, size, kept_at) VALUES (1, 'n', 's', 10, 'x');",
        )
        .unwrap();
        assert!(delete(&conn, id).unwrap());
        let row = "SELECT group_concat(id || ' ' || source || ' ' || IFNULL(external_id, 'none') || ' ' || \
                   IFNULL(artwork_url, 'none') || IIF(missing_since IS NULL, '', ' gone')) FROM songs";
        assert_eq!(text(&conn, row), "1 server:0 none none gone", "an untouched song leaves nothing");
        let left = "SELECT (SELECT COUNT(*) FROM playlist_songs) || (SELECT COUNT(*) FROM kept_songs) || (SELECT COUNT(*) FROM kept_files)";
        assert_eq!(text(&conn, left), "000");
        assert_eq!(marks(&conn, 1), "calm|100|1 100");
        assert_eq!(waiting::settle(&conn).unwrap(), 0, "a gray row does not take the song that went");

        let again = add_again(&conn);
        pass(&conn, again, &[song("n1", "One"), song("n2", "Two")]);
        assert_eq!(rows(&conn), "3 n1, 4 n2");
        assert_eq!(marks(&conn, 3), "calm|100|1 100");
        assert_eq!(text(&conn, "SELECT title || artist || IFNULL(artists, '-') FROM songs WHERE id = 3"), "TypedMe-");
        assert_eq!(waiting::settle(&conn).unwrap(), 2);
        let places = "SELECT group_concat(song_id || ' ' || position || ' ' || start_time_ms || ' ' || end_time_ms, ', ') \
                      FROM (SELECT * FROM playlist_songs ORDER BY position)";
        assert_eq!(text(&conn, places), "4 0 0 0, 3 1 1500 9000");
        edits::take_file(&conn, 3, None).unwrap();
        assert_eq!(text(&conn, "SELECT title || artist FROM songs WHERE id = 3"), "OneA", "what the server says is known");
    }

    #[test]
    fn cloud_storage_that_comes_back_is_known_by_its_files() {
        let (conn, id) = setup();
        look(&conn, id, &[file("Old/One.flac", 10, "a"), file("Old/Two.flac", 20, "b"), file("Old/Three.flac", 30, "c")]);
        for song in [1, 2, 3] {
            mark(&conn, song, "calm", song);
        }
        assert!(delete(&conn, id).unwrap());
        let again = add_again(&conn);
        // the same file elsewhere, the same name with a new date, and another file
        look(&conn, again, &[file("New/1.flac", 10, "a"), file("New/Two.flac", 20, "new"), file("New/Three.flac", 31, "new")]);
        assert_eq!([4, 5, 6].map(|song| marks(&conn, song)), ["calm|1|1 1", "calm|2|1 2", "-|-|-"]);
        assert_eq!(text(&conn, "SELECT group_concat(id) FROM songs WHERE source = 'server:0'"), "3");
        assert_eq!(marks(&conn, 3), "calm|3|1 3", "it waits on");
    }

    #[test]
    fn of_two_songs_with_one_key_none_is_guessed_and_nothing_is_lost() {
        for marked in [&[1, 2][..], &[1][..]] {
            let (conn, id) = setup();
            pass(&conn, id, &[song("1", "One"), song("2", "One")]);
            for song in marked {
                mark(&conn, *song, "calm", 100);
            }
            assert!(delete(&conn, id).unwrap());
            let again = add_again(&conn);
            pass(&conn, again, &[song("n1", "One"), song("n2", "One")]);
            assert_eq!([3, 4].map(|song| marks(&conn, song)), ["-|-|-", "-|-|-"]);
            for song in marked {
                assert_eq!(marks(&conn, *song), "calm|100|1 100");
            }
        }
    }

    #[test]
    fn a_new_song_with_marks_of_its_own_keeps_them_and_gets_the_others() {
        let (conn, id) = setup();
        pass(&conn, id, &[song("1", "One")]);
        mark(&conn, 1, "calm", 100);
        mark(&conn, 1, "old", 300);
        typed(&conn, 1, serde_json::json!({"title": "Before", "album": "Typed album"}));
        assert!(delete(&conn, id).unwrap());
        conn.execute_batch(
            "INSERT INTO playlists (name, created_at, updated_at) VALUES ('P', 'x', 'x');
             INSERT INTO playlist_missing (playlist_id, position, title, artist, refused, added_at) VALUES (1, 0, 'x', 'y', '1 77', 'x')",
        )
        .unwrap();

        let again = add_again(&conn);
        upsert_songs(&conn, again, &[song("n", "One")]).unwrap();
        mark(&conn, 2, "calm", 200);
        mark(&conn, 2, "new", 250);
        typed(&conn, 2, serde_json::json!({"title": "After"}));
        conn.execute_batch("INSERT INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (1, 2, 1, 'x')").unwrap();
        pass(&conn, again, &[song("n", "One")]);
        assert_eq!(rows(&conn), "2 n");
        assert_eq!(marks(&conn, 2), "calm new old|100 200 250 300|4 300");
        assert_eq!(text(&conn, "SELECT title || '|' || album FROM songs"), "After|Typed album");
        assert_eq!(text(&conn, "SELECT refused FROM playlist_missing"), "2 77");
        assert_eq!(text(&conn, "SELECT group_concat(song_id || ' ' || position) FROM playlist_songs"), "2 1");
        edits::take_file(&conn, 2, None).unwrap();
        assert_eq!(text(&conn, "SELECT title || '|' || album FROM songs"), "One|Al");
    }

    #[test]
    fn a_server_removed_twice_before_it_comes_back_keeps_both_times() {
        let (conn, id) = setup();
        pass(&conn, id, &[song("1", "One")]);
        mark(&conn, 1, "first", 100);
        assert!(delete(&conn, id).unwrap());
        // this time its pass broke off
        let second = add_again(&conn);
        upsert_songs(&conn, second, &[song("b", "One")]).unwrap();
        mark(&conn, 2, "second", 200);
        assert!(delete(&conn, second).unwrap());
        assert_eq!(text(&conn, "SELECT group_concat(id || source) FROM songs"), "2server:0");
        // and this time it never got to a pass
        let third = add_again(&conn);
        assert!(delete(&conn, third).unwrap());

        let last = add_again(&conn);
        pass(&conn, last, &[song("c", "One")]);
        assert_eq!(rows(&conn), "3 c");
        assert_eq!(marks(&conn, 3), "first second|100 200|2 200");
    }

    #[test]
    fn songs_of_a_server_that_never_comes_back_are_seen_in_the_history_only() {
        use crate::db::{history, library_index, queries, tag_io, tag_tidy};
        let (conn, _) = setup();
        conn.execute_batch(
            "INSERT INTO songs (id, title, artist, album, album_artist, genre, duration, source, external_id, missing_since, created_at, updated_at) VALUES
               (1, 'Here', 'A', 'Al', 'A', 'calm', 100, 'manual', NULL, NULL, 'x', 'x'),
               (2, 'Went', 'A', 'Al', 'A', 'Rock', 100, 'server:0', 'Al/Went.flac', 'x', 'x', 'x');
             INSERT INTO playlists (name, created_at, updated_at) VALUES ('P', 'x', 'x');
             INSERT INTO playlist_missing (playlist_id, position, title, artist, album, duration, added_at) VALUES (1, 0, 'Went', 'A', 'Al', 100, 'x')",
        )
        .unwrap();
        mark(&conn, 1, "calm", 100);
        mark(&conn, 2, "calm", 200);

        assert_eq!(queries::list_songs(&conn, None, None, "title", "asc", 10, 0).unwrap().1, 1);
        assert_eq!(queries::list_songs(&conn, Some("Went"), None, "title", "asc", 10, 0).unwrap().1, 0);
        assert_eq!(queries::filter_songs(&conn, "calm").unwrap().len(), 1);
        assert_eq!(queries::list_albums(&conn).unwrap().0[0]["song_count"], 1);
        assert_eq!(library_index::library_index(&conn).unwrap().songs.id, [1]);
        assert_eq!(queries::list_tags(&conn).unwrap().0[0]["song_count"], 1);
        let tidy = tag_tidy::tidy_list(&conn).unwrap();
        assert_eq!((tidy[0].song_count, tidy[0].repeats_genre), (1, false), "for the song that went the tag says more");
        assert_eq!(list(&conn).unwrap()[0].song_count, 0);
        assert!(kept::state(&conn).unwrap().1.is_empty());

        let mut tags = tag_io::export_tags(&conn).unwrap();
        assert_eq!(tags.songs.iter().map(|s| s.title.as_str()).collect::<Vec<_>>(), ["Here"]);
        tags.songs[0].title = "Went".into();
        assert_eq!(tag_io::preview_import(&conn, &tags).unwrap().unmatched.len(), 1);

        assert_eq!(waiting::settle(&conn).unwrap(), 0);
        assert!(waiting::of_playlist(&conn, 1).unwrap()[0]["maybe"].is_null());
        let heard = history::list_history(&conn, None, 10).unwrap();
        assert_eq!(heard.iter().map(|h| h.song["title"].as_str().unwrap()).collect::<Vec<_>>(), ["Went", "Here"]);
    }

    #[test]
    fn sync_outcome_is_recorded() {
        let (conn, id) = setup();
        finish_sync(&conn, id, Some("boom")).unwrap();
        let s = get(&conn, id).unwrap().unwrap();
        assert_eq!((s.last_error.as_deref(), s.last_sync_at), (Some("boom"), None));
        finish_sync(&conn, id, None).unwrap();
        let s = list(&conn).unwrap().remove(0);
        assert!(s.last_error.is_none() && s.last_sync_at.is_some());
        assert!(exists(&conn, "http://h:4533", "demo").unwrap());
        assert!(!exists(&conn, "http://h:4533", "other").unwrap());
    }
}
