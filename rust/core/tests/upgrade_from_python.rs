//! Aurora up to 1.0.0 had a backend in Python. `fixtures/library-0.1.1.sql` is a
//! library written by the one of 0.1.1: it must open with everything in it.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use aurora_core::db::open_and_migrate;
use rusqlite::{Connection, types::Value};

const TABLES: [&str; 6] = ["songs", "tags", "song_tags", "playlists", "playlist_songs", "watched_folders"];

fn rows(conn: &Connection, sql: &str) -> Vec<Vec<Value>> {
    let mut stmt = conn.prepare(sql).unwrap();
    let width = stmt.column_count();
    stmt.query_map([], |r| (0..width).map(|i| r.get(i)).collect())
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

/// Everything in `table`, by the columns the old version knew.
fn columns(conn: &Connection, table: &str) -> String {
    let names: Vec<String> = conn
        .prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    format!("SELECT {} FROM {table} ORDER BY id", names.join(", "))
}

#[test]
fn a_library_of_the_python_version_keeps_songs_tags_and_playlists() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("aurora.db");
    #[expect(clippy::disallowed_methods, reason = "this one is written as the old version wrote it")]
    let old = Connection::open(&path).unwrap();
    old.execute_batch("PRAGMA foreign_keys = OFF;").unwrap();
    old.execute_batch(include_str!("fixtures/library-0.1.1.sql")).unwrap();
    let before = TABLES.map(|table| {
        let sql = columns(&old, table);
        let rows = rows(&old, &sql);
        assert!(!rows.is_empty(), "{table} is empty");
        (sql, rows)
    });
    drop(old);

    // the second time finds the upgraded library
    for _ in 0..2 {
        let conn = open_and_migrate(&path).unwrap();
        for (sql, expected) in &before {
            assert_eq!(&rows(&conn, sql), expected, "{sql}");
        }
        let text = |sql: &str| -> String { conn.query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(
            text(
                "SELECT group_concat(title, ' / ') FROM (SELECT s.title FROM playlist_songs p \
                 JOIN songs s ON s.id = p.song_id WHERE p.playlist_id = 1 ORDER BY p.position)"
            ),
            "Noted by hand / Allegro con fuoco / Renamed by the user / Allegro ma non troppo / Che si può fare"
        );
        assert_eq!(text("PRAGMA integrity_check"), "ok");
        assert!(rows(&conn, "PRAGMA foreign_key_check").is_empty());
        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
        assert_eq!(version, 11);
        // nothing of the old library is taken for a folder's playlist
        let none = |sql: &str| assert!(rows(&conn, sql).is_empty(), "{sql}");
        none("SELECT 1 FROM playlists WHERE folder_path IS NOT NULL");
        none("SELECT 1 FROM watched_folders WHERE folder_playlists <> 0");
    }
    assert!(dir.path().join("aurora.db.pre-v6.bak").is_file());
    assert!(!dir.path().join("aurora.db.pre-v7.bak").exists());
    assert!(!dir.path().join("aurora.db.pre-v9.bak").exists());
}
