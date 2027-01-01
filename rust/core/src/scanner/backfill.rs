//! One-off backfill of tag fields (year, genre, track, disc, album artist)
//! for rows scanned before those columns existed (`metadata_version = 0`), and
//! of the recording's ids and of all its artists for rows read before these
//! were taken (1). A row of a
//! file has 3 when all is read; 2 belongs to files in cloud storage.
//!
//! Tags-only read: no waveform decode, album art or colour work.

use rusqlite::Connection;

use super::{TagFields, read_tag_fields};
use crate::db::edits;

/// `metadata_version` of a file's song whose tags are read in full.
pub(crate) const ALL_READ: i64 = 3;
const TO_READ: &str = "metadata_version IN (0, 1) AND file_path IS NOT NULL AND source NOT LIKE 'server:%'";
/// Before old songs are read again only for their ids: the start comes first.
const AFTER_START: std::time::Duration = std::time::Duration::from_secs(20);
const LONGEST_REST: std::time::Duration = std::time::Duration::from_secs(1);
const BATCH_SIZE: i64 = 100;
const BUSY_RETRIES: u32 = 30;
const BUSY_DELAY: std::time::Duration = std::time::Duration::from_secs(2);

#[derive(Debug, Default, Clone, PartialEq)]
pub struct BackfillStats {
    pub filled: usize,
    pub unreadable: usize,
    /// Files absent right now (offline drive); left as they are for later.
    pub absent: usize,
    /// Songs that name their artists differently now.
    pub renamed: usize,
    pub batches: usize,
}

fn is_busy(e: &rusqlite::Error) -> bool {
    matches!(
        e,
        rusqlite::Error::SqliteFailure(f, _) if f.code == rusqlite::ErrorCode::DatabaseBusy
    )
}

/// Backfill rows not read in full, 100 rows per transaction.
/// Rows whose tags were read, or whose file exists but cannot be parsed
/// (fields stay as they are), are set to `ALL_READ`. Rows whose file is absent are
/// left alone so a later run can fill them once the drive is back.
/// `max_batches` stops early after that many batches (None = run to the end).
pub fn backfill_tag_fields(
    conn: &Connection,
    max_batches: Option<usize>,
) -> rusqlite::Result<BackfillStats> {
    backfill_with_retry(conn, max_batches, BUSY_DELAY, false)
}

fn backfill_with_retry(
    conn: &Connection,
    max_batches: Option<usize>,
    busy_delay: std::time::Duration,
    rest: bool,
) -> rusqlite::Result<BackfillStats> {
    let mut stats = BackfillStats::default();
    let mut last_id = 0i64;
    loop {
        if max_batches.is_some_and(|m| stats.batches >= m) {
            break;
        }
        let begun = std::time::Instant::now();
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
        let Some((new_last, [filled, unreadable, absent, renamed])) = batch else {
            break;
        };
        last_id = new_last;
        stats.filled += filled;
        stats.unreadable += unreadable;
        stats.absent += absent;
        stats.renamed += renamed;
        stats.batches += 1;
        // the disk belongs to the music half of the time
        if rest {
            std::thread::sleep(begun.elapsed().min(LONGEST_REST));
        }
    }
    Ok(stats)
}

/// One batch after `last_id`. Returns the new last id and [filled, unreadable, absent, renamed],
/// or None when no rows remain.
fn run_batch(
    conn: &Connection,
    last_id: i64,
) -> rusqlite::Result<Option<(i64, [usize; 4])>> {
    let rows: Vec<(i64, String, i64)> = conn
        .prepare(&format!(
            "SELECT id, file_path, metadata_version FROM songs WHERE {TO_READ} AND id > ?1 ORDER BY id LIMIT ?2"
        ))?
        .query_map([last_id, BATCH_SIZE], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let Some(&(new_last, _, _)) = rows.last() else {
        return Ok(None);
    };

    let (mut filled, mut unreadable, mut absent, mut renamed) = (0, 0, 0, 0);
    // Read tags before opening the write transaction.
    let read: Vec<_> = rows
        .iter()
        .map(|(id, path, version)| {
            let exists = matches!(std::path::Path::new(path).try_exists(), Ok(true));
            let fields = exists.then(|| {
                // A parser panic counts as an unreadable file.
                std::panic::catch_unwind(|| read_tag_fields(path)).unwrap_or(None)
            });
            (*id, *version, fields)
        })
        .collect();

    let tx = crate::db::write_tx(conn)?;
    {
        let words = [
            ("year", "?1"),
            ("genre", "?2"),
            ("track_number", "?3"),
            ("disc_number", "?4"),
            ("album_artist", "?5"),
        ];
        let sets: String = words.iter().map(|(c, v)| format!("{c}={}, ", edits::kept(c, v))).collect();
        let mut upd = tx.prepare(&format!(
            "UPDATE songs SET {sets}user_edits={} WHERE id=?6 AND metadata_version=0",
            edits::file_says(words)
        ))?;
        let words = [("artist", "?3"), ("artists", "?4"), ("featured_artists", "?5")];
        let sets: String = words.iter().map(|(c, v)| format!("{c}={}, ", edits::kept(c, v))).collect();
        let mut by = tx.prepare(&format!(
            "UPDATE songs SET {sets}user_edits={} WHERE id=?1 AND metadata_version=?2 \
             AND (artist, IFNULL(artists, '')) <> (?3, ?4)",
            edits::file_says(words)
        ))?;
        // a scan may have read the file since: what it wrote stands
        let mut done = tx.prepare(
            "UPDATE songs SET isrc=?3, mbid=?4, metadata_version=?5 WHERE id=?1 AND metadata_version=?2",
        )?;
        for (id, version, fields) in &read {
            let Some(fields) = fields else {
                absent += 1;
                continue;
            };
            match fields {
                Some(_) => filled += 1,
                None => unreadable += 1,
            }
            let none = TagFields::default();
            let f = fields.as_ref().unwrap_or(&none);
            if *version == 0 {
                upd.execute(rusqlite::params![f.year, f.genre, f.track_number, f.disc_number, f.album_artist, id])?;
            }
            if let Some(who) = &f.artist {
                let list = |names: &Vec<String>| serde_json::json!(names).to_string();
                renamed += by.execute(rusqlite::params![id, version, who.shown, list(&who.each), who.guests.as_ref().map(list)])?;
            }
            done.execute(rusqlite::params![id, version, f.isrc, f.mbid, ALL_READ])?;
        }
    }
    tx.commit()?;
    Ok(Some((new_last, [filled, unreadable, absent, renamed])))
}

/// Run the backfill on a background thread with its own connection.
/// Only SQLite's own locks are held, and only for the length of one batch.
/// `changed` is called if songs are named differently at the end.
pub fn spawn_backfill(db_path: std::path::PathBuf, changed: impl FnOnce() + Send + 'static) {
    std::thread::spawn(move || {
        let conn = match crate::db::open_and_migrate(&db_path) {
            Ok(c) => c,
            Err(e) => {
                eprintln!("Tag backfill: cannot open DB: {e}");
                return;
            }
        };
        let count = |condition: &str| -> i64 {
            conn.query_row(&format!("SELECT COUNT(*) FROM songs WHERE {condition}"), [], |r| r.get(0)).unwrap_or(0)
        };
        let pending = count(TO_READ);
        if pending == 0 {
            return;
        }
        let only_ids = count(&format!("{TO_READ} AND metadata_version = 0")) == 0;
        if only_ids {
            std::thread::sleep(AFTER_START);
        }
        println!("Tag backfill: starting, {pending} songs pending");
        match backfill_with_retry(&conn, None, BUSY_DELAY, only_ids) {
            Ok(s) => {
                println!(
                    "Tag backfill: done, {} filled, {} unreadable, {} absent, {} batches",
                    s.filled, s.unreadable, s.absent, s.batches
                );
                if s.filled > 0 {
                    crate::db::waiting::settle_after_change(&conn);
                }
                if s.renamed > 0 {
                    changed();
                }
            }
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
        let done = insert(&conn, Some("/nonexistent/y.flac"), 3);

        let s = backfill_tag_fields(&conn, None).unwrap();
        assert_eq!((s.filled, s.unreadable, s.absent, s.batches), (1, 1, 1, 1));
        assert_eq!(row(&conn, good), (Some(1999), Some("Jazz".into()), Some(2), 3));
        assert_eq!(row(&conn, junk), (None, None, None, 3));
        assert_eq!(row(&conn, gone), (None, None, None, 0), "offline file is retried later");
        assert_eq!(row(&conn, no_path).3, 0);
        assert_eq!(row(&conn, done).3, 3);

        let again = backfill_tag_fields(&conn, None).unwrap();
        assert_eq!((again.filled, again.unreadable), (0, 0));
    }

    #[test]
    fn a_song_read_before_gets_its_ids_and_keeps_the_rest() {
        use lofty::config::WriteOptions;
        use lofty::tag::{ItemKey, Tag, TagExt, TagType};
        let conn = open_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.wav");
        std::fs::write(&path, crate::scanner::db::create_minimal_wav()).unwrap();
        let mut tag = Tag::new(TagType::Id3v2);
        tag.insert_text(ItemKey::Isrc, "USABC1100001".into());
        tag.insert_text(ItemKey::Genre, "Jazz".into());
        tag.save_to_path(&path, WriteOptions::default()).unwrap();
        let junk = dir.path().join("junk.flac");
        std::fs::write(&junk, b"nope").unwrap();
        for file in [&path, &junk] {
            insert(&conn, file.to_str(), 1);
        }
        conn.execute_batch("UPDATE songs SET genre = 'Typed', user_edits = '{\"genre\":\"Rock\"}', updated_at = 'old'").unwrap();

        assert_eq!(backfill_tag_fields(&conn, None).unwrap().filled, 1);
        let rows: Vec<String> = conn
            .prepare("SELECT genre || user_edits || updated_at || metadata_version || IFNULL(isrc, '-') FROM songs ORDER BY id")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        let kept = "Typed{\"genre\":\"Rock\"}old3";
        assert_eq!(rows, [format!("{kept}USABC1100001"), format!("{kept}-")]);
        assert_eq!(backfill_tag_fields(&conn, None).unwrap(), BackfillStats::default(), "read once");
    }

    /// A library of 2.3 had the first name only.
    #[test]
    fn songs_of_before_name_everybody_once_their_file_is_read() {
        use lofty::config::WriteOptions;
        use lofty::tag::{ItemKey, Tag, TagExt, TagType};
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("aurora.db");
        let conn = crate::db::open_and_migrate(&db_path).unwrap();
        let wav = crate::scanner::db::create_minimal_wav();
        for (id, by, first, each, typed) in [
            (1, Some("AC/DC"), "AC", r#"["AC","DC"]"#, None),
            (2, Some("Simon & Garfunkel"), "Simon", r#"["Simon","Garfunkel"]"#, None),
            (3, Some("Ava feat. Ben"), "Ava", r#"["Ava","Ben"]"#, None),
            (4, Some("Ava/Ben"), "Mine", "", Some(r#"{"artist":"Ava"}"#)),
            (5, None, "Ava", r#"["Ava"]"#, None),
        ] {
            let path = tmp.path().join(format!("{id}.wav"));
            std::fs::write(&path, &wav).unwrap();
            let mut tag = Tag::new(TagType::Id3v2);
            tag.insert_text(ItemKey::TrackTitle, "t".into());
            if let Some(by) = by {
                tag.insert_text(ItemKey::TrackArtist, by.into());
            }
            tag.save_to_path(&path, WriteOptions::default()).unwrap();
            conn.execute(
                "INSERT INTO songs (id, title, artist, artists, user_edits, file_path, created_at, updated_at, metadata_version) \
                 VALUES (?1, 't', ?2, NULLIF(?3, ''), ?4, ?5, '', '', 3)",
                rusqlite::params![id, first, each, typed, path.to_str()],
            )
            .unwrap();
        }
        conn.execute_batch(
            r#"UPDATE songs SET album_artist = CASE id WHEN 1 THEN 'AC/DC' WHEN 2 THEN 'Simon & Garfunkel' WHEN 3 THEN 'Ava/Ben' END;
               UPDATE songs SET album_artist = 'Ava/Ben', user_edits = '{"artist":"Ava","album_artist":"Ava"}' WHERE id = 4;"#,
        )
        .unwrap();
        conn.pragma_update(None, "user_version", 16).unwrap();
        drop(conn);

        let conn = crate::db::open_and_migrate(&db_path).unwrap();
        let albums_by = "SELECT group_concat(album_artist, ' | ') FROM songs";
        assert_eq!(conn.query_row(albums_by, [], |r| r.get::<_, String>(0)).unwrap(), "AC/DC | Simon & Garfunkel | Ava, Ben | Ava/Ben");
        let named = || -> Vec<String> {
            let mut stmt = conn.prepare("SELECT artist || IFNULL(json_extract(user_edits, '$.artist'), '') FROM songs ORDER BY id").unwrap();
            stmt.query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect()
        };
        assert_eq!(named(), ["AC, DC", "Simon, Garfunkel", "Ava, Ben", "MineAva", "Ava"]);
        assert_eq!(backfill_tag_fields(&conn, None).unwrap().renamed, 4);
        assert_eq!(named(), ["AC/DC", "Simon & Garfunkel", "Ava feat. Ben", "MineAva, Ben", "Ava"]);
        assert_eq!(backfill_tag_fields(&conn, None).unwrap(), BackfillStats::default(), "read once");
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
        assert_eq!(row(&conn, ids[99]).3, 3);
        assert_eq!(row(&conn, ids[100]).3, 0);

        let s2 = backfill_tag_fields(&conn, None).unwrap();
        assert_eq!((s2.batches, s2.filled), (1, 50));
        assert_eq!(row(&conn, ids[149]), (Some(1999), Some("Rock".into()), Some(2), 3));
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
        assert_eq!(row(&conn, id).3, 3);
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

        let locker = crate::db::open_and_migrate(&db).unwrap();
        locker.execute_batch("BEGIN EXCLUSIVE;").unwrap();
        let t = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            locker.execute_batch("COMMIT;").unwrap();
        });
        let s = backfill_with_retry(&conn, None, std::time::Duration::from_millis(50), false).unwrap();
        t.join().unwrap();
        assert_eq!(s.unreadable, 1);
    }
}
