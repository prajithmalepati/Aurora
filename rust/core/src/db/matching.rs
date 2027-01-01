//! Which song of the library a line of a playlist means, and how sure that is.

use std::collections::{HashMap, HashSet};

use anyhow::Result;
use rusqlite::Connection;

use super::path_finder::{PathFinder, file_name, wanted_name};
use super::queries::ImportSong;
use crate::album_name;
use crate::scanner::parse_artists;

/// Seconds between two readings of the length of one recording.
const SAME_S: f64 = 3.0;
/// Up to here it may be another edition of it.
const CLOSE_S: f64 = 15.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) enum Found {
    Certain(i64),
    /// Worth asking about.
    Unsure(i64),
    Nothing,
}

struct Candidate {
    id: i64,
    /// Without the film it is from.
    title: String,
    loose: String,
    artist: String,
    artists: Vec<String>,
    /// Its album, and the film its title says it is from.
    albums: Vec<String>,
    film: Option<String>,
    duration: Option<f64>,
    has_file: bool,
    live: bool,
    gone: bool,
}

/// The songs of the library that a set of lines could mean.
pub(super) struct Matcher {
    songs: HashMap<i64, Candidate>,
    /// By ISRC and by MusicBrainz id; the two do not look alike.
    by_code: HashMap<String, Vec<i64>>,
    by_loose: HashMap<String, Vec<i64>>,
    paths: PathFinder,
}

/// Small letters, single spaces, one sort of apostrophe.
pub(super) fn strict(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for word in text.split_whitespace() {
        if !out.is_empty() {
            out.push(' ');
        }
        for c in word.chars() {
            match c {
                '’' | '‘' | '`' => out.push('\''),
                _ if c.is_ascii() => out.push(c.to_ascii_lowercase()),
                _ => out.extend(c.to_lowercase()),
            }
        }
    }
    out
}

pub(super) fn letters_only(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut gap = false;
    for c in text.chars() {
        if c.is_alphanumeric() {
            if gap && !out.is_empty() {
                out.push(' ');
            }
            gap = false;
            out.push(c);
        } else if c != '\'' {
            gap = true;
        }
    }
    out
}

/// "remastered 2011", "feat. x": says nothing about which song it is. "live" does.
fn is_addition(text: &str, in_brackets: bool) -> bool {
    let mut words = text.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty());
    let first = words.clone().next().unwrap_or_default();
    matches!(first, "feat" | "ft" | "featuring") || (in_brackets && first == "with") || words.any(|w| w.starts_with("remaster"))
}

const QUOTES: [char; 7] = ['"', '“', '”', '„', '«', '»', '\''];

/// A strict title without the film it says the song is from, and that film: `(from "x")`, `[from x]`, `- from "x"`.
pub(super) fn without_film(title: &str) -> (String, Option<String>) {
    let named = |text: &str| Some(letters_only(text)).filter(|film| !film.is_empty());
    let bracket = ["(from ", "[from "].iter().filter_map(|mark| title.find(mark)).min().filter(|at| *at > 0);
    if let Some(open) = bracket {
        let close = if title[open..].starts_with('(') { ')' } else { ']' };
        let inside = open + "(from ".len();
        // a film may have brackets of its own: (from "x (telugu)")
        let quoted = title[inside..].starts_with(QUOTES);
        let end = title[inside..]
            .char_indices()
            .find(|(at, c)| *c == close && (!quoted || title[inside..inside + at].trim_end().ends_with(QUOTES)))
            .map(|(at, _)| inside + at);
        if let Some(end) = end
            && let Some(film) = named(before_bracket(&title[inside..end]))
        {
            return (strict(&format!("{} {}", &title[..open], &title[end + 1..])), Some(film));
        }
    }
    const DASH: &str = " - from ";
    if let Some(at) = title.find(DASH)
        && let Some(film) = title[at + DASH.len()..].strip_prefix(QUOTES)
        && let Some((film, rest)) = film.split_once(QUOTES)
        && let Some(film) = named(before_bracket(film))
    {
        return (strict(&format!("{} {rest}", &title[..at])), Some(film));
    }
    (title.to_string(), None)
}

fn before_bracket(name: &str) -> &str {
    let at = name.find(['(', '[']).filter(|at| *at > 0);
    at.map_or(name, |at| &name[..at])
}

/// A strict title without what [`is_addition`] says and the film it is from, and without signs.
pub(super) fn loose(title: &str) -> String {
    let (title, _) = &without_film(title);
    let mut rest = title.as_str();
    let mut kept = String::with_capacity(title.len());
    while let Some(open) = rest.find(['(', '[']) {
        let close = if rest[open..].starts_with('(') { ')' } else { ']' };
        let Some(end) = rest[open..].find(close).map(|n| open + n) else { break };
        kept.push_str(&rest[..open]);
        if !is_addition(&rest[open + 1..end], true) {
            kept.push_str(&rest[open..end]);
        }
        kept.push(' ');
        rest = &rest[end + 1..];
    }
    kept.push_str(rest);
    if let Some(at) = kept.rfind(" - ").filter(|at| is_addition(&kept[at + 3..], false)) {
        kept.truncate(at);
    }
    if let Some(at) = [" feat. ", " ft. ", " featuring "].iter().filter_map(|w| kept.find(w)).min() {
        kept.truncate(at);
    }
    let plain = letters_only(&kept);
    // a title of signs alone, or of nothing but the addition
    if plain.is_empty() { title.clone() } else { plain }
}

/// The first artist, as the scanner takes it; empty when there is none.
fn artist_key(names: &str) -> String {
    if names.trim().is_empty() {
        return String::new();
    }
    let first = strict(&parse_artists(names).0);
    if first == "unknown artist" { String::new() } else { first }
}

/// Every artist of a song, as [`artist_key`] writes the first one.
pub(super) fn artist_keys(names: &str) -> Vec<String> {
    parse_artists(names).1.iter().map(|name| strict(name)).filter(|name| !name.is_empty() && name != "unknown artist").collect()
}

/// "Harbor (Deluxe Edition)" and "Harbor - Original Motion Picture Soundtrack" are the album "Harbor".
fn album_key(name: Option<&str>) -> String {
    let name = strict(name.unwrap_or_default());
    let name = before_bracket(&name);
    let said = [" original motion picture soundtrack", " original soundtrack"].iter().filter_map(|words| name.find(words)).min();
    letters_only(&name[..said.filter(|at| *at > 0).unwrap_or(name.len())])
}

/// What a song's album is called, and the films its album's name and its strict title say it is from.
pub(super) fn albums_of(title: &str, album: Option<&str>) -> Vec<String> {
    let mut albums = vec![album_key(album), album_key(album.map(album_name::shown).as_deref())];
    albums.extend(without_film(title).1);
    albums.retain(|name| !name.is_empty());
    albums.dedup();
    albums
}

/// Whether the title or the album says that it was played before people: a recording of its own, though its title may be the same.
pub(super) fn is_live(title: &str, album: Option<&str>) -> bool {
    [title, &strict(album.unwrap_or_default())].iter().any(|text| {
        let words: Vec<&str> = text.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect();
        // "Live Through This" and "Live and Let Die" are names
        words.contains(&"unplugged")
            || (words.len() > 1 && words.last() == Some(&"live"))
            || words.windows(2).any(|w| w[0] == "live" && matches!(w[1], "at" | "in" | "from" | "on" | "session" | "sessions" | "version"))
            || ["(live", "[live"].iter().any(|mark| text.contains(mark))
    })
}

fn known(duration: Option<f64>) -> Option<f64> {
    duration.filter(|d| *d > 0.0)
}

pub(super) fn apart(a: Option<f64>, b: Option<f64>) -> Option<f64> {
    known(a).zip(known(b)).map(|(a, b)| (a - b).abs())
}

/// An unknown length is no reason against a song.
fn within(a: Option<f64>, b: Option<f64>, most: f64) -> bool {
    apart(a, b).is_none_or(|d| d <= most)
}

/// Whether the line was given its file's name for want of a title.
fn is_file_name(title: &str, line: &str) -> bool {
    let Some(name) = wanted_name(line).map(|n| strict(&n)) else { return false };
    name == title || name.rsplit_once('.').is_some_and(|(stem, _)| stem == title)
}

/// Whether the line's own words fit a song its path leads to; None where it has none.
fn words_fit(line: &ImportSong, song: &Candidate) -> Option<bool> {
    let title = strict(&line.title);
    if title.is_empty() || line.file_path.as_deref().is_some_and(|p| is_file_name(&title, p)) {
        return None;
    }
    let artist = artist_key(&line.artist);
    let named = loose(&title) == song.loose && (artist.is_empty() || song.artist.is_empty() || artist == song.artist);
    // a title with " - " in it and no artist reads like both
    let whole = || loose(&strict(&format!("{} - {}", line.artist, line.title))) == song.loose;
    Some((named || whole()) && within(line.duration, song.duration, SAME_S))
}

fn shared(a: &[String], b: &[String]) -> bool {
    a.iter().any(|name| b.contains(name))
}

/// The best of songs that are all the same to the line: there, on its album, a file where it had one, the closest length.
fn best<'a>(songs: &[&'a Candidate], line: &ImportSong) -> Option<&'a Candidate> {
    let albums = albums_of(&strict(&line.title), line.album.as_deref());
    let key = |c: &Candidate| {
        let ms = apart(line.duration, c.duration).map_or(0, |d| (d * 1000.0) as i64);
        (c.gone, !shared(&c.albums, &albums), c.has_file != line.file_path.is_some(), ms, c.id)
    };
    songs.iter().copied().min_by_key(|c| key(c))
}

impl Matcher {
    /// One walk through the library, which keeps only what could be meant.
    pub(super) fn new(conn: &Connection, lines: &[ImportSong]) -> Result<Self> {
        Self::among(conn, lines, "")
    }

    /// Without the songs of add-ons.
    pub(super) fn of_files(conn: &Connection, lines: &[ImportSong]) -> Result<Self> {
        Self::among(conn, lines, "AND source NOT LIKE 'addon:%'")
    }

    fn among(conn: &Connection, lines: &[ImportSong], only: &str) -> Result<Self> {
        let codes: HashSet<&str> = lines.iter().flat_map(|l| [l.isrc.as_deref(), l.mbid.as_deref()]).flatten().collect();
        let titles: HashSet<String> = lines.iter().map(|l| loose(&strict(&l.title))).filter(|t| !t.is_empty()).collect();
        let names: HashSet<String> = lines.iter().filter_map(|l| wanted_name(l.file_path.as_deref()?)).collect();

        let mut found =
            Matcher { songs: HashMap::new(), by_code: HashMap::new(), by_loose: HashMap::new(), paths: PathFinder::default() };
        let mut stmt = conn.prepare(&format!(
            "SELECT id, title, artist, COALESCE(album_tag, album), duration, file_path, isrc, mbid, missing_since IS NOT NULL FROM songs \
             WHERE source <> 'server:0' {only} ORDER BY id"
        ))?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let id: i64 = r.get(0)?;
            let written = strict(&r.get::<_, Option<String>>(1)?.unwrap_or_default());
            let loose = loose(&written);
            let path = r.get::<_, Option<String>>(5)?.filter(|p| !p.is_empty());
            let own_codes: [Option<String>; 2] = [r.get(6)?, r.get(7)?];
            let own_codes: Vec<String> = own_codes.into_iter().flatten().filter(|c| codes.contains(c.as_str())).collect();
            let titled = titles.contains(&loose);
            let named = path.as_deref().filter(|p| names.contains(&file_name(p)));
            if !titled && named.is_none() && own_codes.is_empty() {
                continue;
            }
            if let Some(path) = named {
                found.paths.add(id, path);
            }
            if titled {
                found.by_loose.entry(loose.clone()).or_default().push(id);
            }
            for code in own_codes {
                found.by_code.entry(code).or_default().push(id);
            }
            let album = r.get::<_, Option<String>>(3)?;
            let names = r.get::<_, Option<String>>(2)?.unwrap_or_default();
            let (title, film) = without_film(&written);
            let song = Candidate {
                id,
                live: is_live(&title, album.as_deref()),
                title,
                loose,
                artist: artist_key(&names),
                artists: artist_keys(&names),
                albums: albums_of(&written, album.as_deref()),
                film,
                duration: r.get(4)?,
                has_file: path.is_some(),
                gone: r.get(8)?,
            };
            found.songs.insert(id, song);
        }
        Ok(found)
    }

    /// `refused`: songs the user said it is not. `taken`: songs the playlist has. `new_list`: the list is being brought in,
    /// and what its paths lead to in the library as it stands is what it means; a file that comes later has to show more.
    pub(super) fn find(&self, line: &ImportSong, refused: &[i64], taken: &HashSet<i64>, new_list: bool) -> Found {
        let mut unsure = Found::Nothing;
        for found in [self.by_code(line, refused), self.by_path(line, new_list), self.by_words(line, refused, taken)] {
            match found {
                Found::Certain(id) if !refused.contains(&id) => return found,
                Found::Unsure(id) if unsure == Found::Nothing && !refused.contains(&id) && !taken.contains(&id) => unsure = found,
                _ => {}
            }
        }
        unsure
    }

    fn those<'a>(&'a self, ids: Option<&'a Vec<i64>>, refused: &'a [i64]) -> impl Iterator<Item = &'a Candidate> {
        ids.into_iter().flatten().filter(move |id| !refused.contains(id)).filter_map(move |id| self.songs.get(id))
    }

    /// By the id of the recording. Where songs of several titles carry it, the title has to say which.
    fn by_code(&self, line: &ImportSong, refused: &[i64]) -> Found {
        for code in [&line.mbid, &line.isrc].into_iter().flatten() {
            let songs: Vec<&Candidate> = self.those(self.by_code.get(code), refused).collect();
            let title = loose(&strict(&line.title));
            let titled: Vec<&Candidate> = songs.iter().copied().filter(|c| c.loose == title).collect();
            let one_title = songs.windows(2).all(|w| w[0].loose == w[1].loose);
            if let Some(song) = best(if one_title { &songs } else { &titled }, line) {
                return Found::Certain(song.id);
            }
            if let Some(song) = best(&songs, line) {
                return Found::Unsure(song.id);
            }
        }
        Found::Nothing
    }

    pub(super) fn by_path(&self, line: &ImportSong, new_list: bool) -> Found {
        let Some(hit) = line.file_path.as_deref().and_then(|p| self.paths.find(p)) else { return Found::Nothing };
        if let ([only], true) = (&hit.ids[..], hit.whole) {
            return Found::Certain(*only);
        }
        let fits = |id: &i64| self.songs.get(id).and_then(|song| words_fit(line, song));
        if let [only] = hit.ids[..] {
            let folder_too = hit.agreeing >= 2;
            let sure = match fits(&only) {
                Some(true) => true,
                Some(false) => new_list && folder_too,
                None => new_list || folder_too,
            };
            return if sure { Found::Certain(only) } else { Found::Unsure(only) };
        }
        let fitting: Vec<i64> = hit.ids.iter().copied().filter(|id| fits(id) == Some(true)).collect();
        match fitting[..] {
            [only] => Found::Certain(only),
            _ => Found::Nothing,
        }
    }

    fn by_words(&self, line: &ImportSong, refused: &[i64], taken: &HashSet<i64>) -> Found {
        let written = strict(&line.title);
        if written.is_empty() {
            return Found::Nothing;
        }
        let (title, film) = without_film(&written);
        let artist = artist_key(&line.artist);
        let artists = artist_keys(&line.artist);
        let albums = albums_of(&written, line.album.as_deref());
        let on_album = |c: &Candidate| shared(&c.albums, &albums);
        // of a film's song one list names the singer first, another the composer
        let of_film = |c: &Candidate| on_album(c) && apart(c.duration, line.duration).is_some_and(|d| d <= SAME_S);
        let alike: Vec<&Candidate> = self
            .those(self.by_loose.get(&loose(&written)), refused)
            .filter(|c| c.film.is_none() || film.is_none() || c.film == film)
            .filter(|c| artist.is_empty() || c.artist == artist || of_film(c))
            .collect();

        let mut same: Vec<&Candidate> = alike
            .iter()
            .copied()
            .filter(|c| c.title == title && within(c.duration, line.duration, SAME_S))
            .filter(|c| c.artist == artist || shared(&c.artists, &artists))
            .collect();
        if same.iter().any(|c| on_album(c)) {
            same.retain(|c| on_album(c));
        }
        let live = is_live(&title, line.album.as_deref());
        same.retain(|c| c.live == live || on_album(c));
        let measured = known(line.duration).is_some();
        // an album's "Intro" is not that of another album, unless the length or the album speaks for it
        let clear = same.len() == 1 || (measured && same.windows(2).all(|w| w[0].albums == w[1].albums));
        if let Some(song) = best(&same, line).filter(|_| clear && (measured || !artist.is_empty())) {
            // the song stands in the list already, for its own line
            let of_another = taken.contains(&song.id) && !albums.is_empty() && !song.albums.is_empty() && !on_album(song);
            if !of_another {
                return Found::Certain(song.id);
            }
        }

        let near: Vec<&Candidate> =
            alike.into_iter().filter(|c| !taken.contains(&c.id) && within(c.duration, line.duration, CLOSE_S)).collect();
        best(&near, line).map_or(Found::Nothing, |song| Found::Unsure(song.id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HARBOR: &str = "Harbor";

    /// (id, title, artist, album, seconds)
    fn library(songs: &[(i64, &str, &str, &str, i64)]) -> Connection {
        let conn = crate::db::open_memory().unwrap();
        for (id, title, artist, album, seconds) in songs {
            conn.execute(
                "INSERT INTO songs (id, title, artist, album, duration, file_path, source, created_at, updated_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, '/m/' || ?4 || '/' || ?1 || '.flac', 'local_scan', 'x', 'x')",
                rusqlite::params![id, title, artist, album, seconds],
            )
            .unwrap();
        }
        conn
    }

    fn line(title: &str, artist: &str, album: Option<&str>, duration: Option<f64>) -> ImportSong {
        ImportSong { title: title.into(), artist: artist.into(), album: album.map(Into::into), duration, ..ImportSong::default() }
    }

    fn found(conn: &Connection, line: &ImportSong) -> Found {
        Matcher::new(conn, std::slice::from_ref(line)).unwrap().find(line, &[], &HashSet::new(), false)
    }

    #[test]
    fn additions_are_not_part_of_a_title() {
        for title in [
            "Paper Boats",
            "Paper Boats (Remastered 2011)",
            "Paper Boats [2011 Remaster]",
            "Paper Boats - Remastered 2011",
            "Paper Boats - 2011 Remaster",
            "Paper Boats (feat. Someone) - Remastered",
            "Paper Boats feat. Someone",
            "Paper Boats (with Someone)",
            "PAPER  BOATS!",
        ] {
            assert_eq!(loose(&strict(title)), "paper boats", "{title}");
        }
        for (title, plain) in [
            ("Paper Boats (Live)", "paper boats live"),
            ("Paper Boats - Acoustic", "paper boats acoustic"),
            ("(What) Now", "what now"),
            ("Open (never closed", "open never closed"),
            ("?!", "?!"),
            ("Don’t", "dont"),
            ("夜の(港)", "夜の 港"),
        ] {
            assert_eq!(loose(&strict(title)), plain, "{title}");
        }
    }

    #[test]
    fn the_same_title_artist_and_length_are_certain() {
        let conn = library(&[(1, "Paper Boats", "Mira Vale", HARBOR, 215)]);
        for wanted in [
            line("paper  boats", "MIRA VALE", None, Some(218.0)),
            line("Paper Boats", "Mira Vale, The Lanterns", Some("Elsewhere"), Some(212.0)),
            line("Paper Boats", "Mira Vale", None, None),
        ] {
            assert_eq!(found(&conn, &wanted), Found::Certain(1), "{wanted:?}");
        }
    }

    #[test]
    fn additions_a_few_seconds_and_no_artist_are_unsure() {
        let conn = library(&[(1, "Paper Boats", "Mira Vale", HARBOR, 215)]);
        for wanted in [
            line("Paper Boats (Remastered 2011)", "Mira Vale", None, Some(215.0)),
            line("Paper Boats (feat. X)", "Mira Vale", None, None),
            line("Paper Boats", "Mira Vale", None, Some(219.0)),
            line("Paper Boats", "Mira Vale", None, Some(230.0)),
            line("Paper Boats", "", None, Some(215.0)),
        ] {
            assert_eq!(found(&conn, &wanted), Found::Unsure(1), "{wanted:?}");
        }
        for wanted in [
            line("Paper Boats", "Mira Vale", None, Some(231.0)),
            line("Paper Boats", "Other", None, Some(215.0)),
            line("Paper Boats (Live)", "Mira Vale", None, Some(215.0)),
            line("", "Mira Vale", None, Some(215.0)),
        ] {
            assert_eq!(found(&conn, &wanted), Found::Nothing, "{wanted:?}");
        }
    }

    #[test]
    fn a_concert_is_not_the_song_of_the_studio() {
        let studio = (1, "Paper Boats", "Mira Vale", HARBOR, 215);
        let concert = (2, "Paper Boats", "Mira Vale", "Live in Oslo", 216);
        let conn = library(&[concert]);
        for wanted in [
            line("Paper Boats", "Mira Vale", None, Some(215.0)),
            line("Paper Boats", "Mira Vale", Some(HARBOR), None),
        ] {
            assert_eq!(found(&conn, &wanted), Found::Unsure(2), "{wanted:?}");
        }
        assert_eq!(found(&conn, &line("Paper Boats", "Mira Vale", Some("Live in Oslo"), None)), Found::Certain(2));
        assert_eq!(found(&conn, &line("Paper Boats", "Mira Vale", Some("Unplugged"), Some(215.0))), Found::Certain(2));
        assert_eq!(found(&library(&[studio]), &line("Paper Boats", "Mira Vale", Some("Unplugged"), None)), Found::Unsure(1));
        assert_eq!(found(&library(&[studio]), &line("Paper Boats - Live", "Mira Vale", None, None)), Found::Nothing);
        assert_eq!(found(&library(&[studio, concert]), &line("Paper Boats", "Mira Vale", None, Some(215.0))), Found::Certain(1));
        for name in ["Live Through This", "Live and Let Die", "Live", "Alive", "The Lives of Others"] {
            assert!(!is_live("x", Some(name)), "{name}");
        }
        for name in ["Harbor (Live)", "Harbor [Live 2011]", "Harbor - Live", "MTV Unplugged", "Tides Live at the Pier"] {
            assert!(is_live("x", Some(name)), "{name}");
        }
    }

    #[test]
    fn one_title_by_two_artists_and_words_in_other_scripts() {
        let conn = library(&[
            (1, "夜の港", "ミラ・ヴェイル", "港", 200),
            (2, "Ночной порт", "Мира", "Порт", 201),
            (3, "夜の港", "灯台", "灯", 200),
            (4, "Été (feat. Ondine)", "Mira Vale", HARBOR, 180),
        ]);
        assert_eq!(found(&conn, &line("夜の港", "ミラ・ヴェイル", None, Some(200.0))), Found::Certain(1));
        assert_eq!(found(&conn, &line("夜の港", "灯台", None, None)), Found::Certain(3));
        assert_eq!(found(&conn, &line("夜の港", "だれか", None, Some(200.0))), Found::Nothing);
        assert_eq!(found(&conn, &line("夜の港 - Live", "灯台", None, None)), Found::Nothing);
        assert_eq!(found(&conn, &line("НОЧНОЙ ПОРТ", "мира", None, Some(200.0))), Found::Certain(2));
        assert_eq!(found(&conn, &line("été", "Mira Vale, Ondine", None, Some(180.0))), Found::Unsure(4));
        // letters of another script are never guessed
        assert_eq!(found(&conn, &line("Yoru no Minato", "Mira Vale", None, Some(200.0))), Found::Nothing);
    }

    #[test]
    fn of_two_alike_the_album_says_which_or_nobody_does() {
        let conn = library(&[(1, "Intro", "Mira Vale", HARBOR, 60), (2, "Intro", "Mira Vale", "Tides", 61)]);
        assert_eq!(found(&conn, &line("Intro", "Mira Vale", Some("Tides (Deluxe)"), None)), Found::Certain(2));
        assert_eq!(found(&conn, &line("Intro", "Mira Vale", None, Some(61.0))), Found::Unsure(2));
        assert_eq!(found(&conn, &line("Intro", "Mira Vale", Some("Third"), Some(60.0))), Found::Unsure(1));
    }

    #[test]
    fn a_recording_id_is_certain_whatever_the_words() {
        let conn = library(&[(1, "Paper Boats", "Mira Vale", HARBOR, 215), (2, "Low Tide", "Mira Vale", HARBOR, 100)]);
        conn.execute_batch("UPDATE songs SET isrc = 'USABC1100001', mbid = 'm' || id").unwrap();
        let by = |isrc: Option<&str>, mbid: Option<&str>, title: &str| {
            let words = line(title, "X", None, None);
            found(&conn, &ImportSong { isrc: isrc.map(Into::into), mbid: mbid.map(Into::into), ..words })
        };
        assert_eq!(by(None, Some("m2"), "Other"), Found::Certain(2));
        // two songs under one ISRC: a mistake in their tags
        assert_eq!(by(Some("USABC1100001"), None, "Low Tide"), Found::Certain(2));
        assert_eq!(by(Some("USABC1100001"), None, "Other"), Found::Unsure(1));
        assert_eq!(by(Some("USABC1100009"), None, "Other"), Found::Nothing);
    }

    #[test]
    fn a_file_that_comes_later_needs_more_than_its_name() {
        let conn = library(&[(7, "Low Tide", "Mira Vale", HARBOR, 100)]);
        let at = |path: &str, title: &str| ImportSong { file_path: Some(path.into()), ..line(title, "", None, None) };
        assert_eq!(found(&conn, &at(r"D:\Old\Harbor\7.flac", "")), Found::Certain(7));
        assert_eq!(found(&conn, &at("Other/7.flac", "")), Found::Unsure(7));
        assert_eq!(found(&conn, &at("Other/7.flac", "7")), Found::Unsure(7), "its title is only the file's name");
        assert_eq!(found(&conn, &at("Other/7.flac", "Low Tide")), Found::Certain(7));
        assert_eq!(found(&conn, &at("Harbor/7.flac", "Another Song")), Found::Unsure(7));
        let new_list = |l: ImportSong| Matcher::new(&conn, std::slice::from_ref(&l)).unwrap().find(&l, &[], &HashSet::new(), true);
        assert_eq!(new_list(at("7.flac", "")), Found::Certain(7));
        assert_eq!(new_list(at("7.flac", "Another Song")), Found::Unsure(7));
    }

    #[test]
    fn the_film_a_song_is_from_is_not_part_of_its_title() {
        for (title, plain, film) in [
            (r#"Paper Boats (From "Harbor")"#, "paper boats", Some("harbor")),
            (r#"Paper Boats - From "Harbor""#, "paper boats", Some("harbor")),
            ("Paper Boats [From Harbor]", "paper boats", Some("harbor")),
            ("Paper Boats (From “Harbor (Telugu)”)", "paper boats", Some("harbor")),
            (r#"Paper Boats (From "Harbor") (Live)"#, "paper boats (live)", Some("harbor")),
            ("Paper Boats - From Here", "paper boats - from here", None),
            ("Far From Home", "far from home", None),
            ("(From Afar)", "(from afar)", None),
            ("Paper Boats (From", "paper boats (from", None),
        ] {
            assert_eq!(without_film(&strict(title)), (plain.to_string(), film.map(Into::into)), "{title}");
        }
        for album in ["Harbor (Original Motion Picture Soundtrack)", "Harbor - Original Soundtrack", "Harbor (Telugu)", "HARBOR"] {
            assert_eq!(album_key(Some(album)), "harbor", "{album}");
        }
        let conn = library(&[(1, "Paper Boats", "Mira Vale", HARBOR, 215), (2, r#"Low Tide (From "Harbor")"#, "Mira Vale", "Best", 100)]);
        assert_eq!(found(&conn, &line(r#"Paper Boats (From "Harbor")"#, "Mira Vale", Some("Best"), Some(215.0))), Found::Certain(1));
        assert_eq!(found(&conn, &line("Low Tide", "Mira Vale", Some(HARBOR), Some(100.0))), Found::Certain(2));
        assert_eq!(albums_of("low tide", Some(r#"Low Tide (From "Harbor") - Single"#)), ["low tide", "harbor"]);
        assert_eq!(found(&conn, &line(r#"Low Tide (From "Tides")"#, "Mira Vale", None, Some(100.0))), Found::Nothing);
    }

    #[test]
    fn a_song_of_a_film_is_found_whichever_of_its_people_stands_first() {
        let conn = library(&[(1, "Paper Boats", "Oro Lind, Mira Vale", HARBOR, 215)]);
        let by = |artist: &str, album: &str, seconds| found(&conn, &line("Paper Boats", artist, Some(album), seconds));
        assert_eq!(by("Mira Vale, Oro Lind", HARBOR, Some(217.0)), Found::Certain(1));
        assert_eq!(by("Fen Harker", HARBOR, Some(217.0)), Found::Unsure(1), "nobody they both name");
        for (artist, album, seconds) in [("Mira Vale", "Best", Some(217.0)), ("Mira Vale", HARBOR, None), ("Mira Vale", HARBOR, Some(219.0))] {
            assert_eq!(by(artist, album, seconds), Found::Nothing, "{artist}, {album}, {seconds:?}");
        }
    }

    #[test]
    fn a_refused_song_is_not_named_again_and_a_taken_one_not_offered() {
        let conn = library(&[(1, "Paper Boats", "Mira Vale", HARBOR, 215), (2, "Paper Boats", "Mira Vale", "Best", 225)]);
        let wanted = line("Paper Boats (Remastered)", "Mira Vale", Some(HARBOR), Some(215.0));
        let matcher = Matcher::new(&conn, std::slice::from_ref(&wanted)).unwrap();
        assert_eq!(matcher.find(&wanted, &[], &HashSet::new(), false), Found::Unsure(1));
        assert_eq!(matcher.find(&wanted, &[1], &HashSet::new(), false), Found::Unsure(2));
        assert_eq!(matcher.find(&wanted, &[1], &HashSet::from([2]), false), Found::Nothing);
    }
}
