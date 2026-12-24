//! The user's own music servers and their songs, which are ordinary `songs`
//! rows with `source = "server:<id>"`, the server's song id in `external_id`
//! and no file.

use std::collections::HashSet;

use anyhow::Result;
use rusqlite::types::Value;
use rusqlite::{
    Connection, OptionalExtension, Row, Transaction, TransactionBehavior, params, params_from_iter,
};

use super::edits;
use super::queries::chrono_now;
use crate::subsonic::RemoteSong;

#[derive(Debug, Clone, serde::Serialize)]
pub struct Server {
    pub id: i64,
    pub kind: String,
    pub name: String,
    pub base_url: String,
    pub username: String,
    pub added_at: String,
    pub last_sync_at: Option<String>,
    pub last_error: Option<String>,
    pub song_count: i64,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct Counts {
    pub added: usize,
    pub updated: usize,
    pub unchanged: usize,
    /// Were marked missing and are back.
    pub restored: usize,
}

/// What removing a server takes with it.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct Footprint {
    pub songs: i64,
    /// Tag assignments on those songs.
    pub tags: i64,
    pub playlist_entries: i64,
}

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
     (SELECT COUNT(*) FROM songs WHERE source = 'server:' || servers.id) FROM servers";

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

pub fn get(conn: &Connection, id: i64) -> Result<Option<Server>> {
    Ok(conn.query_row(&format!("{SELECT} WHERE id = ?1"), [id], server).optional()?)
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
     replaygain_track_gain, replaygain_track_peak, replaygain_album_gain, replaygain_album_peak";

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
fn write_tx(conn: &Connection) -> rusqlite::Result<Transaction<'_>> {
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
    let (owned, says) = (owned.join(", "), edits::file_says(columns));
    let marks = marks.join(", ");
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
             VALUES ({marks}, ?{time}, ?{time}, ?{src}, ?{ext}, 1)"
        ))?;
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
        }
    }
    tx.commit()?;
    Ok(counts)
}

/// Mark the songs not in `seen`. Call only after a complete pass.
pub fn mark_missing(conn: &Connection, server_id: i64, seen: &HashSet<String>) -> Result<usize> {
    let tx = write_tx(conn)?;
    let gone: Vec<i64> = {
        let mut stmt = tx.prepare(
            "SELECT id, external_id FROM songs WHERE source = ?1 AND missing_since IS NULL",
        )?;
        let rows = stmt.query_map([source_of(server_id)], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?))
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
            .into_iter()
            .filter(|(_, ext)| ext.as_ref().is_none_or(|e| !seen.contains(e)))
            .map(|(id, _)| id)
            .collect()
    };
    {
        let now = chrono_now();
        let mut mark = tx.prepare("UPDATE songs SET missing_since = ?1 WHERE id = ?2")?;
        for id in &gone {
            mark.execute(params![now, id])?;
        }
    }
    tx.commit()?;
    Ok(gone.len())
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

pub fn footprint(conn: &Connection, id: i64) -> Result<Footprint> {
    let count = |sql: &str| conn.query_row(sql, [source_of(id)], |r| r.get(0));
    Ok(Footprint {
        songs: count("SELECT COUNT(*) FROM songs WHERE source = ?1")?,
        tags: count("SELECT COUNT(*) FROM song_tags WHERE song_id IN (SELECT id FROM songs WHERE source = ?1)")?,
        playlist_entries: count(
            "SELECT COUNT(*) FROM playlist_songs WHERE song_id IN (SELECT id FROM songs WHERE source = ?1)",
        )?,
    })
}

/// Remove the server and its songs; tags and playlist entries go with them.
pub fn delete(conn: &Connection, id: i64) -> Result<bool> {
    let tx = write_tx(conn)?;
    tx.execute("DELETE FROM songs WHERE source = ?1", [source_of(id)])?;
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
             INSERT INTO songs (title, artist, source, created_at, updated_at) VALUES ('local', 'A', 'manual', 'x', 'x');",
        )
        .unwrap();
        let seen: HashSet<String> = ["1".to_string()].into();
        assert_eq!(mark_missing(&conn, id, &seen).unwrap(), 1);
        assert_eq!(mark_missing(&conn, id, &seen).unwrap(), 0, "marked once");
        assert_eq!(text(&conn, "SELECT group_concat(title) FROM songs WHERE missing_since IS NOT NULL"), "Two");
        assert_eq!(footprint(&conn, id).unwrap(), Footprint { songs: 2, tags: 1, playlist_entries: 1 });

        let back = upsert_songs(&conn, id, &[song("2", "Two")]).unwrap();
        assert_eq!(back, Counts { unchanged: 1, restored: 1, ..Counts::default() });

        assert!(delete(&conn, id).unwrap());
        assert!(!delete(&conn, id).unwrap());
        assert_eq!(text(&conn, "SELECT group_concat(title) FROM songs"), "local");
        assert_eq!(footprint(&conn, id).unwrap(), Footprint::default());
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
