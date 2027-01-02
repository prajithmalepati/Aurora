//! Lyrics cache persistence.

use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};

/// Source value for a cached "nothing found online" result.
pub const SOURCE_NONE: &str = "none";

/// Words the listener took from a search.
pub const CHOSEN: &str = "chosen";
/// Words the listener typed or pasted.
pub const TYPED: &str = "typed";
/// The listener said that the song has none.
pub const REFUSED: &str = "refused";

/// Whether the listener decided about these words.
pub fn is_own(source: &str) -> bool {
    [CHOSEN, TYPED, REFUSED].contains(&source)
}

/// `synced` of words without times when LRCLIB was asked and had none with times.
/// NULL means it has not been asked.
pub const NONE_TIMED: &str = "[]";

/// How long a negative online result suppresses further lookups.
pub const NEGATIVE_TTL_SECS: i64 = 7 * 24 * 3600;

#[derive(Debug, Clone, PartialEq)]
pub struct CachedLyrics {
    pub source: String,
    /// JSON array of `{t_ms, line}`.
    pub synced: Option<String>,
    pub plain: Option<String>,
    pub fetched_at: i64,
}

#[derive(Debug, Clone)]
pub struct SongLookup {
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub duration: Option<f64>,
    pub file_path: Option<String>,
    pub source: Option<String>,
    pub external_id: Option<String>,
    /// How much later its words are shown than their times say; less than 0 is earlier.
    pub shift_ms: i64,
}

pub fn song_lookup(conn: &Connection, song_id: i64) -> Result<Option<SongLookup>> {
    Ok(conn
        .query_row(
            "SELECT title, artist, COALESCE(album_tag, album), duration, file_path, source, external_id, \
             COALESCE((SELECT ms FROM lyrics_shift WHERE song_id = id), 0) FROM songs WHERE id = ?1",
            params![song_id],
            |r| {
                Ok(SongLookup {
                    title: r.get::<_, Option<String>>(0)?.unwrap_or_default(),
                    artist: r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    album: r.get(2)?,
                    duration: r.get(3)?,
                    file_path: r.get(4)?,
                    source: r.get(5)?,
                    external_id: r.get(6)?,
                    shift_ms: r.get(7)?,
                })
            },
        )
        .optional()?)
}

/// The names of the playlists a song is in.
pub fn playlists_of(conn: &Connection, song_id: i64) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT DISTINCT p.name FROM playlist_songs s JOIN playlists p ON p.id = s.playlist_id WHERE s.song_id = ?1",
    )?;
    let names = stmt.query_map([song_id], |r| r.get(0))?;
    Ok(names.collect::<rusqlite::Result<_>>()?)
}

/// The song's words are shown `ms` later than their times say.
pub fn set_shift(conn: &Connection, song_id: i64, ms: i64) -> Result<()> {
    if ms == 0 {
        conn.execute("DELETE FROM lyrics_shift WHERE song_id = ?1", [song_id])?;
    } else {
        conn.execute("INSERT OR REPLACE INTO lyrics_shift (song_id, ms) VALUES (?1, ?2)", [song_id, ms])?;
    }
    Ok(())
}

/// The song's words are looked for anew the next time.
pub fn forget(conn: &Connection, song_id: i64) -> Result<()> {
    conn.execute("DELETE FROM lyrics_cache WHERE song_id = ?1", [song_id])?;
    Ok(())
}

pub fn get_cached(conn: &Connection, song_id: i64) -> Result<Option<CachedLyrics>> {
    Ok(conn
        .query_row(
            "SELECT source, synced, plain, fetched_at FROM lyrics_cache WHERE song_id = ?1",
            params![song_id],
            |r| {
                Ok(CachedLyrics {
                    source: r.get(0)?,
                    synced: r.get(1)?,
                    plain: r.get(2)?,
                    fetched_at: r.get(3)?,
                })
            },
        )
        .optional()?)
}

/// What the listener chose for a song of a source, and how much later its words are shown than their times say.
pub fn own_words_of(conn: &Connection, source: &str, external_id: &str) -> Result<(Option<CachedLyrics>, i64)> {
    let known = conn
        .query_row(
            "SELECT id, COALESCE((SELECT ms FROM lyrics_shift WHERE song_id = id), 0) FROM songs WHERE source = ?1 AND external_id = ?2",
            [source, external_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((id, shift_ms)) = known else { return Ok((None, 0)) };
    Ok((get_cached(conn, id)?.filter(|kept| is_own(&kept.source)), shift_ms))
}

pub fn put_cached(conn: &Connection, song_id: i64, c: &CachedLyrics) -> Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO lyrics_cache (song_id, source, synced, plain, fetched_at) \
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![song_id, c.source, c.synced, c.plain, c.fetched_at],
    )?;
    Ok(())
}

/// A song is called something else now: what was looked up under the old words
/// is forgotten, so that it is asked for again. Words from the file, an .lrc or
/// the user's server stay; only "asked, none with times" is taken off them.
pub fn forget_looked_up(conn: &Connection, song_id: i64) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM lyrics_cache WHERE song_id = ?1 AND source IN ('lrclib', 'lrclib_other', ?2)",
        params![song_id, SOURCE_NONE],
    )?;
    conn.execute(
        "UPDATE lyrics_cache SET synced = NULL WHERE song_id = ?1 AND synced = ?2",
        params![song_id, NONE_TIMED],
    )?;
    Ok(())
}

/// Lyrics are looked up elsewhere now: what was not found is asked for again.
/// Words that were found stay.
pub fn forget_misses(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM lyrics_cache WHERE source = ?1", [SOURCE_NONE])?;
    conn.execute("UPDATE lyrics_cache SET synced = NULL WHERE synced = ?1", [NONE_TIMED])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_roundtrip_and_replace() {
        let conn = crate::db::open_memory().unwrap();
        conn.execute(
            "INSERT INTO songs (id, title, artist, file_path, file_format, source, created_at, updated_at) \
             VALUES (1,'t','a','/x.mp3','mp3','manual','2025','2025')",
            [],
        )
        .unwrap();
        assert!(get_cached(&conn, 1).unwrap().is_none());
        let c = CachedLyrics { source: "lrc_file".into(), synced: Some("[]".into()), plain: None, fetched_at: 10 };
        put_cached(&conn, 1, &c).unwrap();
        assert_eq!(get_cached(&conn, 1).unwrap().unwrap(), c);
        let c2 = CachedLyrics { source: SOURCE_NONE.into(), synced: None, plain: None, fetched_at: 20 };
        put_cached(&conn, 1, &c2).unwrap();
        assert_eq!(get_cached(&conn, 1).unwrap().unwrap(), c2);
        conn.execute("DELETE FROM lyrics_cache", []).unwrap();
        assert!(get_cached(&conn, 1).unwrap().is_none());
        assert_eq!(song_lookup(&conn, 1).unwrap().unwrap().title, "t");
        assert!(song_lookup(&conn, 2).unwrap().is_none());
    }
}
