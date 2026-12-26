//! Scrobble queue persistence: enqueue, due batches, outcome bookkeeping.
//! `provider` is the name a listen waits under: `scrobble::queue_name`.

use rusqlite::{Connection, OptionalExtension, params};

/// Backoff ladder: 1 minute doubling, capped at 6 hours.
const BACKOFF_BASE_S: i64 = 60;
const BACKOFF_CAP_S: i64 = 6 * 3600;

/// One queued listen, as the sender needs it.
#[derive(Debug, Clone, PartialEq)]
pub struct Listen {
    pub queue_id: i64,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub duration_s: Option<i64>,
    /// `play_events.started_at`, Unix seconds UTC.
    pub listened_at: i64,
    pub attempts: i64,
}

/// Title/artist/album/duration of a song, for now-playing and enqueue.
#[derive(Debug, Clone, PartialEq)]
pub struct Snapshot {
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub duration_s: Option<i64>,
}

impl Snapshot {
    pub fn is_scrobblable(&self) -> bool {
        !self.title.trim().is_empty() && !self.artist.trim().is_empty()
    }
}

pub fn song_snapshot(conn: &Connection, song_id: i64) -> rusqlite::Result<Option<Snapshot>> {
    conn.query_row(
        "SELECT COALESCE(title, ''), COALESCE(artist, ''), COALESCE(album_tag, album), duration FROM songs WHERE id = ?1",
        [song_id],
        snapshot_row,
    )
    .optional()
}

fn snapshot_row(r: &rusqlite::Row) -> rusqlite::Result<Snapshot> {
    let album: Option<String> = r.get(2)?;
    Ok(Snapshot {
        title: r.get(0)?,
        artist: r.get(1)?,
        album: album.filter(|a| !a.trim().is_empty()),
        duration_s: r.get::<_, Option<i64>>(3)?.filter(|d| *d > 0),
    })
}

/// Enqueue one `pending` row per provider for a newly recorded play, with a
/// snapshot of the song's metadata. Returns rows inserted. A blank title or
/// artist enqueues nothing (logged); a duplicate (play, provider) is ignored.
pub fn enqueue_for_play(
    conn: &Connection,
    play_event_id: i64,
    providers: &[&str],
) -> rusqlite::Result<usize> {
    if providers.is_empty() {
        return Ok(0);
    }
    let snap: Option<Snapshot> = conn
        .query_row(
            "SELECT COALESCE(s.title, ''), COALESCE(s.artist, ''), COALESCE(s.album_tag, s.album), s.duration \
             FROM play_events p JOIN songs s ON s.id = p.song_id WHERE p.id = ?1",
            [play_event_id],
            snapshot_row,
        )
        .optional()?;
    let Some(snap) = snap else { return Ok(0) };
    if !snap.is_scrobblable() {
        eprintln!("scrobble: play {play_event_id} not queued (title or artist is blank)");
        return Ok(0);
    }
    let mut n = 0;
    for p in providers {
        n += conn.execute(
            "INSERT OR IGNORE INTO scrobble_queue \
             (play_event_id, provider, title, artist, album, duration_s, state, attempts) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', 0)",
            params![play_event_id, p, snap.title, snap.artist, snap.album, snap.duration_s],
        )?;
    }
    Ok(n)
}

/// Pending rows of a provider whose retry time has come, oldest first.
pub fn due_batch(
    conn: &Connection,
    provider: &str,
    now: i64,
    limit: usize,
) -> rusqlite::Result<Vec<Listen>> {
    let mut stmt = conn.prepare(
        "SELECT q.id, q.title, q.artist, q.album, q.duration_s, p.started_at, q.attempts \
         FROM scrobble_queue q JOIN play_events p ON p.id = q.play_event_id \
         WHERE q.provider = ?1 AND q.state = 'pending' \
           AND (q.next_retry_at IS NULL OR q.next_retry_at <= ?2) \
         ORDER BY p.started_at, q.id LIMIT ?3",
    )?;
    let rows = stmt.query_map(params![provider, now, limit as i64], |r| {
        Ok(Listen {
            queue_id: r.get(0)?,
            title: r.get(1)?,
            artist: r.get(2)?,
            album: r.get(3)?,
            duration_s: r.get(4)?,
            listened_at: r.get(5)?,
            attempts: r.get(6)?,
        })
    })?;
    rows.collect()
}

/// Acknowledged by the provider: nothing reads sent rows, so they are deleted.
pub fn mark_sent(conn: &Connection, ids: &[i64]) -> rusqlite::Result<()> {
    for id in ids {
        conn.execute("DELETE FROM scrobble_queue WHERE id = ?1", [id])?;
    }
    Ok(())
}

/// Drop `failed` rows whose play started before `cutoff` (Unix seconds).
pub fn prune_failed(conn: &Connection, cutoff: i64) -> rusqlite::Result<usize> {
    conn.execute(
        "DELETE FROM scrobble_queue WHERE state = 'failed' AND play_event_id IN \
         (SELECT id FROM play_events WHERE started_at < ?1)",
        [cutoff],
    )
}

pub fn mark_failed(conn: &Connection, ids: &[i64], error: &str) -> rusqlite::Result<()> {
    for id in ids {
        conn.execute(
            "UPDATE scrobble_queue SET state = 'failed', next_retry_at = NULL, last_error = ?2 \
             WHERE id = ?1",
            params![id, error],
        )?;
    }
    Ok(())
}

/// Seconds to wait after the `attempts`-th failed try (1 = first failure).
pub fn backoff_secs(attempts: i64) -> i64 {
    let shift = (attempts - 1).clamp(0, 20) as u32;
    (BACKOFF_BASE_S << shift).min(BACKOFF_CAP_S)
}

/// 5xx / network failure: count the attempt, back off exponentially.
pub fn schedule_backoff(conn: &Connection, ids: &[i64], now: i64, error: &str) -> rusqlite::Result<()> {
    for id in ids {
        let attempts: i64 = conn.query_row(
            "UPDATE scrobble_queue SET attempts = attempts + 1, last_error = ?2 \
             WHERE id = ?1 RETURNING attempts",
            params![id, error],
            |r| r.get(0),
        )?;
        conn.execute(
            "UPDATE scrobble_queue SET next_retry_at = ?2 WHERE id = ?1",
            params![id, now + backoff_secs(attempts)],
        )?;
    }
    Ok(())
}

/// 429: retry at an explicit time (the provider's Retry-After).
pub fn schedule_at(conn: &Connection, ids: &[i64], at: i64, error: &str) -> rusqlite::Result<()> {
    for id in ids {
        conn.execute(
            "UPDATE scrobble_queue SET next_retry_at = ?2, last_error = ?3 WHERE id = ?1",
            params![id, at, error],
        )?;
    }
    Ok(())
}

pub fn pending_count(conn: &Connection, provider: &str) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM scrobble_queue WHERE provider = ?1 AND state = 'pending'",
        [provider],
        |r| r.get(0),
    )
}

/// Earliest time any pending row of `provider` becomes due (None = nothing pending).
pub fn next_due(conn: &Connection, provider: &str) -> rusqlite::Result<Option<i64>> {
    conn.query_row(
        "SELECT MIN(COALESCE(next_retry_at, 0)) FROM scrobble_queue \
         WHERE provider = ?1 AND state = 'pending'",
        [provider],
        |r| r.get(0),
    )
}

/// Disconnect: drop every queue row of the provider, whichever of its servers it waits for.
pub fn delete_provider(conn: &Connection, provider: &str) -> rusqlite::Result<usize> {
    conn.execute(
        "DELETE FROM scrobble_queue WHERE provider = ?1 OR substr(provider, 1, length(?1) + 1) = ?1 || ' '",
        [provider],
    )
}

/// Drop the rows of one queue: what waits for the provider's other servers stays.
pub fn delete_queue(conn: &Connection, queue: &str) -> rusqlite::Result<usize> {
    conn.execute("DELETE FROM scrobble_queue WHERE provider = ?1", [queue])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_doubles_and_caps() {
        assert_eq!(backoff_secs(1), 60);
        assert_eq!(backoff_secs(2), 120);
        assert_eq!(backoff_secs(3), 240);
        assert_eq!(backoff_secs(9), 15_360);
        assert_eq!(backoff_secs(10), 21_600);
        assert_eq!(backoff_secs(500), 21_600);
    }
}
