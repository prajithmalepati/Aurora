use std::path::PathBuf;

use rusqlite::Connection;

use super::{count_song_folders, make_folder_playlists};
use crate::scanner::db::{ImportOptions, create_minimal_wav, import_scanned_songs_opts};

struct Library {
    conn: Connection,
    root: tempfile::TempDir,
}

impl Library {
    /// The given files, under a folder called "Music". Stems must differ, or
    /// two files pass for copies of one song.
    fn new(files: &[&str]) -> Self {
        let library = Self {
            conn: crate::db::open_memory().unwrap(),
            root: tempfile::tempdir().unwrap(),
        };
        for file in files {
            library.add(file);
        }
        library
    }

    fn music(&self) -> PathBuf {
        self.root.path().join("Music")
    }

    fn add(&self, file: &str) {
        let path = self.music().join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, create_minimal_wav()).unwrap();
    }

    fn scan_as(&self, playlist: Option<&str>, folder_playlists: bool) -> usize {
        let options = ImportOptions { folder_playlists };
        let music = self.music();
        import_scanned_songs_opts(&self.conn, music.to_str().unwrap(), playlist, None, None, options)
            .unwrap()
            .playlists_created
    }

    /// A scan that was not asked for playlists, as the watcher's is.
    fn rescan(&self) {
        self.scan_as(None, false);
    }

    fn watch(&self, folder_playlists: bool) {
        let path = crate::scanner::stored_path(&self.music());
        self.conn
            .execute(
                "INSERT INTO watched_folders (folder_path, folder_playlists) VALUES (?1, ?2)",
                rusqlite::params![path, folder_playlists],
            )
            .unwrap();
    }

    /// `name: title, title` for every playlist, by name.
    fn playlists(&self) -> Vec<String> {
        let names: Vec<(i64, String)> = self
            .conn
            .prepare("SELECT id, name FROM playlists ORDER BY name")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        let songs = |id: i64| -> Vec<String> {
            self.conn
                .prepare(
                    "SELECT s.title FROM playlist_songs p JOIN songs s ON s.id = p.song_id
                     WHERE p.playlist_id = ?1 ORDER BY p.position",
                )
                .unwrap()
                .query_map([id], |r| r.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap()
        };
        names.into_iter().map(|(id, name)| format!("{name}: {}", songs(id).join(", "))).collect()
    }

    fn remove_from_playlists(&self, title: &str) {
        let n = self
            .conn
            .execute(
                "DELETE FROM playlist_songs WHERE song_id = (SELECT id FROM songs WHERE title = ?1)",
                [title],
            )
            .unwrap();
        assert_eq!(n, 1);
    }

    fn make(&self, folder: &str) -> usize {
        let path = crate::paths::normalize_path(&crate::scanner::stored_path(&self.music().join(folder)));
        make_folder_playlists(&self.conn, &path).unwrap()
    }
}

#[test]
fn every_folder_that_holds_songs_becomes_a_playlist() {
    let lib = Library::new(&["top.wav", "A/b.wav", "A/a.wav", "B/C/c.wav"]);
    std::fs::create_dir_all(lib.music().join("empty")).unwrap();
    assert_eq!(count_song_folders(lib.music().to_str().unwrap()).unwrap(), 3);

    assert_eq!(lib.scan_as(None, true), 3);

    assert_eq!(lib.playlists(), ["A: a, b", "C: c", "Music: top"]);
}

#[test]
fn no_playlists_unless_asked_for() {
    let lib = Library::new(&["A/a.wav"]);
    lib.rescan();
    assert!(lib.playlists().is_empty());
}

#[test]
fn songs_go_by_track_number_then_file_name() {
    if !crate::scanner::tests::ffmpeg_available() {
        return;
    }
    let lib = Library::new(&[]);
    std::fs::create_dir_all(lib.music().join("A")).unwrap();
    for (name, track, disc) in [("a", "2", "1"), ("b", "1", "2"), ("c", "1", "1"), ("d", "", "")] {
        let status = std::process::Command::new("ffmpeg")
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=duration=0.2"])
            .args(["-metadata", &format!("title={name}")])
            .args(["-metadata", &format!("track={track}")])
            .args(["-metadata", &format!("disc={disc}")])
            .arg(lib.music().join("A").join(format!("{name}.flac")))
            .status()
            .unwrap();
        assert!(status.success());
    }
    lib.scan_as(None, true);
    // a file without a track number goes after the numbered ones of disc 1
    assert_eq!(lib.playlists(), ["A: c, a, d, b"]);
}

#[test]
fn a_taken_name_gets_the_parent_folder_then_a_number() {
    let lib = Library::new(&["X/Live/x.wav", "Y/Live/y.wav", "Z/Live/z.wav"]);
    for name in ["Live", "X - Live", "Z - Live", "Z - Live 2"] {
        lib.conn
            .execute("INSERT INTO playlists (name, created_at, updated_at) VALUES (?1, '', '')", [name])
            .unwrap();
    }

    assert_eq!(lib.scan_as(None, true), 3);

    let made: Vec<String> = lib.playlists().into_iter().filter(|p| !p.ends_with(": ")).collect();
    assert_eq!(made, ["X - Live 2: x", "Y - Live: y", "Z - Live 3: z"]);
}

#[test]
fn a_later_scan_appends_new_songs_and_brings_nothing_back() {
    let lib = Library::new(&["A/a.wav", "A/c.wav"]);
    lib.scan_as(None, true);
    lib.remove_from_playlists("a");

    lib.add("A/b.wav");
    lib.rescan();
    assert_eq!(lib.playlists(), ["A: c, b"]);

    // asking again neither doubles the playlist nor restores the song
    assert_eq!(lib.scan_as(None, true), 0);
    assert_eq!(lib.playlists(), ["A: c, b"]);
}

#[test]
fn a_renamed_playlist_still_receives_its_folders_songs() {
    let lib = Library::new(&["A/a.wav"]);
    lib.scan_as(None, true);
    lib.conn.execute("UPDATE playlists SET name = 'Mine'", []).unwrap();
    lib.add("A/b.wav");
    lib.rescan();
    assert_eq!(lib.playlists(), ["Mine: a, b"]);
}

#[test]
fn a_deleted_playlist_is_not_made_again() {
    let lib = Library::new(&["A/a.wav"]);
    lib.watch(true);
    lib.scan_as(None, true);
    lib.conn.execute("DELETE FROM playlists", []).unwrap();

    lib.add("A/b.wav");
    lib.rescan();

    assert!(lib.playlists().is_empty(), "{:?}", lib.playlists());
}

#[test]
fn a_watched_folder_with_folder_playlists_gives_a_new_folder_its_own() {
    for (flag, expected) in [(true, vec!["New: n"]), (false, vec![])] {
        let lib = Library::new(&["Old/o.wav"]);
        lib.rescan();
        lib.watch(flag);
        lib.add("New/n.wav");
        lib.add("Old/p.wav");

        lib.rescan();

        assert_eq!(lib.playlists(), expected, "flag {flag}");
    }
}

/// A folder holding nothing but second copies never gets a row of its own.
#[test]
fn a_folder_of_duplicates_is_not_taken_for_a_new_one() {
    let lib = Library::new(&["A/a.wav"]);
    lib.watch(true);
    lib.rescan();
    std::fs::create_dir_all(lib.music().join("copy")).unwrap();
    std::fs::copy(lib.music().join("A/a.wav"), lib.music().join("copy/a.wav")).unwrap();
    lib.rescan();
    assert!(lib.playlists().iter().all(|p| !p.starts_with("copy")), "{:?}", lib.playlists());
}

#[test]
fn one_named_playlist_is_still_possible() {
    let lib = Library::new(&["A/a.wav", "B/b.wav"]);
    assert_eq!(lib.scan_as(Some("All"), false), 0);
    let all = lib.playlists();
    assert!(all == ["All: a, b"] || all == ["All: b, a"], "{all:?}");
}

#[test]
fn an_imported_folder_and_what_is_below_it_can_be_made_into_playlists() {
    let lib = Library::new(&["A/a.wav", "A/B/b.wav", "A/B/gone.wav", "C/c.wav"]);
    lib.rescan();
    std::fs::remove_file(lib.music().join("A/B/gone.wav")).unwrap();
    lib.rescan();

    assert_eq!(lib.make("A"), 2);
    assert_eq!(lib.playlists(), ["A: a", "B: b"]);
    lib.remove_from_playlists("b");
    assert_eq!(lib.make(""), 1, "only the folder without one");
    assert_eq!(lib.playlists(), ["A: a", "B: ", "C: c"]);
}

/// Half a second of a tone with a title and artist, in the format of the name.
fn tagged(lib: &Library, file: &str, title: &str) {
    let path = lib.music().join(file);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let status = std::process::Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=duration=0.5"])
        .args(["-metadata", &format!("title={title}"), "-metadata", "artist=same"])
        .arg(path)
        .status()
        .unwrap();
    assert!(status.success());
}

/// Anime holds mp3s, "Anime(FLAC)" the same songs as FLAC, and the other way
/// round for a second pair, so that in one of the two the mp3 is read first.
fn two_copies() -> Option<Library> {
    if !crate::scanner::tests::ffmpeg_available() {
        return None;
    }
    let lib = Library::new(&[]);
    tagged(&lib, "Anime/x.mp3", "x");
    tagged(&lib, "Anime(FLAC)/x.flac", "x");
    tagged(&lib, "Rock(FLAC)/r.flac", "r");
    tagged(&lib, "Rock/r.mp3", "r");
    tagged(&lib, "Anime/only.mp3", "only");
    Some(lib)
}

fn sorted_members(lib: &Library) -> Vec<String> {
    lib.playlists()
        .iter()
        .map(|p| {
            let (name, songs) = p.split_once(": ").unwrap();
            let mut songs: Vec<&str> = songs.split(", ").collect();
            songs.sort_unstable();
            format!("{name}: {}", songs.join(", "))
        })
        .collect()
}

const BOTH_FOLDERS: [&str; 4] = ["Anime: only, x", "Anime(FLAC): x", "Rock: r", "Rock(FLAC): r"];

#[test]
fn a_song_with_a_file_in_two_folders_is_in_both_playlists() {
    let Some(lib) = two_copies() else { return };

    assert_eq!(lib.scan_as(None, true), 4);

    assert_eq!(sorted_members(&lib), BOTH_FOLDERS);
    let songs: i64 = lib.conn.query_row("SELECT COUNT(*) FROM songs", [], |r| r.get(0)).unwrap();
    assert_eq!(songs, 3, "the better copy took the worse one's place");

    // scanning again changes nothing
    assert_eq!(lib.scan_as(None, true), 0);
    assert_eq!(sorted_members(&lib), BOTH_FOLDERS);
}

#[test]
fn an_imported_library_gives_complete_playlists_too() {
    let Some(lib) = two_copies() else { return };
    lib.rescan();

    assert_eq!(lib.make(""), 4);

    assert_eq!(sorted_members(&lib), BOTH_FOLDERS);
}

#[test]
fn one_named_playlist_takes_a_song_with_two_copies_once() {
    let Some(lib) = two_copies() else { return };
    lib.scan_as(Some("All"), false);
    assert_eq!(sorted_members(&lib), ["All: only, r, x"]);
}

#[test]
fn a_better_copy_new_to_a_folder_joins_that_folders_playlist() {
    if !crate::scanner::tests::ffmpeg_available() {
        return;
    }
    let lib = Library::new(&[]);
    tagged(&lib, "Anime/x.mp3", "x");
    tagged(&lib, "FLAC/other.flac", "other");
    lib.scan_as(None, true);

    tagged(&lib, "FLAC/x.flac", "x");
    lib.rescan();

    assert_eq!(sorted_members(&lib), ["Anime: x", "FLAC: other, x"]);
}

/// A file whose only twin in the library is a server's song stands for no song
/// here, so it puts nothing into its folder's playlist.
#[test]
fn a_server_song_joins_no_folder_playlist() {
    let lib = Library::new(&["Album/one.wav"]);
    let file = lib.music().join("Album/one.wav");
    let meta = crate::scanner::extract_metadata(&file.to_string_lossy()).unwrap();
    lib.conn
        .execute(
            "INSERT INTO songs (title, artist, album, duration, source, external_id, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 'server:1', 'r1', 'x', 'x')",
            rusqlite::params![meta.title, meta.artist, meta.album, meta.duration],
        )
        .unwrap();

    assert_eq!(lib.make("Album"), 0);
    assert!(lib.playlists().is_empty());
}

#[test]
fn songs_are_added_after_the_last_place_without_a_hole() {
    let conn = crate::db::open_memory().unwrap();
    conn.execute_batch(
        "INSERT INTO songs (id, title, artist, file_path, created_at, updated_at) VALUES
           (1, 'a', 'x', '/m/1.mp3', '', ''), (2, 'b', 'x', '/m/2.mp3', '', ''),
           (3, 'c', 'x', '/m/3.mp3', '', ''), (4, 'd', 'x', '/m/4.mp3', '', '');
         INSERT INTO playlists (id, name, created_at, updated_at) VALUES (1, 'P', '', ''), (2, 'Q', '', '');
         INSERT INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (1, 1, 0, ''), (1, 3, 5, '');",
    )
    .unwrap();
    super::append(&conn, 1, vec![1, 2, 3, 4], "n").unwrap();
    super::append(&conn, 2, vec![2, 1], "n").unwrap();
    let places: Vec<(i64, i64, i64)> = conn
        .prepare("SELECT playlist_id, song_id, position FROM playlist_songs ORDER BY 1, 3")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(places, [(1, 1, 0), (1, 3, 5), (1, 2, 6), (1, 4, 7), (2, 1, 0), (2, 2, 1)]);
}
