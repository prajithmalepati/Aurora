//! What a person typed in "Edit details" stays, whatever the file or the music server says later.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use std::path::Path;
use std::process::Command;
use std::time::{Duration, SystemTime};

use aurora_core::db::lyrics::{self, CachedLyrics};
use aurora_core::db::{edits, open_and_migrate, queries, scrobble, servers, tag_io};
use aurora_core::rusqlite::Connection;
use aurora_core::scanner::backfill::backfill_tag_fields;
use aurora_core::scanner::db::import_scanned_songs;
use aurora_core::scanner::remote::FileTags;
use aurora_core::subsonic::RemoteSong;
use aurora_core::webdav::names::from_path;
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
fn another_name_forgets_the_looked_up_lyrics_and_keeps_the_files_own() {
    let lib = Library::new();
    for name in ["a.flac", "b.flac", "c.flac"] {
        tone(&lib.file(name), if name == "a.flac" { 1 } else if name == "b.flac" { 2 } else { 3 }, 100);
    }
    lib.scan();
    let held = |id: i64| lyrics::get_cached(&lib.conn, id).unwrap().map(|c| (c.source, c.synced));
    let keep = |id: i64, source: &str, synced: Option<&str>| {
        let row = CachedLyrics { source: source.into(), synced: synced.map(Into::into), plain: None, fetched_at: 1 };
        lyrics::put_cached(&lib.conn, id, &row).unwrap();
    };
    let fill = || {
        keep(1, "lrclib", None);
        keep(2, "none", None);
        keep(3, "embedded", Some("[]"));
    };

    fill();
    for id in 1..=3 {
        lib.type_words(id, &["year", "genre", "track_number", "disc_number"]);
    }
    assert!(held(1).is_some() && held(2).is_some(), "lyrics are not asked for by these");

    for field in ["title", "artist", "album", "album_artist"] {
        fill();
        let before: Vec<_> = (1..=3).flat_map(|id| lib.type_words(id, &[field])).collect();
        assert_eq!((held(1), held(2)), (None, None), "{field}");
        assert_eq!(held(3), Some(("embedded".into(), None)), "the file's words stay, the lookup is asked again");

        fill();
        edits::restore(&lib.conn, &before).unwrap();
        assert_eq!(held(1), None, "Undo of {field} renames too");
    }

    lib.type_words(1, &["title"]);
    fill();
    let words = edits::read_file(lib.file("a.flac").to_str().unwrap()).unwrap();
    edits::take_file(&lib.conn, 1, Some(&words)).unwrap();
    assert_eq!(held(1), None);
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

    // forgotten: the server's words, as last heard, are back at once; its artist list with the next sync
    let before = edits::take_file(&lib.conn, 1, None).unwrap();
    let server_words = (json!("Title 2"), json!("Server Artist"), json!("Album 2"));
    let row = lib.words().remove(0);
    assert_eq!((&row[0], &row[1], &row[2]), (&server_words.0, &server_words.1, &server_words.2));
    edits::restore(&lib.conn, &[before]).unwrap();
    assert_eq!(lib.words()[0][..3], typed()[..3]);

    edits::take_file(&lib.conn, 1, None).unwrap();
    servers::upsert_songs(&lib.conn, server, &[song(2)]).unwrap();
    let row = lib.words().remove(0);
    assert_eq!((&row[0], &row[1], &row[2]), (&server_words.0, &server_words.1, &server_words.2));
    assert_ne!(row[8], Value::Null);
}

#[test]
fn a_file_in_cloud_storage_leaves_typed_words_too() {
    let lib = Library::new();
    let server = servers::insert(&lib.conn, "webdav", "Cloud", "http://h", "u").unwrap();
    let path = "Path Artist/Path Album/01 Path Title.flac";
    let listed = |stamp: f64| servers::FileSong {
        path: path.into(),
        named: from_path(path).unwrap(),
        size: Some(1),
        stamp,
    };
    let list = |stamp| servers::upsert_files(&lib.conn, server, &[listed(stamp)]).unwrap();
    let unread = || servers::unread(&lib.conn, server).unwrap().len();
    let shown = || lib.words().remove(0);

    list(1.0);
    let by_path = shown();
    lib.type_words(1, &[]);
    // it says no title and no album: those stand under what was typed as the path has them
    let tags = FileTags {
        artist: Some("File Artist".into()),
        artists: vec!["File Artist".into(), "Guest".into()],
        year: Some(2001),
        ..FileTags::default()
    };
    servers::set_tags(&lib.conn, 1, Some(&tags)).unwrap();
    assert_eq!(shown(), typed());
    list(2.0);
    servers::set_tags(&lib.conn, 1, Some(&tags)).unwrap();
    assert_eq!((shown(), unread()), (typed(), 0));

    // the file's words are back at once, and it is read once more for its artist lists
    edits::take_file(&lib.conn, 1, None).unwrap();
    let row = shown();
    assert_eq!((&row[0], &row[1], &row[2], &row[4]), (&by_path[0], &json!("File Artist"), &by_path[2], &json!(2001)));
    assert_eq!((&row[8], unread()), (&Value::Null, 1));
    servers::set_tags(&lib.conn, 1, Some(&tags)).unwrap();
    assert_eq!((shown()[8].clone(), unread()), (json!("[\"File Artist\",\"Guest\"]"), 0));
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

const SINGLE: &str = r#"Paper Lanterns (From "Harbor Lights") - Single"#;

fn film_song(album: &str) -> RemoteSong {
    RemoteSong {
        id: "s1".into(),
        title: "Paper Lanterns".into(),
        artist: "Mira Vale".into(),
        album: Some(album.into()),
        duration: Some(200),
        ..RemoteSong::default()
    }
}

/// Of the first song: the album shown, and the one its file says where that differs.
fn album(lib: &Library) -> (String, Option<String>) {
    lib.conn
        .query_row("SELECT album, album_tag FROM songs WHERE id = 1", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
}

#[test]
fn a_typed_album_wins_over_the_film_and_taking_it_back_shows_the_film_again() {
    let lib = Library::new();
    let server = servers::insert(&lib.conn, "subsonic", "Home", "http://h", "u").unwrap();
    let sync = |name: &str| servers::upsert_songs(&lib.conn, server, &[film_song(name)]).unwrap();
    let film = ("Harbor Lights".to_string(), Some(SINGLE.to_string()));
    let typed = ("Typed Album".to_string(), None);
    let noted = || -> Value {
        let edits: String = lib.conn.query_row("SELECT user_edits FROM songs", [], |r| r.get(0)).unwrap();
        serde_json::from_str(&edits).unwrap()
    };

    sync(SINGLE);
    assert_eq!(album(&lib), film);
    assert_eq!(sync(SINGLE).unchanged, 1);

    let before = lib.type_words(1, &["album"]);
    assert_eq!((album(&lib), noted()), (typed.clone(), json!({"album": SINGLE})));
    assert_eq!(sync(SINGLE).unchanged, 1);
    edits::restore(&lib.conn, &before).unwrap();
    assert_eq!(album(&lib), film);

    // another word of the server's while the typed one stands
    lib.type_words(1, &["album"]);
    let other = r#"Paper Lanterns [Songs from "Low Tide"]"#;
    assert_eq!(sync(other).updated, 1);
    assert_eq!((album(&lib), noted()), (typed.clone(), json!({"album": other})));
    let before = edits::take_file(&lib.conn, 1, None).unwrap();
    assert_eq!(album(&lib), ("Low Tide".to_string(), Some(other.to_string())));
    edits::restore(&lib.conn, &[before]).unwrap();
    assert_eq!((album(&lib), noted()), (typed, json!({"album": other})));

    // as the file is read now
    tone(&lib.file("a.flac"), 1, 100);
    let mut words = edits::read_file(lib.file("a.flac").to_str().unwrap()).unwrap();
    words.album = Some(SINGLE.into());
    edits::take_file(&lib.conn, 1, Some(&words)).unwrap();
    assert_eq!(album(&lib), film);
}

#[test]
fn what_leaves_the_library_names_the_album_as_the_file_does() {
    let lib = Library::new();
    let server = servers::insert(&lib.conn, "subsonic", "Home", "http://h", "u").unwrap();
    servers::upsert_songs(&lib.conn, server, &[film_song(SINGLE)]).unwrap();
    lib.conn
        .execute_batch(
            "INSERT INTO playlists (id, name, created_at, updated_at) VALUES (1, 'p', 'x', 'x');
             INSERT INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (1, 1, 0, 'x');",
        )
        .unwrap();
    queries::assign_tags(&lib.conn, 1, &["calm".to_string()]).unwrap();
    let sent = || {
        let exported = queries::get_playlist_for_export(&lib.conn, 1).unwrap().unwrap().1;
        [
            lyrics::song_lookup(&lib.conn, 1).unwrap().unwrap().album,
            scrobble::song_snapshot(&lib.conn, 1).unwrap().unwrap().album,
            tag_io::export_tags(&lib.conn).unwrap().songs[0].album.clone(),
            exported[0]["album"].as_str().map(str::to_string),
        ]
    };
    assert_eq!(sent(), [SINGLE; 4].map(|name| Some(name.to_string())));
    lib.type_words(1, &["album"]);
    assert_eq!(sent(), ["Typed Album"; 4].map(|name| Some(name.to_string())));
}

#[test]
fn a_film_named_by_a_file_in_cloud_storage_keeps_the_files_word() {
    let lib = Library::new();
    let server = servers::insert(&lib.conn, "webdav", "Cloud", "http://h", "u").unwrap();
    let path = r#"Mira Vale/Paper Lanterns (From "Harbor Lights")/01 Paper Lanterns.flac"#;
    let file = servers::FileSong { path: path.into(), named: from_path(path).unwrap(), size: Some(1), stamp: 1.0 };
    servers::upsert_files(&lib.conn, server, &[file]).unwrap();
    let by_path = ("Harbor Lights".to_string(), Some(r#"Paper Lanterns (From "Harbor Lights")"#.to_string()));
    assert_eq!(album(&lib), by_path);

    servers::set_tags(&lib.conn, 1, Some(&FileTags::default())).unwrap();
    assert_eq!(album(&lib), by_path, "a file without an album keeps what its path says");
    servers::set_tags(&lib.conn, 1, Some(&FileTags { album: Some(SINGLE.into()), ..FileTags::default() })).unwrap();
    assert_eq!(album(&lib), ("Harbor Lights".to_string(), Some(SINGLE.to_string())));
    assert_eq!(servers::covers(&lib.conn, server).unwrap()[0].album.as_deref(), Some(SINGLE));
}

#[test]
fn a_moved_song_of_a_server_is_known_by_the_servers_album() {
    let lib = Library::new();
    let server = servers::insert(&lib.conn, "subsonic", "Home", "http://h", "u").unwrap();
    let look = |id: &str, name: &str| {
        servers::upsert_songs(&lib.conn, server, &[RemoteSong { id: id.into(), ..film_song(name) }]).unwrap();
        servers::mark_missing(&lib.conn, server, &[id.to_string()].into(), servers::Gone::Mark).unwrap();
        let rows = "SELECT group_concat(id || ' ' || external_id, ', ') FROM (SELECT * FROM songs ORDER BY id)";
        lib.conn.query_row(rows, [], |r| r.get::<_, String>(0)).unwrap()
    };
    assert_eq!(look("s1", SINGLE), "1 s1");
    assert_eq!(look("s2", "Harbor Lights"), "1 s1, 2 s2", "the film's own album is another one");
    assert_eq!(look("s3", SINGLE), "1 s3, 2 s2");
}
