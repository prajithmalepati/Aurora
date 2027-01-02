//! Play history: `play_events` reads and writes.

use std::collections::{BTreeSet, HashMap};

use rusqlite::{Connection, OptionalExtension};

const MIN_TRACK_SEC: f64 = 30.0;
const MAX_THRESHOLD_MS: f64 = 240_000.0;
/// What is heard this long is written down, counted or not.
pub const MIN_HEARD_MS: i64 = 3_000;
/// `play_events.source` of a row that has not been counted as a play. Rows
/// written before there was such a row are all plays and never carry it.
const UNCOUNTED: &str = "uncounted";
const MAX_LISTENED_MS: i64 = 24 * 3600 * 1000;
const MAX_AGE_S: i64 = 30 * 86_400;
const MAX_FUTURE_S: i64 = 86_400;

#[derive(Debug, Clone, PartialEq)]
pub struct RecordPlay {
    /// true only for the one call with which this listen became a play.
    pub counted: bool,
    /// Some only together with `counted`: what gets scrobbled.
    pub play_event_id: Option<i64>,
    pub play_count: i64,
    pub last_played_at: Option<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum PlayError {
    #[error("Song not found")]
    SongNotFound,
    #[error("Listen below the play threshold")]
    BelowThreshold,
    #[error("{0}")]
    InvalidInput(&'static str),
    #[error(transparent)]
    Db(#[from] rusqlite::Error),
}

/// Does a listen of `listened_ms` count? The track must be at least 30 s
/// long (`duration_s`, None = unknown); the listen must reach half of the
/// played span (`span_s`: the trimmed span of a playlist entry, else the
/// track) or 4 minutes, whichever is less. Unknown duration counts at 4 min.
fn meets_threshold(duration_s: Option<f64>, span_s: Option<f64>, listened_ms: i64) -> bool {
    let listened = listened_ms as f64;
    match duration_s {
        Some(d) => {
            let span = span_s.unwrap_or(d);
            d >= MIN_TRACK_SEC && listened >= (span * 500.0).min(MAX_THRESHOLD_MS)
        }
        None => listened >= MAX_THRESHOLD_MS,
    }
}

fn now_unix() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Write one listen down in one transaction. There is one `play_events` row per
/// `(song_id, started_at)`, from `MIN_HEARD_MS` on; its `listened_ms` only
/// grows. `aurora_ext` is bumped once, when the listen first meets the threshold.
pub fn record_play(
    conn: &Connection,
    song_id: i64,
    started_at: i64,
    listened_ms: i64,
    span_s: Option<f64>,
    source: Option<&str>,
) -> Result<RecordPlay, PlayError> {
    let now = now_unix();
    if started_at < now - MAX_AGE_S || started_at > now + MAX_FUTURE_S {
        return Err(PlayError::InvalidInput("started_at out of range"));
    }
    if !(0..=MAX_LISTENED_MS).contains(&listened_ms) {
        return Err(PlayError::InvalidInput("listened_ms out of range"));
    }

    conn.execute_batch("BEGIN IMMEDIATE")?;
    match record_play_tx(conn, song_id, started_at, listened_ms, span_s, source) {
        Ok(r) => {
            if let Err(e) = conn.execute_batch("COMMIT") {
                let _ = conn.execute_batch("ROLLBACK");
                return Err(e.into());
            }
            Ok(r)
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}

fn record_play_tx(
    conn: &Connection,
    song_id: i64,
    started_at: i64,
    listened_ms: i64,
    span_s: Option<f64>,
    source: Option<&str>,
) -> Result<RecordPlay, PlayError> {
    let duration: Option<Option<i64>> = conn
        .query_row("SELECT duration FROM songs WHERE id = ?1", [song_id], |r| {
            r.get::<_, Option<i64>>(0)
        })
        .optional()?;
    let duration = match duration {
        None => return Err(PlayError::SongNotFound),
        Some(d) => d.filter(|d| *d > 0).map(|d| d as f64),
    };
    let span = match (duration, span_s) {
        (Some(d), Some(s)) if s.is_finite() && s > 0.0 && s <= d + 1.0 => Some(s),
        _ => None,
    };
    let crosses = meets_threshold(duration, span, listened_ms);
    if !crosses && listened_ms < MIN_HEARD_MS {
        return Err(PlayError::BelowThreshold);
    }

    conn.execute(
        "INSERT OR IGNORE INTO play_events (song_id, started_at, listened_ms, source) \
         VALUES (?1, ?2, ?3, ?4)",
        rusqlite::params![song_id, started_at, listened_ms, UNCOUNTED],
    )?;
    let (id, uncounted): (i64, bool) = conn.query_row(
        "SELECT id, source IS ?3 FROM play_events WHERE song_id = ?1 AND started_at = ?2",
        rusqlite::params![song_id, started_at, UNCOUNTED],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    conn.execute(
        "UPDATE play_events SET listened_ms = MAX(listened_ms, ?2) WHERE id = ?1",
        [id, listened_ms],
    )?;
    let play_event_id = (uncounted && crosses).then_some(id);
    if play_event_id.is_some() {
        conn.execute(
            "UPDATE play_events SET source = ?2 WHERE id = ?1",
            rusqlite::params![id, source.filter(|s| *s != UNCOUNTED)],
        )?;
        conn.execute(
            "INSERT INTO aurora_ext (song_id, play_count, last_played_at) \
             VALUES (?1, 1, ?2) \
             ON CONFLICT(song_id) DO UPDATE SET \
               play_count = play_count + 1, \
               last_played_at = ?2",
            rusqlite::params![song_id, super::queries::chrono_now()],
        )?;
    }
    let (play_count, last_played_at) = conn
        .query_row(
            "SELECT play_count, last_played_at FROM aurora_ext WHERE song_id = ?1",
            [song_id],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?)),
        )
        .optional()?
        .unwrap_or((0, None));
    Ok(RecordPlay {
        counted: play_event_id.is_some(),
        play_event_id,
        play_count,
        last_played_at,
    })
}

#[derive(Debug, Clone)]
pub struct HistoryEntry {
    pub play_event_id: i64,
    pub started_at: i64,
    pub listened_ms: i64,
    pub song: serde_json::Value,
}

/// Newest-first page of play events with `started_at < before` (None = from
/// the newest). Ties on `started_at` break by id descending. Rows sharing the
/// last row's `started_at` are always included, so `next_before` (that
/// timestamp) never skips a tied row on the following page.
pub fn list_history(
    conn: &Connection,
    before: Option<i64>,
    limit: i64,
) -> anyhow::Result<Vec<HistoryEntry>> {
    let limit = limit.clamp(1, 200);
    let mut stmt = conn.prepare(
        "SELECT id, song_id, started_at, listened_ms FROM play_events \
         WHERE started_at < ?1 ORDER BY started_at DESC, id DESC LIMIT ?2",
    )?;
    let before = before.unwrap_or(i64::MAX);
    let mut rows: Vec<(i64, i64, i64, i64)> = stmt
        .query_map(rusqlite::params![before, limit], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    if rows.len() as i64 == limit {
        let last = rows[rows.len() - 1];
        let mut tie = conn.prepare(
            "SELECT id, song_id, started_at, listened_ms FROM play_events \
             WHERE started_at = ?1 AND id < ?2 ORDER BY id DESC",
        )?;
        let extra = tie.query_map(rusqlite::params![last.2, last.0], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?;
        for e in extra {
            rows.push(e?);
        }
    }
    let ids: Vec<i64> = rows.iter().map(|r| r.1).collect::<BTreeSet<_>>().into_iter().collect();
    let songs: HashMap<i64, serde_json::Value> = super::queries::get_songs_by_ids(conn, &ids)?
        .into_iter()
        .filter_map(|song| Some((song["id"].as_i64()?, song)))
        .collect();
    let mut out = Vec::with_capacity(rows.len());
    for (id, song_id, started_at, listened_ms) in rows {
        if let Some(song) = songs.get(&song_id).cloned() {
            out.push(HistoryEntry { play_event_id: id, started_at, listened_ms, song });
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let conn = crate::db::open_memory().unwrap();
        for (id, dur) in [(1, Some(45)), (2, None), (3, Some(20))] {
            conn.execute(
                "INSERT INTO songs (id, title, artist, duration, file_path, file_format, source, created_at, updated_at) \
                 VALUES (?1,'t','a',?2,'/tmp/x' || ?1,'mp3','manual','2025-01-01T00:00:00Z','2025-01-01T00:00:00Z')",
                rusqlite::params![id, dur],
            )
            .unwrap();
        }
        conn
    }

    #[test]
    fn duplicate_is_not_counted_and_rolls_back_cleanly() {
        let conn = db();
        let t = now_unix() - 100;
        let a = record_play(&conn, 1, t, 22_500, None, Some("x")).unwrap();
        assert!(a.counted && a.play_event_id.is_some() && a.play_count == 1);
        let b = record_play(&conn, 1, t, 22_500, None, None).unwrap();
        assert!(!b.counted && b.play_event_id.is_none() && b.play_count == 1);
    }

    #[test]
    fn threshold_and_errors() {
        let conn = db();
        let t = now_unix() - 100;
        assert!(matches!(record_play(&conn, 1, t, 2_999, None, None), Err(PlayError::BelowThreshold)));
        assert!(matches!(record_play(&conn, 9, t, 60_000, None, None), Err(PlayError::SongNotFound)));
        assert!(!record_play(&conn, 2, t, 239_999, None, None).unwrap().counted);
        assert!(record_play(&conn, 2, t, 240_000, None, None).unwrap().counted);
        assert!(matches!(record_play(&conn, 1, t, -1, None, None), Err(PlayError::InvalidInput(_))));
        // a failed call leaves no open transaction
        assert!(conn.is_autocommit());
    }

    fn row(conn: &Connection, song: i64, at: i64) -> (i64, Option<String>) {
        conn.query_row(
            "SELECT listened_ms, source FROM play_events WHERE song_id = ?1 AND started_at = ?2",
            [song, at],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap()
    }

    #[test]
    fn a_listen_is_written_early_and_counted_once_when_it_crosses() {
        let conn = db();
        let t = now_unix() - 100;
        let early = record_play(&conn, 1, t, 3_000, None, None).unwrap();
        assert!(!early.counted && early.play_event_id.is_none() && early.play_count == 0);
        assert_eq!(list_history(&conn, None, 5).unwrap()[0].listened_ms, 3_000);

        let crossing = record_play(&conn, 1, t, 22_500, None, Some("x")).unwrap();
        assert!(crossing.counted && crossing.play_event_id.is_some() && crossing.play_count == 1);
        assert!(crossing.last_played_at.is_some());
        let changed: String = conn.query_row("SELECT updated_at FROM songs WHERE id = 1", [], |r| r.get(0)).unwrap();
        assert_eq!(changed, "2025-01-01T00:00:00Z", "a play changes nothing about the song itself");

        // the end of the listen, and the two earlier posts arriving again
        for ms in [44_000, 22_500, 3_000] {
            let again = record_play(&conn, 1, t, ms, None, None).unwrap();
            assert!(!again.counted && again.play_event_id.is_none() && again.play_count == 1);
        }
        assert_eq!(row(&conn, 1, t), (44_000, Some("x".into())), "never downwards");
        assert_eq!(list_history(&conn, None, 5).unwrap().len(), 1);
    }

    #[test]
    fn a_song_under_30_s_is_in_the_history_and_never_counted() {
        let conn = db();
        let t = now_unix() - 100;
        let r = record_play(&conn, 3, t, 20_000, None, None).unwrap();
        assert!(!r.counted && r.play_count == 0 && r.last_played_at.is_none());
        assert_eq!(list_history(&conn, None, 5).unwrap().len(), 1);
    }

    #[test]
    fn a_row_from_before_is_a_play_already() {
        let conn = db();
        let t = now_unix() - 100;
        conn.execute(
            "INSERT INTO play_events (song_id, started_at, listened_ms) VALUES (1, ?1, 30000)",
            [t],
        )
        .unwrap();
        let r = record_play(&conn, 1, t, 40_000, None, None).unwrap();
        assert!(!r.counted && r.play_count == 0);
        assert_eq!(row(&conn, 1, t), (40_000, None));
    }

    #[test]
    fn a_file_that_moves_mid_listen_keeps_its_one_row() {
        let conn = db();
        let t = now_unix() - 100;
        record_play(&conn, 1, t, 3_000, None, None).unwrap();
        conn.execute("UPDATE songs SET file_path = '/elsewhere/x1' WHERE id = 1", []).unwrap();
        assert!(record_play(&conn, 1, t, 22_500, None, None).unwrap().counted);
        let all = list_history(&conn, None, 5).unwrap();
        assert_eq!((all.len(), all[0].listened_ms), (1, 22_500));
    }

    #[test]
    fn history_orders_pages_and_keeps_ties() {
        let conn = db();
        let t = now_unix() - 1000;
        for (song, at) in [(1, t), (1, t + 10), (2, t + 10), (2, t + 20)] {
            conn.execute(
                "INSERT INTO play_events (song_id, started_at, listened_ms) VALUES (?1,?2,240000)",
                rusqlite::params![song, at],
            )
            .unwrap();
        }
        let all = list_history(&conn, None, 50).unwrap();
        let starts: Vec<i64> = all.iter().map(|e| e.started_at).collect();
        assert_eq!(starts, vec![t + 20, t + 10, t + 10, t]);
        assert!(all[1].play_event_id > all[2].play_event_id);
        // limit 2 ends inside the t+10 tie: the tied row is still included
        let p1 = list_history(&conn, None, 2).unwrap();
        assert_eq!(p1.len(), 3);
        let p2 = list_history(&conn, Some(p1[p1.len() - 1].started_at), 2).unwrap();
        assert_eq!(p2.len(), 1);
        assert!(list_history(&conn, Some(t), 5).unwrap().is_empty());
        assert!(list_history(&db(), None, 5).unwrap().is_empty());
    }

    #[test]
    fn a_song_heard_twice_stands_there_twice_without_its_waveform() {
        let conn = db();
        conn.execute("UPDATE songs SET waveform_peaks = '[0.1,0.2]'", []).unwrap();
        let t = now_unix() - 1000;
        for (song, at) in [(1, t), (2, t + 10), (1, t + 20), (3, t + 20)] {
            conn.execute(
                "INSERT INTO play_events (song_id, started_at, listened_ms) VALUES (?1,?2,30000)",
                rusqlite::params![song, at],
            )
            .unwrap();
        }
        let page = list_history(&conn, None, 50).unwrap();
        let heard: Vec<_> = page.iter().map(|e| (e.song["id"].as_i64().unwrap(), e.started_at)).collect();
        assert_eq!(heard, [(3, t + 20), (1, t + 20), (2, t + 10), (1, t)]);
        assert!(page.iter().all(|e| e.song.get("waveform_peaks").is_none()));
    }
}
