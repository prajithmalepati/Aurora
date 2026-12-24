//! One-off backfill of tag fields (year, genre, track, disc, album artist)
//! for rows scanned before those columns existed (`metadata_version = 0`).
//!
//! Tags-only read: no waveform decode, album art or colour work.

use rusqlite::Connection;

use super::read_tag_fields;

const BATCH_SIZE: i64 = 100;
const BUSY_RETRIES: u32 = 30;
const BUSY_DELAY: std::time::Duration = std::time::Duration::from_secs(2);

#[derive(Debug, Default, Clone, PartialEq)]
pub struct BackfillStats {
    pub filled: usize,
    pub unreadable: usize,
    /// Files absent right now (offline drive); left at version 0 for later.
    pub absent: usize,
    pub batches: usize,
}

fn is_busy(e: &rusqlite::Error) -> bool {
    matches!(
        e,
        rusqlite::Error::SqliteFailure(f, _) if f.code == rusqlite::ErrorCode::DatabaseBusy
    )
}

/// Backfill rows at `metadata_version = 0`, 100 rows per transaction.
/// Rows whose tags were read, or whose file exists but cannot be parsed
/// (fields stay NULL), are set to version 1. Rows whose file is absent are left
/// at version 0 so a later run can fill them once the drive is back.
/// `max_batches` stops early after that many batches (None = run to the end).
pub fn backfill_tag_fields(
    conn: &Connection,
    max_batches: Option<usize>,
) -> rusqlite::Result<BackfillStats> {
    backfill_with_retry(conn, max_batches, BUSY_DELAY)
}

fn backfill_with_retry(
    conn: &Connection,
    max_batches: Option<usize>,
    busy_delay: std::time::Duration,
) -> rusqlite::Result<BackfillStats> {
    let mut stats = BackfillStats::default();
    let mut last_id = 0i64;
    loop {
        if max_batches.is_some_and(|m| stats.batches >= m) {
            break;
        }
        let mut tries = 0;
        let batch = loop {
            match run_batch(conn, last_id) {
                Err(e) if is_busy(&e) && tries < BUSY_RETRIES => {
                    tries += 1;
                    std::thread::sleep(busy_delay);
                }
                other => break other?,
            }
        };
        let Some((new_last, filled, unreadable, absent)) = batch else {
            break;
        };
        last_id = new_last;
        stats.filled += filled;
        stats.unreadable += unreadable;
        stats.absent += absent;
        stats.batches += 1;
    }
    Ok(stats)
}

/// One batch after `last_id`. Returns (new last id, filled, unreadable, absent),
/// or None when no rows remain.
fn run_batch(
    conn: &Connection,
    last_id: i64,
) -> rusqlite::Result<Option<(i64, usize, usize, usize)>> {
    let rows: Vec<(i64, String)> = conn
        .prepare(
            "SELECT id, file_path FROM songs
             WHERE metadata_version = 0 AND file_path IS NOT NULL AND id > ?1
             ORDER BY id LIMIT ?2",
        )?
        .query_map([last_id, BATCH_SIZE], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let Some(&(new_last, _)) = rows.last() else {
        return Ok(None);
    };

    let (mut filled, mut unreadable, mut absent) = (0, 0, 0);
    // Read tags before opening the write transaction.
    let read: Vec<_> = rows
        .iter()
        .map(|(id, path)| {
            let exists = matches!(std::path::Path::new(path).try_exists(), Ok(true));
            let fields = exists.then(|| {
                // A parser panic counts as an unreadable file.
                std::panic::catch_unwind(|| read_tag_fields(path)).unwrap_or(None)
            });
            (*id, fields)
        })
        .collect();

    let tx = conn.unchecked_transaction()?;
    {
        let mut upd = tx.prepare(
            "UPDATE songs SET year=?1, genre=?2, track_number=?3, disc_number=?4,
               album_artist=?5, metadata_version=1
             WHERE id=?6 AND metadata_version=0",
        )?;
        for (id, fields) in &read {
            match fields {
                None => absent += 1,
                Some(Some(f)) => {
                    upd.execute(rusqlite::params![
                        f.year,
                        f.genre,
                        f.track_number,
                        f.disc_number,
                        f.album_artist,
                        id
                    ])?;
                    filled += 1;
                }
                Some(None) => {
                    upd.execute(rusqlite::params![
                        None::<i64>,
                        None::<String>,
                        None::<i64>,
                        None::<i64>,
                        None::<String>,
                        id
                    ])?;
                    unreadable += 1;
                }
            }
        }
    }
    tx.commit()?;
    Ok(Some((new_last, filled, unreadable, absent)))
}

/// Opus songs scanned before their R128 gain was read get it now. Only the
/// head of each file is read. Returns how many songs got one.
pub fn backfill_opus_gains(conn: &Connection) -> rusqlite::Result<usize> {
    let rows: Vec<(i64, String)> = conn
        .prepare(
            "SELECT id, file_path FROM songs
             WHERE lower(file_format) IN ('opus', 'ogg') AND file_path IS NOT NULL
               AND replaygain_track_gain IS NULL AND replaygain_album_gain IS NULL",
        )?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut filled = 0;
    for (id, path) in rows {
        let (track, album) = super::opus_gains(std::path::Path::new(&path));
        if track.is_none() && album.is_none() {
            continue;
        }
        filled += conn.execute(
            "UPDATE songs SET replaygain_track_gain = ?1, replaygain_album_gain = ?2 WHERE id = ?3",
            rusqlite::params![track, album, id],
        )?;
    }
    Ok(filled)
}

/// Run the backfill on a background thread with its own connection.
/// Only SQLite's own locks are held, and only for the length of one batch.
pub fn spawn_backfill(db_path: std::path::PathBuf) {
    std::thread::spawn(move || {
        let conn = match crate::db::open_and_migrate(&db_path) {
            Ok(c) => c,
            Err(e) => {
                eprintln!("Tag backfill: cannot open DB: {e}");
                return;
            }
        };
        if let Err(e) = backfill_opus_gains(&conn) {
            eprintln!("Opus gain backfill: stopped: {e}");
        }
        let pending: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM songs WHERE metadata_version = 0 AND file_path IS NOT NULL",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if pending == 0 {
            return;
        }
        println!("Tag backfill: starting, {pending} songs pending");
        match backfill_tag_fields(&conn, None) {
            Ok(s) => println!(
                "Tag backfill: done, {} filled, {} unreadable, {} absent, {} batches",
                s.filled, s.unreadable, s.absent, s.batches
            ),
            Err(e) => eprintln!("Tag backfill: stopped: {e}"),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open_memory;

    fn tagged(dir: &std::path::Path, name: &str, genre: &str) -> String {
        let out = dir.join(name);
        let ok = std::process::Command::new("ffmpeg")
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=duration=0.5", "-c:a", "flac"])
            .args(["-metadata", "date=1999", "-metadata"])
            .arg(format!("genre={genre}"))
            .args(["-metadata", "track=2", "-metadata", "album_artist=AA"])
            .arg(&out)
            .status()
            .unwrap()
            .success();
        assert!(ok);
        out.to_string_lossy().to_string()
    }

    fn insert(conn: &Connection, path: Option<&str>, version: i64) -> i64 {
        conn.execute(
            "INSERT INTO songs (title, artist, file_path, created_at, updated_at, metadata_version)
             VALUES ('t', 'a', ?1, '', '', ?2)",
            rusqlite::params![path, version],
        )
        .unwrap();
        conn.last_insert_rowid()
    }

    fn row(conn: &Connection, id: i64) -> (Option<i64>, Option<String>, Option<i64>, i64) {
        conn.query_row(
            "SELECT year, genre, track_number, metadata_version FROM songs WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap()
    }

    #[test]
    fn opus_songs_get_their_r128_gain_without_a_new_scan() {
        if !crate::scanner::tests::ffmpeg_available() {
            eprintln!("skipping: ffmpeg not on PATH");
            return;
        }
        let conn = open_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.opus");
        let ok = std::process::Command::new("ffmpeg")
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=duration=0.2", "-c:a", "libopus"])
            .args(["-metadata", "R128_TRACK_GAIN=-2560"])
            .arg(&path)
            .status()
            .unwrap()
            .success();
        assert!(ok);
        let id = insert(&conn, path.to_str(), 1);
        conn.execute("UPDATE songs SET file_format='opus' WHERE id=?1", [id]).unwrap();

        assert_eq!(backfill_opus_gains(&conn).unwrap(), 1);
        let gain: Option<f64> = conn
            .query_row("SELECT replaygain_track_gain FROM songs WHERE id=?1", [id], |r| r.get(0))
            .unwrap();
        assert_eq!(gain, Some(-5.0));
        assert_eq!(backfill_opus_gains(&conn).unwrap(), 0);
    }

    #[test]
    fn fills_unreadable_and_idempotent() {
        if !crate::scanner::tests::ffmpeg_available() {
            eprintln!("skipping: ffmpeg not on PATH");
            return;
        }
        let conn = open_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let good = insert(&conn, Some(&tagged(dir.path(), "a.flac", "Jazz")), 0);
        let junk_path = dir.path().join("junk.flac");
        std::fs::write(&junk_path, b"nope").unwrap();
        let junk = insert(&conn, junk_path.to_str(), 0);
        let gone = insert(&conn, Some("/nonexistent/x.flac"), 0);
        let no_path = insert(&conn, None, 0);
        let done = insert(&conn, Some("/nonexistent/y.flac"), 1);

        let s = backfill_tag_fields(&conn, None).unwrap();
        assert_eq!((s.filled, s.unreadable, s.absent, s.batches), (1, 1, 1, 1));
        assert_eq!(row(&conn, good), (Some(1999), Some("Jazz".into()), Some(2), 1));
        assert_eq!(row(&conn, junk), (None, None, None, 1));
        assert_eq!(row(&conn, gone), (None, None, None, 0), "offline file is retried later");
        assert_eq!(row(&conn, no_path).3, 0);
        assert_eq!(row(&conn, done).3, 1);

        let again = backfill_tag_fields(&conn, None).unwrap();
        assert_eq!((again.filled, again.unreadable), (0, 0));
    }

    #[test]
    fn batches_commit_and_resume() {
        if !crate::scanner::tests::ffmpeg_available() {
            eprintln!("skipping: ffmpeg not on PATH");
            return;
        }
        let conn = open_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let p = tagged(dir.path(), "a.flac", "Rock");
        let ids: Vec<i64> = (0..150)
            .map(|i| {
                let link = dir.path().join(format!("l{i}.flac"));
                std::fs::hard_link(&p, &link).unwrap();
                insert(&conn, link.to_str(), 0)
            })
            .collect();

        let s = backfill_tag_fields(&conn, Some(1)).unwrap();
        assert_eq!((s.batches, s.filled), (1, 100));
        assert_eq!(row(&conn, ids[99]).3, 1);
        assert_eq!(row(&conn, ids[100]).3, 0);

        let s2 = backfill_tag_fields(&conn, None).unwrap();
        assert_eq!((s2.batches, s2.filled), (1, 50));
        assert_eq!(row(&conn, ids[149]), (Some(1999), Some("Rock".into()), Some(2), 1));
    }

    #[test]
    fn absent_file_is_filled_once_it_returns() {
        let conn = open_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("later.wav");
        let id = insert(&conn, path.to_str(), 0);
        assert_eq!(backfill_tag_fields(&conn, None).unwrap().absent, 1);
        assert_eq!(row(&conn, id).3, 0);
        std::fs::write(&path, b"not audio").unwrap();
        let s = backfill_tag_fields(&conn, None).unwrap();
        assert_eq!(s.unreadable, 1);
        assert_eq!(row(&conn, id).3, 1);
    }

    #[test]
    fn busy_database_is_retried() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("a.db");
        let conn = crate::db::open_and_migrate(&db).unwrap();
        conn.execute_batch("PRAGMA busy_timeout = 0;").unwrap();
        let file = dir.path().join("f.wav");
        std::fs::write(&file, b"x").unwrap();
        insert(&conn, file.to_str(), 0);

        let locker = Connection::open(&db).unwrap();
        locker.execute_batch("BEGIN EXCLUSIVE;").unwrap();
        let t = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            locker.execute_batch("COMMIT;").unwrap();
        });
        let s = backfill_with_retry(&conn, None, std::time::Duration::from_millis(50)).unwrap();
        t.join().unwrap();
        assert_eq!(s.unreadable, 1);
    }
}
