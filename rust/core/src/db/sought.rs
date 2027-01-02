//! Songs a playlist brought in and that are in no file: a source Aurora brings along plays them, and looks for each once
//! it is needed. They are songs like any other, with tags, plays and places in lists, and give way to a file of theirs.

use std::collections::{HashMap, HashSet};

use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, Row, Transaction, TransactionBehavior, params};

use super::matching::{Found, Matcher, artist_keys, strict};
use super::queries::{Facts, ImportSong, chrono_now};
use super::servers::HandOver;
use super::waiting;
use crate::scanner::named_file::Words;
use crate::scanner::artists::credit;

/// Where a source has a song.
#[derive(Debug, Clone, PartialEq)]
pub struct Outside {
    /// What the source calls it.
    pub id: String,
    pub cover: Option<String>,
}

const NOBODY: &str = "Unknown Artist";

/// Where songs say they are from while a source Aurora brings along is switched on; None while there is none.
pub(super) fn source_on(conn: &Connection) -> rusqlite::Result<Option<String>> {
    conn.query_row("SELECT 'addon:' || id FROM addons WHERE enabled = 1 AND base_url LIKE 'builtin:%' LIMIT 1", [], |r| r.get(0)).optional()
}

/// A line that names no artist may have it in front of its title: "Mira Vale - Paper Boats". None for one that says too
/// little to be looked for.
fn named(line: &ImportSong) -> Option<ImportSong> {
    let mut line = line.clone();
    if line.artist.trim().is_empty() {
        let halves = line.title.split_once(" - ").filter(|(_, title)| !title.to_lowercase().starts_with("from "));
        (line.artist, line.title) = match halves {
            Some((artist, title)) => (artist.trim().to_string(), title.trim().to_string()),
            None => (String::new(), line.title),
        };
    }
    let says = !line.artist.is_empty() || line.album.as_deref().is_some_and(|album| !album.trim().is_empty());
    (says && !line.title.trim().is_empty()).then_some(line)
}

/// Makes songs of the lines that wait for one nobody has to be asked about. Nothing happens without a source to play them.
pub(super) fn take_in(tx: &Connection) -> Result<usize> {
    let Some(source) = source_on(tx)? else { return Ok(0) };
    let rows = waiting::unanswered(tx)?;
    let mut made: HashMap<String, i64> = HashMap::new();
    let now = chrono_now();
    let mut insert = tx.prepare(
        "INSERT INTO songs (title, artist, artists, featured_artists, album, album_tag, duration, source, isrc, mbid, \
         album_artist, year, disc_number, track_number, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, aurora_album(?5), NULLIF(?5, aurora_album(?5)), ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14)",
    )?;
    let mut remember = tx.prepare("INSERT INTO sought (song_id, line, refused) VALUES (?1, ?2, ?3)")?;
    let mut taken = 0;
    for waiting::Unanswered { row, song, refused } in rows {
        let Some(song) = named(&song) else { continue };
        // two lists may wait for one song
        let key = song.isrc.clone().unwrap_or_else(|| {
            let album = song.album.as_deref().unwrap_or_default();
            format!("{}\n{:?}\n{}", strict(&song.title), artist_keys(&song.artist).first(), strict(album))
        });
        let id = if let Some(id) = made.get(&key) {
            *id
        } else {
            let who = credit(&song.artist);
            let Facts { album_artist, year, disc, track } = &song.facts;
            insert.execute(params![
                song.title,
                if song.artist.is_empty() { NOBODY } else { &song.artist },
                (!who.each.is_empty()).then(|| serde_json::to_string(&who.each)).transpose()?,
                who.guests.map(|names| serde_json::to_string(&names)).transpose()?,
                song.album,
                song.duration.map(|d| d.round() as i64),
                source,
                song.isrc,
                song.mbid,
                album_artist,
                year,
                disc,
                track,
                now
            ])?;
            let id = tx.last_insert_rowid();
            remember.execute(params![id, song.file_path, refused])?;
            made.insert(key, id);
            id
        };
        taken += usize::from(waiting::place(tx, row, id, &now)?);
    }
    Ok(taken)
}

/// Files that came are the songs they surely are: tags, plays and places in lists go over to them.
pub(super) fn give_way(conn: &Connection) -> Result<usize> {
    let mut stmt = conn.prepare(&format!("SELECT {LINE}, s.id, o.line, o.refused FROM sought o JOIN songs s ON s.id = o.song_id"))?;
    let songs = stmt.query_map([], |r| {
        let song = ImportSong { file_path: r.get(7)?, ..line_of(r)? };
        Ok((r.get::<_, i64>(6)?, song, waiting::ids_of(r.get::<_, Option<String>>(8)?.as_deref())))
    })?;
    let songs = songs.collect::<rusqlite::Result<Vec<_>>>()?;
    if songs.is_empty() {
        return Ok(0);
    }
    let lines: Vec<ImportSong> = songs.iter().map(|(_, song, _)| song.clone()).collect();
    let files = Matcher::of_files(conn, &lines)?;
    let mut beside = conn.prepare(
        "SELECT song_id FROM playlist_songs WHERE playlist_id IN (SELECT playlist_id FROM playlist_songs WHERE song_id = ?1)",
    )?;
    let mut pairs = Vec::new();
    for (id, song, refused) in &songs {
        if files.find(song, refused, &HashSet::new(), false) == Found::Nothing {
            continue;
        }
        // one that stands in the same list for its own line may be another recording
        let taken = beside.query_map([id], |r| r.get(0))?.collect::<rusqlite::Result<HashSet<i64>>>()?;
        if let Found::Certain(file) = files.find(song, refused, &taken, false) {
            pairs.push((*id, file));
        }
    }
    if pairs.is_empty() {
        return Ok(0);
    }
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let hand_over = HandOver::new(&tx)?;
    for (song, file) in &pairs {
        hand_over.all(&tx, *song, *file)?;
    }
    tx.commit()?;
    Ok(pairs.len())
}

const LINE: &str = "s.title, s.artist, COALESCE(s.album_tag, s.album), s.duration, s.isrc, s.mbid";

/// A song as a list would name it, from the columns of [`LINE`].
fn line_of(r: &Row) -> rusqlite::Result<ImportSong> {
    let artist: String = r.get(1)?;
    Ok(ImportSong {
        title: r.get(0)?,
        artist: if artist == NOBODY { String::new() } else { artist },
        album: r.get(2)?,
        duration: r.get(3)?,
        isrc: r.get(4)?,
        mbid: r.get(5)?,
        ..ImportSong::default()
    })
}

/// The songs of a playlist that a source plays, with their places.
pub(super) fn of_playlist(conn: &Connection, playlist: i64) -> rusqlite::Result<Vec<(i64, ImportSong)>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {LINE}, p.position FROM playlist_songs p JOIN sought o ON o.song_id = p.song_id JOIN songs s ON s.id = p.song_id \
         WHERE p.playlist_id = ?1"
    ))?;
    stmt.query_map([playlist], |r| Ok((r.get(6)?, line_of(r)?)))?.collect()
}

/// What to look for, and what was found already. None for a song that is gone.
pub fn wanted(conn: &Connection, song: i64) -> Result<Option<(ImportSong, Option<Outside>)>> {
    let read = conn.query_row(&format!("SELECT {LINE}, s.external_id, s.artwork_url FROM songs s WHERE s.id = ?1"), [song], |r| {
        let cover = r.get(7)?;
        Ok((line_of(r)?, r.get::<_, Option<String>>(6)?.map(|id| Outside { id, cover })))
    });
    Ok(read.optional()?)
}

/// What a search found for a song, or that it found nothing. What the song has meanwhile stays.
pub fn keep_found(conn: &Connection, song: i64, found: Option<&Outside>) -> Result<()> {
    conn.execute(
        "UPDATE songs SET external_id = ?2, artwork_url = COALESCE(?3, artwork_url), missing_since = ?4 \
         WHERE id = ?1 AND external_id IS NULL",
        params![song, found.map(|f| &f.id), found.and_then(|f| f.cover.as_ref()), found.is_none().then(chrono_now)],
    )?;
    Ok(())
}

/// The same from another library, for a song of this source nothing is known for.
pub(super) fn keep_known(conn: &Connection, song: i64, source: &str, Outside { id, cover }: &Outside) -> rusqlite::Result<usize> {
    conn.execute(
        "UPDATE songs SET external_id = ?3, artwork_url = COALESCE(artwork_url, ?4), missing_since = NULL \
         WHERE id = ?1 AND source = ?2 AND external_id IS NULL",
        params![song, source, id, cover],
    )
}

/// The source does not have what was found any more. What the listener chose or took from it stays all the same.
pub fn forget_found(conn: &Connection, song: i64) -> Result<()> {
    conn.execute("UPDATE songs SET external_id = NULL WHERE id IN (SELECT song_id FROM sought WHERE song_id = ?1 AND NOT chosen)", [song])?;
    Ok(())
}

/// Songs that are only said to be by the channel they were found on are by those who sing them. What was typed stays. The
/// ids of the songs that changed.
pub fn by_singers(conn: &Connection, source: &str, id: &str, channel: &str, singers: &[String]) -> Result<Vec<i64>> {
    let mut stmt = conn.prepare(
        "SELECT id, artist FROM songs WHERE source = 'addon:' || ?1 AND external_id = ?2 \
         AND CASE WHEN json_valid(user_edits) THEN json_type(user_edits, '$.artist') END IS NULL",
    )?;
    let songs = stmt.query_map([source, id], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<Vec<(i64, String)>>>()?;
    let songs: Vec<i64> = songs.into_iter().filter(|(_, artist)| super::videos::by_channel(channel, artist)).map(|(id, _)| id).collect();
    for song in &songs {
        conn.execute(
            "UPDATE songs SET artist = ?2, artists = ?3, updated_at = ?4 WHERE id = ?1",
            params![song, singers.join(", "), serde_json::to_string(singers)?, chrono_now()],
        )?;
    }
    Ok(songs)
}

/// The listener's own choice for a song. False when it is none of `source`.
pub fn choose(conn: &Connection, source: &str, song: i64, Outside { id, cover }: &Outside) -> Result<bool> {
    let tx = crate::db::write_tx(conn)?;
    let ours = tx.execute(
        "INSERT INTO sought (song_id, chosen) SELECT id, 1 FROM songs WHERE id = ?1 AND source = 'addon:' || ?2 \
         ON CONFLICT DO UPDATE SET chosen = 1",
        params![song, source],
    )? > 0;
    if ours {
        // the lyrics that were found may be of the wrong length
        tx.execute("DELETE FROM lyrics_cache WHERE song_id = ?1", [song])?;
        tx.execute("UPDATE songs SET external_id = ?2, artwork_url = ?3, missing_since = NULL WHERE id = ?1", params![song, id, cover])?;
    }
    tx.commit()?;
    Ok(ours)
}

/// How many songs of a playlist a source plays, and those nothing is known for: first those never asked for.
pub fn to_find(conn: &Connection, playlist: i64) -> Result<(usize, Vec<i64>)> {
    let mut stmt = conn.prepare(
        "SELECT s.id, s.external_id IS NULL FROM playlist_songs p JOIN sought o ON o.song_id = p.song_id JOIN songs s ON s.id = p.song_id \
         WHERE p.playlist_id = ?1 ORDER BY s.missing_since IS NOT NULL, p.position",
    )?;
    let songs = stmt.query_map([playlist], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<Vec<(i64, bool)>>>()?;
    let open = songs.iter().filter(|(_, open)| *open).map(|(id, _)| *id).collect();
    Ok((songs.len(), open))
}

/// All songs of a source that are known there, by their ids here.
pub fn known_songs(conn: &Connection, source: &str) -> Result<Vec<(i64, Outside)>> {
    let mut stmt = conn.prepare("SELECT id, external_id, artwork_url FROM songs WHERE source = 'addon:' || ?1 AND external_id IS NOT NULL")?;
    let songs = stmt.query_map([source], |r| Ok((r.get(0)?, Outside { id: r.get(1)?, cover: r.get(2)? })))?;
    Ok(songs.collect::<rusqlite::Result<_>>()?)
}

/// A song of a source as the library has it: what a file of it says, and the address of its cover. None for one that is
/// not in there.
pub fn words_of(conn: &Connection, source: &str, id: &str) -> Result<Option<(Words, Option<String>)>> {
    let read = conn.query_row(
        "SELECT title, artist, COALESCE(album_tag, album), album_artist, year, track_number, disc_number, isrc, artwork_url FROM songs \
         WHERE source = 'addon:' || ?1 AND external_id = ?2 ORDER BY artwork_url IS NULL, id LIMIT 1",
        [source, id],
        |r| {
            let words = Words {
                title: r.get(0)?,
                artist: r.get::<_, Option<String>>(1)?.filter(|artist| artist != NOBODY),
                album: r.get(2)?,
                album_artist: r.get(3)?,
                year: r.get(4)?,
                track: r.get(5)?,
                disc: r.get(6)?,
                isrc: r.get(7)?,
            };
            Ok((words, r.get(8)?))
        },
    );
    Ok(read.optional()?)
}

/// Before a playlist goes: what came with it and nobody did anything with goes along.
pub(super) fn go_with(conn: &Connection, playlist: i64) -> rusqlite::Result<usize> {
    conn.execute(
        "DELETE FROM songs WHERE id IN (SELECT p.song_id FROM playlist_songs p JOIN sought USING (song_id) WHERE p.playlist_id = ?1 AND NOT chosen) \
         AND user_edits IS NULL \
         AND NOT EXISTS (SELECT 1 FROM playlist_songs p WHERE p.song_id = songs.id AND p.playlist_id <> ?1) \
         AND NOT EXISTS (SELECT 1 FROM song_tags t WHERE t.song_id = songs.id) \
         AND NOT EXISTS (SELECT 1 FROM play_events e WHERE e.song_id = songs.id) \
         AND NOT EXISTS (SELECT 1 FROM aurora_ext x WHERE x.song_id = songs.id AND x.play_count > 0)",
        [playlist],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::brought_in::take_back;
    use crate::db::queries::{self, import_playlist};
    use crate::db::waiting::settle;

    fn library(on: bool) -> Connection {
        let conn = crate::db::open_memory().unwrap();
        queries::settle_source(&conn, "s", "builtin:s", "S", "1", "{}").unwrap();
        queries::toggle_addon(&conn, "s", on).unwrap();
        conn
    }

    fn line(title: &str) -> ImportSong {
        ImportSong { title: title.into(), artist: "Mira Vale".into(), album: Some("Harbor".into()), duration: Some(200.4), ..ImportSong::default() }
    }

    fn import(conn: &Connection, lines: &[ImportSong]) -> queries::Imported {
        import_playlist(conn, "P", None, None, None, None, None, lines).unwrap()
    }

    fn file(conn: &Connection, id: i64, title: &str) {
        conn.execute(
            "INSERT INTO songs (id, title, artist, album, duration, file_path, source, created_at, updated_at) \
             VALUES (?1, ?2, 'Mira Vale', 'Harbor', 200, '/m/' || ?1 || '.flac', 'local_scan', 'x', 'x')",
            params![id, title],
        )
        .unwrap();
    }

    fn text(conn: &Connection, sql: &str) -> String {
        conn.query_row(sql, [], |r| r.get::<_, Option<String>>(0)).unwrap().unwrap_or_default()
    }

    /// The titles of a list in its order, with where each is from.
    fn order(conn: &Connection, list: i64) -> String {
        text(conn, &format!(
            "SELECT group_concat(position || title || '/' || source, ' ' ORDER BY position) FROM (\
             SELECT position, title, source FROM playlist_songs JOIN songs ON songs.id = song_id WHERE playlist_id = {list} \
             UNION ALL SELECT position, title, 'waits' FROM playlist_missing WHERE playlist_id = {list})"
        ))
    }

    fn id_of(conn: &Connection, title: &str) -> i64 {
        conn.query_row("SELECT id FROM songs WHERE title = ?1", [title], |r| r.get(0)).unwrap()
    }

    #[test]
    fn a_song_said_to_be_by_a_channel_goes_to_its_singers_unless_somebody_typed_the_artist() {
        let conn = library(true);
        for (id, artist, edits) in [(1, "Tide Music", None), (2, "Mira Vale", None), (3, "Tide Music", Some(r#"{"artist":"Ash"}"#))] {
            conn.execute(
                "INSERT INTO songs (id, title, artist, source, external_id, user_edits, created_at, updated_at) VALUES (?1, 'T', ?2, 'addon:s', 'one', ?3, 'x', 'x')",
                params![id, artist, edits],
            )
            .unwrap();
        }
        let singers = ["Ines".to_string(), "Oro Lind".to_string()];
        assert_eq!(by_singers(&conn, "s", "one", "Tide Music", &singers).unwrap(), [1]);
        assert_eq!(text(&conn, "SELECT group_concat(artist, ' | ') FROM songs"), "Ines, Oro Lind | Mira Vale | Tide Music");
        assert_eq!(text(&conn, "SELECT artists FROM songs WHERE id = 1"), r#"["Ines","Oro Lind"]"#);
        assert!(by_singers(&conn, "s", "one", "Tide Music", &singers).unwrap().is_empty());
    }

    #[test]
    fn lines_are_songs_with_all_the_list_says_once_a_source_is_on() {
        let conn = library(false);
        file(&conn, 1, "B");
        let facts = Facts { album_artist: Some("Oro Lind".into()), year: Some(2011), disc: Some(1), track: Some(3) };
        let film = Some(r#"A (From "Harbor")"#.into());
        let first = ImportSong { facts, artist: "Mira Vale, Oro Lind".into(), album: film, isrc: Some("USABC1100001".into()), ..line("A") };
        let list = import(&conn, &[first, line("B"), line("C")]);
        assert_eq!((list.outside, order(&conn, list.playlist_id).as_str()), (0, "0A/waits 1B/local_scan 2C/waits"));

        queries::toggle_addon(&conn, "s", true).unwrap();
        assert_eq!(settle(&conn).unwrap(), 0, "no song came");
        assert_eq!(order(&conn, list.playlist_id), "0A/addon:s 1B/local_scan 2C/addon:s");
        let all = "SELECT json_array(artist, artists, album, album_tag, duration, isrc, album_artist, year, disc_number, track_number) FROM songs WHERE title = 'A'";
        assert_eq!(
            text(&conn, all),
            r#"["Mira Vale, Oro Lind","[\"Mira Vale\",\"Oro Lind\"]","Harbor","A (From \"Harbor\")",200,"USABC1100001","Oro Lind",2011,1,3]"#
        );
        // another list with the same songs, and one that says more
        let more = ImportSong { facts: Facts { year: Some(1999), ..Facts::default() }, ..line("C") };
        let again = import(&conn, &[more, line("D"), line("D")]);
        assert_eq!((again.matched, again.outside), (1, 1));
        assert_eq!(text(&conn, "SELECT group_concat(title || IFNULL(year, '')) FROM songs"), "B,A2011,C1999,D");
    }

    #[test]
    fn a_line_without_an_artist_may_have_it_in_its_title() {
        for (title, artist, album, names) in [
            ("Mira Vale - Paper Boats", " ", None, Some(("Paper Boats", "Mira Vale"))),
            ("Low - High", "Mira Vale", None, Some(("Low - High", "Mira Vale"))),
            ("Paper Boats", "", None, None),
            ("Paper Boats", "", Some("Harbor"), Some(("Paper Boats", ""))),
            ("Paper Boats - From \"Harbor\"", "", Some("Harbor"), Some(("Paper Boats - From \"Harbor\"", ""))),
        ] {
            let line = ImportSong { title: title.into(), artist: artist.into(), album: album.map(Into::into), ..ImportSong::default() };
            let line = named(&line);
            assert_eq!(line.as_ref().map(|l| (l.title.as_str(), l.artist.as_str())), names);
        }
    }

    #[test]
    fn a_line_that_says_too_little_or_has_a_question_waits() {
        let conn = library(true);
        file(&conn, 1, "B (Remastered 2011)");
        let bare = |title: &str| ImportSong { title: title.into(), ..ImportSong::default() };
        let list = import(&conn, &[bare("track 7"), bare("Mira Vale - A"), line("B")]).playlist_id;
        assert_eq!(order(&conn, list), "0track 7/waits 1A/addon:s 2B/waits");
        assert_eq!(text(&conn, "SELECT artist FROM songs WHERE title = 'A'"), "Mira Vale");
        // the answer is no
        let row = conn.query_row("SELECT id FROM playlist_missing WHERE title = 'B'", [], |r| r.get(0)).unwrap();
        waiting::answer(&conn, list, row, 1, false).unwrap();
        settle(&conn).unwrap();
        assert_eq!(order(&conn, list), "0track 7/waits 1A/addon:s 2B/addon:s");
        // a file with the exact name is not the one that was refused
        conn.execute("UPDATE songs SET title = 'B' WHERE id = 1", []).unwrap();
        assert_eq!(settle(&conn).unwrap(), 0);
    }

    #[test]
    fn a_file_that_comes_takes_everything_over() {
        let conn = library(true);
        let list = import(&conn, &["A", "B", "C"].map(line)).playlist_id;
        let [a, b] = ["A", "B"].map(|title| id_of(&conn, title));
        queries::create_tag(&conn, "rain").unwrap();
        conn.execute("INSERT INTO song_tags (song_id, tag_id) VALUES (?1, 1)", [a]).unwrap();
        conn.execute("INSERT INTO play_events (song_id, started_at, listened_ms) VALUES (?1, 1, 1)", [a]).unwrap();
        file(&conn, 90, "A");
        file(&conn, 91, "B");
        // B's file stands in the list already
        queries::add_song_to_playlist(&conn, list, 91).unwrap();
        assert_eq!(settle(&conn).unwrap(), 2);
        assert_eq!(order(&conn, list), "0A/local_scan 1C/addon:s 2B/local_scan");
        assert_eq!(text(&conn, "SELECT (SELECT song_id FROM song_tags) || ' ' || (SELECT song_id FROM play_events)"), "90 90");
        assert_eq!(text(&conn, &format!("SELECT count(*) || '' FROM songs WHERE id IN ({a}, {b})")), "0");
        assert_eq!(settle(&conn).unwrap(), 0);
    }

    #[test]
    fn what_was_found_stays_until_it_is_gone_and_a_choice_stays_for_good() {
        let conn = library(true);
        let list = import(&conn, &["A", "B", "C"].map(line)).playlist_id;
        let [a, b, c] = ["A", "B", "C"].map(|title| id_of(&conn, title));
        let at = |id: &str| Outside { id: id.into(), cover: Some("c".into()) };
        let known = |song| wanted(&conn, song).unwrap().unwrap().1;
        assert_eq!(to_find(&conn, list).unwrap(), (3, vec![a, b, c]));
        keep_found(&conn, a, None).unwrap();
        assert_eq!(to_find(&conn, list).unwrap(), (3, vec![b, c, a]), "first those never asked for");
        assert_eq!(text(&conn, "SELECT group_concat(title) FROM songs WHERE missing_since IS NOT NULL"), "A");
        keep_found(&conn, a, Some(&at("one"))).unwrap();
        keep_found(&conn, a, Some(&at("two"))).unwrap();
        assert_eq!((known(a), to_find(&conn, list).unwrap().1), (Some(at("one")), vec![b, c]));
        assert_eq!(text(&conn, "SELECT group_concat(title) FROM songs WHERE missing_since IS NOT NULL"), "");
        forget_found(&conn, a).unwrap();
        assert_eq!(known(a), None);

        assert!(choose(&conn, "s", a, &at("three")).unwrap());
        for found in [Some(&at("one")), None] {
            keep_found(&conn, a, found).unwrap();
        }
        forget_found(&conn, a).unwrap();
        assert_eq!(known(a), Some(at("three")));
        assert_eq!(known_songs(&conn, "s").unwrap(), [(a, at("three"))]);
        // one that was added by hand
        file(&conn, 90, "Z");
        assert!(!choose(&conn, "s", 90, &at("one")).unwrap());
        conn.execute("UPDATE songs SET source = 'addon:s', external_id = 'four' WHERE id = 90", []).unwrap();
        forget_found(&conn, 90).unwrap();
        assert_eq!(known(90).unwrap().id, "four");
        assert!(choose(&conn, "s", 90, &at("one")).unwrap());
        assert_eq!(known(90), Some(at("one")));
        assert!(wanted(&conn, 999).unwrap().is_none());
    }

    #[test]
    fn what_nobody_touched_goes_with_its_playlist() {
        for undo in [false, true] {
            let conn = library(true);
            file(&conn, 1, "Mine");
            let both = import(&conn, &[line("E")]).playlist_id;
            let list = import(&conn, &["Mine", "A", "B", "C", "D", "E"].map(line));
            let [a, b, c] = ["A", "B", "C"].map(|title| id_of(&conn, title));
            queries::create_tag(&conn, "rain").unwrap();
            conn.execute("INSERT INTO song_tags (song_id, tag_id) VALUES (?1, 1)", [a]).unwrap();
            conn.execute("INSERT INTO aurora_ext (song_id, play_count) VALUES (?1, 1)", [b]).unwrap();
            conn.execute("UPDATE songs SET user_edits = '{}' WHERE id = ?1", [c]).unwrap();
            if undo {
                assert_eq!(take_back(&conn, &[(list.playlist_id, list.stamp)]).unwrap().removed, [list.playlist_id]);
            } else {
                assert!(queries::delete_playlist(&conn, list.playlist_id).unwrap());
            }
            assert_eq!(text(&conn, "SELECT group_concat(title, '' ORDER BY title) FROM songs"), "ABCEMine", "undo: {undo}");
            assert_eq!(order(&conn, both), "0E/addon:s");
        }
    }
}
