//! Songs that share title and artist: each file stays its own song, and a
//! skipped, replaced or re-attached row is the right one.

use super::*;
use crate::db::open_memory;

/// A library folder and its database. Files are placeholders: `add` hands
/// `import_one` the tags a real file would have given.
struct Library {
    conn: Connection,
    root: tempfile::TempDir,
    result: ScanResult,
}

#[derive(Clone, Copy)]
struct Tags {
    album: Option<&'static str>,
    secs: Option<i64>,
    disc: Option<i64>,
    track: Option<i64>,
}

const SONG: Tags = Tags { album: Some("A"), secs: Some(200), disc: None, track: None };

impl Library {
    fn new() -> Self {
        Library {
            conn: open_memory().unwrap(),
            root: tempfile::tempdir().unwrap(),
            result: ScanResult::default(),
        }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.path().join(name)
    }

    /// Put a file on disk and scan it.
    fn add(&mut self, name: &str, tags: Tags) {
        let path = self.path(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"x").unwrap();
        let metadata = ScannedMetadata {
            title: "Allegro".into(),
            artist: "Artist".into(),
            album: tags.album.map(str::to_string),
            artists: vec!["Artist".into()],
            featured_artists: None,
            duration: tags.secs,
            file_path: path.to_string_lossy().into_owned(),
            file_format: path.extension().unwrap().to_str().unwrap().to_string(),
            file_mtime: Some(1.0),
            bitrate: None,
            sample_rate: None,
            bit_depth: None,
            file_size: None,
            replaygain_track_gain: None,
            replaygain_track_peak: None,
            replaygain_album_gain: None,
            replaygain_album_peak: None,
            album_art_bytes: None,
            waveform_peaks: None,
            dominant_color: None,
            dominant_color_2: None,
            bleed_thumb: None,
            bleed_region_x: 0,
            bleed_region_y: 0,
            bleed_region_w: 0,
            bleed_region_h: 0,
            year: None,
            genre: None,
            track_number: tags.track,
            disc_number: tags.disc,
            album_artist: None,
        };
        let prefix = super::super::missing::folder_prefix(&self.root.path().to_string_lossy());
        // stored paths and the prefix must agree where the temp dir is a link
        let metadata = ScannedMetadata {
            file_path: format!("{prefix}{name}"),
            ..metadata
        };
        import_one(&self.conn, &metadata, "now", &prefix, &mut self.result, &mut Vec::new()).unwrap();
    }

    fn remove(&self, name: &str) {
        std::fs::remove_file(self.path(name)).unwrap();
    }

    /// File names (with folder) of all rows, sorted.
    fn files(&self) -> Vec<String> {
        let prefix = super::super::missing::folder_prefix(&self.root.path().to_string_lossy());
        let mut stmt = self.conn.prepare("SELECT file_path FROM songs ORDER BY file_path").unwrap();
        stmt.query_map([], |r| r.get::<_, String>(0))
            .unwrap()
            .map(|p| p.unwrap().replacen(&prefix, "", 1))
            .collect()
    }

    fn id_of(&self, name: &str) -> i64 {
        let prefix = super::super::missing::folder_prefix(&self.root.path().to_string_lossy());
        self.conn
            .query_row("SELECT id FROM songs WHERE file_path = ?1", [format!("{prefix}{name}")], |r| r.get(0))
            .unwrap()
    }

    fn tag(&self, name: &str, tag: &str) {
        crate::db::queries::assign_tags(&self.conn, self.id_of(name), &[tag.to_string()]).unwrap();
    }

    fn tags_of(&self, name: &str) -> Vec<String> {
        let mut stmt = self
            .conn
            .prepare("SELECT t.name FROM song_tags st JOIN tags t ON t.id = st.tag_id WHERE st.song_id = ?1")
            .unwrap();
        stmt.query_map([self.id_of(name)], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect()
    }

    /// (imported, replaced, skipped same format, skipped lower quality)
    fn summary(&self) -> (usize, usize, usize, usize) {
        let r = &self.result;
        (r.imported, r.replaced, r.skipped_same_format, r.skipped_lower_quality)
    }
}

#[test]
fn two_movements_with_one_name_on_one_album_are_two_songs() {
    // told apart by length
    let mut lib = Library::new();
    lib.add("1.flac", SONG);
    lib.add("2.flac", Tags { secs: Some(203), ..SONG });
    assert_eq!(lib.files(), ["1.flac", "2.flac"]);
    assert_eq!(lib.summary(), (2, 0, 0, 0));

    // by track, and by disc
    let mut lib = Library::new();
    lib.add("1.flac", Tags { disc: Some(1), track: Some(1), ..SONG });
    lib.add("2.flac", Tags { disc: Some(1), track: Some(4), ..SONG });
    lib.add("3.flac", Tags { disc: Some(2), track: Some(1), ..SONG });
    assert_eq!(lib.files(), ["1.flac", "2.flac", "3.flac"]);
}

#[test]
fn a_better_format_of_another_movement_replaces_nothing() {
    let mut lib = Library::new();
    lib.add("1.mp3", Tags { track: Some(1), ..SONG });
    lib.add("2.flac", Tags { track: Some(2), ..SONG });
    assert_eq!(lib.files(), ["1.mp3", "2.flac"]);
    assert_eq!(lib.summary(), (2, 0, 0, 0));
}

#[test]
fn one_name_on_two_albums_is_two_songs() {
    let mut lib = Library::new();
    lib.add("a.mp3", SONG);
    lib.add("b.flac", Tags { album: Some("B"), ..SONG });
    lib.add("c.mp3", Tags { album: None, ..SONG });
    assert_eq!(lib.files(), ["a.mp3", "b.flac", "c.mp3"]);
    assert_eq!(lib.summary(), (3, 0, 0, 0));
}

#[test]
fn the_same_track_in_two_formats_is_one_song_and_the_better_one_wins() {
    let mut lib = Library::new();
    let track = Tags { track: Some(3), ..SONG };
    lib.add("s.mp3", track);
    lib.tag("s.mp3", "fav");
    lib.add("s.flac", Tags { secs: Some(202), ..track });
    assert_eq!(lib.files(), ["s.flac"]);
    assert_eq!(lib.tags_of("s.flac"), ["fav"]);
    // the mp3 is still on disk at the next scan; a track number on one side only is no difference
    lib.add("s.mp3", SONG);
    lib.add("copy.flac", track);
    assert_eq!(lib.files(), ["s.flac"]);
    assert_eq!(lib.summary(), (1, 1, 1, 1));
}

#[test]
fn without_an_album_the_length_decides() {
    let mut lib = Library::new();
    let loose = Tags { album: None, ..SONG };
    lib.add("1.mp3", loose);
    lib.add("2.mp3", loose);
    lib.add("3.mp3", Tags { secs: Some(90), ..loose });
    assert_eq!(lib.files(), ["1.mp3", "3.mp3"]);
    assert_eq!(lib.summary(), (2, 0, 1, 0));
}

#[test]
fn an_unknown_length_proves_nothing() {
    let mut lib = Library::new();
    let unknown = Tags { secs: None, ..SONG };
    lib.add("1.mp3", SONG);
    lib.add("2.flac", unknown);
    lib.add("3.mp3", unknown);
    assert_eq!(lib.files(), ["1.mp3", "2.flac", "3.mp3"]);
}

#[test]
fn two_moved_files_with_one_name_each_keep_their_own_row() {
    // by album, by length, and by track alone
    let cases = [
        (SONG, Tags { album: Some("B"), ..SONG }),
        (SONG, Tags { secs: Some(202), ..SONG }),
        (Tags { track: Some(1), ..SONG }, Tags { track: Some(2), ..SONG }),
    ];
    for (one, two) in cases {
        let mut lib = Library::new();
        lib.add("old/1.flac", one);
        // another length first, so that the second row exists whatever the rule
        lib.add("old/2.flac", Tags { secs: Some(500), ..two });
        lib.conn
            .execute("UPDATE songs SET duration = ?1 WHERE duration = 500", [two.secs])
            .unwrap();
        lib.tag("old/1.flac", "one");
        lib.tag("old/2.flac", "two");
        lib.remove("old/1.flac");
        lib.remove("old/2.flac");
        // the second one is read first
        lib.add("new/2.flac", two);
        lib.add("new/1.flac", one);
        assert_eq!(lib.files(), ["new/1.flac", "new/2.flac"]);
        assert_eq!(lib.tags_of("new/1.flac"), ["one"]);
        assert_eq!(lib.tags_of("new/2.flac"), ["two"]);
    }
}

#[test]
fn a_moved_file_takes_the_row_of_its_own_album_before_a_nearer_length() {
    let mut lib = Library::new();
    lib.add("old/b.flac", Tags { album: Some("B"), ..SONG });
    lib.add("old/a.flac", Tags { secs: Some(202), ..SONG });
    lib.tag("old/a.flac", "mine");
    lib.remove("old/a.flac");
    lib.remove("old/b.flac");
    lib.add("new/a.flac", SONG);
    assert_eq!(lib.tags_of("new/a.flac"), ["mine"]);
}

#[test]
fn a_second_copy_does_not_take_over_the_row_of_a_deleted_namesake() {
    let mut lib = Library::new();
    lib.add("gone.flac", Tags { track: Some(1), ..SONG });
    lib.add("kept.flac", Tags { track: Some(2), ..SONG });
    lib.tag("gone.flac", "one");
    lib.remove("gone.flac");
    lib.add("kept.mp3", Tags { track: Some(2), ..SONG });
    assert_eq!(lib.files(), ["gone.flac", "kept.flac"]);
    assert_eq!(lib.tags_of("gone.flac"), ["one"]);
    assert_eq!(lib.summary(), (2, 0, 0, 1));
}

/// A WAV of `secs` seconds tagged "Allegro" by "Artist".
fn write_wav(path: &Path, album: &str, secs: usize) {
    use lofty::config::WriteOptions;
    use lofty::tag::{Accessor, Tag, TagExt, TagType};
    let mut wav = create_minimal_wav();
    let data = vec![0u8; 88_200 * secs];
    wav.truncate(40);
    wav.extend_from_slice(&(data.len() as u32).to_le_bytes());
    wav.extend_from_slice(&data);
    wav[4..8].copy_from_slice(&(36 + data.len() as u32).to_le_bytes());
    std::fs::write(path, wav).unwrap();
    let mut tag = Tag::new(TagType::Id3v2);
    tag.set_title("Allegro".into());
    tag.set_artist("Artist".into());
    tag.set_album(album.into());
    tag.save_to_path(path, WriteOptions::default()).unwrap();
}

/// v2.0 kept one row per title and artist: scanning the folder again adds the rest.
#[test]
fn a_library_that_lost_songs_gets_them_back_on_the_next_scan() {
    let conn = open_memory().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().to_str().unwrap();
    let scan = || import_scanned_songs(&conn, folder, None, None, None).unwrap();
    write_wav(&dir.path().join("first.wav"), "A", 1);
    assert_eq!(scan().imported, 1);
    write_wav(&dir.path().join("same_album.wav"), "A", 5);
    write_wav(&dir.path().join("other_album.wav"), "B", 1);

    let second = scan();
    assert_eq!((second.imported, second.skipped_exact, second.skipped), (2, 1, 1));
    let third = scan();
    assert_eq!((third.imported, third.replaced, third.skipped_exact), (0, 0, 3));
    let rows: i64 = conn.query_row("SELECT COUNT(*) FROM songs", [], |r| r.get(0)).unwrap();
    assert_eq!(rows, 3);
}
