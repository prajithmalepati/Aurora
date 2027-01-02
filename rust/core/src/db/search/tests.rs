use rusqlite::{Connection, params};

use crate::db::queries::{BEST_FIRST, list_page, list_song_ids};

/// title, artist, album
const SONGS: [(&str, &str, &str); 14] = [
    ("Tum Hi Ho", "Arijit Singh", "Aashiqui 2"),
    ("Kesariya", "Arijit Singh", "Brahmastra"),
    ("Samajavaragamana", "Sid Sriram", "Ala Vaikunthapurramuloo"),
    ("Butta Bomma", "Armaan Malik", "Ala Vaikunthapurramuloo"),
    ("Halo", "Beyoncé", "I Am… Sasha Fierce"),
    ("Back in Black", "AC/DC", "Back in Black"),
    ("Black", "Pearl Jam", "Ten"),
    ("Blackbird", "The Beatles", "The Beatles"),
    ("Don't Stop Me Now", "Queen", "Jazz"),
    ("మహానటి", "Anurag Kulkarni", "Mahanati Songs"),
    ("Ей", "Земфира", "Прости меня моя любовь"),
    ("Jóga", "Björk", "Homogenic"),
    ("夜に駆ける", "YOASOBI", "THE BOOK"),
    ("Hallelujah", "Jeff Buckley", "Grace"),
];

fn library() -> Connection {
    let conn = crate::db::open_memory().unwrap();
    for (at, (title, artist, album)) in SONGS.iter().enumerate() {
        conn.execute(
            "INSERT INTO songs (id, title, artist, artists, album, file_path, source, created_at, updated_at, year, genre) \
             VALUES (?1, ?2, ?3, json_array(?3), ?4, '/m/' || ?1, 'local_scan', '', '', 2000 + ?1, 'Film')",
            params![at as i64 + 1, title, artist, album],
        )
        .unwrap();
    }
    conn
}

fn titles(conn: &Connection, typed: &str) -> Vec<String> {
    let page = list_page(conn, Some(typed), None, BEST_FIRST, "asc", 50, 0).unwrap();
    assert!(!page.near, "{typed} was found as it is written nearly");
    names(page.songs)
}

fn near(conn: &Connection, typed: &str) -> Vec<String> {
    let page = list_page(conn, Some(typed), None, BEST_FIRST, "asc", 50, 0).unwrap();
    assert_eq!(page.near, page.total > 0);
    names(page.songs)
}

fn names(songs: Vec<serde_json::Value>) -> Vec<String> {
    songs.iter().map(|song| song["title"].as_str().unwrap().to_string()).collect()
}

#[test]
fn the_words_may_be_of_the_title_the_artist_and_the_album_in_any_order() {
    let conn = library();
    for typed in ["arijit tum hi ho", "tum hi ho arijit", "ho aashiqui singh"] {
        assert_eq!(titles(&conn, typed), ["Tum Hi Ho"], "{typed}");
    }
    assert!(titles(&conn, "arijit halo").is_empty());
}

#[test]
fn accents_signs_and_gaps_do_not_count() {
    let conn = library();
    for (typed, title) in [
        ("beyonce", "Halo"),
        ("BEYONCÉ halo", "Halo"),
        ("bjork joga", "Jóga"),
        ("acdc", "Back in Black"),
        ("ac/dc", "Back in Black"),
        ("dont stop", "Don't Stop Me Now"),
        ("don’t stop", "Don't Stop Me Now"),
        ("buttabomma", "Butta Bomma"),
        ("земфира ей", "Ей"),
        ("మహా", "మహానటి"),
        ("駆ける", "夜に駆ける"),
    ] {
        assert_eq!(titles(&conn, typed), [title], "{typed}");
    }
}

#[test]
fn the_best_stands_first() {
    let conn = library();
    assert_eq!(titles(&conn, "black"), ["Black", "Back in Black", "Blackbird"]);
    // the same fit: what is played more
    conn.execute("INSERT INTO aurora_ext (song_id, play_count) VALUES (2, 5)", []).unwrap();
    assert_eq!(titles(&conn, "arijit singh"), ["Kesariya", "Tum Hi Ho"]);
    // any other order is the listener's
    assert_eq!(list_song_ids(&conn, Some("black"), None, "title", "asc").unwrap(), [6, 7, 8]);
}

#[test]
fn own_tags_genre_and_year_narrow_it_down() {
    let conn = library();
    conn.execute_batch("INSERT INTO tags (id, name, created_at) VALUES (1, 'Late night', ''); INSERT INTO song_tags (song_id, tag_id) VALUES (1, 1)").unwrap();
    assert_eq!(titles(&conn, "late night"), ["Tum Hi Ho"]);
    assert_eq!(titles(&conn, "arijit 2002"), ["Kesariya"]);
    assert_eq!(titles(&conn, "film queen"), ["Don't Stop Me Now"]);
}

#[test]
fn what_is_written_nearly_so_is_offered_when_nothing_else_is_there() {
    let conn = library();
    for (typed, title) in [
        ("arjit kesariya", "Kesariya"),
        ("samajavaragamanaa", "Samajavaragamana"),
        ("samajawaragamana", "Samajavaragamana"),
        ("butabomma", "Butta Bomma"),
        ("halelujah", "Hallelujah"),
        ("beattles", "Blackbird"),
        ("mahaanati anurag", "మహానటి"),
        ("yoru ni kakeru", "夜に駆ける"),
        ("zemfira", "Ей"),
    ] {
        assert_eq!(near(&conn, typed), [title], "{typed}");
    }
    assert!(near(&conn, "xylophone").is_empty());
    assert!(near(&conn, "tum hi na").is_empty());
}

#[test]
fn a_line_of_the_words_finds_its_song() {
    let conn = library();
    let timed = r#"[{"t_ms":0,"line":"Well I heard there was"},{"t_ms":9,"line":"A secret chord, that David played"}]"#;
    conn.execute("INSERT INTO lyrics_cache (song_id, source, synced, fetched_at) VALUES (14, 'lrclib', ?1, 0)", [timed]).unwrap();
    conn.execute("INSERT INTO lyrics_cache (song_id, source, plain, fetched_at) VALUES (7, 'lrclib', 'one\nback in black\n', 0)", []).unwrap();
    let line = |typed: &str| {
        let page = list_page(&conn, Some(typed), None, BEST_FIRST, "asc", 50, 0).unwrap();
        page.songs.iter().map(|s| (s["id"].as_i64().unwrap(), s["line"].as_str().map(str::to_string))).collect::<Vec<_>>()
    };
    let second = Some("A secret chord, that David played".to_string());
    assert_eq!(line("secret chord that dav"), [(14, second)]);
    // over the end of a line
    assert_eq!(line("there was a secret"), [(14, Some("Well I heard there was".into()))]);
    // from the middle of a word is another word
    assert!(line("ecret chord that").is_empty());
    // after those that are called so
    assert_eq!(line("back in black"), [(6, None), (7, Some("back in black".into()))]);
}

#[test]
fn pages_and_sources_hold_in_a_search() {
    let conn = library();
    conn.execute("UPDATE songs SET source = 'server:1' WHERE id = 7", []).unwrap();
    let page = |source, limit, offset| list_page(&conn, Some("black"), source, BEST_FIRST, "asc", limit, offset).unwrap();
    assert_eq!(names(page(None, 1, 1).songs), ["Back in Black"]);
    assert_eq!(page(None, 1, 1).total, 3);
    assert_eq!(names(page(Some("server:1"), 50, 0).songs), ["Black"]);
    conn.execute("UPDATE songs SET missing_since = '2027' WHERE id = 8", []).unwrap();
    assert_eq!(page(None, 50, 0).total, 2);
}

#[test]
fn a_genre_is_found_in_every_language() {
    let conn = library();
    conn.execute("UPDATE songs SET genre = 'Регги/Folk' WHERE title = 'Hallelujah'", []).unwrap();
    for typed in ["reggae", "регги", "buckley reggae"] {
        assert_eq!(titles(&conn, typed), ["Hallelujah"], "{typed}");
    }
    let index = crate::db::library_index::library_index(&conn).unwrap();
    assert_eq!(index.genres.into_iter().collect::<Vec<_>>(), [("регги".to_string(), "reggae".to_string())]);
}
