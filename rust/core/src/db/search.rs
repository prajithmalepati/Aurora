//! What is typed into the search field, and the songs it means, the best first.
//!
//! Every word typed is somewhere in a song's title, artists or album, or begins a word of its genre, its tags or its
//! year. Capitals, accents and signs do not count. Songs whose words have the line that was typed come after those.
//! Only where nothing is found, songs that are written nearly so are: "arjit" is Arijit, "samajavaragamanaa"
//! Samajavaragamana.

mod near;

use std::collections::{HashMap, HashSet};

use anyhow::Result;
use rusqlite::{Connection, Row};
use unicode_normalization::UnicodeNormalization;

use crate::genres;

/// The songs that were meant.
#[derive(Debug, Default, PartialEq)]
pub struct Found {
    /// the best first
    pub ids: Vec<i64>,
    /// nothing is written as it was typed; these are close
    pub near: bool,
    /// the line that has it, of those found by their words
    pub lines: HashMap<i64, String>,
}

/// Small letters without accents, single spaces for everything that is neither a letter nor a digit, none at the ends.
pub(super) fn fold(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut gap = false;
    let mut put = |c: char| {
        if c.is_alphanumeric() || is_sign_of_a_letter(c) {
            if gap && !out.is_empty() {
                out.push(' ');
            }
            gap = false;
            out.push(c);
        } else if !matches!(c, '\'' | '’' | '‘' | '`') {
            // "don't" is one word, "AC/DC" two
            gap = true;
        }
    };
    if text.is_ascii() {
        text.chars().for_each(|c| put(c.to_ascii_lowercase()));
        return out;
    }
    let plain = text.nfkd().filter(|c| !('\u{300}'..='\u{36f}').contains(c)).nfc();
    for c in plain.flat_map(char::to_lowercase) {
        match c {
            'ς' => put('σ'),
            // letters with no accent to take off: ø, ł, ß, æ
            '\u{df}'..='\u{24f}' => any_ascii::any_ascii_char(c).chars().for_each(|c| put(c.to_ascii_lowercase())),
            c => put(c),
        }
    }
    out
}

/// The vowel signs of Indian scripts belong to their letters, and some are no letters of their own.
fn is_sign_of_a_letter(c: char) -> bool {
    ('\u{900}'..='\u{dff}').contains(&c) && !matches!(c, '।' | '॥')
}

/// A song as it is looked through: everything folded.
struct Entry {
    id: i64,
    title: String,
    artists: String,
    album: String,
    /// genre, year and tags
    about: String,
    plays: i64,
}

const ENTRIES: &str = "SELECT s.id, s.title, s.artist, s.artists, s.featured_artists, s.album_artist, s.album, s.genre, s.year, \
    COALESCE((SELECT x.play_count FROM aurora_ext x WHERE x.song_id = s.id), 0) FROM songs s";

impl Entry {
    fn read(row: &Row, tags: &HashMap<i64, String>) -> rusqlite::Result<Entry> {
        let text = |at: usize| -> rusqlite::Result<&str> { Ok(row.get_ref(at)?.as_str_or_null().unwrap_or_default().unwrap_or_default()) };
        let id = row.get(0)?;
        // most songs have their one artist in all four columns
        let mut artists = text(2)?.to_string();
        for at in [3, 4, 5] {
            let more = text(at)?;
            if !more.is_empty() && more != artists && more.trim_matches(['[', ']', '"']) != artists {
                artists.push(' ');
                artists.push_str(more);
            }
        }
        let mut about = text(7)?.to_string();
        // "rock" finds what its shop calls "Рок"
        for genre in genres::split(text(7)?) {
            let one = genres::one_name(genre);
            if !genre.eq_ignore_ascii_case(&one) {
                about.push(' ');
                about.push_str(&one);
            }
        }
        if let Some(year) = row.get::<_, Option<i64>>(8)? {
            about.push_str(&format!(" {year}"));
        }
        if let Some(tags) = tags.get(&id) {
            about.push(' ');
            about.push_str(tags);
        }
        Ok(Entry { id, title: fold(text(1)?), artists: fold(&artists), album: fold(text(6)?), about: fold(&about), plays: row.get(9)? })
    }

    /// How well all the words fit, or None when one of them is nowhere.
    fn fits(&self, typed: &str, words: &[&str]) -> Option<u32> {
        let mut sum = 0;
        for word in words {
            sum += self.has(word)?;
        }
        Some(sum + self.fits_whole(typed))
    }

    /// How well one word fits.
    fn has(&self, word: &str) -> Option<u32> {
        let place = |text: &str, [whole, start, inside]: [u32; 3]| match place_of(text, word) {
            Some(Place::Whole) => whole,
            Some(Place::Start) => start,
            Some(Place::Inside) => inside,
            None => 0,
        };
        let about = match place_of(&self.about, word) {
            Some(Place::Whole) => 4,
            Some(Place::Start) if word.chars().count() > 2 => 3,
            _ => 0,
        };
        let best = place(&self.title, [12, 10, 5]).max(place(&self.artists, [9, 8, 3])).max(place(&self.album, [6, 5, 2])).max(about);
        if best > 0 {
            return Some(best);
        }
        // "acdc" is AC/DC, "buttabomma" Butta Bomma
        let in_one = |text: &str| text.contains(' ') && {
            let text = text.replace(' ', "");
            text == word || word.len() > 3 && text.contains(word)
        };
        (in_one(&self.title) || in_one(&self.artists)).then_some(4)
    }

    fn fits_whole(&self, typed: &str) -> u32 {
        let title = match self.title.strip_prefix(typed) {
            Some("") => 40,
            Some(rest) if rest.starts_with(' ') => 20,
            Some(_) => 1,
            None => 0,
        };
        title.max(if self.artists == typed { 14 } else { 0 })
    }
}

#[derive(Clone, Copy, PartialEq, PartialOrd)]
enum Place {
    Inside,
    Start,
    Whole,
}

/// The best place of a word in a folded text.
fn place_of(text: &str, word: &str) -> Option<Place> {
    let mut best = None;
    for (at, _) in text.match_indices(word) {
        let starts = at == 0 || text.as_bytes()[at - 1] == b' ';
        let ends = text.as_bytes().get(at + word.len()).is_none_or(|next| *next == b' ');
        let place = if starts && ends { return Some(Place::Whole) } else if starts { Place::Start } else { Place::Inside };
        best = best.filter(|was| *was >= place).or(Some(place));
    }
    best
}

/// The songs that `typed` means, among those the filter lets through. None when it holds no letter and no digit.
pub(super) fn find(conn: &Connection, filter: &str, params: &[&dyn rusqlite::ToSql], typed: &str) -> Result<Option<Found>> {
    let typed = fold(typed);
    let words: Vec<&str> = typed.split(' ').filter(|word| !word.is_empty()).collect();
    if words.is_empty() {
        return Ok(None);
    }
    let tags = tags(conn)?;
    let mut stmt = conn.prepare(&format!("{ENTRIES}{filter}"))?;
    let mut found = Vec::new();
    // for as long as nothing is found: reading them is most of the work
    let mut others = Vec::new();
    for entry in stmt.query_map(params, |row| Entry::read(row, &tags))? {
        let entry = entry?;
        if let Some(fit) = entry.fits(&typed, &words) {
            others = Vec::new();
            found.push((fit, entry.plays, entry.title, entry.id));
        } else if found.is_empty() {
            others.push(entry);
        }
    }
    // the better fit, then what is played more, then by name
    found.sort_unstable_by(|a, b| (b.0, b.1).cmp(&(a.0, a.1)).then_with(|| (&a.2, a.3).cmp(&(&b.2, b.3))));
    let mut ids: Vec<i64> = found.into_iter().map(|(.., id)| id).collect();

    let mut lines = HashMap::new();
    if words.len() > 2 || words.len() == 2 && typed.chars().count() > 9 {
        let here: HashSet<i64> = ids.iter().copied().collect();
        for (id, line) in with_line(conn, filter, params, &typed)? {
            if !here.contains(&id) {
                ids.push(id);
                lines.insert(id, line);
            }
        }
    }
    if !ids.is_empty() {
        return Ok(Some(Found { ids, near: false, lines }));
    }
    let ids = near::find(&others, &words);
    Ok(Some(Found { near: !ids.is_empty(), ids, lines }))
}

fn tags(conn: &Connection) -> Result<HashMap<i64, String>> {
    let mut stmt = conn.prepare("SELECT st.song_id, t.name FROM song_tags st JOIN tags t ON t.id = st.tag_id")?;
    let mut rows = stmt.query([])?;
    let mut tags: HashMap<i64, String> = HashMap::new();
    while let Some(row) = rows.next()? {
        let of = tags.entry(row.get(0)?).or_default();
        of.push(' ');
        of.push_str(row.get_ref(1)?.as_str().unwrap_or_default());
    }
    Ok(tags)
}

#[derive(serde::Deserialize)]
struct Timed {
    line: String,
}

/// The songs whose words have what was typed, one after the other, and the line where it begins.
fn with_line(conn: &Connection, filter: &str, params: &[&dyn rusqlite::ToSql], typed: &str) -> Result<Vec<(i64, String)>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT s.id, l.synced, l.plain FROM lyrics_cache l JOIN songs s ON s.id = l.song_id{filter} ORDER BY s.title COLLATE NOCASE, s.id"
    ))?;
    let mut rows = stmt.query(params)?;
    let mut found = Vec::new();
    while let Some(row) = rows.next()? {
        let timed: Vec<Timed> = row.get_ref(1)?.as_str_or_null().ok().flatten().and_then(|json| serde_json::from_str(json).ok()).unwrap_or_default();
        let plain = if timed.is_empty() { row.get_ref(2)?.as_str_or_null().ok().flatten().unwrap_or_default() } else { "" };
        let lines = || timed.iter().map(|timed| timed.line.as_str()).chain(plain.lines());
        let mut whole = String::from(" ");
        let mut begins = Vec::new();
        for line in lines() {
            begins.push(whole.len());
            whole.push_str(&fold(line));
            whole.push(' ');
        }
        // from the start of a word on; the last one may be half typed
        if let Some(at) = whole.find(&format!(" {typed}")) {
            let line = begins.partition_point(|begin| *begin <= at + 1).saturating_sub(1);
            if let Some(line) = lines().nth(line) {
                found.push((row.get(0)?, line.trim().to_string()));
            }
        }
    }
    Ok(found)
}

#[cfg(test)]
mod tests;
