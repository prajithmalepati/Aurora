//! Finds the song a playlist file means by a path. Where the list lay is not known,
//! so paths are compared from their ends: the file's name, then the folders above it.

use std::collections::HashMap;

use anyhow::Result;
use rusqlite::Connection;

use super::queries::ImportSong;
use super::tag_io::Library;
use crate::m3u;

struct Filed {
    id: i64,
    parts: Vec<String>,
    lower: Vec<String>,
}

pub(super) struct PathFinder<'a> {
    library: &'a Library,
    by_path: HashMap<String, i64>,
    /// By file name in lower case.
    by_name: HashMap<String, Vec<Filed>>,
}

/// The names in a path, the file's last.
fn parts(path: &str) -> Vec<String> {
    let mut parts: Vec<String> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(part.to_string()),
        }
    }
    parts
}

fn lower(parts: &[String]) -> Vec<String> {
    parts.iter().map(|p| p.to_lowercase()).collect()
}

fn agreeing(a: &[String], b: &[String]) -> usize {
    a.iter().rev().zip(b.iter().rev()).take_while(|(a, b)| a == b).count()
}

impl<'a> PathFinder<'a> {
    pub(super) fn new(conn: &Connection, library: &'a Library) -> Result<Self> {
        let mut finder = PathFinder { library, by_path: HashMap::new(), by_name: HashMap::new() };
        let mut stmt = conn.prepare("SELECT id, file_path FROM songs WHERE file_path != '' ORDER BY id")?;
        for row in stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))? {
            let (id, path) = row?;
            let path = path.replace('\\', "/");
            let parts = parts(&path);
            let lower = lower(&parts);
            if let Some(name) = lower.last() {
                finder.by_name.entry(name.clone()).or_default().push(Filed { id, parts, lower });
            }
            finder.by_path.insert(path, id);
        }
        Ok(finder)
    }

    /// None where no song has this file name, or where several fit equally well
    /// and the song's words do not say which.
    pub(super) fn find(&self, line: &str, song: &ImportSong) -> Option<i64> {
        let path = m3u::local_path(line)?;
        if let Some(&id) = self.by_path.get(&path) {
            return Some(id);
        }
        let wanted = parts(&path);
        let wanted_lower = lower(&wanted);
        let named = self.by_name.get(wanted_lower.last()?)?;

        // Windows does not tell letter case apart, so there a folder written otherwise is the same
        // folder. Elsewhere case is overlooked only when no file is named exactly so.
        let windows = line.contains('\\') || m3u::has_drive(&path) || path.starts_with("//");
        let exact: Vec<usize> = named.iter().map(|f| agreeing(&f.parts, &wanted)).collect();
        let any_exact = exact.iter().any(|&n| n > 0);
        let ranks: Vec<(usize, usize)> = named
            .iter()
            .zip(exact)
            .map(|(f, exact)| match (windows, any_exact) {
                (false, true) => (exact, 0),
                _ => (agreeing(&f.lower, &wanted_lower), exact),
            })
            .collect();
        let best = *ranks.iter().max()?;
        let tied: Vec<i64> = named.iter().zip(ranks).filter(|(_, r)| *r == best).map(|(f, _)| f.id).collect();
        match tied[..] {
            [only] => Some(only),
            _ => self.by_words(&tied, song),
        }
    }

    fn by_words(&self, tied: &[i64], song: &ImportSong) -> Option<i64> {
        if song.title.is_empty() {
            return None;
        }
        let album = song.album.as_deref();
        let mut found = self.library.find(&song.title, &song.artist, album, song.duration, true);
        // a title with " - " in it and no artist reads like both
        if found.is_empty() && !song.artist.is_empty() {
            let whole = format!("{} - {}", song.artist, song.title);
            found = self.library.find(&whole, "", album, song.duration, true);
        }
        found.retain(|id| tied.contains(id));
        match found[..] {
            [only] => Some(only),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::queries::import_playlist;

    fn add(conn: &Connection, id: i64, path: &str, title: &str, artist: &str, duration: i64) {
        conn.execute(
            "INSERT INTO songs (id, title, artist, duration, file_path, file_format, source, created_at, updated_at) \
             VALUES (?1,?2,?3,?4,?5,'flac','manual','2025-01-01T00:00:00Z','2025-01-01T00:00:00Z')",
            rusqlite::params![id, title, artist, duration, path],
        )
        .unwrap();
    }

    fn song(title: &str, artist: &str, duration: Option<f64>) -> ImportSong {
        ImportSong { file_path: None, title: title.into(), artist: artist.into(), album: None, duration, trim: (0, 0) }
    }

    fn library(paths: &[&str]) -> Connection {
        let conn = crate::db::open_memory().unwrap();
        for (i, path) in paths.iter().enumerate() {
            add(&conn, i as i64 + 1, path, &format!("T{}", i + 1), "Art", 100);
        }
        conn
    }

    fn find(conn: &Connection, line: &str, words: &ImportSong) -> Option<i64> {
        let library = Library::read(conn).unwrap();
        PathFinder::new(conn, &library).unwrap().find(line, words)
    }

    fn by_path(conn: &Connection, line: &str) -> Option<i64> {
        find(conn, line, &song("", "", None))
    }

    #[test]
    fn the_folders_say_which_of_two_01_intros() {
        let conn = library(&["/m/Art/First/01 Intro.flac", "/m/Art/Second/01 Intro.flac"]);
        assert_eq!(by_path(&conn, "Second/01 Intro.flac"), Some(2));
        assert_eq!(by_path(&conn, "../Art/First/01 Intro.flac"), Some(1));
        assert_eq!(by_path(&conn, "file:///other/Art/Second/01%20Intro.flac"), Some(2));
    }

    #[test]
    fn a_whole_path_is_taken_before_a_longer_one_that_ends_the_same() {
        let conn = library(&["/z/a/b.mp3", "/a/b.mp3"]);
        assert_eq!(by_path(&conn, "/a/b.mp3"), Some(2));
    }

    #[test]
    fn a_tie_is_broken_by_the_words_or_not_at_all() {
        let conn = library(&["/m/First/01 Intro.flac", "/m/Second/01 Intro.flac"]);
        assert_eq!(by_path(&conn, "01 Intro.flac"), None);
        assert_eq!(by_path(&conn, "Third/01 Intro.flac"), None);
        assert_eq!(find(&conn, "01 Intro.flac", &song("T2", "Art", Some(101.0))), Some(2));
        assert_eq!(find(&conn, "01 Intro.flac", &song("T2", "Art", Some(200.0))), None);
        assert_eq!(find(&conn, "01 Intro.flac", &song("Else", "Art", None)), None);
    }

    #[test]
    fn a_title_with_a_dash_and_no_artist_still_breaks_a_tie() {
        let conn = library(&[]);
        add(&conn, 1, "/m/a/x.flac", "Part - Two", "", 100);
        add(&conn, 2, "/m/b/x.flac", "Other", "", 100);
        assert_eq!(find(&conn, "x.flac", &song("Two", "Part", None)), Some(1));
    }

    #[test]
    fn a_windows_list_finds_a_linux_library() {
        let conn = library(&["/media/a/Music/Art/First/01 Intro.flac", "/media/a/Music/Art/Second/01 Intro.flac"]);
        assert_eq!(by_path(&conn, r"C:\Users\A\music\ART\second\01 intro.FLAC"), Some(2));
        assert_eq!(by_path(&conn, r"..\First\01 Intro.flac"), Some(1));
    }

    #[test]
    fn a_linux_list_finds_a_windows_library() {
        let conn = library(&[r"D:\Music\Art\First\01 Intro.flac", r"D:\Music\Art\Second\01 Intro.flac"]);
        assert_eq!(by_path(&conn, "/media/a/Music/Art/Second/01 Intro.flac"), Some(2));
    }

    #[test]
    fn a_windows_folder_in_other_letters_is_the_same_folder() {
        let conn = library(&["/m/One/Album/x.flac", "/m/Two/album/x.flac"]);
        assert_eq!(by_path(&conn, r"C:\m\one\album\x.flac"), Some(1));
    }

    #[test]
    fn elsewhere_a_name_in_the_same_letters_comes_first() {
        let conn = library(&["/m/a/Song.flac", "/m/b/song.flac"]);
        assert_eq!(by_path(&conn, "/old/a/song.flac"), Some(2));
        assert_eq!(by_path(&conn, "/old/a/SONG.flac"), Some(1));
    }

    #[test]
    fn nothing_on_the_network_and_no_other_name() {
        let conn = library(&["/m/a.mp3"]);
        assert_eq!(by_path(&conn, "http://example.com/m/a.mp3"), None);
        assert_eq!(by_path(&conn, "/m/b.mp3"), None);
    }

    #[test]
    fn twenty_thousand_songs_and_five_thousand_lines_stay_fast() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open_and_migrate(&dir.path().join("big.db")).unwrap();
        let path = |i: i64| match i % 20 {
            0 => format!("/music/Artist {}/Album {}/01 Intro.flac", i / 200, i / 20),
            n => format!("/music/Artist {}/Album {}/{n:02} Song {i}.flac", i / 200, i / 20),
        };
        let tx = conn.unchecked_transaction().unwrap();
        for i in 0..20_000 {
            add(&tx, i + 1, &path(i), &format!("Song {i}"), "Art", 100);
        }
        tx.commit().unwrap();
        // from another computer, so no path is whole and every one is compared
        let lines: Vec<ImportSong> = (0..5_000)
            .map(|i| ImportSong {
                file_path: Some(path(i * 4).replace("/music/", "E:\\Music\\").replace('/', "\\")),
                ..song("", "", None)
            })
            .collect();

        let start = std::time::Instant::now();
        let (_, _, matched, missing) = import_playlist(&conn, "Big", None, None, None, None, None, &lines).unwrap();
        let took = start.elapsed();

        // past the capture of the test harness, so that the log says how long it took
        use std::io::Write;
        let _ = writeln!(std::io::stderr(), "20,000 songs, 5,000 lines: {took:?}");
        assert_eq!((matched, missing.len()), (5_000, 0));
        // 0.7 to 0.9 s unoptimized on GitHub; a walk through the library for every line is far over this
        assert!(took.as_secs_f64() < 5.0, "{took:?}");
    }
}
