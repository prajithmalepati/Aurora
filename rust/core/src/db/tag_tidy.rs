//! Tidying up tags: every tag with what it says, removing chosen ones, and
//! putting them back with their songs.

use std::collections::HashMap;

use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct TidyTag {
    pub id: i64,
    pub name: String,
    pub song_count: i64,
    /// Every song with this tag has it as its genre: the tag adds nothing.
    pub repeats_genre: bool,
}

/// A removed tag with all that is needed to put it back.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RemovedTag {
    pub id: i64,
    pub name: String,
    pub created_at: String,
    pub song_ids: Vec<i64>,
}

/// All tags by name.
pub fn tidy_list(conn: &Connection) -> Result<Vec<TidyTag>> {
    // songs of a tag, those of them whose genre says the same, and those of a removed server, which are not shown
    let mut counts: HashMap<i64, (i64, i64, i64)> = HashMap::new();
    let mut links = conn.prepare(
        "SELECT st.tag_id, t.name, s.genre, s.source = 'server:0' FROM song_tags st \
         JOIN tags t ON t.id = st.tag_id JOIN songs s ON s.id = st.song_id",
    )?;
    let mut rows = links.query([])?;
    while let Some(row) = rows.next()? {
        let name: String = row.get(1)?;
        let genre: Option<String> = row.get(2)?;
        let entry = counts.entry(row.get(0)?).or_default();
        entry.0 += 1;
        // the same normalisation as tag creation
        entry.1 += i64::from(genre.is_some_and(|g| g.to_lowercase().trim() == name));
        entry.2 += row.get::<_, i64>(3)?;
    }
    let mut stmt = conn.prepare("SELECT id, name FROM tags ORDER BY name, id")?;
    let tags = stmt
        .query_map([], |r| {
            let id: i64 = r.get(0)?;
            let (all, same, removed) = counts.get(&id).copied().unwrap_or_default();
            let song_count = all - removed;
            Ok(TidyTag { id, name: r.get(1)?, song_count, repeats_genre: song_count > 0 && same == all })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(tags)
}

/// Remove these tags from the library (the songs stay). Unknown ids are skipped.
pub fn remove_tags(conn: &Connection, ids: &[i64]) -> Result<Vec<RemovedTag>> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let mut removed = Vec::new();
    for &id in ids {
        let tag = tx
            .query_row("SELECT name, created_at FROM tags WHERE id = ?1", [id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .optional()?;
        let Some((name, created_at)) = tag else { continue };
        let song_ids = tx
            .prepare("SELECT song_id FROM song_tags WHERE tag_id = ?1 ORDER BY id")?
            .query_map([id], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        tx.execute("DELETE FROM song_tags WHERE tag_id = ?1", [id])?;
        tx.execute("DELETE FROM tags WHERE id = ?1", [id])?;
        removed.push(RemovedTag { id, name, created_at, song_ids });
    }
    tx.commit()?;
    Ok(removed)
}

/// Undo of [`remove_tags`]. A tag of the same name made in the meantime takes
/// the songs; songs that have left the library are skipped.
pub fn restore_tags(conn: &Connection, tags: &[RemovedTag]) -> Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    for tag in tags {
        tx.execute(
            "INSERT OR IGNORE INTO tags (id, name, created_at) VALUES (?1, ?2, ?3)",
            rusqlite::params![tag.id, tag.name, tag.created_at],
        )?;
        let id: i64 = tx.query_row("SELECT id FROM tags WHERE name = ?1", [&tag.name], |r| r.get(0))?;
        for song_id in &tag.song_ids {
            tx.execute(
                "INSERT OR IGNORE INTO song_tags (song_id, tag_id) \
                 SELECT id, ?2 FROM songs WHERE id = ?1",
                [*song_id, id],
            )?;
        }
    }
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::queries::assign_tags;

    fn db() -> Connection {
        let conn = crate::db::open_memory().unwrap();
        for (id, genre) in [(1, Some(" \u{c9}lectro ")), (2, Some("Rock")), (3, None)] {
            conn.execute(
                "INSERT INTO songs (id, title, artist, genre, file_path, file_format, source, created_at, updated_at) \
                 VALUES (?1,'t','a',?2,'/tmp/x' || ?1,'mp3','manual','','')",
                rusqlite::params![id, genre],
            )
            .unwrap();
        }
        let tag = |song, name: &str| assign_tags(&conn, song, &[name.to_string()]).unwrap();
        tag(1, "\u{e9}lectro");
        tag(2, "rock");
        tag(3, "rock"); // song 3 has no genre: the tag says more than the files do
        tag(2, "road trip");
        conn.execute("INSERT INTO tags (name, created_at) VALUES ('unused', 'then')", []).unwrap();
        conn
    }

    fn ticked(conn: &Connection) -> Vec<(String, i64, bool)> {
        tidy_list(conn).unwrap().into_iter().map(|t| (t.name, t.song_count, t.repeats_genre)).collect()
    }

    fn links(conn: &Connection) -> Vec<(i64, i64, String)> {
        conn.prepare(
            "SELECT st.song_id, t.id, t.name FROM song_tags st JOIN tags t ON t.id = st.tag_id ORDER BY 1, 2",
        )
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect()
    }

    #[test]
    fn only_a_tag_that_is_the_genre_of_all_its_songs_repeats_it() {
        let row = |n: &str, c, r| (n.to_string(), c, r);
        assert_eq!(
            ticked(&db()),
            [row("road trip", 1, false), row("rock", 2, false), row("unused", 0, false), row("\u{e9}lectro", 1, true)]
        );
    }

    #[test]
    fn removed_tags_come_back_with_their_songs() {
        let conn = db();
        let (before_tags, before_links) = (ticked(&conn), links(&conn));
        let ids: Vec<i64> = tidy_list(&conn).unwrap().iter().map(|t| t.id).collect();
        let removed = remove_tags(&conn, &[ids[1], ids[2], 999]).unwrap();
        assert_eq!(removed.len(), 2);
        assert_eq!(removed[0].song_ids, [2, 3]);
        assert_eq!(ticked(&conn).len(), 2);
        restore_tags(&conn, &removed).unwrap();
        assert_eq!((ticked(&conn), links(&conn)), (before_tags, before_links));
    }

    #[test]
    fn undo_joins_a_tag_made_meanwhile_and_skips_songs_that_left() {
        let conn = db();
        let rock = tidy_list(&conn).unwrap().into_iter().find(|t| t.name == "rock").unwrap().id;
        let removed = remove_tags(&conn, &[rock]).unwrap();
        assign_tags(&conn, 1, &["rock".to_string()]).unwrap();
        conn.execute("DELETE FROM songs WHERE id = 3", []).unwrap();
        restore_tags(&conn, &removed).unwrap();
        let rock: Vec<i64> = links(&conn).into_iter().filter(|l| l.2 == "rock").map(|l| l.0).collect();
        assert_eq!(rock, [1, 2]);
    }
}
