//! The queries made quick for very large libraries answer as the ones before them did, order of rows included. The
//! old statements stand here, and both run on the generated library.

use rusqlite::{Connection, StatementStatus};
use serde_json::Value;

use super::*;
use crate::big_library::{LONG_PLAYLIST, Options, build};

const ROOT: &str = "/music";

fn library(songs: usize) -> Connection {
    let conn = crate::db::open_memory().unwrap();
    build(&conn, &Options { songs, root: ROOT, peaks: 10, art_dir: None }).unwrap();
    conn
}

fn rows(conn: &Connection, sql: &str, params: &[&dyn rusqlite::types::ToSql]) -> Vec<Value> {
    let mut stmt = conn.prepare(sql).unwrap();
    let rows = stmt.query_map(params, |row| row_to_song(row, false)).unwrap();
    rows.collect::<rusqlite::Result<_>>().unwrap()
}

fn old_list(conn: &Connection, search: Option<&str>, source: Option<&str>, sort: &str, order: &str, offset: i64) -> Vec<Value> {
    let (where_clause, mut params) = list_filter(search, source);
    let order = if order == "desc" { "DESC" } else { "ASC" };
    let sql = format!(
        "{SONG_SELECT}{where_clause} GROUP BY s.id ORDER BY {} {order}, s.id ASC LIMIT ? OFFSET ?",
        sort_column(sort)
    );
    params.push(Box::new(100i64));
    params.push(Box::new(offset));
    let params: Vec<&dyn rusqlite::types::ToSql> = params.iter().map(|p| p.as_ref()).collect();
    rows(conn, &sql, &params)
}

fn same_pages(conn: &Connection, search: Option<&str>, source: Option<&str>, sort: &str, order: &str) {
    let (_, total) = list_songs(conn, search, source, sort, order, 1, 0).unwrap();
    for offset in [0, total / 2, (total - 30).max(0), total + 5] {
        let new = list_songs(conn, search, source, sort, order, 100, offset).unwrap().0;
        let old = old_list(conn, search, source, sort, order, offset);
        assert!(new == old, "{search:?} {source:?} {sort} {order} from {offset}");
    }
}

#[test]
fn a_page_of_the_song_list_is_as_before() {
    let conn = library(2000);
    let sorts =
        ["title", "artist", "album", "duration", "created_at", "file_format", "year", "play_count", "last_played_at"];
    for sort in sorts {
        for order in ["asc", "desc"] {
            same_pages(&conn, None, None, sort, order);
        }
    }
    // words are looked for in another way now: `search` has its own tests
    for search in ["%", "_"] {
        same_pages(&conn, Some(search), None, "title", "asc");
    }
    for source in ["offline", "server:1"] {
        same_pages(&conn, None, Some(source), "title", "asc");
    }
}

fn old_folder(conn: &Connection, path: &str, recursive: bool) -> Vec<Value> {
    let escaped = tree_path(path).replace('%', "\\%").replace('_', "\\_");
    let deeper = if recursive { String::new() } else { format!("AND {TREE_PATH_COLUMN} NOT LIKE '{escaped}/%/%' ESCAPE '\\'") };
    let sql = format!(
        "{SONG_SELECT} WHERE s.missing_since IS NULL AND {OWN_FILE} AND {TREE_PATH_COLUMN} LIKE ?1 ESCAPE '\\' \
         {deeper} GROUP BY s.id ORDER BY s.title COLLATE NOCASE ASC, s.id ASC"
    );
    rows(conn, &sql, &[&format!("{escaped}/%")])
}

/// The old compare ignored case everywhere; with it off, only that difference is gone.
#[test]
fn the_songs_of_a_folder_are_as_before() {
    let conn = library(2000);
    if !cfg!(windows) {
        conn.pragma_update(None, "case_sensitive_like", true).unwrap();
    }
    let song: String = conn
        .query_row("SELECT file_path FROM songs WHERE file_path LIKE '/music/Jazz/%' ORDER BY id LIMIT 1", [], |r| r.get(0))
        .unwrap();
    let album = &song[..song.rfind('/').unwrap()];
    let artist = &album[..album.rfind('/').unwrap()];
    for path in [ROOT, "/music/Rock", "/music/rock", "/music/Pop_50%", artist, album, "/", "/nowhere"] {
        for recursive in [true, false] {
            let old = old_folder(&conn, path, recursive);
            let (new, total) = list_folder_songs(&conn, path, recursive, 100_000, 0).unwrap();
            assert!(new == old, "{path} recursive {recursive}: {} and {}", new.len(), old.len());
            assert_eq!(total, old.len() as i64);
            let (page, _) = list_folder_songs(&conn, path, recursive, 10, 5).unwrap();
            assert!(page == old.iter().skip(5).take(10).cloned().collect::<Vec<_>>(), "{path}: a page");
        }
    }
}

#[cfg(not(windows))]
#[test]
fn folders_that_differ_in_case_keep_their_own_songs() {
    let conn = library(500);
    let songs = |path| list_folder_songs(&conn, path, true, 100_000, 0).unwrap().0;
    for (folder, other) in [("/music/Rock", "/music/rock/"), ("/music/rock", "/music/Rock/")] {
        let found = songs(folder);
        assert!(!found.is_empty());
        assert!(found.iter().all(|s| !s["file_path"].as_str().unwrap().starts_with(other)));
    }
}

#[test]
fn the_long_playlist_is_as_before() {
    let conn = library(2000);
    let id: i64 = conn.query_row("SELECT id FROM playlists WHERE name = ?1", [LONG_PLAYLIST], |r| r.get(0)).unwrap();
    let old = PLAYLIST_SONG_SELECT.replacen("NULL,", "s.waveform_peaks,", 1);
    let mut stmt = conn
        .prepare(&format!("{old} WHERE ps.playlist_id = ?1 GROUP BY s.id ORDER BY ps.position ASC"))
        .unwrap();
    let old: Vec<Value> =
        stmt.query_map([id], row_to_playlist_song).unwrap().collect::<rusqlite::Result<_>>().unwrap();
    assert_eq!(old.len(), 400);
    let whole = get_playlist(&conn, id).unwrap().unwrap();
    assert!(whole["songs"] == Value::Array(old));
    let (head, songs) = playlist_written(&conn, id).unwrap().unwrap();
    assert!(serde_json::from_slice::<Value>(&songs.within(&head)).unwrap() == whole);
}

#[test]
fn a_filter_is_as_before() {
    let conn = library(2000);
    let old_select = SONG_SELECT.replacen("FROM songs s\n", &format!("FROM songs s{FILTER_JOINS}\n"), 1);
    for query in ["tag00", "tag59", "year:1990..1999", "last_played:>90d", "tag01 AND NOT tag02"] {
        let (expr, quoted) = filter::parse(query).unwrap();
        let compiled = filter::sql::compile(&expr, &quoted);
        let mut stmt = conn.prepare(&format!("{old_select} WHERE {} GROUP BY s.id", compiled.where_sql)).unwrap();
        let mut old: Vec<Value> = stmt
            .query_map(rusqlite::params_from_iter(compiled.params.iter()), |row| row_to_song(row, false))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        old.iter_mut().for_each(replace_with_sorted_tag_set);
        old.sort_by_key(|song| song["title"].as_str().unwrap().to_lowercase());
        assert!(!old.is_empty(), "{query}");
        assert!(filter_songs(&conn, query).unwrap() == old, "{query}");
    }
}

#[test]
fn songs_by_id_are_written_as_before() {
    let conn = library(2000);
    conn.execute_batch(
        "UPDATE songs SET artists = '[\"broken', album_art_path = '', title = 'a \"quoted\" \\ line' || char(10, 1, 233) WHERE id = 5;
         UPDATE songs SET user_edits = '{}', featured_artists = '[]', replaygain_track_gain = 1e300 WHERE id = 6;
         INSERT INTO tags (name, created_at) VALUES (' spaced ', '2025');
         INSERT INTO song_tags (song_id, tag_id) SELECT 5, id FROM tags WHERE id NOT IN (SELECT tag_id FROM song_tags WHERE song_id = 5);",
    )
    .unwrap();
    // one that is not there, and one asked for twice
    let ids: Vec<i64> = (1..=2000).rev().chain([5, 99_999, 5]).collect();
    let new = songs_by_ids_written(&conn, &ids).unwrap();
    let old = get_songs_by_ids(&conn, &ids).unwrap();
    assert_eq!((new.count, old.len()), (2002, 2002));
    assert!(serde_json::from_slice::<Vec<Value>>(&new.json).unwrap() == old);
}

/// What the songs of one page cost, in SQLite's own steps: (rows walked over without an index, instructions).
fn page_cost(conn: &Connection) -> (i32, i32) {
    let ids = list_song_ids(conn, None, None, "title", "asc").unwrap();
    let page = &ids[..100];
    let mut stmt = conn.prepare(&by_ids_sql(page.len())).unwrap();
    let found = stmt.query_map(rusqlite::params_from_iter(page), |_| Ok(())).unwrap().count();
    assert_eq!(found, 100);
    (stmt.get_status(StatementStatus::FullscanStep), stmt.get_status(StatementStatus::VmStep))
}

/// No timing: a page of 20,000 songs costs what a page of 2,000 does.
#[test]
fn a_page_does_not_cost_the_whole_library() {
    let (small_scan, small) = page_cost(&library(2000));
    let (large_scan, large) = page_cost(&library(20_000));
    assert_eq!((small_scan, large_scan), (0, 0));
    assert!(large < small * 3 / 2, "{small} steps at 2,000 songs, {large} at 20,000");
}
