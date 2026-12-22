//! Integration tests for the `seed_test_db` binary.
//!
//! These tests build the binary with `cargo build` and then execute the resulting artifact directly.
//! They validate safety checks (path validation, arg rejection) and the seeded fixture contract.
//! A focused filter integration test verifies that `filter_songs` returns correct results
//! against the seeded data, exercising the Q9 filter-engine edge cases.

use std::process::Command;

/// Helper: build the seed_test_db binary once and return the path to the artifact.
fn cargo_bin() -> std::path::PathBuf {
    // CARGO_MANIFEST_DIR = .../rust/server; workspace root = .../rust
    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let workspace_root = manifest_dir.parent().expect("server must have parent dir (rust/)");

    // Build the binary first (cached by cargo on subsequent runs)
    let build = Command::new("cargo")
        .args(["build", "-p", "aurora_server", "--bin", "seed_test_db"])
        .current_dir(workspace_root)
        .output()
        .expect("failed to run cargo build");
    assert!(build.status.success(), "cargo build failed: {}", String::from_utf8_lossy(&build.stderr));

    // The binary is at rust/target/debug/seed_test_db
    let bin_path = workspace_root.join("target/debug/seed_test_db");
    assert!(bin_path.exists(), "binary not found at {}", bin_path.display());
    bin_path
}

/// Run the seed_test_db binary with the given args and return (success, stdout, stderr).
fn run_seed(args: &[&str]) -> (bool, String, String) {
    let bin = cargo_bin();
    let output = Command::new(&bin)
        .args(args)
        .output()
        .expect("failed to execute seed_test_db");
    (
        output.status.success(),
        String::from_utf8_lossy(&output.stdout).to_string(),
        String::from_utf8_lossy(&output.stderr).to_string(),
    )
}

/// Helper: seed a fresh temp DB and return the path. Panics on failure.
fn seed_fresh_db() -> std::path::PathBuf {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join("test-fixture.db");
    let db_str = db_path.to_str().expect("path str");
    let (success, stdout, stderr) = run_seed(&["--db", db_str]);
    assert!(success, "seed_test_db failed.\nstdout: {stdout}\nstderr: {stderr}");
    // Leak the dir so the DB file persists for the caller
    let _ = dir.keep();
    db_path
}

// ── Test 1: Happy path — fresh temp DB gets seeded correctly ────────────

#[test]
fn seed_fresh_temp_db_succeeds() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join("test-fixture.db");
    let db_str = db_path.to_str().expect("path str");

    let (success, stdout, stderr) = run_seed(&["--db", db_str]);
    assert!(success, "seed_test_db failed.\nstdout: {stdout}\nstderr: {stderr}");

    // Verify counts and user_version via sqlite3
    let tag_count: i64 = query_scalar(&db_path, "SELECT COUNT(*) FROM tags");
    assert_eq!(tag_count, 12, "expected 12 tags");

    let song_count: i64 = query_scalar(&db_path, "SELECT COUNT(*) FROM songs");
    assert_eq!(song_count, 12, "expected 12 songs");

    let pl_count: i64 = query_scalar(&db_path, "SELECT COUNT(*) FROM playlists");
    assert_eq!(pl_count, 3, "expected 3 playlists");

    let uv: i64 = query_scalar(&db_path, "PRAGMA user_version");
    assert_eq!(uv, 7, "expected user_version = 7");

    // Verify specific tag names (sorted)
    let tags: Vec<String> = query_column(&db_path, "SELECT name FROM tags ORDER BY name");
    assert_eq!(
        tags,
        vec![
            "anime", "chill", "easy listening", "fast", "focus", "gym",
            "hip hop", "jazz", "live", "lo-fi", "rock", "sleep"
        ]
    );

    // Verify specific song titles (sorted)
    let songs: Vec<String> = query_column(&db_path, "SELECT title FROM songs ORDER BY title");
    assert_eq!(
        songs,
        vec![
            "99 Problems", "Autumn Leaves", "Bohemian Rhapsody", "Gymnopédie No.1",
            "Highway Star", "Live and Let Die", "Lose Yourself", "Midnight City",
            "So What", "Unravel", "Untitled", "Weightless"
        ]
    );

    // Verify specific playlist names (sorted)
    let pls: Vec<String> = query_column(&db_path, "SELECT name FROM playlists ORDER BY name");
    assert_eq!(pls, vec!["Focus & Study", "Jazz Standards", "Rock Classics"]);

    // Verify tag assignments: Highway Star should have rock + fast
    let hs_tags: Vec<String> = query_column(
        &db_path,
        "SELECT t.name FROM tags t JOIN song_tags st ON t.id = st.tag_id \
         JOIN songs s ON st.song_id = s.id WHERE s.title = 'Highway Star' ORDER BY t.name",
    );
    assert_eq!(hs_tags, vec!["fast", "rock"]);

    // Verify playlist membership: Jazz Standards should have Autumn Leaves + So What
    let js_songs: Vec<String> = query_column(
        &db_path,
        "SELECT s.title FROM songs s JOIN playlist_songs ps ON s.id = ps.song_id \
         JOIN playlists p ON ps.playlist_id = p.id WHERE p.name = 'Jazz Standards' ORDER BY s.title",
    );
    assert_eq!(js_songs, vec!["Autumn Leaves", "So What"]);

    // Verify multi-word tag assignment: Gymnopédie has "easy listening" + chill
    let gn_tags: Vec<String> = query_column(
        &db_path,
        "SELECT t.name FROM tags t JOIN song_tags st ON t.id = st.tag_id \
         JOIN songs s ON st.song_id = s.id WHERE s.title = 'Gymnopédie No.1' ORDER BY t.name",
    );
    assert_eq!(gn_tags, vec!["chill", "easy listening"]);

    // Verify tagless song: Untitled has zero tags
    let ut_tag_count: i64 = query_scalar(
        &db_path,
        "SELECT COUNT(*) FROM song_tags st JOIN songs s ON st.song_id = s.id WHERE s.title = 'Untitled'",
    );
    assert_eq!(ut_tag_count, 0, "Untitled should have zero tags");

    // Verify hyphenated tag: Midnight City has "lo-fi"
    let mc_tags: Vec<String> = query_column(
        &db_path,
        "SELECT t.name FROM tags t JOIN song_tags st ON t.id = st.tag_id \
         JOIN songs s ON st.song_id = s.id WHERE s.title = 'Midnight City' ORDER BY t.name",
    );
    assert_eq!(mc_tags, vec!["chill", "lo-fi"]);
}

// ── Test 2: Existing file is rejected and remains unmodified ────────────

#[test]
fn seed_rejects_existing_file() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join("existing.db");
    // Create the file before running the seeder
    std::fs::write(&db_path, b"original content").expect("create file");

    let (success, _stdout, stderr) = run_seed(&["--db", db_path.to_str().unwrap()]);
    assert!(!success, "should reject existing file");
    assert!(stderr.contains("already exists"), "stderr should mention 'already exists': {stderr}");

    // File must remain unmodified
    let content = std::fs::read(&db_path).expect("read");
    assert_eq!(content, b"original content", "file was modified by seed_test_db");
}

// ── Test 3: Path outside temp dir is rejected ───────────────────────────

#[test]
fn seed_rejects_non_temp_path() {
    // Derive a guaranteed-absent absolute path that is NOT under the system temp dir.
    // CARGO_MANIFEST_DIR = .../rust/server — use a sibling candidate inside the manifest dir tree.
    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));

    // Skip safely when the checkout is under the temporary boundary
    // (CI temp workspaces, /tmp checkouts, etc.)
    let temp_dir = std::env::temp_dir();
    if manifest_dir.starts_with(&temp_dir) {
        eprintln!(
            "SKIP: CARGO_MANIFEST_DIR ({}) is under temp_dir ({}); \
             cannot assert non-temp rejection from here",
            manifest_dir.display(),
            temp_dir.display()
        );
        return;
    }

    let non_temp = manifest_dir.join("test-evil-candidate-should-not-exist.db");
    assert!(!non_temp.exists(), "candidate path must not exist before test");

    let (success, _stdout, stderr) = run_seed(&["--db", non_temp.to_str().unwrap()]);
    assert!(!success, "should reject path outside temp dir");
    assert!(
        stderr.contains("temporary directory") || stderr.contains("temp"),
        "stderr should mention temp dir restriction: {stderr}"
    );
    // The file must remain absent — the binary must not create it
    assert!(!non_temp.exists(), "candidate path should not have been created");
}

// ── Test 4: Missing --db argument is rejected ───────────────────────────

#[test]
fn seed_rejects_missing_args() {
    let (success, _stdout, stderr) = run_seed(&[]);
    assert!(!success, "should reject missing --db arg");
    assert!(
        stderr.contains("--db") || stderr.contains("Usage"),
        "stderr should mention --db or usage: {stderr}"
    );
}

// ── Test 5: Filter integration — filter_songs against seeded data ───────
//
// Exercises the Q9 filter-engine edge cases using the real Rust engine
// against the expanded seed dataset. Verifies boolean AND, OR, NOT,
// parenthesized groups, multi-word tags, hyphenated tags, tagless songs,
// and playlist-derived tags.

#[test]
fn filter_songs_returns_correct_results() {
    let db_path = seed_fresh_db();
    let conn = rusqlite::Connection::open(&db_path).expect("open db for filter test");

    // Helper: run filter_songs and extract sorted titles
    let filter_titles = |query: &str| -> Vec<String> {
        let results = aurora_core::db::queries::filter_songs(&conn, query)
            .unwrap_or_else(|e| panic!("filter_songs({query:?}) failed: {e}"));
        let mut titles: Vec<String> = results
            .iter()
            .map(|v| {
                v.get("title")
                    .and_then(|t| t.as_str())
                    .unwrap_or("")
                    .to_string()
            })
            .collect();
        titles.sort();
        titles
    };

    // ── Bare tag match ──────────────────────────────────────────────────
    // "fast" matches only Highway Star (tag: fast)
    assert_eq!(filter_titles("fast"), vec!["Highway Star"]);

    // ── Quoted tag match (double quotes) ────────────────────────────────
    assert_eq!(filter_titles("\"fast\""), vec!["Highway Star"]);

    // ── Quoted tag match (single quotes) ────────────────────────────────
    assert_eq!(filter_titles("'fast'"), vec!["Highway Star"]);

    // ── Multi-word tag via quotes ───────────────────────────────────────
    assert_eq!(
        filter_titles("\"easy listening\""),
        vec!["Gymnopédie No.1"]
    );

    // ── Hyphenated tag ──────────────────────────────────────────────────
    assert_eq!(filter_titles("\"lo-fi\""), vec!["Midnight City"]);

    // ── Case-insensitive match ──────────────────────────────────────────
    assert_eq!(filter_titles("FAST"), vec!["Highway Star"]);
    assert_eq!(filter_titles("Rock"), vec![
        "Bohemian Rhapsody", "Highway Star", "Live and Let Die", "Lose Yourself", "Unravel"
    ]);

    // ── Boolean AND ─────────────────────────────────────────────────────
    // "rock" AND "fast" — only Highway Star has both
    assert_eq!(
        filter_titles("\"rock\" AND \"fast\""),
        vec!["Highway Star"]
    );

    // "chill" AND "jazz" — only Autumn Leaves has both
    assert_eq!(
        filter_titles("\"chill\" AND \"jazz\""),
        vec!["Autumn Leaves"]
    );

    // "rock" AND "anime" — only Unravel has both
    assert_eq!(
        filter_titles("\"rock\" AND \"anime\""),
        vec!["Unravel"]
    );

    // "chill" AND "focus" AND "sleep" — only Weightless has all three
    assert_eq!(
        filter_titles("\"chill\" AND \"focus\" AND \"sleep\""),
        vec!["Weightless"]
    );

    // ── Boolean OR ──────────────────────────────────────────────────────
    // "anime" OR "fast" — Highway Star (fast) + Unravel (anime)
    assert_eq!(
        filter_titles("\"anime\" OR \"fast\""),
        vec!["Highway Star", "Unravel"]
    );

    // ── Boolean NOT ─────────────────────────────────────────────────────
    // NOT "rock" — all songs that do NOT have rock tag
    let not_rock = filter_titles("NOT \"rock\"");
    assert!(!not_rock.contains(&"Highway Star".to_string()));
    assert!(!not_rock.contains(&"Unravel".to_string()));
    assert!(!not_rock.contains(&"Bohemian Rhapsody".to_string()));
    assert!(not_rock.contains(&"Autumn Leaves".to_string()));
    assert!(not_rock.contains(&"Untitled".to_string())); // tagless song included by NOT

    // ── AND NOT ─────────────────────────────────────────────────────────
    // "rock" AND NOT "fast" — rock songs without fast tag
    assert_eq!(
        filter_titles("\"rock\" AND NOT \"fast\""),
        vec!["Bohemian Rhapsody", "Live and Let Die", "Lose Yourself", "Unravel"]
    );

    // ── Parenthesized groups ────────────────────────────────────────────
    // NOT ("rock" OR "jazz") — excludes all songs with rock or jazz
    let not_rock_or_jazz = filter_titles("NOT (\"rock\" OR \"jazz\")");
    assert!(!not_rock_or_jazz.contains(&"Highway Star".to_string()));
    assert!(!not_rock_or_jazz.contains(&"Autumn Leaves".to_string()));
    assert!(!not_rock_or_jazz.contains(&"Unravel".to_string()));
    assert!(!not_rock_or_jazz.contains(&"So What".to_string()));
    assert!(not_rock_or_jazz.contains(&"Weightless".to_string()));
    assert!(not_rock_or_jazz.contains(&"Untitled".to_string()));
    assert!(not_rock_or_jazz.contains(&"Midnight City".to_string()));

    // (a OR b) AND (c OR d)
    // ("rock" OR "jazz") AND ("fast" OR "chill")
    // rock ∪ jazz = {Highway Star, Unravel, Bohemian Rhapsody, Live and Let Die, Lose Yourself, Autumn Leaves, So What}
    // fast ∪ chill = {Highway Star, Autumn Leaves, Gymnopédie, Weightless, Midnight City}
    // intersection = {Highway Star, Autumn Leaves}
    assert_eq!(
        filter_titles("(\"rock\" OR \"jazz\") AND (\"fast\" OR \"chill\")"),
        vec!["Autumn Leaves", "Highway Star"]
    );

    // ── Tilde NOT operator ──────────────────────────────────────────────
    // "rock" & ~"fast" — equivalent to "rock" AND NOT "fast"
    assert_eq!(
        filter_titles("\"rock\" & ~\"fast\""),
        vec!["Bohemian Rhapsody", "Live and Let Die", "Lose Yourself", "Unravel"]
    );

    // ── Tagless song behavior ───────────────────────────────────────────
    // A positive filter must exclude the tagless song
    assert!(!filter_titles("\"chill\"").contains(&"Untitled".to_string()));
    // NOT on everything should include the tagless song
    assert!(filter_titles("NOT \"rock\"").contains(&"Untitled".to_string()));

    // ── Playlist-derived tag (via build_tag_set) ────────────────────────
    // Playlists contribute their names as tags. "Rock Classics" is a playlist
    // containing Highway Star and Bohemian Rhapsody. The filter engine's
    // build_tag_set includes playlist names, so a song in "Rock Classics"
    // should match a filter for that playlist name (quoted, since it has a space).
    let rock_classics = filter_titles("\"rock classics\"");
    assert!(rock_classics.contains(&"Highway Star".to_string()));
    assert!(rock_classics.contains(&"Bohemian Rhapsody".to_string()));

    // "Focus & Study" playlist → Weightless + Gymnopédie
    // The & inside quotes is literal, not an operator
    let focus_study = filter_titles("\"focus & study\"");
    assert!(focus_study.contains(&"Weightless".to_string()));
    assert!(focus_study.contains(&"Gymnopédie No.1".to_string()));

    // Cleanup
    let _ = std::fs::remove_file(&db_path);
}

// ── Helpers: thin rusqlite wrappers for test assertions ──────────────────

fn query_scalar<T: rusqlite::types::FromSql>(db_path: &std::path::Path, sql: &str) -> T {
    let conn = rusqlite::Connection::open(db_path).expect("open db for verification");
    conn.query_row(sql, [], |row| row.get(0)).expect("query_scalar")
}

fn query_column<T: rusqlite::types::FromSql + std::fmt::Debug>(db_path: &std::path::Path, sql: &str) -> Vec<T> {
    let conn = rusqlite::Connection::open(db_path).expect("open db for verification");
    let mut stmt = conn.prepare(sql).expect("prepare");
    let rows = stmt.query_map([], |row| row.get(0)).expect("query_map");
    rows.map(|r| r.expect("row")).collect()
}
