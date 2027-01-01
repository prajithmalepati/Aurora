//! Songs of the library that go well with some others, and why. What the listener did says the most: lists that hold
//! them together and songs heard one after another; then who made them, tags, the genre, the album and the year.

use std::collections::{HashMap, HashSet};

use anyhow::Result;
use rusqlite::{Connection, params};
use serde::Serialize;

use super::matching::{artist_keys, before_bracket, loose, strict};
use crate::scanner::artists;

/// What speaks most for a song.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Why {
    /// this playlist holds it beside some of them
    List { name: String },
    /// it was heard right before or after this song of them
    Next { name: String },
    /// so many of them are by this artist too
    Artist { name: String, count: usize },
    Tag { name: String },
    Genre { name: String },
    Album { name: String },
}

#[derive(Debug, Serialize)]
pub struct Fitting {
    pub song: serde_json::Value,
    pub why: Why,
}

const NEXT: f64 = 1.1;
const LIST: f64 = 1.0;
const ARTIST: f64 = 0.9;
const TAG: f64 = 0.8;
const GENRE: f64 = 0.45;
const ALBUM: f64 = 0.25;

/// Two songs follow each other when no more than this lies between them.
const PAUSE_S: i64 = 20 * 60;
/// One of them heard for less was passed by.
const HEARD_MS: i64 = 30_000;
/// The best of so many are picked from, so that one artist does not fill the answer.
const PICKED_FROM: usize = 600;

struct Row {
    id: i64,
    title: String,
    artist: String,
    album: String,
    genre: String,
    year: Option<i64>,
    plays: i64,
}

/// What speaks for one song so far.
#[derive(Default)]
struct Score {
    sum: f64,
    best: f64,
    why: Option<Why>,
}

impl Score {
    fn add(&mut self, much: f64, why: impl FnOnce() -> Why) {
        self.sum += much;
        if much > self.best {
            (self.best, self.why) = (much, Some(why()));
        }
    }
}

/// How much one sort of thing that songs share says: what many of `these` have and few others.
struct Shared {
    /// how many of `these` have it
    here: HashMap<String, usize>,
    /// how many songs have it
    all: HashMap<String, usize>,
    these: f64,
    songs: f64,
}

impl Shared {
    fn of<'a>(songs: impl Iterator<Item = (bool, &'a [String])>) -> Self {
        let mut shared = Self { here: HashMap::new(), all: HashMap::new(), these: 0.0, songs: 0.0 };
        for (one_of_them, names) in songs {
            shared.songs += 1.0;
            shared.these += f64::from(u8::from(one_of_them));
            for name in names {
                *shared.all.entry(name.clone()).or_default() += 1;
                if one_of_them {
                    *shared.here.entry(name.clone()).or_default() += 1;
                }
            }
        }
        shared
    }

    /// From 0 to 1, and how many of `these` have it.
    fn much(&self, name: &str) -> Option<(f64, usize)> {
        let here = *self.here.get(name)?;
        let all = self.all.get(name).copied().unwrap_or(here);
        // what nearly every song has says nothing
        let rare = ((self.songs + 1.0) / all as f64).ln() / (self.songs + 1.0).ln();
        Some(((here as f64 / self.these).sqrt() * rare, here))
    }
}

/// Up to `limit` songs that go with `these`, the best first. None of `these`, none of `not`, and no other recording of
/// what is there. `list` is the playlist they stand in: that it holds them together says nothing new.
pub fn goes_with(conn: &Connection, these: &[i64], not: &[i64], list: Option<i64>, limit: usize) -> Result<Vec<Fitting>> {
    let these: HashSet<i64> = these.iter().copied().collect();
    if these.is_empty() || limit == 0 {
        return Ok(Vec::new());
    }
    let rows = read(conn)?;
    let at: HashMap<i64, usize> = rows.iter().enumerate().map(|(at, row)| (row.id, at)).collect();
    let mut scores: HashMap<usize, Score> = HashMap::new();

    let artists = named(&rows, &these, |row| artist_keys(&row.artist));
    artists.score(&mut scores, ARTIST, |row, key, count| {
        let name = artists::cut(&rows[row].artist).into_iter().find(|name| strict(name) == key);
        Why::Artist { name: name.unwrap_or_else(|| key.to_string()), count }
    });
    let genres = named(&rows, &these, |row| row.genre.split([';', ',', '/', '|']).map(strict).filter(|g| !g.is_empty()).collect());
    genres.score(&mut scores, GENRE, |row, key, _| {
        let name = rows[row].genre.split([';', ',', '/', '|']).map(str::trim).find(|name| strict(name) == key);
        Why::Genre { name: name.unwrap_or(key).to_string() }
    });
    let albums = named(&rows, &these, |row| Some(strict(&row.album)).filter(|a| !a.is_empty() && a != "unknown album").into_iter().collect());
    albums.score(&mut scores, ALBUM, |row, _, _| Why::Album { name: rows[row].album.clone() });
    let tags = tags(conn, &at, &rows, &these)?;
    tags.score(&mut scores, TAG, |_, name, _| Why::Tag { name: name.to_string() });
    in_lists(conn, &at, &these, list, &mut scores)?;
    heard_next(conn, &at, &rows, &these, &mut scores)?;

    let mut years: Vec<i64> = rows.iter().filter(|row| these.contains(&row.id)).filter_map(|row| row.year).collect();
    years.sort_unstable();
    let year = years.get(years.len() / 2).copied();
    let not: HashSet<i64> = not.iter().copied().collect();
    let mut best: Vec<(f64, usize, Why)> = scores
        .into_iter()
        .filter(|(row, _)| !these.contains(&rows[*row].id) && !not.contains(&rows[*row].id))
        .filter_map(|(row, score)| {
            let near = year.zip(rows[row].year).map_or(0.0, |(a, b)| (-((a - b).abs() as f64) / 8.0).exp());
            let liked = (1.0 + rows[row].plays as f64).ln().min(4.0) / 4.0;
            Some((score.sum * (1.0 + 0.2 * near + 0.15 * liked), row, score.why?))
        })
        .collect();
    best.sort_by(|a, b| b.0.total_cmp(&a.0).then(rows[a.1].id.cmp(&rows[b.1].id)));
    best.truncate(PICKED_FROM.max(limit));
    let there = rows.iter().filter(|row| these.contains(&row.id) || not.contains(&row.id));
    // where nearly all of them are by one artist, more of that artist is what is wanted
    let many = these.len() as f64;
    let again = |artist: &str| {
        let share = artists.shared.here.get(artist).map_or(0.0, |here| *here as f64 / many);
        0.6 + 0.4 * share * (1.0 - 1.0 / many)
    };
    let picked = pick(best, &rows, there, again, limit);

    let songs = super::queries::get_songs_by_ids(conn, &picked.iter().map(|(row, _)| rows[*row].id).collect::<Vec<_>>())?;
    Ok(songs.into_iter().zip(picked).map(|(song, (_, why))| Fitting { song, why }).collect())
}

fn read(conn: &Connection) -> Result<Vec<Row>> {
    let mut stmt = conn.prepare(
        "SELECT s.id, COALESCE(s.title, ''), COALESCE(s.artist, ''), COALESCE(s.album, ''), COALESCE(s.genre, ''), \
         NULLIF(CAST(s.year AS INTEGER), 0), COALESCE(x.play_count, 0) \
         FROM songs s LEFT JOIN aurora_ext x ON x.song_id = s.id WHERE s.missing_since IS NULL ORDER BY s.id",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(Row { id: r.get(0)?, title: r.get(1)?, artist: r.get(2)?, album: r.get(3)?, genre: r.get(4)?, year: r.get(5)?, plays: r.get(6)? })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// What each song has of one sort, and how much that says.
struct Named {
    of: Vec<Vec<String>>,
    shared: Shared,
}

impl Named {
    fn new(of: Vec<Vec<String>>, rows: &[Row], these: &HashSet<i64>) -> Self {
        let shared = Shared::of(rows.iter().zip(&of).map(|(row, names)| (these.contains(&row.id), names.as_slice())));
        Self { of, shared }
    }

    fn score(&self, scores: &mut HashMap<usize, Score>, weight: f64, why: impl Fn(usize, &str, usize) -> Why) {
        for (row, names) in self.of.iter().enumerate() {
            // the one that says the most: a song that is filed under everything goes with nothing in particular
            let most = names.iter().filter_map(|name| self.shared.much(name).map(|(much, count)| (much, count, name)));
            if let Some((much, count, name)) = most.max_by(|a, b| a.0.total_cmp(&b.0)) {
                scores.entry(row).or_default().add(weight * much / (names.len() as f64).powf(0.25), || why(row, name, count));
            }
        }
    }
}

fn named(rows: &[Row], these: &HashSet<i64>, of: impl Fn(&Row) -> Vec<String>) -> Named {
    Named::new(rows.iter().map(of).collect(), rows, these)
}

fn tags(conn: &Connection, at: &HashMap<i64, usize>, rows: &[Row], these: &HashSet<i64>) -> Result<Named> {
    let mut of = vec![Vec::new(); rows.len()];
    let mut stmt = conn.prepare("SELECT st.song_id, t.name FROM song_tags st JOIN tags t ON t.id = st.tag_id")?;
    let mut found = stmt.query([])?;
    while let Some(row) = found.next()? {
        if let Some(at) = at.get(&row.get(0)?) {
            of[*at].push(row.get(1)?);
        }
    }
    Ok(Named::new(of, rows, these))
}

/// Lists that hold some of `these`: the more of them, and the less else, the more it says.
fn in_lists(conn: &Connection, at: &HashMap<i64, usize>, these: &HashSet<i64>, not: Option<i64>, scores: &mut HashMap<usize, Score>) -> Result<()> {
    let mut lists: HashMap<i64, Vec<i64>> = HashMap::new();
    let mut stmt = conn.prepare("SELECT playlist_id, song_id FROM playlist_songs WHERE playlist_id IS NOT ?1")?;
    let mut found = stmt.query([not])?;
    while let Some(row) = found.next()? {
        lists.entry(row.get(0)?).or_default().push(row.get(1)?);
    }
    let mut lists: Vec<_> = lists.into_iter().collect();
    lists.sort_unstable_by_key(|(id, _)| *id);
    for (id, songs) in lists {
        let shared = songs.iter().filter(|song| these.contains(song)).count();
        if shared == 0 || shared == songs.len() {
            continue;
        }
        let much = shared as f64 / (songs.len() as f64 * these.len() as f64).sqrt();
        let name: String = conn.query_row("SELECT name FROM playlists WHERE id = ?1", [id], |r| r.get(0))?;
        for row in songs.iter().filter_map(|song| at.get(song)) {
            scores.entry(*row).or_default().add(LIST * much, || Why::List { name: name.clone() });
        }
    }
    Ok(())
}

/// Songs heard right before or after one of `these`.
fn heard_next(conn: &Connection, at: &HashMap<i64, usize>, rows: &[Row], these: &HashSet<i64>, scores: &mut HashMap<usize, Score>) -> Result<()> {
    // song, and beside it how often and after which of these
    let mut beside: HashMap<usize, HashMap<usize, usize>> = HashMap::new();
    let mut last: Option<(i64, i64)> = None;
    let mut stmt = conn.prepare("SELECT song_id, started_at, listened_ms FROM play_events WHERE listened_ms >= ?1 ORDER BY started_at")?;
    let mut found = stmt.query(params![HEARD_MS])?;
    while let Some(row) = found.next()? {
        let (song, from, ms): (i64, i64, i64) = (row.get(0)?, row.get(1)?, row.get(2)?);
        if let Some((before, _)) = last.filter(|(before, until)| *before != song && from - until <= PAUSE_S) {
            for (one, other) in [(before, song), (song, before)] {
                if let (true, false, Some(one), Some(other)) = (these.contains(&one), these.contains(&other), at.get(&one), at.get(&other)) {
                    *beside.entry(*other).or_default().entry(*one).or_default() += 1;
                }
            }
        }
        last = Some((song, from + ms / 1000));
    }
    for (row, ones) in beside {
        let times: usize = ones.values().sum();
        let (most, _) = ones.iter().max_by_key(|(one, times)| (**times, std::cmp::Reverse(**one))).expect("there is one");
        // once may be chance
        let much = times as f64 / (times as f64 + 3.0);
        scores.entry(row).or_default().add(NEXT * much, || Why::Next { name: rows[*most].title.clone() });
    }
    Ok(())
}

/// The best first, where every song of an artist or an album that was picked makes the next one of theirs less wanted.
/// `again` is how much of its worth a song keeps for each one of its artist before it.
fn pick<'a>(
    mut best: Vec<(f64, usize, Why)>,
    rows: &[Row],
    there: impl Iterator<Item = &'a Row>,
    again: impl Fn(&str) -> f64,
    limit: usize,
) -> Vec<(usize, Why)> {
    // "Song (Live)" is no idea for who has "Song"
    let name = |row: &Row| (loose(before_bracket(&strict(&row.title)).trim()), artist_keys(&row.artist));
    let mut known: HashMap<String, Vec<Vec<String>>> = HashMap::new();
    for (title, by) in there.map(name) {
        known.entry(title).or_default().push(by);
    }
    let names: HashMap<usize, (String, Vec<String>)> = best.iter().map(|(_, row, _)| (*row, name(&rows[*row]))).collect();
    let mut by: HashMap<&str, f64> = HashMap::new();
    let mut from: HashMap<String, i32> = HashMap::new();
    let mut picked = Vec::new();
    while picked.len() < limit {
        let worth = |(much, row, _): &(f64, usize, Why)| {
            let artist = names[row].1.iter().filter_map(|name| by.get(name.as_str())).copied().fold(1.0, f64::min);
            let album = from.get(&strict(&rows[*row].album)).copied().unwrap_or(0);
            much * artist * 0.8_f64.powi(album)
        };
        let Some(at) = (0..best.len()).max_by(|a, b| worth(&best[*a]).total_cmp(&worth(&best[*b])).then(b.cmp(a))) else { break };
        let (_, row, why) = best.remove(at);
        let (title, artists) = &names[&row];
        let others = known.entry(title.clone()).or_default();
        if others.iter().any(|other| other.is_empty() || artists.is_empty() || other.iter().any(|name| artists.contains(name))) {
            continue;
        }
        others.push(artists.clone());
        for artist in artists {
            *by.entry(artist).or_insert(1.0) *= again(artist);
        }
        let album = strict(&rows[row].album);
        if !album.is_empty() && album != "unknown album" {
            *from.entry(album).or_default() += 1;
        }
        picked.push((row, why));
    }
    picked
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Songs 1, 2, … of these titles and artists, with a genre each.
    fn library(songs: &[(&str, &str, &str)]) -> Connection {
        let conn = crate::db::open_memory().unwrap();
        for (i, (title, artist, genre)) in songs.iter().enumerate() {
            conn.execute(
                "INSERT INTO songs (id, title, artist, genre, source, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'manual', '', '')",
                params![i as i64 + 1, title, artist, genre],
            )
            .unwrap();
        }
        conn
    }

    fn list(conn: &Connection, id: i64, name: &str, songs: &[i64]) {
        conn.execute("INSERT INTO playlists (id, name, created_at, updated_at) VALUES (?1, ?2, '', '')", params![id, name]).unwrap();
        for song in songs {
            conn.execute("INSERT INTO playlist_songs (playlist_id, song_id, added_at) VALUES (?1, ?2, '')", [id, *song]).unwrap();
        }
    }

    fn hear(conn: &Connection, song: i64, at: i64, ms: i64) {
        conn.execute("INSERT INTO play_events (song_id, started_at, listened_ms) VALUES (?1, ?2, ?3)", params![song, at, ms]).unwrap();
    }

    fn found(conn: &Connection, these: &[i64], not: &[i64], list: Option<i64>) -> Vec<(i64, Why)> {
        goes_with(conn, these, not, list, 10).unwrap().into_iter().map(|one| (one.song["id"].as_i64().unwrap(), one.why)).collect()
    }

    fn by(name: &str, count: usize) -> Why {
        Why::Artist { name: name.into(), count }
    }

    #[test]
    fn nothing_goes_with_nothing_and_strangers_stay_away() {
        let conn = library(&[("One", "Ash", "Folk"), ("Two", "Moss", "Metal")]);
        assert_eq!(found(&conn, &[], &[], None), []);
        assert_eq!(found(&conn, &[1], &[], None), []);
    }

    #[test]
    fn who_made_it_and_the_genre_say_something() {
        let conn = library(&[("One", "Ash", "Folk"), ("Two", "Ash, Moss", ""), ("Three", "Tide", "Rock; folk"), ("Four", "Fen", "Metal")]);
        assert_eq!(found(&conn, &[1], &[], None), [(2, by("Ash", 1)), (3, Why::Genre { name: "folk".into() })]);
        assert_eq!(found(&conn, &[1], &[2], None).len(), 1);
    }

    #[test]
    fn lists_that_hold_them_together_say_more_but_not_the_one_that_asks() {
        let conn = library(&[("One", "Ash", ""), ("Two", "Ash", ""), ("Three", "Tide", ""), ("Four", "Fen", ""), ("Five", "Rill", "")]);
        list(&conn, 1, "Asks", &[1, 4]);
        list(&conn, 2, "Rain", &[1, 4, 3]);
        assert_eq!(found(&conn, &[1, 4], &[], Some(1)), [(3, Why::List { name: "Rain".into() }), (2, by("Ash", 1))]);
    }

    #[test]
    fn what_was_heard_beside_them_counts_when_it_was_heard_and_soon_after() {
        let conn = library(&[("One", "Ash", ""), ("Two", "Moss", ""), ("Three", "Tide", ""), ("Four", "Fen", "")]);
        for day in 0..4 {
            hear(&conn, 1, day * 86_400, 200_000);
            hear(&conn, 2, day * 86_400 + 200, 200_000);
            // passed by, and after a long pause
            hear(&conn, 3, day * 86_400 + 400, 2_000);
            hear(&conn, 4, day * 86_400 + 9_000, 200_000);
        }
        assert_eq!(found(&conn, &[1], &[], None), [(2, Why::Next { name: "One".into() })]);
    }

    #[test]
    fn the_same_song_again_is_no_idea_and_one_artist_does_not_fill_the_answer() {
        let mut songs = vec![("One", "Ash", "Folk"), ("One (Live)", "Ash", "Folk")];
        songs.extend([("A", "Ash", "Folk"), ("B", "Ash", "Folk"), ("C", "Ash", "Folk"), ("D", "Ash", "Folk"), ("E", "Moss", "Folk")]);
        songs.extend([("F", "Fen", "Metal"); 8]);
        let conn = library(&songs);
        let found: Vec<i64> = found(&conn, &[1], &[], None).into_iter().map(|(id, _)| id).collect();
        assert!(!found.contains(&2), "{found:?}");
        assert_eq!(found.len(), 5);
        assert!(found.iter().position(|id| *id == 7).unwrap() < 4, "{found:?}");
    }

    #[test]
    fn a_list_of_one_artist_wants_more_of_them() {
        let mut songs = vec![("One", "Ash", "Folk"), ("Two", "Ash", "Folk"), ("Three", "Ash", "Folk"), ("Four", "Ash", "Folk")];
        songs.extend([("A", "Ash", "Folk"), ("B", "Ash", "Folk"), ("C", "Ash", "Folk"), ("D", "Ash", "Folk")]);
        songs.extend([("E", "Moss", "Folk"), ("F", "Tide", "Folk"), ("G", "Fen", "Metal"), ("H", "Fen", "Metal")]);
        let conn = library(&songs);
        let found: Vec<i64> = found(&conn, &[1, 2, 3, 4], &[], None).into_iter().map(|(id, _)| id).collect();
        assert_eq!(found, [5, 6, 7, 8, 9, 10]);
    }

    #[test]
    fn a_song_that_is_gone_or_only_heard_is_not_offered() {
        let conn = library(&[("One", "Ash", ""), ("Two", "Ash", ""), ("Three", "Ash", "")]);
        conn.execute("UPDATE songs SET missing_since = CASE id WHEN 2 THEN 'heard' ELSE '2026' END WHERE id > 1", []).unwrap();
        assert_eq!(found(&conn, &[1], &[], None), []);
    }
}
