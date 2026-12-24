//! What a person typed in "Edit details" stays, whatever the file or the music server says later.

use std::path::Path;
use std::process::Command;
use std::time::{Duration, SystemTime};

use aurora_core::db::{edits, open_and_migrate, queries, servers};
use aurora_core::rusqlite::Connection;
use aurora_core::scanner::backfill::backfill_tag_fields;
use aurora_core::scanner::db::import_scanned_songs;
use aurora_core::subsonic::RemoteSong;
use serde_json::{Value, json};

const TYPED: [(&str, &str); 8] = [
    ("title", "\"Typed Title\""),
    ("artist", "\"Typed Artist\""),
    ("album", "\"Typed Album\""),
    ("album_artist", "\"Typed Album Artist\""),
    ("year", "1977"),
    ("genre", "\"Typed Genre\""),
    ("track_number", "7"),
    ("disc_number", "3"),
];

/// Write a short tagged tone, `age` seconds older than now so every rewrite has its own time.
/// `v` marks each of the eight words, so that two versions differ in all of them.
fn tone(path: &Path, v: u32, age: u64) {
    let tags = [
        format!("title=Title {v}"),
        "artist=File Artist feat. Guest".to_string(),
        format!("album=Album {v}"),
        format!("album_artist=Album Artist {v}"),
        format!("date={}", 2000 + v),
        format!("genre=Genre {v}"),
        format!("track={v}"),
        format!("disc={v}"),
    ];
    let mut ffmpeg = Command::new("ffmpeg");
    ffmpeg.args(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=duration=1"]);
    for tag in &tags {
        ffmpeg.args(["-metadata", tag]);
    }
    assert!(ffmpeg.arg(path).status().expect("ffmpeg").success());
    let file = std::fs::File::options().write(true).open(path).unwrap();
    file.set_modified(SystemTime::now() - Duration::from_secs(age)).unwrap();
}

struct Library {
    tmp: tempfile::TempDir,
    conn: Connection,
}

impl Library {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir(tmp.path().join("music")).unwrap();
        let conn = open_and_migrate(&tmp.path().join("aurora.db")).unwrap();
        Library { tmp, conn }
    }

    fn file(&self, name: &str) -> std::path::PathBuf {
        self.tmp.path().join("music").join(name)
    }

    fn scan(&self) {
        let music = self.tmp.path().join("music");
        import_scanned_songs(&self.conn, music.to_str().unwrap(), None, None, None).unwrap();
    }

    /// The word columns of every song, in the order of `TYPED`, with the artist lists after them.
    fn words(&self) -> Vec<Vec<Value>> {
        let mut columns: Vec<&str> = TYPED.iter().map(|(c, _)| *c).collect();
        columns.extend(["artists", "featured_artists"]);
        let sql = format!("SELECT json_array({}) FROM songs ORDER BY id", columns.join(", "));
        self.conn
            .prepare(&sql)
            .unwrap()
            .query_map([], |r| r.get::<_, String>(0))
            .unwrap()
            .map(|row| serde_json::from_str(&row.unwrap()).unwrap())
            .collect()
    }

    fn type_words(&self, id: i64, only: &[&str]) -> Vec<edits::Before> {
        let fields = TYPED
            .iter()
            .filter(|(name, _)| only.is_empty() || only.contains(name))
            .map(|(name, value)| (name.to_string(), serde_json::from_str(value).unwrap()))
            .collect();
        edits::edit(&self.conn, &[id], &fields).unwrap()
    }
}

fn typed() -> Vec<Value> {
    let mut row: Vec<Value> = TYPED.iter().map(|(_, v)| serde_json::from_str(v).unwrap()).collect();
    row.extend([Value::Null, Value::Null]);
    row
}

#[test]
fn a_changed_file_does_not_write_over_what_was_typed() {
    let lib = Library::new();
    tone(&lib.file("a.flac"), 1, 100);
    lib.scan();
    queries::update_song(&lib.conn, 1, Some("Typed Title"), None, None, None).unwrap();
    tone(&lib.file("a.flac"), 2, 50);
    lib.scan();

    let row = &lib.words()[0];
    assert_eq!(row[0], "Typed Title");
    assert_eq!(row[5], "Genre 2", "what was not typed comes from the file");
}

#[test]
fn every_field_stays_through_a_changed_file_and_a_move() {
    let lib = Library::new();
    tone(&lib.file("a.flac"), 1, 100);
    lib.scan();
    lib.type_words(1, &[]);
    assert_eq!(lib.words(), [typed()]);

    tone(&lib.file("a.flac"), 2, 50);
    lib.scan();
    assert_eq!(lib.words(), [typed()]);

    // moved: still known by the words of its file, which are those of the last look
    std::fs::rename(lib.file("a.flac"), lib.file("moved.flac")).unwrap();
    lib.scan();
    assert_eq!(lib.words(), [typed()]);
    let (id, path): (i64, String) = lib
        .conn
        .query_row("SELECT id, file_path FROM songs", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    assert_eq!(id, 1);
    assert!(path.ends_with("moved.flac"), "{path}");
}

#[test]
fn a_better_copy_takes_the_typed_words_with_it() {
    let lib = Library::new();
    tone(&lib.file("a.mp3"), 1, 100);
    lib.scan();
    lib.type_words(1, &["title", "artist", "year"]);
    tone(&lib.file("a.flac"), 1, 50);
    lib.scan();

    let rows = lib.words();
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!((&rows[0][0], &rows[0][1], &rows[0][4]), (&json!("Typed Title"), &json!("Typed Artist"), &json!(1977)));
    assert_eq!((&rows[0][2], &rows[0][8]), (&json!("Album 1"), &Value::Null));
}

#[test]
fn the_late_reading_of_tags_leaves_typed_words() {
    let lib = Library::new();
    tone(&lib.file("a.flac"), 1, 100);
    lib.scan();
    lib.type_words(1, &["year", "genre"]);
    lib.conn.execute_batch("UPDATE songs SET metadata_version = 0, track_number = NULL").unwrap();
    backfill_tag_fields(&lib.conn, None).unwrap();

    let row = &lib.words()[0];
    assert_eq!((&row[4], &row[5], &row[6]), (&json!(1977), &json!("Typed Genre"), &json!(1)));
}

#[test]
fn a_sync_leaves_typed_words_and_takes_the_rest() {
    let lib = Library::new();
    let server = servers::insert(&lib.conn, "subsonic", "Home", "http://h", "u").unwrap();
    let song = |v: i64| RemoteSong {
        id: "s1".into(),
        title: format!("Title {v}"),
        artist: "Server Artist".into(),
        artists: vec!["Server Artist".into(), "Guest".into()],
        album: Some(format!("Album {v}")),
        album_artist: Some(format!("Album Artist {v}")),
        year: Some(2000 + v),
        genre: Some(format!("Genre {v}")),
        track_number: Some(v),
        disc_number: Some(v),
        ..RemoteSong::default()
    };
    servers::upsert_songs(&lib.conn, server, &[song(1)]).unwrap();
    lib.type_words(1, &["title", "artist", "album"]);
    let counts = servers::upsert_songs(&lib.conn, server, &[song(2)]).unwrap();
    assert_eq!(counts.updated, 1);

    let row = lib.words().remove(0);
    assert_eq!(row[..3], typed()[..3]);
    assert_eq!((&row[3], &row[4], &row[8]), (&json!("Album Artist 2"), &json!(2002), &Value::Null));
    let again = servers::upsert_songs(&lib.conn, server, &[song(2)]).unwrap();
    assert_eq!((again.updated, again.unchanged), (0, 1));

    // forgotten: the next sync brings the server's words back
    edits::take_file(&lib.conn, 1, None).unwrap();
    servers::upsert_songs(&lib.conn, server, &[song(2)]).unwrap();
    let row = lib.words().remove(0);
    assert_eq!((&row[0], &row[1], &row[2]), (&json!("Title 2"), &json!("Server Artist"), &json!("Album 2")));
}

#[test]
fn the_files_details_come_back_and_undo_brings_the_typed_ones() {
    let lib = Library::new();
    tone(&lib.file("a.flac"), 1, 100);
    lib.scan();
    let file_words = lib.words();
    lib.type_words(1, &[]);

    let words = edits::read_file(lib.file("a.flac").to_str().unwrap()).unwrap();
    let before = edits::take_file(&lib.conn, 1, Some(&words)).unwrap();
    assert_eq!(lib.words(), file_words);

    edits::restore(&lib.conn, &[before]).unwrap();
    assert_eq!(lib.words(), [typed()]);
    tone(&lib.file("a.flac"), 2, 50);
    lib.scan();
    assert_eq!(lib.words(), [typed()], "the marks came back too");
}
