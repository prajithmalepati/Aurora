//! What was heard in a stretch of time: how long, what most, by whom, and when.

use std::collections::{HashMap, HashSet};

use anyhow::Result;
use rusqlite::{Connection, params};
use serde::Serialize;

/// As many songs and albums as are named.
const MOST: usize = 50;

/// What one stretch on the time line is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Step {
    Year,
    Month,
    Day,
}

#[derive(Debug, Default, Serialize)]
pub struct Heard {
    pub plays: i64,
    pub listened_ms: i64,
}

#[derive(Debug, Serialize)]
pub struct HeardSong {
    pub song: serde_json::Value,
    #[serde(flatten)]
    pub heard: Heard,
}

#[derive(Debug, Serialize)]
pub struct HeardAlbum {
    pub album: String,
    /// who it is by, as its songs say it; the artist of the one heard most where they do not
    pub artist: String,
    /// its song that was heard most
    pub song: serde_json::Value,
    #[serde(flatten)]
    pub heard: Heard,
}

/// Everybody one credit names, in one text.
#[derive(Debug, Serialize)]
pub struct HeardCredit {
    pub artist: String,
    /// a song of theirs is in the library
    pub here: bool,
    #[serde(flatten)]
    pub heard: Heard,
}

#[derive(Debug, Default, Serialize)]
pub struct LookingBack {
    /// When the first thing ever was heard, in Unix seconds.
    pub first: Option<i64>,
    #[serde(flatten)]
    pub heard: Heard,
    pub songs: usize,
    /// those of them that had never been heard before
    pub new_songs: usize,
    pub albums: usize,
    /// the most played first
    pub top_songs: Vec<HeardSong>,
    /// the longest heard first
    pub top_albums: Vec<HeardAlbum>,
    /// all of them, the longest heard first
    pub credits: Vec<HeardCredit>,
    /// "2026", "2026-11" or "2026-11-03" and how many ms, only where something was heard
    pub when: Vec<(String, i64)>,
    /// ms in each hour of the day
    pub hours: [i64; 24],
}

/// What was heard from `from` up to `to`, both in Unix seconds. Days and hours are those of this computer's clock.
/// Everything heard counts for the time, also what was skipped later; a play is what the history counts as one.
pub fn looking_back(conn: &Connection, from: i64, to: i64, step: Step) -> Result<LookingBack> {
    let mut back = LookingBack { first: conn.query_row("SELECT MIN(started_at) FROM play_events", [], |r| r.get(0))?, ..Default::default() };
    let letters = match step {
        Step::Year => 4,
        Step::Month => 7,
        Step::Day => 10,
    };
    let mut stmt = conn.prepare(
        "SELECT song_id, listened_ms, source IS NOT 'uncounted', strftime('%Y-%m-%d %H', started_at, 'unixepoch', 'localtime') \
         FROM play_events WHERE started_at >= ?1 AND started_at < ?2 ORDER BY started_at",
    )?;
    let mut songs: HashMap<i64, Heard> = HashMap::new();
    let mut rows = stmt.query(params![from, to])?;
    while let Some(row) = rows.next()? {
        let (ms, play): (i64, i64) = (row.get(1)?, row.get(2)?);
        back.heard.add(ms, play);
        songs.entry(row.get(0)?).or_default().add(ms, play);
        let Some(at) = row.get_ref(3)?.as_str_or_null()? else { continue };
        if let Some(hour) = at.get(11..).and_then(|hour| hour.parse::<usize>().ok()).and_then(|hour| back.hours.get_mut(hour)) {
            *hour += ms;
        }
        let day = &at[..letters];
        match back.when.last_mut() {
            Some((last, sum)) if last == day => *sum += ms,
            _ => back.when.push((day.to_string(), ms)),
        }
    }
    back.songs = songs.len();
    back.new_songs = heard_before(conn, from)?.map_or(0, |before| songs.keys().filter(|id| !before.contains(id)).count());

    let mut by_play: Vec<(i64, Heard)> = songs.into_iter().collect();
    by_play.sort_unstable_by_key(|(id, heard)| (-heard.listened_ms, *id));
    by_album_and_artist(conn, &by_play, &mut back)?;
    by_play.sort_unstable_by_key(|(id, heard)| (-heard.plays, -heard.listened_ms, *id));
    by_play.retain(|(_, heard)| heard.plays > 0);
    by_play.truncate(MOST);
    let mut shown = shown(conn, by_play.iter().map(|(id, _)| *id))?;
    back.top_songs = by_play.into_iter().filter_map(|(id, heard)| Some(HeardSong { song: shown.remove(&id)?, heard })).collect();
    Ok(back)
}

impl Heard {
    fn add(&mut self, listened_ms: i64, plays: i64) {
        self.listened_ms += listened_ms;
        self.plays += plays;
    }
}

/// The songs heard before `from`; None when nothing was, as then everything would be new.
fn heard_before(conn: &Connection, from: i64) -> Result<Option<HashSet<i64>>> {
    let mut stmt = conn.prepare("SELECT DISTINCT song_id FROM play_events WHERE started_at < ?1")?;
    let before: HashSet<i64> = stmt.query_map([from], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    Ok((!before.is_empty()).then_some(before))
}

/// `songs`: the longest heard first.
fn by_album_and_artist(conn: &Connection, songs: &[(i64, Heard)], back: &mut LookingBack) -> Result<()> {
    let mut stmt = conn.prepare("SELECT artist, NULLIF(TRIM(COALESCE(album, '')), ''), NULLIF(TRIM(COALESCE(album_artist, '')), ''), missing_since IS NULL FROM songs WHERE id = ?1")?;
    let mut credits: Vec<HeardCredit> = Vec::new();
    let mut albums: Vec<(String, String, i64, Heard)> = Vec::new();
    let mut credit_at: HashMap<String, usize> = HashMap::new();
    let mut album_at: HashMap<(String, Option<String>), usize> = HashMap::new();
    for (id, heard) in songs {
        let (artist, album, by, here): (String, Option<String>, Option<String>, bool) =
            stmt.query_row([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
        if let Some(album) = album {
            let at = *album_at.entry((album.to_lowercase(), by.as_deref().map(str::to_lowercase))).or_insert(albums.len());
            if at == albums.len() {
                albums.push((album, by.unwrap_or_else(|| artist.clone()), *id, Heard::default()));
            }
            albums[at].3.add(heard.listened_ms, heard.plays);
        }
        let at = *credit_at.entry(artist.clone()).or_insert(credits.len());
        if at == credits.len() {
            credits.push(HeardCredit { artist, here: false, heard: Heard::default() });
        }
        credits[at].here |= here;
        credits[at].heard.add(heard.listened_ms, heard.plays);
    }
    credits.sort_by_key(|credit| -credit.heard.listened_ms);
    albums.sort_by_key(|(.., heard)| -heard.listened_ms);
    back.credits = credits;
    back.albums = albums.len();
    albums.truncate(MOST);
    let mut shown = shown(conn, albums.iter().map(|(_, _, id, _)| *id))?;
    back.top_albums =
        albums.into_iter().filter_map(|(album, artist, id, heard)| Some(HeardAlbum { album, artist, song: shown.remove(&id)?, heard })).collect();
    Ok(())
}

fn shown(conn: &Connection, ids: impl Iterator<Item = i64>) -> Result<HashMap<i64, serde_json::Value>> {
    let songs = super::queries::get_songs_by_ids(conn, &ids.collect::<Vec<_>>())?;
    Ok(songs.into_iter().filter_map(|song| Some((song["id"].as_i64()?, song))).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: i64 = 86_400;
    /// noon in the middle of a month: the same month wherever the test runs
    const JUNE: i64 = 1_781_524_800;

    /// Songs 1 to 4; 1 and 2 on one album, 4 on none.
    fn library() -> Connection {
        let conn = crate::db::open_memory().unwrap();
        for (id, artist, album) in [(1, "Ash", "North"), (2, "Ash, Moss", "north"), (3, "Moss", "South"), (4, "Tide", "")] {
            conn.execute(
                "INSERT INTO songs (id, title, artist, album, source, created_at, updated_at) VALUES (?1, 'Song ' || ?1, ?2, ?3, 'manual', '', '')",
                params![id, artist, album],
            )
            .unwrap();
        }
        conn
    }

    fn hear(conn: &Connection, song: i64, at: i64, ms: i64, counted: bool) {
        conn.execute(
            "INSERT INTO play_events (song_id, started_at, listened_ms, source) VALUES (?1, ?2, ?3, ?4)",
            params![song, at, ms, (!counted).then_some("uncounted")],
        )
        .unwrap();
    }

    fn ids(songs: &[HeardSong]) -> Vec<i64> {
        songs.iter().map(|one| one.song["id"].as_i64().unwrap()).collect()
    }

    #[test]
    fn nothing_heard_is_an_empty_answer() {
        let back = looking_back(&library(), 0, i64::MAX, Step::Year).unwrap();
        assert_eq!((back.first, back.heard.plays, back.songs, back.when.len()), (None, 0, 0, 0));
    }

    #[test]
    fn songs_by_plays_albums_and_artists_by_time() {
        let conn = library();
        for at in 0..3 {
            hear(&conn, 1, JUNE + at * 600, 100, true);
        }
        hear(&conn, 2, JUNE + 5000, 50, true);
        hear(&conn, 3, JUNE + 6000, 1000, true);
        // skipped after a while: time that was heard, and no play
        hear(&conn, 4, JUNE + 7000, 20, false);
        let back = looking_back(&conn, JUNE - 1, JUNE + DAY, Step::Month).unwrap();
        assert_eq!((back.heard.plays, back.heard.listened_ms, back.songs, back.albums), (5, 1370, 4, 2));
        assert_eq!(ids(&back.top_songs), [1, 3, 2]);
        assert_eq!(back.top_songs[0].heard.plays, 3);
        let albums: Vec<_> = back.top_albums.iter().map(|a| (a.album.as_str(), a.heard.listened_ms, a.song["id"].as_i64().unwrap())).collect();
        assert_eq!(albums, [("South", 1000, 3), ("North", 350, 1)]);
        let credits: Vec<_> = back.credits.iter().map(|c| (c.artist.as_str(), c.heard.listened_ms)).collect();
        assert_eq!(credits, [("Moss", 1000), ("Ash", 300), ("Ash, Moss", 50), ("Tide", 20)]);
        assert_eq!(back.when, [("2026-06".to_string(), 1370)]);
        assert_eq!(back.hours.iter().sum::<i64>(), 1370);
    }

    #[test]
    fn a_stretch_has_its_own_days_and_knows_what_was_new() {
        let conn = library();
        hear(&conn, 1, JUNE - 400 * DAY, 10, true);
        hear(&conn, 1, JUNE, 20, true);
        hear(&conn, 2, JUNE + 2 * DAY, 30, true);
        hear(&conn, 3, JUNE + 40 * DAY, 40, true);
        let june = looking_back(&conn, JUNE - 1, JUNE + 3 * DAY, Step::Day).unwrap();
        assert_eq!(june.first, Some(JUNE - 400 * DAY));
        assert_eq!((june.songs, june.new_songs), (2, 1));
        assert_eq!(june.when.iter().map(|(_, ms)| *ms).collect::<Vec<_>>(), [20, 30]);
        assert_eq!(june.when[0].0.len(), 10);
        let all = looking_back(&conn, 0, i64::MAX, Step::Year).unwrap();
        // with nothing before it, everything would be new
        assert_eq!((all.songs, all.new_songs, all.when.len()), (3, 0, 2));
    }
}
