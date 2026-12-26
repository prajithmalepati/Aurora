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
        self.add_scanning("", name, tags);
    }

    /// As `add`, by a scan of the folder `scanned` only.
    fn add_scanning(&mut self, scanned: &str, name: &str, tags: Tags) {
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
            isrc: None,
            mbid: None,
        };
        let prefix = super::super::missing::folder_prefix(&self.root.path().to_string_lossy());
        // stored paths and the prefix must agree where the temp dir is a link
        let metadata = ScannedMetadata {
            file_path: format!("{prefix}{name}"),
            ..metadata
        };
        let scanned = match scanned {
            "" => prefix,
            below => format!("{prefix}{below}{}", std::path::MAIN_SEPARATOR),
        };
        import_one(&self.conn, &metadata, None, "now", &scanned, &mut self.result, &mut Vec::new()).unwrap();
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

#[test]
fn a_file_of_the_same_recording_in_no_lower_format_takes_the_row_of_a_file_that_is_not_there() {
    for (old, new) in [("old/s.flac", "new/s.flac"), ("old/s.mp3", "new/s.flac")] {
        let mut lib = Library::new();
        lib.add(old, SONG);
        lib.tag(old, "mine");
        let id = lib.id_of(old);
        std::fs::remove_dir_all(lib.path("old")).unwrap();
        lib.add_scanning("new", new, SONG);
        assert_eq!(lib.files(), [new]);
        assert_eq!((lib.id_of(new), lib.tags_of(new)), (id, vec!["mine".to_string()]));
    }
}

#[test]
fn a_lower_format_or_another_recording_does_not_take_the_row() {
    let mut lib = Library::new();
    lib.add("old/s.flac", SONG);
    std::fs::remove_dir_all(lib.path("old")).unwrap();
    lib.add_scanning("new", "new/s.mp3", SONG);
    assert_eq!(lib.files(), ["old/s.flac"]);
    lib.add_scanning("new", "new/other.flac", Tags { album: Some("B"), ..SONG });
    lib.add_scanning("new", "new/unknown.flac", Tags { secs: None, ..SONG });
    assert_eq!(lib.files(), ["new/other.flac", "new/unknown.flac", "old/s.flac"]);
}

/// The folder was renamed, or the music copied to another drive, and the new
/// place imported.
#[test]
fn importing_the_new_place_keeps_ids_and_tags() {
    let conn = open_memory().unwrap();
    let root = tempfile::tempdir().unwrap();
    let (old, new) = (root.path().join("old"), root.path().join("new"));
    std::fs::create_dir(&old).unwrap();
    write_wav(&old.join("1.wav"), "A", 1);
    write_wav(&old.join("2.wav"), "B", 1);
    let scan = |folder: &Path| import_scanned_songs(&conn, folder.to_str().unwrap(), None, None, None).unwrap();
    scan(&old);
    crate::db::queries::assign_tags(&conn, 1, &["mine".to_string()]).unwrap();
    let rows = || -> Vec<(i64, Option<String>, i64)> {
        conn.prepare("SELECT s.id, s.album, COUNT(t.tag_id) FROM songs s LEFT JOIN song_tags t ON t.song_id = s.id GROUP BY s.id ORDER BY s.id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    };
    let before = rows();
    std::fs::rename(&old, &new).unwrap();

    let result = scan(&new);

    assert_eq!((result.imported, result.moved, result.new_songs), (2, 2, 0));
    assert_eq!(rows(), before);
    let there: i64 = conn
        .query_row("SELECT COUNT(*) FROM songs WHERE instr(file_path, ?1) > 0 AND missing_since IS NULL",
            [format!("new{}", std::path::MAIN_SEPARATOR)], |r| r.get(0))
        .unwrap();
    assert_eq!(there, 2);
}

#[test]
fn two_copies_do_not_fight_over_the_row_of_a_file_that_is_gone() {
    let conn = open_memory().unwrap();
    let root = tempfile::tempdir().unwrap();
    let (old, new) = (root.path().join("old"), root.path().join("new"));
    std::fs::create_dir(&old).unwrap();
    write_wav(&old.join("s.wav"), "A", 1);
    let scan = |folder: &Path| import_scanned_songs(&conn, folder.to_str().unwrap(), None, None, None).unwrap();
    scan(&old);
    std::fs::remove_dir_all(&old).unwrap();
    std::fs::create_dir(&new).unwrap();
    write_wav(&new.join("one.wav"), "A", 1);
    write_wav(&new.join("two.wav"), "A", 1);
    let row = || -> (i64, i64, String) {
        conn.query_row("SELECT COUNT(*), id, file_path FROM songs", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap()
    };

    assert_eq!(scan(&new).new_songs, 0);
    let first = row();
    assert_eq!((first.0, first.1), (1, 1));
    assert_eq!(Path::new(&first.2).parent().unwrap().file_name().unwrap(), "new", "{}", first.2);
    for _ in 0..2 {
        let again = scan(&new);
        assert_eq!((again.imported, again.moved, again.skipped_same_format), (0, 0, 1));
        assert_eq!(row(), first);
    }
}

/// Every row of a query, as text.
fn rows_of(conn: &Connection, sql: &str) -> Vec<String> {
    use rusqlite::types::Value;
    let mut stmt = conn.prepare(sql).unwrap();
    let columns = stmt.column_count();
    stmt.query_map([], |r| {
        let row = (0..columns).map(|i| r.get::<_, Value>(i)).collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(format!("{row:?}"))
    })
    .unwrap()
    .map(Result::unwrap)
    .collect()
}

#[test]
fn a_better_copy_leaves_all_that_a_person_did_with_the_song() {
    let mut lib = Library::new();
    let track = Tags { track: Some(3), ..SONG };
    lib.add("s.mp3", track);
    let id = lib.id_of("s.mp3");
    lib.tag("s.mp3", "calm");
    let typed = serde_json::json!({ "title": "My Title", "genre": "Mine", "track_number": 9 });
    crate::db::edits::edit(&lib.conn, &[id], typed.as_object().unwrap()).unwrap();
    lib.conn
        .execute_batch(&format!(
            "UPDATE songs SET created_at = 'long ago' WHERE id = {id};
             INSERT INTO playlists (id, name, created_at, updated_at) VALUES (1, 'Liked', 'x', 'x'), (2, 'P', 'x', 'x');
             INSERT INTO playlist_songs (playlist_id, song_id, position, added_at, start_time_ms, end_time_ms, copy_path) VALUES
               (1, {id}, 4, 'then', 0, 0, NULL), (2, {id}, 7, 'later', 1500, 90000, '/other/s.mp3');
             INSERT INTO playlist_missing (playlist_id, position, title, artist, refused, added_at) VALUES
               (2, 8, 'a', 'Artist', '911 {id} 921', 'x'), (2, 9, 'b', 'Artist', NULL, 'x');
             INSERT INTO aurora_ext (song_id, play_count, last_played_at) VALUES ({id}, 4, 'y');
             INSERT INTO play_events (id, song_id, started_at, listened_ms) VALUES (1, {id}, 1000, 60000), (2, {id}, 2000, 60000);
             INSERT INTO scrobble_queue (play_event_id, provider, title, artist, state)
               VALUES (1, 'listenbrainz', 'My Title', 'Artist', 'pending');
             INSERT INTO lyrics_cache (song_id, source, plain, fetched_at) VALUES ({id}, 'lrc', 'la', 5);
             INSERT INTO kept_lists (id, playlist_id, added_at) VALUES (1, 2, 'x');
             INSERT INTO kept_songs (list_id, song_id) VALUES (1, {id});"
        ))
        .unwrap();
    let all = [
        ("id, when it came, typed words", "SELECT id, created_at, title, genre, track_number, user_edits FROM songs"),
        ("tags", "SELECT * FROM song_tags"),
        ("likes, places in playlists, cuts, copy_path", "SELECT * FROM playlist_songs ORDER BY id"),
        ("waiting and refused rows", "SELECT * FROM playlist_missing ORDER BY id"),
        ("play count", "SELECT * FROM aurora_ext"),
        ("plays", "SELECT * FROM play_events ORDER BY id"),
        ("scrobbles", "SELECT * FROM scrobble_queue"),
        ("lyrics", "SELECT * FROM lyrics_cache"),
        ("kept songs", "SELECT * FROM kept_songs"),
    ];
    let before = all.map(|(_, sql)| rows_of(&lib.conn, sql));
    assert!(before.iter().all(|rows| !rows.is_empty()));

    lib.add("s.flac", track);

    assert_eq!(lib.summary(), (1, 1, 0, 0));
    assert_eq!(lib.files(), ["s.flac"]);
    assert_eq!(rows_of(&lib.conn, "SELECT file_format FROM songs"), [r#"[Text("flac")]"#]);
    for ((what, sql), before) in all.iter().zip(before) {
        assert_eq!(rows_of(&lib.conn, sql), before, "{what}");
    }
    assert_eq!(lib.result.replaced_songs[0]["id"], id);
}

#[test]
fn a_better_copy_without_a_cover_leaves_the_old_one_and_its_colors() {
    let mut lib = Library::new();
    lib.add("s.mp3", SONG);
    lib.conn
        .execute_batch(
            "UPDATE songs SET album_art_path = 'a.jpg', dominant_color = 'c1', dominant_color_2 = 'c2',
             bleed_thumb = x'01', bleed_region_x = 1, bleed_region_y = 2, bleed_region_w = 3, bleed_region_h = 4",
        )
        .unwrap();
    let cover = "SELECT album_art_path, dominant_color, dominant_color_2, bleed_thumb, \
                 bleed_region_x, bleed_region_y, bleed_region_w, bleed_region_h FROM songs";
    let before = rows_of(&lib.conn, cover);
    lib.add("s.flac", SONG);
    assert_eq!(lib.files(), ["s.flac"]);
    assert_eq!(rows_of(&lib.conn, cover), before);
}

#[test]
fn a_song_that_was_streamed_plays_from_its_file_once_there_is_one() {
    let mut lib = Library::new();
    lib.conn
        .execute_batch(
            "INSERT INTO songs (id, title, artist, album, duration, source, external_id, stream_url, artwork_url, created_at, updated_at)
             VALUES (5, 'Allegro', 'Artist', 'A', 200, 'addon:x', 'e', 'http://s', 'http://a', 'x', 'x')",
        )
        .unwrap();
    lib.add("s.flac", SONG);
    assert_eq!(lib.id_of("s.flac"), 5);
    let from = "SELECT source, external_id, stream_url, stream_url_expires_at, artwork_url FROM songs";
    assert_eq!(rows_of(&lib.conn, from), [r#"[Text("local_scan"), Null, Null, Null, Null]"#]);
}

#[test]
fn a_better_copy_that_cannot_be_written_changes_nothing() {
    let mut lib = Library::new();
    lib.add("s.mp3", SONG);
    lib.conn
        .execute_batch(
            "CREATE TRIGGER no BEFORE UPDATE OF source ON songs BEGIN SELECT RAISE(ABORT, 'boom'); END;",
        )
        .unwrap();
    let before = rows_of(&lib.conn, "SELECT * FROM songs");
    lib.add("s.flac", SONG);
    assert_eq!(rows_of(&lib.conn, "SELECT * FROM songs"), before);
    assert_eq!((lib.result.replaced, lib.result.errors.len()), (0, 1));
}

/// A song as `write_wav` makes it, in the format of the name, with a cover of one color.
fn with_cover(path: &Path, rgb: [u8; 3]) -> Vec<u8> {
    use lofty::config::WriteOptions;
    use lofty::file::{AudioFile, TaggedFileExt};
    use lofty::picture::{MimeType, Picture, PictureType};
    let status = std::process::Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=duration=1"])
        .args(["-metadata", "title=Allegro", "-metadata", "artist=Artist", "-metadata", "album=A"])
        .arg(path)
        .status()
        .unwrap();
    assert!(status.success());
    let mut png = std::io::Cursor::new(Vec::new());
    image::RgbImage::from_pixel(100, 100, image::Rgb(rgb)).write_to(&mut png, image::ImageFormat::Png).unwrap();
    let png = png.into_inner();
    let mut file = lofty::read_from_path(path).unwrap();
    let cover = Picture::unchecked(png.clone()).pic_type(PictureType::CoverFront).mime_type(MimeType::Png).build();
    file.primary_tag_mut().unwrap().push_picture(cover);
    file.save_to_path(path, WriteOptions::default()).unwrap();
    png
}

#[test]
fn a_cover_is_on_disk_and_out_of_memory_before_its_song_is_written() {
    if !crate::scanner::tests::ffmpeg_available() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.flac");
    let png = with_cover(&path, [200, 30, 30]);

    let read = read_file(&mut ReadGuard::begin(scanning_dir()), &path);

    let Read::Song(metadata, cover) = read else { panic!("not read") };
    assert!(metadata.album_art_bytes.is_none());
    assert!(metadata.dominant_color.is_some());
    assert_eq!(std::fs::read(paths::ALBUM_ART_DIR.join(cover.unwrap())).unwrap(), png);
}

#[test]
fn of_a_song_in_two_formats_the_cover_of_the_better_one_is_shown() {
    if !crate::scanner::tests::ffmpeg_available() {
        return;
    }
    let conn = open_memory().unwrap();
    let dir = tempfile::tempdir().unwrap();
    with_cover(&dir.path().join("s.mp3"), [30, 30, 200]);
    let png = with_cover(&dir.path().join("s.flac"), [30, 200, 30]);

    import_scanned_songs(&conn, dir.path().to_str().unwrap(), None, None, None).unwrap();

    let (songs, format, cover): (i64, String, String) = conn
        .query_row("SELECT COUNT(*), file_format, album_art_path FROM songs", [], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .unwrap();
    assert_eq!((songs, format.as_str()), (1, "flac"));
    assert_eq!(std::fs::read(paths::ALBUM_ART_DIR.join(cover)).unwrap(), png);
}

/// Artist and number of songs of every album on the wall, with its name.
fn wall(lib: &Library) -> Vec<(String, String, i64)> {
    let word = |v: &serde_json::Value| v.as_str().unwrap().to_string();
    let (albums, _) = crate::db::queries::list_albums(&lib.conn).unwrap();
    let row = |a: &serde_json::Value| (word(&a["album_name"]), word(&a["album_artist"]), a["song_count"].as_i64().unwrap());
    albums.iter().map(row).collect()
}

/// Album shown and album of the file, by id.
fn album_words(lib: &Library) -> Vec<(String, Option<String>)> {
    let mut stmt = lib.conn.prepare("SELECT album, album_tag FROM songs ORDER BY id").unwrap();
    stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(|r| r.unwrap()).collect()
}

const FILM: &str = "Harbor Lights";
const SINGLE: &str = r#"Allegro (From "Harbor Lights") - Single"#;

#[test]
fn a_single_and_the_same_song_on_the_films_album_stay_two_songs() {
    let single = Tags { album: Some(SINGLE), ..SONG };
    let on_album = Tags { album: Some(FILM), ..SONG };
    let both = vec![(FILM.to_string(), Some(SINGLE.to_string())), (FILM.to_string(), None)];

    let mut lib = Library::new();
    lib.add("single.mp3", single);
    lib.add("album.flac", on_album);
    assert_eq!(lib.files(), ["album.flac", "single.mp3"]);
    assert_eq!(lib.summary(), (2, 0, 0, 0));
    assert_eq!(album_words(&lib), both);
    assert_eq!(lib.result.songs[0]["album"], FILM);

    // a copy of the single is one, a better one is the same song, and so is a moved one
    lib.tag("single.mp3", "mine");
    lib.add("copy.mp3", single);
    assert_eq!(lib.summary(), (2, 0, 1, 0));
    lib.add("single.flac", single);
    assert_eq!(lib.summary(), (2, 1, 1, 0));
    lib.remove("single.flac");
    lib.remove("album.flac");
    lib.add("new/album.flac", on_album);
    lib.add("new/single.flac", single);
    assert_eq!(lib.files(), ["new/album.flac", "new/single.flac"]);
    assert_eq!(lib.tags_of("new/single.flac"), ["mine"]);
    assert_eq!(album_words(&lib), both);
}

#[test]
fn a_file_that_gets_another_album_loses_the_old_word() {
    let mut lib = Library::new();
    lib.add("a.mp3", Tags { album: Some(SINGLE), ..SONG });
    lib.conn.execute("UPDATE songs SET file_mtime = 5", []).unwrap();
    lib.add("a.mp3", Tags { album: Some("Low Tide"), ..SONG });
    assert_eq!(album_words(&lib), [("Low Tide".to_string(), None)]);
}

#[test]
fn two_singles_of_one_film_are_one_album() {
    let mut lib = Library::new();
    lib.add("a.mp3", Tags { album: Some(SINGLE), ..SONG });
    lib.add("b.mp3", Tags { album: Some(r#"Low Tide [From "Harbor Lights"]"#), secs: Some(300), ..SONG });
    assert_eq!(wall(&lib), [(FILM.to_string(), "Artist".to_string(), 2)]);
    lib.conn.execute("UPDATE songs SET artist = 'Mira Vale' WHERE id = 2", []).unwrap();
    assert_eq!(wall(&lib), [(FILM.to_string(), "Various Artists".to_string(), 2)]);
}

/// id, file, artist, album artist, album shown, album of the file
type FilmRow<'a> = (i64, &'a str, &'a str, Option<&'a str>, &'a str, Option<&'a str>);

fn films(rows: &[FilmRow]) -> Library {
    let lib = Library::new();
    for (id, path, artist, album_artist, album, album_tag) in rows {
        lib.conn
            .execute(
                "INSERT INTO songs (id, title, artist, album_artist, album, album_tag, file_path, source, created_at, updated_at) \
                 VALUES (?1, 'Song ' || ?1, ?2, ?3, ?4, ?5, ?6, 'local_scan', 'x', 'x')",
                rusqlite::params![id, artist, album_artist, album, album_tag, path],
            )
            .unwrap();
    }
    lib
}

fn tile(artist: &str, songs: i64) -> (String, String, i64) {
    (FILM.to_string(), artist.to_string(), songs)
}

/// The artist and the songs of the page that opens for the film and `artist`.
fn page(lib: &Library, artist: &str) -> (Option<String>, Vec<i64>) {
    let (named, songs) = crate::db::queries::get_album_songs(&lib.conn, FILM, Some(artist)).unwrap();
    (named, songs.iter().map(|s| s["id"].as_i64().unwrap()).collect())
}

const LOW: Option<&str> = Some(r#"Low (From "Harbor Lights") - Single"#);
const HIGH: Option<&str> = Some(r#"High (From "Harbor Lights") - Single"#);

#[test]
fn singles_of_one_film_by_two_singers_are_one_album_in_one_folder_and_in_two() {
    for second in ["/m/one/b.mp3", "/m/two/b.mp3"] {
        let lib = films(&[
            (1, "/m/one/a.mp3", "Mira Vale feat. Guest", Some("Mira Vale"), FILM, LOW),
            (2, second, "Ode Finch & Guest", Some("Ode Finch"), FILM, HIGH),
        ]);
        assert_eq!(wall(&lib), [tile("Various Artists", 2)], "{second}");
        for asked in ["Various Artists", "Mira Vale", "Ode Finch", "Ode Finch & Guest"] {
            assert_eq!(page(&lib, asked), (Some("Various Artists".to_string()), vec![1, 2]), "{asked}");
        }
    }
}

#[test]
fn singles_of_one_film_by_one_singer_have_that_singers_name() {
    let lib = films(&[
        (1, "/m/one/a.mp3", "Mira Vale", Some("Mira Vale"), FILM, LOW),
        (2, "/m/two/b.mp3", "Mira Vale feat. Guest", Some("Label"), FILM, HIGH),
    ]);
    assert_eq!(wall(&lib), [tile("Mira Vale", 2)]);
}

#[test]
fn an_album_with_the_films_name_in_another_folder_stays_its_own() {
    let lib = films(&[
        (1, "/m/one/a.mp3", "Mira Vale", Some("Mira Vale"), FILM, LOW),
        (2, "/m/two/b.mp3", "Ode Finch", Some("Ode Finch"), FILM, HIGH),
        (3, "/m/pop/c.mp3", "The Quays", Some("The Quays"), FILM, None),
        (4, "/m/loose/d.mp3", "The Piers", None, FILM, None),
    ]);
    assert_eq!(wall(&lib), [tile("The Piers", 1), tile("The Quays", 1), tile("Various Artists", 2)]);
    assert_eq!(page(&lib, "The Quays"), (Some("The Quays".to_string()), vec![3]));
    assert_eq!(page(&lib, "Mira Vale"), (Some("Various Artists".to_string()), vec![1, 2]));
}

#[test]
fn a_single_in_the_folder_of_the_soundtrack_joins_it() {
    for (album_artist, shown) in [(Some("Composer"), "Composer"), (None, "Various Artists")] {
        let lib = films(&[
            (1, "/m/film/1.mp3", "Composer", album_artist, FILM, None),
            (2, "/m/film/2.mp3", "Mira Vale", Some("Mira Vale"), FILM, LOW),
            (3, "/m/two/b.mp3", "Ode Finch", Some("Ode Finch"), FILM, HIGH),
        ]);
        let mut tiles = [tile("Ode Finch", 1), tile(shown, 2)];
        tiles.sort();
        assert_eq!(wall(&lib), tiles, "{shown}");
        assert_eq!(page(&lib, "Mira Vale"), (Some(shown.to_string()), vec![1, 2]));
    }
}

#[test]
fn a_typed_album_artist_keeps_a_single_apart() {
    let lib = films(&[
        (1, "/m/one/a.mp3", "Mira Vale", Some("Mira Vale"), FILM, LOW),
        (2, "/m/one/b.mp3", "Ode Finch", Some("Ode Finch"), FILM, HIGH),
        (3, "/m/one/c.mp3", "Ode Finch", Some("Ode Finch"), FILM, HIGH),
    ]);
    let typed = serde_json::json!({"album_artist": "Typed Artist"});
    crate::db::edits::edit(&lib.conn, &[3], typed.as_object().unwrap()).unwrap();
    assert_eq!(wall(&lib), [tile("Typed Artist", 1), tile("Various Artists", 2)]);
    assert_eq!(page(&lib, "Typed Artist"), (Some("Typed Artist".to_string()), vec![3]));
}
