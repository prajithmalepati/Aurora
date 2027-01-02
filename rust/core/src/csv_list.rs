//! Playlists as tables (CSV), known by the names of their columns and not by who wrote them.

use crate::db::queries::Facts;
use crate::m3u::{MAX_LINES, text};
use crate::recording;

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Entry {
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    /// Seconds.
    pub duration: Option<f64>,
    pub isrc: Option<String>,
    pub mbid: Option<String>,
    pub facts: Facts,
}

#[derive(Debug, PartialEq, thiserror::Error)]
pub enum Error {
    #[error("Aurora found no column with the song titles in this list.")]
    NoTitles,
    #[error("This list is damaged: a quotation mark in it is never closed.")]
    OpenQuote,
    #[error("This playlist is too long.")]
    TooLong,
}

/// Names in small letters without spaces and signs; of several columns the one named first here is taken.
const TITLE: &[&str] = &["trackname", "title", "songname", "songtitle", "tracktitle", "song", "name", "track"];
const ARTIST: &[&str] = &["artistnames", "artistname", "artist", "artists", "trackartist", "songartist", "performer"];
const ALBUM: &[&str] = &["albumname", "album", "albumtitle", "release", "releasename"];
const LENGTH: &[&str] = &[
    "trackdurationms", "durationms", "lengthms", "duration", "trackduration", "length", "tracklength", "time", "durations",
    "durationseconds", "lengthseconds", "seconds",
];
const ISRC: &[&str] = &["isrc", "trackisrc", "isrccode"];
const MBID: &[&str] = &[
    "musicbrainzid", "musicbrainzrecordingid", "musicbrainztrackid", "recordingmbid", "mbid", "recordingid",
];
const ALBUM_ARTIST: &[&str] = &["albumartistnames", "albumartistname", "albumartist", "albumartists"];
const RELEASED: &[&str] = &["albumreleasedate", "releasedate", "releaseyear", "year", "date"];
const DISC: &[&str] = &["discnumber", "disc"];
const TRACK: &[&str] = &["tracknumber", "albumtracknumber"];

struct Columns {
    title: usize,
    artist: Option<usize>,
    album: Option<usize>,
    length: Option<usize>,
    isrc: Option<usize>,
    mbid: Option<usize>,
    album_artist: Option<usize>,
    released: Option<usize>,
    disc: Option<usize>,
    track: Option<usize>,
    in_ms: bool,
}

impl Columns {
    fn of(heading: &[String]) -> Option<Self> {
        let names: Vec<String> =
            heading.iter().map(|h| h.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase()).collect();
        let at = |known: &[&str]| known.iter().find_map(|k| names.iter().position(|n| n == k));
        let length = at(LENGTH);
        Some(Columns {
            title: at(TITLE)?,
            artist: at(ARTIST),
            album: at(ALBUM),
            length,
            isrc: at(ISRC),
            mbid: at(MBID),
            album_artist: at(ALBUM_ARTIST),
            released: at(RELEASED),
            disc: at(DISC),
            track: at(TRACK),
            in_ms: length.is_some_and(|i| names[i].ends_with("ms")),
        })
    }

    fn count(&self) -> usize {
        1 + [self.artist, self.album, self.length, self.isrc, self.mbid].iter().flatten().count()
    }
}

/// Records of fields. Quotes hold separators and line breaks; a doubled quote stands for one.
fn records(text: &str, separator: char, most: usize) -> Result<Vec<Vec<String>>, Error> {
    let mut records = Vec::new();
    let mut record: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut quoted = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if quoted {
            match c {
                '"' if chars.peek() == Some(&'"') => {
                    chars.next();
                    field.push('"');
                }
                '"' => quoted = false,
                _ => field.push(c),
            }
        } else if c == '"' && field.is_empty() {
            quoted = true;
        } else if c == separator {
            record.push(std::mem::take(&mut field));
        } else if c == '\n' || c == '\r' {
            record.push(std::mem::take(&mut field));
            // an empty line, or the second half of a line end
            if record.iter().any(|f| !f.is_empty()) {
                records.push(std::mem::take(&mut record));
                if records.len() >= most {
                    return Ok(records);
                }
            }
            record.clear();
        } else {
            field.push(c);
        }
    }
    if quoted {
        return Err(Error::OpenQuote);
    }
    record.push(field);
    if record.iter().any(|f| !f.is_empty()) {
        records.push(record);
    }
    Ok(records)
}

/// The separator that finds the most columns in the first line.
fn separator(text: &str) -> Option<char> {
    let found = [',', ';', '\t'].into_iter().filter_map(|s| {
        let heading = records(text, s, 1).ok()?;
        Some((Columns::of(heading.first()?)?.count(), s))
    });
    // the first of equals: a list with one column has no separator
    found.reduce(|best, next| if next.0 > best.0 { next } else { best }).map(|(_, s)| s)
}

/// `3:45`, `1:02:03`, or a number.
pub fn length(value: &str) -> Option<f64> {
    let value = value.trim().replace(',', ".");
    let seconds = value.split(':').try_fold(0.0, |sum, part| Some(sum * 60.0 + part.trim().parse::<f64>().ok()?))?;
    (seconds.is_finite() && seconds > 0.0).then_some(seconds)
}

/// Whether the plain numbers of a column that does not say it are milliseconds: no list is made of songs of three hours.
fn looks_like_ms(values: &[&str]) -> bool {
    let numbers: Vec<f64> = values.iter().filter(|v| !v.contains(':')).filter_map(|v| length(v)).collect();
    numbers.iter().filter(|n| **n >= 10_000.0).count() * 2 > numbers.len()
}

/// The year of "2011-03-04", "2011", or "04.03.2011".
fn year(date: &str) -> Option<i64> {
    date.split(|c: char| !c.is_ascii_digit()).filter(|part| part.len() == 4).find_map(|part| part.parse().ok()).filter(|y| *y > 1000)
}

pub fn read(bytes: &[u8]) -> Result<Vec<Entry>, Error> {
    let whole = text(bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes));
    // Excel's own first line
    let body = match whole.split_once('\n') {
        Some((first, rest)) if first.trim_end_matches('\r').len() == 5 && first.to_ascii_lowercase().starts_with("sep=") => rest,
        _ => &whole[..],
    };
    let separator = separator(body).ok_or(Error::NoTitles)?;
    let table = records(body, separator, MAX_LINES + 2)?;
    if table.len() > MAX_LINES + 1 {
        return Err(Error::TooLong);
    }
    let (heading, rows) = table.split_first().ok_or(Error::NoTitles)?;
    let columns = Columns::of(heading).ok_or(Error::NoTitles)?;
    let cell = |row: &[String], at: Option<usize>| -> String {
        restored(at.and_then(|i| row.get(i)).map(|v| v.trim()).unwrap_or_default())
    };
    // some lists write the comma between two artists as "\,"
    let artists = |row: &[String], at: Option<usize>| cell(row, at).replace("\\,", ",");
    let lengths: Vec<&str> = rows.iter().filter_map(|r| r.get(columns.length?)).map(|v| v.trim()).collect();
    let in_ms = columns.in_ms || looks_like_ms(&lengths);

    let entries = rows.iter().filter_map(|row| {
        let isrc = recording::isrc(&cell(row, columns.isrc));
        let title = Some(cell(row, Some(columns.title))).filter(|t| !t.is_empty()).or_else(|| isrc.clone())?;
        let shown = cell(row, columns.length);
        let duration = length(&shown).map(|n| if in_ms && !shown.contains(':') { n / 1000.0 } else { n });
        Some(Entry {
            title,
            artist: artists(row, columns.artist),
            album: Some(cell(row, columns.album)).filter(|a| !a.is_empty()),
            duration,
            isrc,
            mbid: recording::mbid(&cell(row, columns.mbid)),
            facts: Facts {
                album_artist: Some(artists(row, columns.album_artist)).filter(|a| !a.is_empty()),
                year: year(&cell(row, columns.released)),
                disc: cell(row, columns.disc).parse().ok().filter(|n| *n > 0),
                track: cell(row, columns.track).parse().ok().filter(|n| *n > 0),
            },
        })
    });
    Ok(entries.collect())
}

const SIGNS: [char; 4] = ['=', '+', '-', '@'];

/// "=", "+44" and "@ Home" are only titles.
fn is_plain(text: &str) -> bool {
    text.strip_prefix(SIGNS).unwrap_or(text).chars().all(|c| c.is_alphanumeric() || c == ' ')
}

fn starts_formula(piece: &str) -> bool {
    piece.trim_start_matches(|c: char| c == '"' || c.is_whitespace()).starts_with(SIGNS)
}

/// Every piece that could stand in a cell of its own: some programs split at `;` or a tab whatever the quotes say.
fn each_piece(text: &str, change: impl Fn(&str) -> String) -> String {
    text.split_inclusive([';', '\t', '\n', '\r']).map(change).collect()
}

/// A single quote before what a spreadsheet could run makes it text.
fn defused(text: &str) -> String {
    if is_plain(text) {
        return text.to_string();
    }
    each_piece(text, |piece| if starts_formula(piece) { format!("'{piece}") } else { piece.to_string() })
}

fn restored(text: &str) -> String {
    let before = each_piece(text, |piece| piece.strip_prefix('\'').filter(|p| starts_formula(p)).unwrap_or(piece).to_string());
    // a plain text got no quote from Aurora
    if is_plain(&before) { text.to_string() } else { before }
}

fn quoted(value: &str) -> String {
    format!("\"{}\"", defused(value).replace('"', "\"\""))
}

/// A table that [`read`] and the usual programs understand; the mark at its start tells Excel that it is UTF-8.
pub fn write(entries: &[Entry]) -> String {
    let mut out = String::from("\u{FEFF}Title,Artist,Album,Length,ISRC,MusicBrainz ID\r\n");
    for e in entries {
        let length = e.duration.map_or_else(String::new, |d| {
            let d = d.round() as i64;
            format!("{}:{:02}", d / 60, d % 60)
        });
        let cells = [
            quoted(&e.title),
            quoted(&e.artist),
            quoted(e.album.as_deref().unwrap_or_default()),
            length,
            e.isrc.clone().unwrap_or_default(),
            e.mbid.clone().unwrap_or_default(),
        ];
        out.push_str(&cells.join(","));
        out.push_str("\r\n");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(title: &str, artist: &str, album: &str, duration: Option<f64>, isrc: &str) -> Entry {
        Entry {
            title: title.into(),
            artist: artist.into(),
            album: Some(album.to_string()).filter(|a| !a.is_empty()),
            duration,
            isrc: Some(isrc.to_string()).filter(|i| !i.is_empty()),
            ..Default::default()
        }
    }

    #[test]
    fn exportify() {
        let file = "\u{FEFF}\"Track URI\",\"Track Name\",\"Artist URI(s)\",\"Artist Name(s)\",\"Album URI\",\"Album Name\",\"Album Artist Name(s)\",\"Album Release Date\",\"Disc Number\",\"Track Number\",\"Track Duration (ms)\",\"ISRC\",\"Added At\"\n\
            \"spotify:track:1\",\"Paper Boats - Remastered 2011\",\"x\",\"Mira Vale,The Lanterns\",\"y\",\"Harbor, Night\",\"Mira Vale\",\"2011-03-04\",\"1\",\"3\",\"215906\",\"USABC1100001\",\"2024-01-01\"\n\
            \"spotify:track:2\",\"Say \"\"Yes\"\"\",\"x\",\"Mira Vale\",\"y\",\"Harbor, Night\",\"\",\"0000\",\"0\",\"4\",\"5000\",\"\",\"2024-01-01\"\n";
        let told = Facts { album_artist: Some("Mira Vale".into()), year: Some(2011), disc: Some(1), track: Some(3) };
        assert_eq!(
            read(file.as_bytes()).unwrap(),
            [
                Entry { facts: told, ..entry("Paper Boats - Remastered 2011", "Mira Vale,The Lanterns", "Harbor, Night", Some(215.906), "USABC1100001") },
                Entry { facts: Facts { track: Some(4), ..Facts::default() }, ..entry("Say \"Yes\"", "Mira Vale", "Harbor, Night", Some(5.0), "") },
            ]
        );
    }

    #[test]
    fn a_date_says_its_year_however_it_is_written() {
        for (date, said) in [("2011-03-04", Some(2011)), ("2011", Some(2011)), ("04.03.2011", Some(2011)), ("0000", None), ("11", None), ("", None)] {
            assert_eq!(year(date), said, "{date}");
        }
    }

    #[test]
    fn a_comma_between_artists_may_have_a_mark_before_it() {
        let file = "title,artist\nLow Tide,\"Mira Vale\\, Ines\\, Oro\"\n";
        assert_eq!(read(file.as_bytes()).unwrap(), [entry("Low Tide", "Mira Vale, Ines, Oro", "", None, "")]);
    }

    #[test]
    fn soundiiz() {
        let file = "title;artist;album;isrc;addedDate\r\n\"Two\nLines\";Mira Vale;Harbor;us-abc-11-00001;2024\r\n\r\nPlain;;;;\r\n";
        assert_eq!(
            read(file.as_bytes()).unwrap(),
            [entry("Two\nLines", "Mira Vale", "Harbor", None, "USABC1100001"), entry("Plain", "", "", None, "")]
        );
    }

    #[test]
    fn tune_my_music() {
        let file = "Track name,Artist name,Album,Playlist name,Type,ISRC,Spotify - id\nLow Tide,Mira Vale,Harbor,Mine,Playlist,USABC1100002,abc\n";
        assert_eq!(read(file.as_bytes()).unwrap(), [entry("Low Tide", "Mira Vale", "Harbor", None, "USABC1100002")]);
    }

    #[test]
    fn tabs_old_letters_and_every_sort_of_length() {
        let list = read(b"sep=\t\r\nName\tArtist\tTime\rCaf\xE9\tA\t3:45\rB\tA\t1:00:01\rC\tA\t61,5\rD\tA\tlong\r");
        // Excel's line ends with \n here, the others with \r alone
        let list: Vec<_> = list.unwrap().into_iter().map(|e| (e.title, e.duration)).collect();
        assert_eq!(
            list,
            [("Café".into(), Some(225.0)), ("B".into(), Some(3601.0)), ("C".into(), Some(61.5)), ("D".to_string(), None)]
        );
        // the heading does not say it, the numbers do
        let ms = read(b"title,duration\na,215000\nb,9000\nc,180000\n").unwrap();
        assert_eq!(ms.iter().map(|e| e.duration).collect::<Vec<_>>(), [Some(215.0), Some(9.0), Some(180.0)]);
    }

    #[test]
    fn what_is_no_list_is_refused() {
        assert_eq!(read(b""), Err(Error::NoTitles));
        assert_eq!(read(b"hello"), Err(Error::NoTitles));
        assert_eq!(read(b"artist,album\na,b\n"), Err(Error::NoTitles));
        assert_eq!(read(b"title,artist\n\"a,b\nc,d\n"), Err(Error::OpenQuote));
        assert_eq!(read(format!("title\n{}", "a\n".repeat(MAX_LINES + 1)).as_bytes()), Err(Error::TooLong));
    }

    #[test]
    fn a_title_that_a_spreadsheet_would_run_is_written_as_text() {
        for (title, written) in [
            ("=HYPERLINK(\"http://x\",\"y\")", "\"'=HYPERLINK(\"\"http://x\"\",\"\"y\"\")\""),
            ("=cmd|'/C calc'!A0", "\"'=cmd|'/C calc'!A0\""),
            ("x;=cmd|'/C calc'!A0;y", "\"x;'=cmd|'/C calc'!A0;y\""),
            ("x;\"=cmd|'/C calc'!A0;y", "\"x;'\"\"=cmd|'/C calc'!A0;y\""),
            ("x\t\"=cmd|'/C calc'!A0\ty", "\"x\t'\"\"=cmd|'/C calc'!A0\ty\""),
            ("a\t +B1#", "\"a\t' +B1#\""),
            ("a\n@B1#\nb", "\"a\n'@B1#\nb\""),
            ("=A1#", "\"'=A1#\""),
            ("=", "\"=\""),
            ("+44; - ;b", "\"'+44;' - ;b\""),
            ("=\nHYPERLINK(\"http://x\",\"y\")", "\"'=\nHYPERLINK(\"\"http://x\"\",\"\"y\"\")\""),
            ("=\tHYPERLINK(\"http://x\",\"y\")", "\"'=\tHYPERLINK(\"\"http://x\"\",\"\"y\"\")\""),
            ("+44", "\"+44\""),
            ("-", "\"-\""),
            ("@ Home", "\"@ Home\""),
            ("'Til; (Live)", "\"'Til; (Live)\""),
        ] {
            let list = [entry(title, title, title, None, "")];
            let file = write(&list);
            assert!(file.ends_with(&format!("\r\n{written},{written},{written},,,\r\n")), "{file}");
            assert_eq!(read(file.as_bytes()).unwrap(), list);
        }
    }

    #[test]
    fn what_is_written_is_read_again() {
        let mut list = vec![entry("A, \"b\"\nc", "Mira Vale", "Harbor", Some(65.0), "USABC1100001"), entry("Ä", "", "", None, "")];
        list[0].mbid = Some("0a1b2c3d-0000-4000-8000-00000000000f".into());
        let file = write(&list);
        assert!(file.starts_with("\u{FEFF}Title,Artist,Album,Length,ISRC,MusicBrainz ID\r\n"), "{file}");
        assert!(file.contains(",1:05,"), "{file}");
        assert_eq!(read(file.as_bytes()).unwrap(), list);
    }
}
