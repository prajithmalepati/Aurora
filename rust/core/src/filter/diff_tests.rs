//! SQL path vs the in-memory oracle, and field queries against seeded rows.

use std::path::Path;

use rusqlite::{params, Connection};
use serde_json::Value;

use crate::db::queries::{filter_songs, filter_songs_in_memory};

fn open_fresh(dir: &Path) -> Connection {
    crate::db::open_and_migrate(&dir.join("t.db")).unwrap()
}

fn ids(songs: &[Value]) -> Vec<i64> {
    songs.iter().map(|s| s["id"].as_i64().unwrap()).collect()
}

fn titles(songs: &[Value]) -> Vec<String> {
    let mut v: Vec<String> = songs
        .iter()
        .map(|s| s["title"].as_str().unwrap().to_string())
        .collect();
    v.sort();
    v
}

/// Insert a song; returns its id.
fn song(conn: &Connection, title: &str, artist: &str) -> i64 {
    conn.execute(
        "INSERT INTO songs (title, artist, file_path, source, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'manual', '2020-01-01T00:00:00Z', '2020-01-01T00:00:00Z')",
        params![title, artist, format!("/x/{title}.mp3")],
    )
    .unwrap();
    conn.last_insert_rowid()
}

fn tag(conn: &Connection, song_id: i64, name: &str) {
    conn.execute("INSERT OR IGNORE INTO tags (name, created_at) VALUES (?1, '2020-01-01')", [name])
        .unwrap();
    let tid: i64 = conn
        .query_row("SELECT id FROM tags WHERE name = ?1", [name], |r| r.get(0))
        .unwrap();
    conn.execute(
        "INSERT INTO song_tags (song_id, tag_id) VALUES (?1, ?2)",
        params![song_id, tid],
    )
    .unwrap();
}

fn playlist(conn: &Connection, name: &str, members: &[i64]) {
    conn.execute(
        "INSERT INTO playlists (name, created_at, updated_at) VALUES (?1, '2020-01-01', '2020-01-01')",
        [name],
    )
    .unwrap();
    let pid = conn.last_insert_rowid();
    for (i, m) in members.iter().enumerate() {
        conn.execute(
            "INSERT INTO playlist_songs (playlist_id, song_id, position, added_at)
             VALUES (?1, ?2, ?3, '2020-01-01')",
            params![pid, m, i as i64],
        )
        .unwrap();
    }
}

fn played(conn: &Connection, id: i64, count: i64, at: Option<&str>) {
    conn.execute(
        "INSERT OR REPLACE INTO aurora_ext (song_id, play_count, last_played_at) VALUES (?1, ?2, ?3)",
        params![id, count, at],
    )
    .unwrap();
}

fn set(conn: &Connection, id: i64, col: &str, val: impl rusqlite::ToSql) {
    conn.execute(&format!("UPDATE songs SET {col} = ?1 WHERE id = ?2"), params![val, id])
        .unwrap();
}

/// `datetime('now', modifier)` formatted like the app's two writers do.
fn ago(conn: &Connection, modifier: &str, z: bool) -> String {
    let base: String = conn
        .query_row(
            "SELECT strftime('%Y-%m-%dT%H:%M:%S', 'now', ?1)",
            [modifier],
            |r| r.get(0),
        )
        .unwrap();
    if z {
        format!("{base}Z")
    } else {
        format!("{base}.123456+00:00")
    }
}

fn q(conn: &Connection, query: &str) -> Vec<String> {
    titles(&filter_songs(conn, query).unwrap_or_else(|e| panic!("{query}: {e}")))
}

fn field_fixture() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let c = open_fresh(dir.path());
    let a = song(&c, "A", "Aphex Twin");
    let b = song(&c, "B", "Drake");
    let cc = song(&c, "C", "Boards of Canada");
    let d = song(&c, "D", "Mystery");
    let e = song(&c, "E", "Gone");
    set(&c, a, "genre", "IDM / Electronic");
    set(&c, a, "year", 2005);
    set(&c, a, "duration", 400);
    set(&c, a, "file_format", "flac");
    set(&c, a, "album", "Selected Ambient Works");
    set(&c, a, "album_artist", "Aphex Twin");
    set(&c, a, "track_number", 3);
    set(&c, a, "bitrate", 1000);
    set(&c, a, "sample_rate", 96000);
    set(&c, a, "bit_depth", 24);
    set(&c, b, "genre", "Hip Hop");
    set(&c, b, "year", 2016);
    set(&c, b, "duration", 200);
    set(&c, b, "file_format", "mp3");
    set(&c, cc, "genre", "Electronica");
    set(&c, cc, "year", 1998);
    set(&c, cc, "file_format", "ogg");
    set(&c, e, "missing_since", "2026-01-01T00:00:00Z");
    set(&c, e, "genre", "Electronic");
    set(&c, a, "created_at", ago(&c, "-2 years", false));
    set(&c, b, "created_at", ago(&c, "-10 days", true));
    set(&c, cc, "created_at", ago(&c, "-400 days", false));
    played(&c, a, 10, Some(&ago(&c, "-5 days", false)));
    played(&c, b, 3, Some(&ago(&c, "-5 days", true)));
    played(&c, cc, 8, Some(&ago(&c, "-60 days", false)));
    played(&c, d, 0, None);
    played(&c, e, 99, Some(&ago(&c, "-1 days", false)));
    tag(&c, a, "chill");
    tag(&c, a, "gym");
    tag(&c, b, "gym");
    tag(&c, cc, "Ünique");
    tag(&c, e, "chill");
    (dir, c)
}

#[test]
fn numeric_fields() {
    let (_d, c) = field_fixture();
    assert_eq!(q(&c, "played:>5"), ["A", "C"]);
    assert_eq!(q(&c, "played:>=10"), ["A"]);
    assert_eq!(q(&c, "played:<=3"), ["B", "D"]);
    assert_eq!(q(&c, "played:0"), ["D"]);
    assert_eq!(q(&c, "duration:>360"), ["A"]);
    assert_eq!(q(&c, "year:2000..2010"), ["A"]);
    assert_eq!(q(&c, "year:<2000"), ["C"]);
    assert_eq!(q(&c, "track:3"), ["A"]);
    assert_eq!(q(&c, "bitrate:>=1000"), ["A"]);
    assert_eq!(q(&c, "samplerate:96000"), ["A"]);
    assert_eq!(q(&c, "bitdepth:24"), ["A"]);
}

#[test]
fn tagcount_counts_song_tags_only() {
    let (_d, c) = field_fixture();
    assert_eq!(q(&c, "tagcount:0"), ["D"]);
    assert_eq!(q(&c, "tagcount:2"), ["A"]);
    assert_eq!(q(&c, "tagcount:>=1"), ["A", "B", "C"]);
    // Playlist membership is not a tag.
    let id: i64 = c
        .query_row("SELECT id FROM songs WHERE title='D'", [], |r| r.get(0))
        .unwrap();
    playlist(&c, "Some List", &[id]);
    assert_eq!(q(&c, "tagcount:0"), ["D"]);
}

#[test]
fn date_fields_with_both_timestamp_shapes() {
    let (_d, c) = field_fixture();
    // A: +00:00 micros 5d ago, B: Z 5d ago, C: 60d ago, D: never.
    assert_eq!(q(&c, "last_played:<30d"), ["A", "B"]);
    assert_eq!(q(&c, "last_played:>30d"), ["C"]);
    assert_eq!(q(&c, "last_played:never"), ["D"]);
    assert_eq!(q(&c, "last_played:<3d"), Vec::<String>::new());
    assert_eq!(q(&c, "last_played:<2w"), ["A", "B"]);
    assert_eq!(q(&c, "added:>1y"), ["A", "C", "D"]);
    assert_eq!(q(&c, "added:<30d"), ["B"]);
    assert_eq!(q(&c, "added:<1y"), ["B"]);
}

#[test]
fn string_fields_are_case_insensitive_substrings() {
    let (_d, c) = field_fixture();
    assert_eq!(q(&c, "genre:electro"), ["A", "C"]); // E is missing
    assert_eq!(q(&c, "GENRE:ELECTRO"), ["A", "C"]);
    assert_eq!(q(&c, "artist:\"aphex twin\""), ["A"]);
    assert_eq!(q(&c, "artist:drake"), ["B"]);
    assert_eq!(q(&c, "format:flac"), ["A"]);
    assert_eq!(q(&c, "album:\"selected ambient\""), ["A"]);
    assert_eq!(q(&c, "albumartist:aphex"), ["A"]);
    assert_eq!(q(&c, "title:b"), ["B"]);
}

#[test]
fn field_atoms_mix_with_tag_atoms() {
    let (_d, c) = field_fixture();
    assert_eq!(q(&c, "played:>5 AND NOT \"gym\""), ["C"]);
    assert_eq!(q(&c, "played:>5 AND gym"), ["A"]);
    assert_eq!(q(&c, "gym OR year:<2000"), ["A", "B", "C"]);
    // NULL columns count as "no match", so NOT includes them.
    assert_eq!(q(&c, "NOT genre:electro"), ["B", "D"]);
}

#[test]
fn non_reserved_colon_is_still_a_tag_literal() {
    let (_d, c) = field_fixture();
    let a: i64 = c
        .query_row("SELECT id FROM songs WHERE title='A'", [], |r| r.get(0))
        .unwrap();
    tag(&c, a, "foo:bar");
    assert_eq!(q(&c, "foo:bar"), ["A"]);
    assert_eq!(q(&c, "NOT foo:bar").len(), 3);
}

#[test]
fn unicode_tags_match_like_before() {
    let (_d, c) = field_fixture();
    assert_eq!(q(&c, "ünique"), ["C"]);
    assert_eq!(q(&c, "ÜNIQUE"), ["C"]);
    assert_eq!(q(&c, "\"Ünique\""), ["C"]);
}

#[test]
fn missing_songs_never_match() {
    let (_d, c) = field_fixture();
    assert_eq!(q(&c, "chill"), ["A"]); // E is tagged chill but missing
    assert_eq!(q(&c, "played:>50"), Vec::<String>::new());
    assert!(!q(&c, "NOT chill").contains(&"E".to_string()));
}

#[test]
fn tags_in_results_stay_the_sorted_union() {
    let (_d, c) = field_fixture();
    let a: i64 = c
        .query_row("SELECT id FROM songs WHERE title='A'", [], |r| r.get(0))
        .unwrap();
    playlist(&c, "Mix", &[a]);
    let r = filter_songs(&c, "artist:aphex").unwrap();
    assert_eq!(r[0]["tags"], serde_json::json!(["chill", "gym", "mix"]));
}

#[test]
fn syntax_error_is_a_typed_filter_error() {
    let (_d, c) = field_fixture();
    let e = filter_songs(&c, "played:>abc").unwrap_err();
    assert!(e.downcast_ref::<crate::filter::FilterError>().is_some());
    assert_eq!(e.to_string(), "Invalid query syntax: Invalid value '>abc' for field 'played'");
}

#[test]
fn paged_filter_sorts_and_counts_in_sql() {
    use crate::db::queries::{filter_songs_page, FilterPage};
    let (_d, c) = field_fixture();
    let page = |limit, offset, sort, order| {
        let p = FilterPage { limit, offset, sort, order };
        filter_songs_page(&c, "played:>=0", &p).unwrap()
    };
    let (rows, total) = page(2, 0, "title", "asc");
    assert_eq!(total, 4);
    assert_eq!(titles(&rows), ["A", "B"]);
    let (rows, total) = page(2, 2, "title", "asc");
    assert_eq!(total, 4);
    assert_eq!(ids(&rows).len(), 2);
    let (rows, _) = page(1, 0, "title", "desc");
    assert_eq!(titles(&rows), ["D"]);
}

// ── differential battery ──────────────────────────────────────────────────

/// Tag-only queries; every one must give identical id sets (and identical
/// ordering and tag arrays) from the SQL path and the in-memory oracle.
const BATTERY: &[&str] = &[
    "rock",
    "ROCK",
    "\"rock\"",
    "'rock'",
    "rock AND jazz",
    "rock OR jazz",
    "NOT rock",
    "~rock",
    "rock & ~jazz",
    "NOT (rock OR jazz)",
    "NOT (rock AND jazz)",
    "(rock OR jazz) AND NOT live",
    "\"easy listening\"",
    "\"Easy Listening\" OR gym",
    "\"hip hop\" AND NOT fast",
    "chill",
    "chill AND focus",
    "\"focus & study\"",
    "\"Focus & Study\"",
    "\"jazz standards\"",
    "jazz_standards",
    "\"rock classics\" OR \"jazz standards\"",
    "\"workout\"",
    "NOT \"Rock Classics\"",
    "\"a,b\"",
    "\"x, y\"",
    "\" rock \"",
    "\"  \"",
    "ünique",
    "ÜNIQUE",
    "\"Ünique\"",
    "\"éLAN\"",
    "élan",
    "ÉLAN",
    "日本語",
    "\"日本語\"",
    "café",
    "\"CAFÉ\"",
    "straße",
    "\"STRASSE\"",
    "İstanbul",
    "\"i̇stanbul\"",
    "id:1",
    "foo:bar",
    "\"foo:bar\"",
    "NOT foo:bar",
    "tag_with_underscore",
    "\"lo-fi\"",
    "\"lo-fi\" OR rock",
    "\"rock, pop\"",
    "\"pop\"",
    "\"Rock\" AND \"Pop\"",
    "\"summer\"",
    "\"mix one\"",
    "\"MIX ONE\"",
    "(((rock)))",
    "rock OR jazz OR chill OR gym OR focus",
    "NOT NOT rock",
    "\"1\"",
    "\"a:b\"",
    "a:b",
    "\"playlist, with comma\"",
    "\"playlist\"",
    "\"x\"",
];

fn assert_same(conn: &Connection, query: &str) {
    let old = filter_songs_in_memory(conn, query).unwrap();
    let new = filter_songs(conn, query).unwrap();
    assert_eq!(ids(&old), ids(&new), "id order differs for {query:?}");
    assert_eq!(old, new, "rows differ for {query:?}");
}

#[test]
fn differential_on_seeded_library() {
    let dir = tempfile::tempdir().unwrap();
    let c = open_fresh(dir.path());
    let names = [
        "Zeta", "alpha", "Écrou", "ébène", "Beta", "gamma", "日本", "Straße", "delta", "eps",
    ];
    let mut sids = Vec::new();
    for n in names {
        sids.push(song(&c, n, "X"));
    }
    let tag_names = [
        "rock", "Jazz", "chill", "Gym", "focus", "live", "fast", "Easy Listening", "hip hop",
        "lo-fi", "Ünique", "ÉLAN", "日本語", "Café", "STRASSE", "İstanbul", "foo:bar",
        "id:1", "tag_with_underscore", "  padded  ", "rock, pop", "a,b", "x, y",
        "a:b", "1", "",
    ];
    // Deterministic pseudo-random assignment.
    let mut state: u64 = 0x9E37_79B9_7F4A_7C15;
    let mut next = move || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state
    };
    for &sid in &sids {
        for t in tag_names {
            if next() % 3 == 0 {
                tag(&c, sid, t);
            }
        }
    }
    playlist(&c, "Focus & Study", &sids[0..4]);
    playlist(&c, "Jazz Standards", &sids[2..7]);
    playlist(&c, "Rock Classics", &sids[5..9]);
    playlist(&c, "workout", &sids[1..3]);
    playlist(&c, "Mix One", &sids[0..2]);
    playlist(&c, "Playlist, with comma", &sids[3..6]);
    playlist(&c, "x, 9:y", &sids[6..9]);
    playlist(&c, "straße", &sids[0..3]);
    // A smart-playlist-style row: just another playlist name.
    c.execute(
        "INSERT INTO playlists (name, created_at, updated_at) VALUES ('Summer', '2020-01-01', '2020-01-01')",
        [],
    )
    .unwrap();
    for q in BATTERY {
        assert_same(&c, q);
    }
    // Ensure the battery is not vacuous: some queries return rows.
    let nonempty = BATTERY
        .iter()
        .filter(|q| !filter_songs(&c, q).unwrap().is_empty())
        .count();
    assert!(nonempty >= 25, "battery too sparse: {nonempty} non-empty");
}

/// Run against a copy of a real library: set AURORA_DIFF_DB to the path of a
/// scratch COPY under the temporary directory (opened read-only here). Skipped when unset.
#[test]
fn differential_on_real_library_copy() {
    let Some(path) = crate::paths::env_path("AURORA_DIFF_DB") else {
        eprintln!("AURORA_DIFF_DB not set; skipping");
        return;
    };
    let c = crate::db::open_readonly(&path).unwrap();
    // Derive queries from the real data so they actually hit.
    let mut qs: Vec<String> = BATTERY.iter().map(|s| s.to_string()).collect();
    let mut names: Vec<String> = Vec::new();
    for sql in ["SELECT name FROM tags", "SELECT name FROM playlists"] {
        let mut st = c.prepare(sql).unwrap();
        names.extend(st.query_map([], |r| r.get::<_, String>(0)).unwrap().map(|r| r.unwrap()));
    }
    for n in &names {
        qs.push(format!("\"{}\"", n.replace('"', "")));
        qs.push(format!("NOT \"{}\"", n.replace('"', "")));
        qs.push(format!("\"{}\" OR chill", n.to_uppercase().replace('"', "")));
    }
    let mut nonempty = 0;
    let mut checked = 0;
    for q in &qs {
        if crate::filter::parse(q).is_err() {
            continue;
        }
        assert_same(&c, q);
        checked += 1;
        if !filter_songs(&c, q).unwrap().is_empty() {
            nonempty += 1;
        }
    }
    eprintln!("real-library differential: {checked} queries identical, {nonempty} non-empty");
    assert!(checked >= 40);
}

#[test]
fn a_playlist_with_a_comma_in_its_name_is_one_playlist() {
    let (_d, c) = field_fixture();
    let id: i64 = c.query_row("SELECT id FROM songs WHERE title = 'A'", [], |r| r.get(0)).unwrap();
    playlist(&c, "Rock, slow", &[id]);
    playlist(&c, "x, 9:y", &[id]);
    assert_eq!(q(&c, "\"rock, slow\""), ["A"]);
    assert_eq!(q(&c, "\"rock\""), Vec::<String>::new());
    assert_eq!(q(&c, "slow"), Vec::<String>::new());
    let song = crate::db::queries::get_song(&c, id).unwrap().unwrap();
    let names: Vec<_> = song["playlists"].as_array().unwrap().iter().map(|p| p["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["Rock, slow", "x, 9:y"]);
}

#[test]
fn a_song_is_found_by_the_album_shown_and_by_the_one_its_file_says() {
    let (_d, c) = field_fixture();
    c.execute(
        "UPDATE songs SET album = 'Harbor Lights', album_tag = 'Paper Lanterns (From \"Harbor Lights\")' WHERE title = 'B'",
        [],
    )
    .unwrap();
    assert_eq!(q(&c, "album:\"harbor lights\""), ["B"]);
    assert_eq!(q(&c, "album:\"paper lanterns (from\""), ["B"]);
    assert_eq!(q(&c, "album:\"selected ambient\""), ["A"]);
    assert_eq!(q(&c, "artist:drake AND NOT album:\"paper lanterns\""), Vec::<String>::new());
}
