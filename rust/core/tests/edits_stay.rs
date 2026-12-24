//! What a person typed in "Edit details" stays, whatever the file says later.

use std::path::Path;
use std::process::Command;
use std::time::{Duration, SystemTime};

use aurora_core::db::{open_and_migrate, queries};
use aurora_core::rusqlite::Connection;
use aurora_core::scanner::db::import_scanned_songs;

/// Write a short tagged tone, `age` seconds older than now so every rewrite has its own time.
fn tone(path: &Path, title: &str, genre: &str, age: u64) {
    let ok = Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=duration=1", "-c:a", "flac"])
        .args(["-metadata", &format!("title={title}"), "-metadata", "artist=File Artist"])
        .args(["-metadata", "album=File Album", "-metadata", &format!("genre={genre}")])
        .arg(path)
        .status()
        .expect("ffmpeg")
        .success();
    assert!(ok);
    let file = std::fs::File::options().write(true).open(path).unwrap();
    file.set_modified(SystemTime::now() - Duration::from_secs(age)).unwrap();
}

fn scan(conn: &Connection, folder: &Path) {
    import_scanned_songs(conn, folder.to_str().unwrap(), None, None, None).unwrap();
}

fn words(conn: &Connection) -> Vec<(String, Option<String>)> {
    conn.prepare("SELECT title, genre FROM songs ORDER BY id")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

#[test]
fn a_changed_file_does_not_write_over_what_was_typed() {
    let tmp = tempfile::tempdir().unwrap();
    let music = tmp.path().join("music");
    std::fs::create_dir(&music).unwrap();
    let file = music.join("a.flac");
    tone(&file, "From File", "Old Genre", 100);
    let conn = open_and_migrate(&tmp.path().join("aurora.db")).unwrap();
    scan(&conn, &music);

    queries::update_song(&conn, 1, Some("Typed Title"), None, None, None).unwrap();
    tone(&file, "From File Again", "New Genre", 50);
    scan(&conn, &music);

    assert_eq!(words(&conn), [("Typed Title".to_string(), Some("New Genre".to_string()))]);
}
