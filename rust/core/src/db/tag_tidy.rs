//! Tidying up tags: every tag with what it says, removing chosen ones, and
//! putting them back with their songs. Also tagging many songs at once.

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

/// What one go at many songs changed about a tag.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TagChange {
    pub id: i64,
    pub name: String,
    pub created_at: String,
    /// Only the songs that did not have the tag before, or have lost it.
    pub song_ids: Vec<i64>,
    /// The tag itself was made for them.
    pub made: bool,
}

/// Give all these songs all these tags, or none of it. Tags that do not exist are made.
pub fn tag_songs(conn: &Connection, song_ids: &[i64], names: &[String]) -> Result<Vec<TagChange>> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let mut changes = Vec::new();
    for name in crate::db::queries::tag_names(&tx, names)? {
        let made = tx.execute(
            "INSERT OR IGNORE INTO tags (name, created_at) VALUES (?1, ?2)",
            rusqlite::params![name, crate::db::queries::chrono_now()],
        )? > 0;
        let (id, created_at): (i64, String) =
            tx.query_row("SELECT id, created_at FROM tags WHERE name = ?1", [&name], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let mut changed = Vec::new();
        for &song in song_ids {
            let put = tx.execute(
                "INSERT OR IGNORE INTO song_tags (song_id, tag_id) SELECT id, ?2 FROM songs WHERE id = ?1",
                [song, id],
            )?;
            if put > 0 {
                changed.push(song);
            }
        }
        if !changed.is_empty() {
            changes.push(TagChange { id, name, created_at, song_ids: changed, made });
        } else if made {
            // none of the songs is there any more
            tx.execute("DELETE FROM tags WHERE id = ?1", [id])?;
        }
    }
    tx.commit()?;
    Ok(changes)
}

/// Take all these tags off all these songs, or none of it. The tags stay; unknown ids are skipped.
pub fn untag_songs(conn: &Connection, song_ids: &[i64], tag_ids: &[i64]) -> Result<Vec<TagChange>> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let mut changes = Vec::new();
    for &id in tag_ids {
        let tag = tx
            .query_row("SELECT name, created_at FROM tags WHERE id = ?1", [id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .optional()?;
        let Some((name, created_at)) = tag else { continue };
        let mut changed = Vec::new();
        for &song in song_ids {
            if tx.execute("DELETE FROM song_tags WHERE song_id = ?1 AND tag_id = ?2", [song, id])? > 0 {
                changed.push(song);
            }
        }
        if !changed.is_empty() {
            changes.push(TagChange { id, name, created_at, song_ids: changed, made: false });
        }
    }
    tx.commit()?;
    Ok(changes)
}

/// Undo of [`tag_songs`]; that of [`untag_songs`] is [`restore_tags`]. A tag
/// that was made for these songs goes too, unless others have it by now.
pub fn undo_tagging(conn: &Connection, changes: &[TagChange]) -> Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    for tag in changes {
        for song in &tag.song_ids {
            tx.execute("DELETE FROM song_tags WHERE song_id = ?1 AND tag_id = ?2", [*song, tag.id])?;
        }
        if tag.made {
            tx.execute(
                "DELETE FROM tags WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM song_tags WHERE tag_id = ?1)",
                [tag.id],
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

    #[test]
    fn tagging_many_songs_says_what_changed_and_is_undone_exactly() {
        let conn = db();
        let (before_tags, before_links) = (ticked(&conn), links(&conn));
        let names = [" Rock ".to_string(), "calm".to_string()];
        let changes = tag_songs(&conn, &[1, 2, 1], &names).unwrap();
        let said: Vec<_> = changes.iter().map(|c| (c.name.as_str(), c.song_ids.as_slice(), c.made)).collect();
        assert_eq!(said, [("rock", &[1][..], false), ("calm", &[1, 2][..], true)]);
        assert!(tag_songs(&conn, &[1, 2], &names).unwrap().is_empty());
        undo_tagging(&conn, &changes).unwrap();
        assert_eq!((ticked(&conn), links(&conn)), (before_tags, before_links));
    }

    #[test]
    fn a_comma_makes_two_tags_that_are_undone_together() {
        let conn = db();
        let (before_tags, before_links) = (ticked(&conn), links(&conn));
        let changes = tag_songs(&conn, &[1, 2], &["Rock, calm,".to_string()]).unwrap();
        let said: Vec<_> = changes.iter().map(|c| (c.name.as_str(), c.song_ids.as_slice(), c.made)).collect();
        assert_eq!(said, [("rock", &[1][..], false), ("calm", &[1, 2][..], true)]);
        undo_tagging(&conn, &changes).unwrap();
        assert_eq!((ticked(&conn), links(&conn)), (before_tags, before_links));
    }

    #[test]
    fn songs_that_left_the_library_leave_no_empty_tag() {
        let conn = db();
        let before = ticked(&conn);
        assert!(tag_songs(&conn, &[99], &["calm".to_string()]).unwrap().is_empty());
        assert_eq!(ticked(&conn), before);
    }

    #[test]
    fn a_tag_made_for_songs_stays_when_another_has_it_by_now() {
        let conn = db();
        let changes = tag_songs(&conn, &[1], &["calm".to_string()]).unwrap();
        assign_tags(&conn, 3, &["calm".to_string()]).unwrap();
        undo_tagging(&conn, &changes).unwrap();
        let calm: Vec<i64> = links(&conn).into_iter().filter(|l| l.2 == "calm").map(|l| l.0).collect();
        assert_eq!(calm, [3]);
    }

    #[test]
    fn taking_tags_off_many_songs_leaves_the_tag() {
        let conn = db();
        let rock = tidy_list(&conn).unwrap().into_iter().find(|t| t.name == "rock").unwrap().id;
        let before = links(&conn);
        let changes = untag_songs(&conn, &[1, 2, 3], &[rock, 999]).unwrap();
        assert_eq!((changes.len(), changes[0].song_ids.as_slice()), (1, &[2, 3][..]));
        assert!(ticked(&conn).contains(&("rock".to_string(), 0, false)));
        assert!(untag_songs(&conn, &[1, 2, 3], &[rock]).unwrap().is_empty());
        let back: Vec<RemovedTag> = serde_json::from_value(serde_json::to_value(&changes).unwrap()).unwrap();
        restore_tags(&conn, &back).unwrap();
        assert_eq!(links(&conn), before);
    }
}
