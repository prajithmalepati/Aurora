//! Manual perf + query-plan probe (ignored by default).
//!
//! AURORA_BENCH_DIR=<scratch dir> cargo test -p aurora_core --lib filter::perf_tests -- --ignored --nocapture

use std::time::Instant;

use rusqlite::{params, Connection};

use crate::db::queries::{filter_songs, filter_songs_in_memory};

fn build(dir: &std::path::Path, n: i64) -> Connection {
    let path = dir.join("bench50k.db");
    let _ = std::fs::remove_file(&path);
    let c = crate::db::open_and_migrate(&path).unwrap();
    let tx = c.unchecked_transaction().unwrap();
    for t in 0..40 {
        tx.execute(
            "INSERT INTO tags (name, created_at) VALUES (?1, '2020-01-01')",
            [format!("tag{t}")],
        )
        .unwrap();
    }
    for p in 0..10 {
        tx.execute(
            "INSERT INTO playlists (name, created_at, updated_at) VALUES (?1, 'x', 'x')",
            [format!("Playlist {p}")],
        )
        .unwrap();
    }
    let mut state: u64 = 0x2545_F491_4F6C_DD1D;
    let mut next = move || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state
    };
    let genres = ["Rock", "Electronic", "Jazz", "Hip Hop", "Classical", "Ambient"];
    for i in 1..=n {
        let r = next();
        tx.execute(
            "INSERT INTO songs (id, title, artist, genre, year, duration, file_format, file_path, source,
                                created_at, updated_at, bitrate)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'flac', ?7, 'manual',
                     '2023-06-01T00:00:00.000000+00:00', '2023-06-01T00:00:00Z', 900)",
            params![
                i,
                format!("Song {:06}", r % 1_000_000),
                format!("Artist {}", r % 500),
                genres[(r % 6) as usize],
                1970 + (r % 55) as i64,
                60 + (r % 400) as i64,
                format!("/m/{i}.flac"),
            ],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO aurora_ext (song_id, play_count, last_played_at) VALUES (?1, ?2, ?3)",
            params![
                i,
                (r % 20) as i64,
                if r % 3 == 0 { None } else { Some("2026-10-20T12:00:00.123456+00:00") }
            ],
        )
        .unwrap();
        for _ in 0..3 {
            let t = (next() % 40) as i64 + 1;
            let _ = tx.execute(
                "INSERT OR IGNORE INTO song_tags (song_id, tag_id) VALUES (?1, ?2)",
                params![i, t],
            );
        }
        if next() % 5 == 0 {
            let p = (next() % 10) as i64 + 1;
            let _ = tx.execute(
                "INSERT OR IGNORE INTO playlist_songs (playlist_id, song_id, position, added_at)
                 VALUES (?1, ?2, 0, 'x')",
                params![p, i],
            );
        }
    }
    tx.commit().unwrap();
    c
}

fn time<T>(f: impl FnOnce() -> T) -> (T, f64) {
    let t = Instant::now();
    let v = f();
    (v, t.elapsed().as_secs_f64() * 1000.0)
}

#[test]
#[ignore]
fn bench_and_plans() {
    let dir = crate::paths::env_path("AURORA_BENCH_DIR").expect("set AURORA_BENCH_DIR under the temporary directory");
    let c = build(&dir, 50_000);
    println!("(debug build; relative numbers only)");
    for q in ["tag3", "tag3 AND NOT tag7", "\"Playlist 2\" OR tag11"] {
        let (old, t_old) = time(|| filter_songs_in_memory(&c, q).unwrap());
        let (new, t_new) = time(|| filter_songs(&c, q).unwrap());
        assert_eq!(old, new);
        println!(
            "tag query {q:<28} rows={:<6} in-memory {t_old:>9.1} ms   sql {t_new:>9.1} ms",
            new.len()
        );
    }
    for q in [
        "played:>15 AND genre:jazz",
        "last_played:never",
        "year:1990..1999 AND NOT tag5",
        "artist:\"artist 42\"",
    ] {
        let (new, t_new) = time(|| filter_songs(&c, q).unwrap());
        println!("field query {q:<34} rows={:<6} sql {t_new:>9.1} ms", new.len());
    }
    crate::filter::sql::register_functions(&c).unwrap();
    for q in [
        "played:>15 AND genre:jazz",
        "last_played:<30d AND year:2000..2010",
        "tagcount:0 OR tag3",
    ] {
        let (e, qt) = crate::filter::parse(q).unwrap();
        let compiled = crate::filter::sql::compile(&e, &qt);
        let sql = format!(
            "EXPLAIN QUERY PLAN SELECT s.id FROM songs s LEFT JOIN aurora_ext ae ON ae.song_id = s.id WHERE {}",
            compiled.where_sql
        );
        println!("\n-- {q}\n-- {}", compiled.where_sql);
        let mut st = c.prepare(&sql).unwrap();
        let rows = st
            .query_map(rusqlite::params_from_iter(compiled.params.iter()), |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(3)?))
            })
            .unwrap();
        for r in rows {
            let (id, parent, detail) = r.unwrap();
            println!("{id:>3} {parent:>3}  {detail}");
        }
    }
}
