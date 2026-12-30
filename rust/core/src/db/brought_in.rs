//! Undo for playlists that were brought in: only those nobody has changed since are taken away.

use std::hash::{DefaultHasher, Hash, Hasher};

use rusqlite::{Connection, OptionalExtension};

/// What Undo did.
#[derive(Debug, Default, PartialEq, serde::Serialize)]
pub struct TakenBack {
    pub removed: Vec<i64>,
    /// The names of those that were changed since, and stay.
    pub kept: Vec<String>,
}

struct Rows {
    count: i64,
    last_song: i64,
    last_waiting: i64,
}

fn rows(conn: &Connection, playlist: i64) -> rusqlite::Result<Rows> {
    conn.query_row(
        "SELECT (SELECT COUNT(*) FROM playlist_songs WHERE playlist_id = ?1) + (SELECT COUNT(*) FROM playlist_missing WHERE playlist_id = ?1), \
         (SELECT COALESCE(MAX(id), 0) FROM playlist_songs WHERE playlist_id = ?1), \
         (SELECT COALESCE(MAX(id), 0) FROM playlist_missing WHERE playlist_id = ?1)",
        [playlist],
        |r| Ok(Rows { count: r.get(0)?, last_song: r.get(1)?, last_waiting: r.get(2)? }),
    )
}

/// The playlist's own settings and its songs up to the row `last_song`, as one number.
fn content(conn: &Connection, playlist: i64, last_song: i64) -> rusqlite::Result<u64> {
    let mut sum = DefaultHasher::new();
    let head: String = conn.query_row(
        "SELECT json_array(name, color, emoji, image_url, crossfade_enabled, crossfade_duration_s, crossfade_curve) \
         FROM playlists WHERE id = ?1",
        [playlist],
        |r| r.get(0),
    )?;
    head.hash(&mut sum);
    let mut songs = conn.prepare_cached(
        "SELECT song_id, position, start_time_ms, end_time_ms FROM playlist_songs WHERE playlist_id = ?1 AND id <= ?2 ORDER BY id",
    )?;
    let mut songs = songs.query([playlist, last_song])?;
    while let Some(r) = songs.next()? {
        let song: [i64; 4] = [r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?];
        song.hash(&mut sum);
    }
    Ok(sum.finish())
}

/// How a playlist stands right after it came in, for [`take_back`].
pub(super) fn stamp(conn: &Connection, playlist: i64) -> rusqlite::Result<String> {
    let Rows { count, last_song, last_waiting } = rows(conn, playlist)?;
    Ok(format!("{count}.{last_song}.{last_waiting}.{}", content(conn, playlist, last_song)?))
}

/// Whether nobody changed the playlist since its stamp. That a song came and took the place of its gray row is no change.
fn untouched(conn: &Connection, playlist: i64, stamp: &str) -> rusqlite::Result<bool> {
    let parts: Option<Vec<u64>> = stamp.split('.').map(|part| part.parse().ok()).collect();
    let Some([count, last_song, last_waiting, was]) = parts.as_deref() else { return Ok(false) };
    let now = rows(conn, playlist)?;
    let as_it_came = u64::try_from(now.count) == Ok(*count)
        && now.last_waiting as u64 <= *last_waiting
        && content(conn, playlist, *last_song as i64)? == *was;
    if !as_it_came {
        return Ok(false);
    }
    // gray rows came in with ids in the order of the list
    let mut waiting = conn.prepare_cached("SELECT id, refused IS NULL FROM playlist_missing WHERE playlist_id = ?1 ORDER BY position")?;
    let waiting: Vec<(i64, bool)> = waiting.query_map([playlist], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
    Ok(waiting.iter().all(|(_, unanswered)| *unanswered) && waiting.is_sorted_by_key(|(id, _)| *id))
}

/// Deletes the playlists that still are as they came in, each given with its stamp.
pub fn take_back(conn: &Connection, lists: &[(i64, String)]) -> rusqlite::Result<TakenBack> {
    let tx = conn.unchecked_transaction()?;
    let mut done = TakenBack::default();
    for (id, stamp) in lists {
        let name: Option<String> = tx.query_row("SELECT name FROM playlists WHERE id = ?1", [id], |r| r.get(0)).optional()?;
        let Some(name) = name else { continue };
        if untouched(&tx, *id, stamp)? {
            super::sought::go_with(&tx, *id)?;
            tx.execute("DELETE FROM playlists WHERE id = ?1", [id])?;
            done.removed.push(*id);
        } else {
            done.kept.push(name);
        }
    }
    tx.commit()?;
    Ok(done)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::queries::{ImportSong, import_playlist};
    use crate::db::waiting::settle;

    /// Songs 1 to 3 in the library, a playlist "Mine", and one brought in with songs 1 and 2 and two gray rows.
    fn library() -> (Connection, i64, String) {
        let conn = crate::db::open_memory().unwrap();
        for (id, title) in [(1, "One"), (2, "Two"), (3, "Three")] {
            add_song(&conn, id, title);
        }
        conn.execute("INSERT INTO playlists (name, created_at, updated_at) VALUES ('Mine', 'x', 'x')", []).unwrap();
        let line = |title: &str| ImportSong { title: title.into(), artist: "Mira Vale".into(), ..Default::default() };
        let lines = ["One", "Gone A", "Two", "Gone B"].map(line);
        let made = import_playlist(&conn, "Mine", None, None, None, None, None, &lines).unwrap();
        assert_eq!((made.matched, made.unmatched.len()), (2, 2));
        (conn, made.playlist_id, made.stamp)
    }

    fn add_song(conn: &Connection, id: i64, title: &str) {
        conn.execute(
            "INSERT INTO songs (id, title, artist, file_path, source, created_at, updated_at) VALUES (?1, ?2, 'Mira Vale', '/m/' || ?1, 'local_scan', 'x', 'x')",
            rusqlite::params![id, title],
        )
        .unwrap();
    }

    fn names(conn: &Connection) -> Vec<String> {
        conn.prepare("SELECT name FROM playlists ORDER BY id").unwrap().query_map([], |r| r.get(0)).unwrap().collect::<Result<_, _>>().unwrap()
    }

    #[test]
    fn takes_away_what_came_in_and_nothing_else() {
        let (conn, id, stamp) = library();
        assert_eq!(names(&conn), ["Mine", "Mine (1)"]);
        let done = take_back(&conn, &[(id, stamp.clone())]).unwrap();
        assert_eq!(done, TakenBack { removed: vec![id], kept: vec![] });
        assert_eq!(names(&conn), ["Mine"]);
        let left: i64 = conn
            .query_row("SELECT (SELECT COUNT(*) FROM playlist_missing) + (SELECT COUNT(*) FROM playlist_songs)", [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 0);
        // a second press, or a playlist the listener deleted
        assert_eq!(take_back(&conn, &[(id, stamp)]).unwrap(), TakenBack::default());
    }

    #[test]
    fn a_gray_row_that_found_its_song_is_no_change() {
        let (conn, id, stamp) = library();
        add_song(&conn, 4, "Gone A");
        assert_eq!(settle(&conn).unwrap(), 1);
        assert_eq!(take_back(&conn, &[(id, stamp)]).unwrap().removed, [id]);
    }

    #[test]
    fn a_playlist_that_was_changed_since_stays() {
        for change in [
            "UPDATE playlists SET name = 'Evenings' WHERE id = 2",
            "UPDATE playlists SET image_url = '/x.png' WHERE id = 2",
            "INSERT INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (2, 3, 4, 'x')",
            "DELETE FROM playlist_songs WHERE playlist_id = 2 AND song_id = 2",
            "UPDATE playlist_songs SET position = 2 - position WHERE playlist_id = 2",
            "UPDATE playlist_songs SET start_time_ms = 5 WHERE playlist_id = 2 AND song_id = 1",
            "UPDATE playlist_missing SET position = 4 - position",
            "UPDATE playlist_missing SET refused = '3' WHERE title = 'Gone A'",
            "DELETE FROM playlist_missing WHERE title = 'Gone B'",
        ] {
            let (conn, id, stamp) = library();
            conn.execute(change, []).unwrap();
            let done = take_back(&conn, &[(id, stamp)]).unwrap();
            assert_eq!((done.removed.len(), done.kept.len(), names(&conn).len()), (0, 1, 2), "{change}");
        }
    }

    #[test]
    fn a_playlist_that_did_not_come_in_stays() {
        let (conn, _, stamp) = library();
        for wrong in [stamp.as_str(), "", "0.0.0", "0.0.0.0", "a.b.c.d"] {
            assert_eq!(take_back(&conn, &[(1, wrong.into())]).unwrap().removed, [0; 0], "{wrong}");
        }
        assert_eq!(names(&conn).len(), 2);
    }
}
