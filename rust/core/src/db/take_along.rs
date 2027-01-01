//! Everything the listener made in Aurora as one document, and that document brought into another library: playlists,
//! tags, what was heard, details that were put right and words that were chosen. It holds no music and no path has to
//! be the same: songs are found by what they are. Bringing it in only adds, and a second time adds nothing.

use std::collections::{HashMap, HashSet};

use anyhow::{Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value as Json};

use super::lyrics::{self, CachedLyrics};
use super::matching::{Found, Matcher, strict};
use super::queries::{self, HeardSong, ImportSong, chrono_now, fitting_trim};
use super::sought::{self, Outside};
use super::{edits, waiting};

pub const FORMAT: &str = "aurora-library";
const VERSION: i64 = 1;

#[derive(Debug, Serialize, Deserialize)]
pub struct Document {
    pub format: String,
    pub version: i64,
    #[serde(default)]
    pub made_at: String,
    songs: Vec<Song>,
    #[serde(default)]
    playlists: Vec<List>,
    #[serde(default)]
    smart_playlists: Vec<Smart>,
}

/// A song something was done with, as its file or its source calls it.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct Song {
    title: String,
    artist: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    album: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    isrc: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mbid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    outside: Option<From>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    tags: Vec<String>,
    /// Fields that were typed over, each with what was typed.
    #[serde(skip_serializing_if = "Map::is_empty")]
    typed: Map<String, Json>,
    #[serde(skip_serializing_if = "is_zero")]
    plays: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_played_at: Option<String>,
    /// Each listen: when, in Unix seconds, for how many ms, and whether it counts as a play.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    heard: Vec<(i64, i64, bool)>,
    #[serde(skip_serializing_if = "is_zero")]
    lyrics_shift_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    lyrics: Option<Words>,
}

/// Where a song without a file plays from.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct From {
    source: String,
    id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cover: Option<String>,
    /// it is in the library, and not only in the history
    #[serde(default)]
    saved: bool,
}

/// Words the listener chose or typed, or that there are none.
#[derive(Debug, Serialize, Deserialize)]
struct Words {
    source: String,
    synced: Option<String>,
    plain: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
struct List {
    name: String,
    color: Option<String>,
    emoji: Option<String>,
    #[serde(default)]
    crossfade: (Option<i64>, Option<i64>, Option<String>),
    /// The place of each song among the document's songs, and where it starts and ends, in ms.
    songs: Vec<(usize, i64, i64)>,
}

#[derive(Debug, Serialize, Deserialize)]
struct Smart {
    name: String,
    color: Option<String>,
    emoji: Option<String>,
    query: String,
}

/// What bringing a document in adds.
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Added {
    /// songs of the document that are in this library or its history, of how many
    pub found: usize,
    pub songs: usize,
    /// "Artist - Title" of some of the others
    pub not_found: Vec<String>,
    pub playlists: usize,
    /// songs in playlists, those that wait for a file included
    pub placed: usize,
    pub smart_playlists: usize,
    pub tags: usize,
    pub plays: usize,
    /// songs whose details, words or the time of their words were put right
    pub corrected: usize,
}

/// Why a file is not brought in, in words for the window.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct Refused(&'static str);

const NAMED: usize = 100;

fn is_zero(n: &i64) -> bool {
    *n == 0
}

// ── Out ───────────────────────────────────────────────────────────────

pub fn pack(conn: &Connection) -> Result<Document> {
    #[expect(clippy::disallowed_methods, reason = "it only reads")]
    let tx = conn.unchecked_transaction()?;
    let (mut songs, at) = songs_with_something(&tx)?;
    each(&tx, "SELECT st.song_id, t.name FROM song_tags st JOIN tags t ON t.id = st.tag_id ORDER BY t.name", |song, r| {
        if let Some(at) = at.get(&song) {
            songs[*at].tags.push(r.get(1)?);
        }
        Ok(())
    })?;
    each(&tx, "SELECT song_id, started_at, listened_ms, source IS NOT 'uncounted' FROM play_events ORDER BY started_at", |song, r| {
        if let Some(at) = at.get(&song) {
            songs[*at].heard.push((r.get(1)?, r.get(2)?, r.get(3)?));
        }
        Ok(())
    })?;
    let playlists = playlists(&tx, &mut songs, &at)?;
    let mut stmt = tx.prepare(
        "SELECT p.name, p.color, p.emoji, d.query FROM smart_playlist_definitions d JOIN playlists p ON p.id = d.playlist_id ORDER BY p.id",
    )?;
    let smart = stmt.query_map([], |r| Ok(Smart { name: r.get(0)?, color: r.get(1)?, emoji: r.get(2)?, query: r.get(3)? }))?;
    let smart_playlists = smart.collect::<rusqlite::Result<_>>()?;
    Ok(Document { format: FORMAT.into(), version: VERSION, made_at: chrono_now(), songs, playlists, smart_playlists })
}

fn each(conn: &Connection, sql: &str, mut take: impl FnMut(i64, &rusqlite::Row) -> rusqlite::Result<()>) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare(sql)?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        take(row.get(0)?, row)?;
    }
    Ok(())
}

/// Songs somebody did something with, and where each stands among them by its id.
fn songs_with_something(conn: &Connection) -> Result<(Vec<Song>, HashMap<i64, usize>)> {
    let fields = edits::FIELDS.join(", s.");
    let mut stmt = conn.prepare(&format!(
        "SELECT s.id, s.duration, s.isrc, s.mbid, s.file_path, s.source, s.external_id, s.artwork_url, \
         s.missing_since IS 'heard', s.user_edits, COALESCE(x.play_count, 0), x.last_played_at, COALESCE(h.ms, 0), \
         l.source, l.synced, l.plain, COALESCE(s.album_tag, s.album), s.{fields} \
         FROM songs s LEFT JOIN aurora_ext x ON x.song_id = s.id LEFT JOIN lyrics_shift h ON h.song_id = s.id \
         LEFT JOIN lyrics_cache l ON l.song_id = s.id AND l.source IN ('chosen', 'typed', 'refused') \
         WHERE s.source <> 'server:0' AND (s.user_edits IS NOT NULL OR x.play_count > 0 OR h.ms IS NOT NULL OR l.source IS NOT NULL \
         OR (s.source LIKE 'addon:%' AND s.external_id IS NOT NULL) \
         OR EXISTS (SELECT 1 FROM song_tags t WHERE t.song_id = s.id) \
         OR EXISTS (SELECT 1 FROM play_events e WHERE e.song_id = s.id) \
         OR EXISTS (SELECT 1 FROM playlist_songs p WHERE p.song_id = s.id)) ORDER BY s.id"
    ))?;
    let first_field = 17;
    let mut songs = Vec::new();
    let mut at = HashMap::new();
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        // in `user_edits` stands what the file says, in the column what was typed
        let marks: Map<String, Json> = r.get::<_, Option<String>>(9)?.and_then(|m| serde_json::from_str(&m).ok()).unwrap_or_default();
        let mut typed = Map::new();
        for (i, field) in edits::FIELDS.into_iter().enumerate().filter(|(_, field)| marks.contains_key(*field)) {
            typed.insert(field.into(), edits::to_json(&r.get(first_field + i)?));
        }
        let said = |field: &str, column: usize| -> rusqlite::Result<Option<String>> {
            Ok(match marks.get(field) {
                Some(word) => word.as_str().map(str::to_string),
                None => r.get(column)?,
            })
        };
        let source: String = r.get(5)?;
        let id: Option<String> = r.get(6)?;
        let outside = id.filter(|_| source.starts_with("addon:"));
        let heard_only: bool = r.get(8)?;
        let cover = r.get(7)?;
        let words = r.get::<_, Option<String>>(13)?.map(|source| Ok::<_, rusqlite::Error>(Words { source, synced: r.get(14)?, plain: r.get(15)? }));
        at.insert(r.get(0)?, songs.len());
        songs.push(Song {
            title: said("title", first_field)?.unwrap_or_default(),
            artist: said("artist", first_field + 1)?.unwrap_or_default(),
            album: said("album", 16)?,
            duration: r.get(1)?,
            isrc: r.get(2)?,
            mbid: r.get(3)?,
            path: r.get(4)?,
            outside: outside.map(|id| From { source, id, cover, saved: !heard_only }),
            typed,
            plays: r.get(10)?,
            last_played_at: r.get(11)?,
            lyrics_shift_ms: r.get(12)?,
            lyrics: words.transpose()?,
            ..Song::default()
        });
    }
    Ok((songs, at))
}

/// The playlists. What waits for a file in one is a song of the document as well.
fn playlists(conn: &Connection, songs: &mut Vec<Song>, at: &HashMap<i64, usize>) -> Result<Vec<List>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, color, emoji, crossfade_enabled, crossfade_duration_s, crossfade_curve FROM playlists \
         WHERE id NOT IN (SELECT playlist_id FROM smart_playlist_definitions) ORDER BY id",
    )?;
    let lists = stmt.query_map([], |r| {
        let crossfade = (r.get(4)?, r.get(5)?, r.get(6)?);
        Ok((r.get::<_, i64>(0)?, List { name: r.get(1)?, color: r.get(2)?, emoji: r.get(3)?, crossfade, songs: Vec::new() }))
    })?;
    let mut lists: Vec<(i64, List)> = lists.collect::<rusqlite::Result<_>>()?;
    let mut placed = conn.prepare(
        "SELECT position, song_id, start_time_ms, end_time_ms FROM playlist_songs WHERE playlist_id = ?1 ORDER BY position, id",
    )?;
    for (id, list) in &mut lists {
        let mut places: Vec<(i64, (usize, i64, i64))> = Vec::new();
        let mut rows = placed.query([*id])?;
        while let Some(r) = rows.next()? {
            if let Some(at) = at.get(&r.get(1)?) {
                places.push((r.get(0)?, (*at, r.get(2)?, r.get(3)?)));
            }
        }
        for (position, song) in waiting::lines_of(conn, *id)? {
            places.push((position, (songs.len(), song.trim.0, song.trim.1)));
            let ImportSong { title, artist, album, duration, isrc, mbid, file_path: path, .. } = song;
            songs.push(Song { title, artist, album, duration, isrc, mbid, path, ..Song::default() });
        }
        places.sort_by_key(|(position, _)| *position);
        list.songs = places.into_iter().map(|(_, place)| place).collect();
    }
    Ok(lists.into_iter().map(|(_, list)| list).collect())
}

// ── In ────────────────────────────────────────────────────────────────

impl Song {
    /// As a list names a song; `typed`: by what was typed over its own words.
    fn line(&self, typed: bool) -> ImportSong {
        let word = |field: &str, own: &str| match self.typed.get(field).and_then(Json::as_str) {
            Some(word) if typed => word.to_string(),
            _ => own.to_string(),
        };
        ImportSong {
            file_path: self.path.clone(),
            title: word("title", &self.title),
            artist: word("artist", &self.artist),
            album: self.album.as_deref().map(|own| word("album", own)),
            duration: self.duration,
            isrc: self.isrc.clone(),
            mbid: self.mbid.clone(),
            ..ImportSong::default()
        }
    }
}

/// What came of each song of the document: the id it has here.
fn find(conn: &Connection, songs: &[Song]) -> Result<Vec<Option<i64>>> {
    // here too the words may have been typed over already
    let ways = [songs.iter().map(|song| song.line(false)).collect::<Vec<_>>(), songs.iter().map(|song| song.line(true)).collect()];
    let matchers = [Matcher::new(conn, &ways[0])?, Matcher::new(conn, &ways[1])?];
    let mut known = conn.prepare("SELECT id FROM songs WHERE source = ?1 AND external_id = ?2 AND missing_since IS NULL")?;
    let none = HashSet::new();
    // two recordings of one song are two songs here as well, where there are two
    let mut given: HashSet<i64> = HashSet::new();
    let mut found = Vec::with_capacity(songs.len());
    for (i, song) in songs.iter().enumerate() {
        let mut id = match &song.outside {
            Some(from) => known.query_row([&from.source, &from.id], |r| r.get(0)).optional()?,
            None => None,
        };
        for (lines, matcher) in ways.iter().zip(&matchers) {
            let mut others = Vec::new();
            while let (None, Found::Certain(song)) = (id, matcher.find(&lines[i], &others, &none, true)) {
                if given.contains(&song) { others.push(song) } else { id = Some(song) }
            }
            id = id.or(others.first().copied());
        }
        given.extend(id);
        found.push(id);
    }
    Ok(found)
}

/// Brings `doc` in and says what that adds. With `only_look` nothing stays of it.
pub fn unpack(conn: &Connection, doc: &Document, only_look: bool) -> Result<Added> {
    ensure!(doc.format == FORMAT, Refused("This is not a library file of Aurora"));
    ensure!(doc.version == VERSION, Refused("This file is from a newer Aurora. Update this one first"));
    let whole = doc.playlists.iter().flat_map(|list| &list.songs).all(|(song, ..)| *song < doc.songs.len());
    ensure!(whole, Refused("This file is damaged"));
    let tx = super::write_tx(conn)?;
    let now = chrono_now();
    let mut added = Added { songs: doc.songs.len(), ..Added::default() };
    let mut here = find(&tx, &doc.songs)?;
    for (song, id) in doc.songs.iter().zip(&mut here) {
        if id.is_none() {
            *id = save_outside(&tx, song)?;
        }
    }
    for list in &doc.playlists {
        bring_list(&tx, list, doc, &here, &now, &mut added)?;
    }
    // what now waits may have become songs that a source plays
    if sought::take_in(&tx)? > 0 {
        here = find(&tx, &doc.songs)?;
    }
    for (song, id) in doc.songs.iter().zip(&here) {
        let Some(id) = id else {
            if only_in_history(&tx, song, &mut added)? {
                added.found += 1;
            } else if (!song.tags.is_empty() || !song.typed.is_empty() || song.plays > 0) && added.not_found.len() < NAMED {
                added.not_found.push(format!("{} - {}", song.artist, song.title));
            }
            continue;
        };
        added.found += 1;
        bring_song(&tx, *id, song, &now, &mut added)?;
    }
    for smart in &doc.smart_playlists {
        if queries::playlist_named(&tx, &smart.name)? || crate::filter::parse(&smart.query).is_err() {
            continue;
        }
        tx.execute(
            "INSERT INTO playlists (name, color, emoji, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
            params![smart.name, smart.color, smart.emoji, now],
        )?;
        tx.execute(
            "INSERT INTO smart_playlist_definitions (playlist_id, query, created_at, updated_at) VALUES (last_insert_rowid(), ?1, ?2, ?2)",
            params![smart.query, now],
        )?;
        added.smart_playlists += 1;
    }
    if only_look { tx.rollback()? } else { tx.commit()? }
    Ok(added)
}

/// A song without a file comes into the library where its source is switched on here too.
fn save_outside(tx: &Connection, song: &Song) -> Result<Option<i64>> {
    let Some(from) = song.outside.as_ref().filter(|from| from.saved) else { return Ok(None) };
    if sought::source_on(tx)?.as_deref() != Some(&from.source) {
        return Ok(None);
    }
    let Some(addon) = from.source.strip_prefix("addon:") else { return Ok(None) };
    let length = song.duration.map(|d| d.round() as i64);
    let id = queries::save_addon_track(tx, addon, &song.title, &song.artist, song.album.as_deref(), length, &from.id, "", None, from.cover.as_deref())?;
    Ok(Some(id))
}

/// A song that is in no library but was heard is told to the history. False when it is nothing of the kind.
fn only_in_history(tx: &Connection, song: &Song, added: &mut Added) -> Result<bool> {
    let Some(from) = song.outside.as_ref().filter(|_| !song.heard.is_empty()) else { return Ok(false) };
    let Some(addon) = from.source.strip_prefix("addon:") else { return Ok(false) };
    let heard = HeardSong {
        title: &song.title,
        artist: &song.artist,
        album: song.album.as_deref(),
        duration: song.duration.map(|d| d.round() as i64),
        external_id: &from.id,
        artwork_url: from.cover.as_deref(),
    };
    let id = queries::song_heard(tx, addon, &heard)?;
    bring_plays(tx, id, song, added)?;
    Ok(true)
}

/// A playlist of this name takes the songs it does not have at its end; otherwise it is made.
fn bring_list(tx: &Connection, list: &List, doc: &Document, here: &[Option<i64>], now: &str, added: &mut Added) -> Result<()> {
    let id = match same_list(tx, &list.name)? {
        Ok(id) => id,
        Err(name) => {
            let (on, seconds, curve) = &list.crossfade;
            tx.execute(
                "INSERT INTO playlists (name, color, emoji, crossfade_enabled, crossfade_duration_s, crossfade_curve, created_at, updated_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                params![name, list.color, list.emoji, on, seconds, curve, now],
            )?;
            added.playlists += 1;
            tx.last_insert_rowid()
        }
    };
    let mut taken: HashSet<i64> = HashSet::new();
    each(tx, &format!("SELECT song_id FROM playlist_songs WHERE playlist_id = {id}"), |song, _| {
        taken.insert(song);
        Ok(())
    })?;
    let key = |song: &ImportSong| (strict(&song.title), strict(&song.artist));
    // as often as it waits already, it is not added again
    let mut waits: HashMap<_, usize> = HashMap::new();
    for (_, song) in waiting::lines_of(tx, id)? {
        *waits.entry(key(&song)).or_default() += 1;
    }
    let mut end = waiting::end_of(tx, id)?;
    for (at, start, stop) in &list.songs {
        if let Some(song) = here[*at] {
            if !taken.insert(song) {
                continue;
            }
            let duration = tx.query_row("SELECT duration FROM songs WHERE id = ?1", [song], |r| r.get(0))?;
            let (start, stop) = fitting_trim((*start, *stop), duration);
            tx.execute(
                "INSERT INTO playlist_songs (playlist_id, song_id, position, added_at, start_time_ms, end_time_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![id, song, end, now, start, stop],
            )?;
        } else {
            let line = ImportSong { trim: (*start, *stop), ..doc.songs[*at].line(true) };
            if line.title.is_empty() && line.file_path.is_none() {
                continue;
            }
            if let Some(left) = waits.get_mut(&key(&line)).filter(|left| **left > 0) {
                *left -= 1;
                continue;
            }
            waiting::add(tx, id, end, &line, now)?;
        }
        end += 1;
        added.placed += 1;
    }
    Ok(())
}

/// The playlist of this name, or the name a new one gets.
fn same_list(tx: &Connection, name: &str) -> rusqlite::Result<Result<i64, String>> {
    let mut wanted = name.trim().to_string();
    for n in 1.. {
        let there = tx
            .query_row(
                "SELECT id, EXISTS (SELECT 1 FROM smart_playlist_definitions d WHERE d.playlist_id = p.id) FROM playlists p WHERE name = ?1",
                [&wanted],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, bool>(1)?)),
            )
            .optional()?;
        match there {
            Some((id, false)) => return Ok(Ok(id)),
            Some((_, true)) => wanted = format!("{} ({n})", name.trim()),
            None => break,
        }
    }
    Ok(Err(wanted))
}

fn bring_song(tx: &Connection, id: i64, song: &Song, now: &str, added: &mut Added) -> Result<()> {
    for tag in song.tags.iter().map(|tag| tag.trim()).filter(|tag| !tag.is_empty() && !tag.contains(',')) {
        tx.prepare_cached("INSERT OR IGNORE INTO tags (name, created_at) VALUES (?1, ?2)")?.execute([tag, now])?;
        added.tags += tx
            .prepare_cached("INSERT OR IGNORE INTO song_tags (song_id, tag_id) SELECT ?1, id FROM tags WHERE name = ?2")?
            .execute(params![id, tag])?;
    }
    bring_plays(tx, id, song, added)?;
    if let Some(from) = &song.outside {
        // what was found or chosen there need not be looked for again
        sought::keep_known(tx, id, &from.source, &Outside { id: from.id.clone(), cover: from.cover.clone() })?;
    }

    let mut corrected = !song.typed.is_empty() && edits::add_typed(tx, id, &song.typed)?;
    if song.lyrics_shift_ms != 0 && tx.query_row("SELECT NOT EXISTS (SELECT 1 FROM lyrics_shift WHERE song_id = ?1)", [id], |r| r.get(0))? {
        lyrics::set_shift(tx, id, song.lyrics_shift_ms)?;
        corrected = true;
    }
    if let Some(words) = song.lyrics.as_ref().filter(|words| lyrics::is_own(&words.source)) {
        let there = lyrics::get_cached(tx, id)?;
        if !there.is_some_and(|there| lyrics::is_own(&there.source)) {
            let Words { source, synced, plain } = words;
            let fetched_at = tx.query_row("SELECT unixepoch()", [], |r| r.get(0))?;
            lyrics::put_cached(tx, id, &CachedLyrics { source: source.clone(), synced: synced.clone(), plain: plain.clone(), fetched_at })?;
            corrected = true;
        }
    }
    added.corrected += usize::from(corrected);
    Ok(())
}

fn bring_plays(tx: &Connection, id: i64, song: &Song, added: &mut Added) -> Result<()> {
    let mut counted = 0;
    for (at, ms, play) in &song.heard {
        let new = tx
            .prepare_cached("INSERT OR IGNORE INTO play_events (song_id, started_at, listened_ms, source) VALUES (?1, ?2, ?3, ?4)")?
            .execute(params![id, at, ms, (!play).then_some("uncounted")])?;
        counted += if *play { new as i64 } else { 0 };
    }
    let before: i64 = tx.query_row("SELECT COALESCE((SELECT play_count FROM aurora_ext WHERE song_id = ?1), 0)", [id], |r| r.get(0))?;
    // plays from before there was a history are in the number only
    let after = (before + counted).max(song.plays);
    if after > before {
        tx.execute(
            "INSERT INTO aurora_ext (song_id, play_count, last_played_at) VALUES (?1, ?2, ?3) ON CONFLICT(song_id) DO UPDATE SET \
             play_count = ?2, last_played_at = MAX(COALESCE(last_played_at, ''), COALESCE(?3, last_played_at, ''))",
            params![id, after, song.last_played_at],
        )?;
        added.plays += (after - before) as usize;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The same four songs, each library with its own folders.
    fn library(folder: &str) -> Connection {
        let conn = crate::db::open_memory().unwrap();
        for (title, artist, seconds) in [("Boats", "Ash", 200), ("Rain", "Moss", 180), ("Tide", "Fen", 240), ("Dust", "Rill", 90)] {
            conn.execute(
                "INSERT INTO songs (title, artist, album, duration, file_path, source, created_at, updated_at) VALUES (?1, ?2, 'North', ?3, ?4, 'local_scan', '', '')",
                params![title, artist, seconds, format!("{folder}/{title}.flac")],
            )
            .unwrap();
        }
        conn
    }

    /// One where somebody has been at work.
    fn used() -> Connection {
        let conn = library("/home/me/music");
        conn.execute_batch(
            "INSERT INTO tags (id, name, created_at) VALUES (1, 'calm', ''), (2, 'late', '');
             INSERT INTO song_tags (song_id, tag_id) VALUES (1, 1), (1, 2), (2, 1);
             INSERT INTO playlists (id, name, emoji, crossfade_enabled, crossfade_duration_s, created_at, updated_at) VALUES (1, 'Drive', '🚗', 1, 4, '', ''), (2, 'Calm ones', NULL, NULL, NULL, '', '');
             INSERT INTO smart_playlist_definitions (playlist_id, query, created_at, updated_at) VALUES (2, 'tag:calm', '', '');
             INSERT INTO playlist_songs (playlist_id, song_id, position, added_at, start_time_ms) VALUES (1, 3, 0, '', 5000), (1, 1, 2, '', 0);
             INSERT INTO playlist_missing (playlist_id, position, title, artist, duration, added_at) VALUES (1, 1, 'Lamp', 'Nobody Here', 100, '');
             INSERT INTO play_events (song_id, started_at, listened_ms, source) VALUES (1, 1000, 200000, NULL), (1, 2000, 200000, NULL), (1, 3000, 9000, 'uncounted');
             INSERT INTO aurora_ext (song_id, play_count, last_played_at) VALUES (1, 7, '2026-12-01');
             INSERT INTO lyrics_cache (song_id, source, plain, fetched_at) VALUES (2, 'typed', 'la la', 1), (3, 'lrclib', 'found', 1);",
        )
        .unwrap();
        lyrics::set_shift(&conn, 1, -400).unwrap();
        let fields = serde_json::json!({"title": "Boats at Night", "year": 1999});
        edits::edit(&conn, &[1], fields.as_object().unwrap()).unwrap();
        conn
    }

    fn sent(conn: &Connection) -> Document {
        serde_json::from_slice(&serde_json::to_vec(&pack(conn).unwrap()).unwrap()).unwrap()
    }

    fn text(conn: &Connection, sql: &str) -> String {
        conn.query_row(sql, [], |r| r.get::<_, Option<String>>(0)).unwrap().unwrap_or_default()
    }

    /// The names of the songs and waiting rows of a playlist, in their order.
    fn list(conn: &Connection, name: &str) -> String {
        text(conn, &format!(
            "SELECT group_concat(title, ', ') FROM (SELECT title FROM (SELECT s.title, p.position, p.playlist_id FROM playlist_songs p JOIN songs s ON s.id = p.song_id \
             UNION ALL SELECT '(' || title || ')', position, playlist_id FROM playlist_missing) WHERE playlist_id = (SELECT id FROM playlists WHERE name = '{name}') ORDER BY position)"
        ))
    }

    #[test]
    fn a_new_library_has_everything_and_a_second_time_adds_nothing() {
        let (from, to) = (used(), library("D:/Music"));
        let doc = sent(&from);
        let added = unpack(&to, &doc, false).unwrap();
        let all = Added { found: 3, songs: 4, not_found: vec![], playlists: 1, placed: 3, smart_playlists: 1, tags: 3, plays: 7, corrected: 2 };
        assert_eq!(added, all);

        assert_eq!(list(&to, "Drive"), "Tide, (Lamp), Boats at Night");
        assert_eq!(text(&to, "SELECT emoji || crossfade_duration_s FROM playlists WHERE name = 'Drive'"), "🚗4");
        assert_eq!(text(&to, "SELECT CAST(MAX(start_time_ms) AS TEXT) FROM playlist_songs"), "5000");
        assert_eq!(text(&to, "SELECT group_concat(s.title || ':' || t.name, ' ') FROM song_tags st JOIN songs s ON s.id = song_id JOIN tags t ON t.id = tag_id ORDER BY t.name"), "Boats at Night:calm Boats at Night:late Rain:calm");
        assert_eq!(text(&to, "SELECT play_count || ' ' || last_played_at FROM aurora_ext WHERE song_id = 1"), "7 2026-12-01");
        assert_eq!(text(&to, "SELECT COUNT(*) || ' ' || SUM(source IS 'uncounted') FROM play_events"), "3 1");
        // the file's own word is kept beside what was typed
        assert_eq!(text(&to, "SELECT json_extract(user_edits, '$.title') || ' ' || year FROM songs WHERE id = 1"), "Boats 1999");
        assert_eq!(text(&to, "SELECT group_concat(song_id || source) FROM lyrics_cache"), "2typed");
        assert_eq!(lyrics::song_lookup(&to, 1).unwrap().unwrap().shift_ms, -400);

        assert_eq!(unpack(&to, &doc, false).unwrap(), Added { found: 3, songs: 4, ..Added::default() });
        // and back where it came from
        assert_eq!(unpack(&from, &sent(&to), false).unwrap(), Added { found: 3, songs: 4, ..Added::default() });
    }

    #[test]
    fn a_look_says_the_same_and_leaves_nothing() {
        let (doc, to) = (sent(&used()), library("/m"));
        let look = unpack(&to, &doc, true).unwrap();
        assert_eq!(text(&to, "SELECT (SELECT COUNT(*) FROM tags) || (SELECT COUNT(*) FROM playlists) || (SELECT COUNT(*) FROM play_events)"), "000");
        assert_eq!(look, unpack(&to, &doc, false).unwrap());
    }

    #[test]
    fn what_is_there_already_stays_as_it_is() {
        let (doc, to) = (sent(&used()), library("/m"));
        to.execute_batch(
            "INSERT INTO playlists (id, name, created_at, updated_at) VALUES (1, 'Drive', '', ''), (2, 'Calm ones', '', '');
             INSERT INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (1, 1, 0, ''), (1, 4, 1, '');
             INSERT INTO play_events (song_id, started_at, listened_ms) VALUES (1, 9000, 200000), (1, 2000, 200000);
             INSERT INTO aurora_ext (song_id, play_count) VALUES (1, 2);
             INSERT INTO lyrics_cache (song_id, source, plain, fetched_at) VALUES (2, 'chosen', 'mine', 1);",
        )
        .unwrap();
        let fields = serde_json::json!({"title": "Boats, mine"});
        edits::edit(&to, &[1], fields.as_object().unwrap()).unwrap();
        let added = unpack(&to, &doc, false).unwrap();
        assert_eq!((added.playlists, added.smart_playlists, added.placed), (0, 0, 2));
        assert_eq!(list(&to, "Drive"), "Boats, mine, Dust, Tide, (Lamp)");
        assert_eq!(text(&to, "SELECT title || ' ' || year FROM songs WHERE id = 1"), "Boats, mine 1999");
        assert_eq!(text(&to, "SELECT plain FROM lyrics_cache WHERE song_id = 2"), "mine");
        assert_eq!(text(&to, "SELECT play_count || ' ' || (SELECT COUNT(*) FROM play_events) FROM aurora_ext"), "7 4");
    }

    #[test]
    fn songs_that_are_not_here_are_named_and_wait_in_their_playlists() {
        let (doc, to) = (sent(&used()), crate::db::open_memory().unwrap());
        let added = unpack(&to, &doc, false).unwrap();
        assert_eq!((added.found, added.placed, added.tags, added.plays), (0, 3, 0, 0));
        assert_eq!(added.not_found, ["Ash - Boats", "Moss - Rain"]);
        assert_eq!(list(&to, "Drive"), "(Tide), (Lamp), (Boats at Night)");
        assert_eq!(unpack(&to, &doc, false).unwrap().placed, 0);
    }

    #[test]
    fn two_recordings_of_one_song_stay_two() {
        let second = "INSERT INTO songs (title, artist, album, duration, file_path, source, created_at, updated_at) VALUES ('Boats', 'Ash', 'North', 200, '/x/2.mp3', 'local_scan', '', '')";
        let (from, to) = (used(), library("/m"));
        for conn in [&from, &to] {
            conn.execute(second, []).unwrap();
        }
        from.execute("INSERT INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (1, 5, 3, '')", []).unwrap();
        from.execute("INSERT INTO playlist_missing (playlist_id, position, title, artist, duration, added_at) VALUES (1, 4, 'Lamp', 'Nobody Here', 130, '')", []).unwrap();
        let doc = sent(&from);
        assert_eq!(unpack(&to, &doc, false).unwrap().placed, 5);
        assert_eq!(list(&to, "Drive"), "Tide, (Lamp), Boats at Night, Boats, (Lamp)");
        assert_eq!(unpack(&to, &doc, false).unwrap().placed, 0);
    }

    #[test]
    fn songs_without_a_file_come_where_their_source_is_on() {
        let addon = "INSERT INTO addons (id, name, version, base_url, manifest_json, enabled, added_at) VALUES ('yt', 'Y', '1', 'builtin:yt', '{}', ?1, '')";
        let from = crate::db::open_memory().unwrap();
        from.execute(addon, [true]).unwrap();
        from.execute_batch(
            "INSERT INTO songs (id, title, artist, duration, source, external_id, created_at, updated_at, missing_since) VALUES
               (1, 'Saved', 'Ash', 100, 'addon:yt', 'aaa', '', '', NULL), (2, 'Of a list', 'Moss', 100, 'addon:yt', 'bbb', '', '', NULL), (3, 'Heard', 'Fen', 100, 'addon:yt', 'ccc', '', '', 'heard');
             INSERT INTO sought (song_id) VALUES (2);
             INSERT INTO playlists (id, name, created_at, updated_at) VALUES (1, 'L', '', '');
             INSERT INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (1, 2, 0, '');
             INSERT INTO tags (id, name, created_at) VALUES (1, 'calm', '');
             INSERT INTO song_tags (song_id, tag_id) VALUES (2, 1);
             INSERT INTO play_events (song_id, started_at, listened_ms) VALUES (3, 1000, 100000);",
        )
        .unwrap();
        let doc = sent(&from);
        let songs = "SELECT group_concat(title || ' ' || external_id || IIF(missing_since IS NULL, '', ' ' || missing_since), ', ') FROM (SELECT * FROM songs ORDER BY external_id)";

        let on = crate::db::open_memory().unwrap();
        on.execute(addon, [true]).unwrap();
        let added = unpack(&on, &doc, false).unwrap();
        assert_eq!((added.found, added.placed, added.tags, added.plays), (3, 1, 1, 1));
        assert_eq!(text(&on, songs), "Saved aaa, Of a list bbb, Heard ccc heard");
        assert_eq!(unpack(&on, &doc, false).unwrap(), Added { found: 3, songs: 3, ..Added::default() });

        let off = crate::db::open_memory().unwrap();
        off.execute(addon, [false]).unwrap();
        unpack(&off, &doc, false).unwrap();
        assert_eq!(text(&off, songs), "Heard ccc heard");
        assert_eq!(list(&off, "L"), "(Of a list)");
    }

    #[test]
    fn another_or_a_damaged_file_changes_nothing() {
        let to = library("/m");
        let mut doc = sent(&used());
        doc.playlists[0].songs.push((99, 0, 0));
        assert!(unpack(&to, &doc, false).is_err());
        doc.version = 2;
        assert!(unpack(&to, &doc, false).unwrap_err().to_string().contains("newer"));
        doc.format = "aurora-tags".into();
        assert!(unpack(&to, &doc, false).is_err());
        assert_eq!(list(&to, "Drive"), "");
    }
}
