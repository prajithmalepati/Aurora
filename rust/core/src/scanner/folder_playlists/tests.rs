use std::path::PathBuf;

use rusqlite::Connection;

use super::{SongFolders, count_song_folders, make_folder_playlists};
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
    // "Music" and "A" lie at the top, "C" in "B"
    assert_eq!(count_song_folders(lib.music().to_str().unwrap()).unwrap(), SongFolders { folders: 3, nested: 1 });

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

#[test]
fn a_song_taken_out_of_its_folders_playlist_stays_out_when_a_better_copy_comes() {
    if !crate::scanner::tests::ffmpeg_available() {
        return;
    }
    let lib = Library::new(&[]);
    tagged(&lib, "A/x.mp3", "x");
    tagged(&lib, "A/y.mp3", "y");
    lib.scan_as(None, true);
    lib.remove_from_playlists("x");

    tagged(&lib, "A/x.flac", "x");
    tagged(&lib, "A/y.flac", "y");
    lib.rescan();

    assert_eq!(lib.playlists(), ["A: y"]);
    assert_eq!(lib.count("SELECT COUNT(*) FROM songs WHERE file_format = 'flac'"), 2);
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

impl Library {
    fn copy(&self, from: &str, to: &str) {
        let to = self.music().join(to);
        std::fs::create_dir_all(to.parent().unwrap()).unwrap();
        std::fs::copy(self.music().join(from), to).unwrap();
    }

    fn delete(&self, file: &str) {
        std::fs::remove_file(self.music().join(file)).unwrap();
    }

    /// The watcher's scan of `folder`; how many songs left a playlist with their copy.
    fn look(&self, folder: &str) -> usize {
        let folder = self.music().join(folder);
        let result =
            import_scanned_songs_opts(&self.conn, folder.to_str().unwrap(), None, None, None, ImportOptions::default())
                .unwrap();
        assert!(result.copies_gone == 0 || result.changed_library());
        result.copies_gone
    }

    /// `playlist: title by folder/file` for every song that is in a playlist by a copy.
    fn copies(&self) -> Vec<String> {
        self.conn
            .prepare(
                "SELECT l.name, s.title, p.copy_path FROM playlist_songs p
                 JOIN playlists l ON l.id = p.playlist_id JOIN songs s ON s.id = p.song_id
                 WHERE p.copy_path IS NOT NULL ORDER BY l.name, s.title",
            )
            .unwrap()
            .query_map([], |r| {
                let copy = PathBuf::from(r.get::<_, String>(2)?);
                let name = |p: &std::path::Path| p.file_name().unwrap().to_string_lossy().into_owned();
                let (folder, file) = (name(copy.parent().unwrap()), name(&copy));
                Ok(format!("{}: {} by {folder}/{file}", r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    fn count(&self, sql: &str) -> i64 {
        self.conn.query_row(sql, [], |r| r.get(0)).unwrap()
    }
}

/// The library knows song `a` by the file in T; H has a copy of it and a song of its own.
fn a_copy_in_h() -> Library {
    let lib = Library::new(&["T/a.wav", "H/h.wav"]);
    lib.rescan();
    lib.copy("T/a.wav", "H/a.wav");
    assert_eq!(lib.scan_as(None, true), 2);
    assert_eq!(lib.playlists(), ["H: a, h", "T: a"]);
    assert_eq!(lib.copies(), ["H: a by H/a.wav"]);
    lib
}

const WITHOUT_THE_COPY: [&str; 2] = ["H: h", "T: a"];
const WITH_THE_COPY: [&str; 2] = ["H: a, h", "T: a"];

#[test]
fn a_song_leaves_its_folders_playlist_with_its_copy() {
    let lib = a_copy_in_h();
    assert_eq!(lib.look(""), 0);
    lib.delete("H/a.wav");

    assert_eq!(lib.look("H"), 1);

    assert_eq!(lib.playlists(), WITHOUT_THE_COPY);
    assert_eq!(lib.count("SELECT COUNT(*) FROM songs WHERE missing_since IS NULL"), 2, "the song stays");
    assert_eq!(lib.count("SELECT MAX(position) FROM playlist_songs"), 0, "h moved up");
    assert_eq!(lib.look(""), 0);
}

#[test]
fn a_song_leaves_the_playlist_made_for_a_library_already_there_too() {
    let lib = Library::new(&["T/a.wav", "H/h.wav"]);
    lib.rescan();
    lib.copy("T/a.wav", "H/a.wav");
    lib.rescan();
    assert_eq!(lib.make(""), 2);
    assert_eq!(lib.copies(), ["H: a by H/a.wav"]);
    lib.delete("H/a.wav");
    assert_eq!(lib.look(""), 1);
    assert_eq!(lib.playlists(), WITHOUT_THE_COPY);
}

#[test]
fn a_playlist_from_before_copies_were_noted_learns_of_them() {
    let lib = a_copy_in_h();
    lib.conn.execute("UPDATE playlist_songs SET copy_path = NULL", []).unwrap();
    lib.look("H");
    assert_eq!(lib.copies(), ["H: a by H/a.wav"]);
}

#[test]
fn a_song_added_by_hand_stays_when_a_copy_comes_and_goes() {
    let lib = Library::new(&["T/a.wav", "H/h.wav"]);
    lib.scan_as(None, true);
    let id = |sql: &str| lib.count(sql);
    let (list, song) = (id("SELECT id FROM playlists WHERE name = 'H'"), id("SELECT id FROM songs WHERE title = 'a'"));
    crate::db::queries::add_song_to_playlist(&lib.conn, list, song).unwrap();

    lib.copy("T/a.wav", "H/a.wav");
    lib.look("");
    assert!(lib.copies().is_empty());
    lib.delete("H/a.wav");

    assert_eq!(lib.look(""), 0);
    assert_eq!(lib.playlists(), ["H: h, a", "T: a"]);
}

#[test]
fn a_drive_that_is_away_takes_no_copy_out() {
    let lib = a_copy_in_h();
    let h = lib.music().join("H");
    crate::db::queries::insert_watched_folder(&lib.conn, &crate::scanner::stored_path(&h)).unwrap();
    std::fs::remove_dir_all(&h).unwrap();
    assert_eq!((lib.look(""), lib.look("H")), (0, 0), "not there");
    std::fs::create_dir(&h).unwrap();
    assert_eq!((lib.look(""), lib.look("H")), (0, 0), "empty");
    assert_eq!(lib.playlists(), WITH_THE_COPY);

    lib.add("H/h.wav");
    assert_eq!(lib.look(""), 1, "there again without the copy");
    assert_eq!(lib.playlists(), WITHOUT_THE_COPY);
}

#[test]
fn an_emptied_folder_below_the_scanned_one_takes_its_copies_out() {
    let lib = a_copy_in_h();
    lib.delete("H/a.wav");
    lib.delete("H/h.wav");
    let came = |when: &str| lib.conn.execute("UPDATE playlist_songs SET added_at = ?1", [when]).unwrap();
    came("2999-01-01T00:00:00.123456+00:00");
    assert_eq!(lib.look(""), 0, "the folder is older than the entry: a drive was mounted there");
    came("2020-01-01T00:00:00.123456+00:00");
    assert_eq!(lib.look("H"), 0, "the scanned folder itself is empty");
    assert_eq!(lib.look(""), 1);
    assert_eq!(lib.playlists(), WITHOUT_THE_COPY);
}

#[test]
fn with_both_files_gone_the_song_is_missing_and_only_the_copys_entry_goes() {
    let lib = a_copy_in_h();
    lib.add("T/t.wav");
    lib.delete("H/a.wav");
    lib.delete("T/a.wav");
    assert_eq!(lib.look(""), 1);
    assert_eq!(lib.playlists(), ["H: h", "T: a, t"]);
    assert_eq!(lib.count("SELECT COUNT(*) FROM songs WHERE title = 'a' AND missing_since IS NOT NULL"), 1);
}

#[test]
fn a_copy_that_becomes_the_songs_own_file_is_none_any_more() {
    let lib = a_copy_in_h();
    lib.add("T/t.wav");
    lib.delete("T/a.wav");
    lib.look("");
    assert!(lib.copies().is_empty());
    assert_eq!(lib.playlists(), ["H: a, h", "T: a, t"]);

    lib.delete("H/a.wav");
    assert_eq!(lib.look(""), 0);
    assert_eq!(lib.playlists(), ["H: a, h", "T: a, t"], "the song's own file, as ever");
}

#[test]
fn a_copy_moved_to_a_third_folder_leaves_the_second_ones_playlist() {
    let lib = a_copy_in_h();
    std::fs::create_dir(lib.music().join("K")).unwrap();
    std::fs::rename(lib.music().join("H/a.wav"), lib.music().join("K/a.wav")).unwrap();
    assert_eq!(lib.look(""), 1);
    assert_eq!(lib.playlists(), WITHOUT_THE_COPY);
}

#[test]
fn a_folder_renamed_as_a_whole_keeps_its_playlist_whole() {
    let lib = a_copy_in_h();
    std::fs::rename(lib.music().join("H"), lib.music().join("H2")).unwrap();
    assert_eq!(lib.look(""), 0);
    assert_eq!(lib.playlists(), WITH_THE_COPY);
    std::fs::remove_dir_all(lib.music().join("H2")).unwrap();
    assert_eq!(lib.look(""), 1);
    assert_eq!(lib.playlists(), WITHOUT_THE_COPY);
}

#[test]
fn a_file_that_cannot_be_read_may_be_the_copy() {
    let lib = a_copy_in_h();
    lib.delete("H/a.wav");
    let half = lib.music().join("H/half.wav");
    std::fs::write(&half, b"not audio at all").unwrap();
    assert_eq!(lib.look(""), 0);
    assert_eq!(lib.playlists(), WITH_THE_COPY);
    std::fs::remove_file(half).unwrap();
    assert_eq!(lib.look(""), 1);
}

/// As [`a_copy_in_h`], with a title in the files, so that they can be renamed.
fn a_tagged_copy_in_h() -> Option<Library> {
    if !crate::scanner::tests::ffmpeg_available() {
        return None;
    }
    let lib = Library::new(&["H/h.wav"]);
    tagged(&lib, "T/one.mp3", "a");
    lib.rescan();
    lib.copy("T/one.mp3", "H/one.mp3");
    Some(lib)
}

#[test]
fn a_copy_renamed_in_its_folder_stays_until_it_is_deleted() {
    let Some(lib) = a_tagged_copy_in_h() else { return };
    lib.scan_as(None, true);
    std::fs::rename(lib.music().join("H/one.mp3"), lib.music().join("H/two.mp3")).unwrap();
    assert_eq!(lib.look(""), 0);
    assert_eq!(lib.copies(), ["H: a by H/two.mp3"]);
    lib.delete("H/two.mp3");
    assert_eq!(lib.look(""), 1);
    assert_eq!(sorted_members(&lib), WITHOUT_THE_COPY);
}

#[test]
fn of_two_copies_in_one_folder_the_last_one_counts() {
    let Some(lib) = a_tagged_copy_in_h() else { return };
    lib.copy("T/one.mp3", "H/two.mp3");
    lib.scan_as(None, true);
    let noted = lib.copies();
    let (first, second) =
        if noted == ["H: a by H/one.mp3"] { ("H/one.mp3", "H/two.mp3") } else { ("H/two.mp3", "H/one.mp3") };
    lib.delete(first);
    assert_eq!(lib.look(""), 0);
    assert_eq!(lib.copies(), [format!("H: a by {second}")]);
    lib.delete(second);
    assert_eq!(lib.look(""), 1);
    assert_eq!(sorted_members(&lib), WITHOUT_THE_COPY);
}

#[test]
fn a_better_file_elsewhere_leaves_the_copy_noted() {
    let Some(lib) = a_tagged_copy_in_h() else { return };
    lib.scan_as(None, true);
    tagged(&lib, "K/one.flac", "a");
    lib.look("");
    // the first file is a copy now as well
    assert_eq!(lib.copies(), ["H: a by H/one.mp3", "T: a by T/one.mp3"]);
    lib.delete("H/one.mp3");
    assert_eq!(lib.look(""), 1);
    assert_eq!(sorted_members(&lib), WITHOUT_THE_COPY);
}

#[test]
fn a_better_file_beside_the_copy_is_the_songs_own() {
    let Some(lib) = a_tagged_copy_in_h() else { return };
    lib.scan_as(None, true);
    tagged(&lib, "H/one.flac", "a");
    lib.look("");
    assert_eq!(lib.copies(), ["T: a by T/one.mp3"]);
    lib.delete("H/one.mp3");
    assert_eq!(lib.look(""), 0);
    assert_eq!(sorted_members(&lib), WITH_THE_COPY);
}

#[test]
fn copies_follow_a_watched_folder_to_its_new_place() {
    let lib = a_copy_in_h();
    lib.watch(false);
    let new = lib.root.path().join("Moved");
    std::fs::rename(lib.music(), &new).unwrap();
    let new_root = crate::scanner::stored_path(&new);
    crate::scanner::moved_folder::move_watched_folder(&lib.conn, 1, &new_root).unwrap();
    let copy = std::path::Path::new(&new_root).join("H").join("a.wav");
    let noted: String =
        lib.conn.query_row("SELECT copy_path FROM playlist_songs WHERE copy_path IS NOT NULL", [], |r| r.get(0)).unwrap();
    assert_eq!(noted, copy.to_string_lossy());

    std::fs::remove_file(copy).unwrap();
    // `look` joins its folder to the old place unless it is a whole path
    assert_eq!(lib.look(&new_root), 1);
    assert_eq!(lib.playlists(), WITHOUT_THE_COPY);
}
