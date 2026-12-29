//! What `GET /api/watch` says about each folder.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::Arc;
use tokio::sync::Mutex;
use tower::ServiceExt;

use aurora_server::AppState;

fn app() -> (axum::Router, Arc<AppState>) {
    let state = Arc::new(AppState {
        conn: Mutex::new(aurora_core::db::open_memory().unwrap()),
        db_path: None,
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    });
    (aurora_server::build_router(state.clone()), state)
}

async fn send(app: &axum::Router, method: &str, uri: &str, body: Value) -> Value {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(status, StatusCode::OK, "{uri}: {}", String::from_utf8_lossy(&bytes));
    serde_json::from_slice(&bytes).unwrap()
}

fn library(files: &[&str]) -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    for file in files {
        let path = root.path().join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, aurora_core::scanner::db::create_minimal_wav()).unwrap();
    }
    root
}

async fn import(app: &axum::Router, folder: &Path) {
    send(app, "POST", "/api/scan", json!({ "folder_path": folder.to_str().unwrap() })).await;
}

async fn watch(app: &axum::Router, folder: &Path) -> i64 {
    let added = send(app, "POST", "/api/watch", json!({ "path": folder.to_str().unwrap() })).await;
    added["data"]["id"].as_i64().unwrap()
}

async fn folder(app: &axum::Router, id: i64) -> Value {
    let list = send(app, "GET", "/api/watch", Value::Null).await;
    list["data"].as_array().unwrap().iter().find(|f| f["id"] == id).unwrap().clone()
}

/// Rows as they would be stored, for paths this machine cannot make on disk.
async fn stored(state: &AppState, folder: &str, files: &[&str]) -> i64 {
    let conn = state.conn.lock().await;
    for (n, file) in files.iter().enumerate() {
        conn.execute(
            "INSERT INTO songs (title, artist, created_at, updated_at, file_path) VALUES (?1, 'a', '', '', ?2)",
            aurora_core::rusqlite::params![format!("{folder}{n}"), file],
        )
        .unwrap();
    }
    aurora_core::db::queries::insert_watched_folder(&conn, folder).unwrap()
}

#[tokio::test]
async fn a_folder_counts_its_songs_and_those_below_it() {
    let (app, _) = app();
    let root = library(&["rock/a.wav", "rock/live/b.wav", "rock2/c.wav"]);
    import(&app, root.path()).await;
    let id = watch(&app, &root.path().join("rock")).await;

    let rock = folder(&app, id).await;

    assert_eq!(rock["exists"], true);
    assert_eq!(rock["song_count"], 2);
    assert_eq!(rock["last_scan_at"], Value::Null);
    assert_eq!(rock["is_active"], true);
}

#[tokio::test]
async fn the_time_of_the_last_import_is_given() {
    let (app, _) = app();
    let root = library(&["a.wav"]);
    let id = watch(&app, root.path()).await;
    import(&app, root.path()).await;

    let scanned = folder(&app, id).await;

    assert!(scanned["last_scan_at"].as_str().unwrap().ends_with("+00:00"));
    assert_eq!(scanned["song_count"], 1);
}

#[tokio::test]
async fn an_import_counts_for_the_folder_however_its_path_is_written() {
    let (app, _) = app();
    let root = library(&["Rock/a.wav"]);
    let id = watch(&app, root.path()).await;
    import(&app, &root.path().join("Rock").join("..")).await;

    assert!(folder(&app, id).await["last_scan_at"].is_string());
}

#[tokio::test]
async fn a_folder_without_songs_counts_none() {
    let (app, _) = app();
    let root = library(&[]);
    let id = watch(&app, root.path()).await;

    let empty = folder(&app, id).await;

    assert_eq!(empty["exists"], true);
    assert_eq!(empty["song_count"], 0);
}

#[tokio::test]
async fn the_number_of_changes_is_the_watchers_own() {
    let (tx, _rx) = tokio::sync::mpsc::channel(1);
    let changes = Arc::new(std::sync::atomic::AtomicU64::new(7));
    let state = Arc::new(AppState {
        conn: Mutex::new(aurora_core::db::open_memory().unwrap()),
        db_path: None,
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: Some(aurora_server::background_watcher::WatcherHandle {
            reconfigure_tx: tx,
            changes: changes.clone(),
        }),
        aurora_token: None,
    });
    let app = aurora_server::build_router(state);
    let number = async || send(&app, "GET", "/api/watch/changes", Value::Null).await["data"]["changes"].clone();

    assert_eq!(number().await, 7);
    changes.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    assert_eq!(number().await, 8);
}

#[tokio::test]
async fn a_missing_folder_does_not_exist_but_keeps_its_songs() {
    let (app, _) = app();
    let root = library(&["gone/a.wav"]);
    import(&app, root.path()).await;
    let id = watch(&app, &root.path().join("gone")).await;
    std::fs::remove_dir_all(root.path().join("gone")).unwrap();

    let gone = folder(&app, id).await;

    assert_eq!(gone["exists"], false);
    assert_eq!(gone["song_count"], 1);
}

#[tokio::test]
async fn percent_and_underscore_are_taken_literally() {
    let (app, _) = app();
    let root = library(&["50%_off/a.wav", "50 per_off/b.wav", "50%xoff/c.wav"]);
    import(&app, root.path()).await;
    let id = watch(&app, &root.path().join("50%_off")).await;

    assert_eq!(folder(&app, id).await["song_count"], 1);
}

#[tokio::test]
async fn case_tells_folders_apart_except_on_windows() {
    let (app, state) = app();
    let id = stored(&state, "/nowhere/Rock", &["/nowhere/Rock/a.mp3", "/nowhere/rock/b.mp3"]).await;

    assert_eq!(folder(&app, id).await["song_count"], if cfg!(windows) { 2 } else { 1 });
}

#[tokio::test]
async fn windows_paths_and_trailing_separators_count() {
    let (app, state) = app();
    let files = [r"D:\Music\rock\a.mp3", r"D:\Music\rock\live\b.mp3", r"D:\Music\rock2\c.mp3"];
    let windows = stored(&state, r"D:\Music\rock\", &files).await;
    let unix = stored(&state, "/nowhere/pop/", &["/nowhere/pop/a.mp3", "/nowhere/pop2/b.mp3"]).await;

    assert_eq!(folder(&app, windows).await["song_count"], 2);
    assert_eq!(folder(&app, unix).await["song_count"], 1);
}

#[tokio::test]
async fn songs_flagged_as_missing_are_not_counted() {
    let (app, state) = app();
    let id = stored(&state, "/nowhere/jazz", &["/nowhere/jazz/a.mp3", "/nowhere/jazz/b.mp3"]).await;
    state.conn.lock().await
        .execute("UPDATE songs SET missing_since = 'then' WHERE file_path LIKE '%b.mp3'", [])
        .unwrap();

    assert_eq!(folder(&app, id).await["song_count"], 1);
}

async fn status(app: &axum::Router, method: &str, uri: &str, body: Value) -> StatusCode {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    app.clone().oneshot(request).await.unwrap().status()
}

#[tokio::test]
async fn a_folder_that_could_not_be_removed_added_or_taken_back_is_not_said_to_be() {
    let (app, state) = app();
    let root = library(&["Rock/a.wav", "Pop/b.wav"]);
    let id = watch(&app, &root.path().join("Rock")).await;
    let sql = async |sql: &str| state.conn.lock().await.execute_batch(sql).unwrap();
    let folders = "SELECT is_active, folder_playlists FROM watched_folders";
    let failed = StatusCode::INTERNAL_SERVER_ERROR;

    sql("CREATE TRIGGER no_delete BEFORE DELETE ON watched_folders BEGIN SELECT RAISE(ABORT, 'no'); END;").await;
    assert_eq!(status(&app, "DELETE", &format!("/api/watch/{id}"), Value::Null).await, failed);

    sql("UPDATE watched_folders SET is_active = 0;
         CREATE TRIGGER no_update BEFORE UPDATE ON watched_folders BEGIN SELECT RAISE(ABORT, 'no'); END;").await;
    let add = |name: &str| json!({ "path": root.path().join(name).to_str().unwrap(), "folder_playlists": true });
    assert_eq!(status(&app, "POST", "/api/watch", add("Rock")).await, failed);
    // the setting fails after the folder went in: neither stays
    assert_eq!(status(&app, "POST", "/api/watch", add("Pop")).await, failed);
    assert_eq!(rows_of(&state, folders).await, ["[Integer(0), Integer(0)]"]);
}

// ── PUT /api/watch/{id}: the folder is now somewhere else ──

async fn ask(app: &axum::Router, id: i64, path: &Path) -> (StatusCode, Value) {
    let request = Request::builder()
        .method("PUT")
        .uri(format!("/api/watch/{id}"))
        .header("content-type", "application/json")
        .body(Body::from(json!({ "path": path.to_str().unwrap() }).to_string()))
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn move_to(app: &axum::Router, id: i64, path: &Path) -> Value {
    let (status, body) = ask(app, id, path).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body["data"].clone()
}

/// A path as the library stores it.
fn on_record(path: &Path) -> String {
    let real = std::fs::canonicalize(path).unwrap();
    aurora_core::paths::strip_verbatim_prefix(&real.to_string_lossy())
}

async fn rows_of(state: &AppState, sql: &str) -> Vec<String> {
    let conn = state.conn.lock().await;
    let mut stmt = conn.prepare(sql).unwrap();
    let columns = stmt.column_count();
    let rows = stmt.query_map([], |r| {
        let cells: Result<Vec<_>, _> = (0..columns)
            .map(|i| r.get::<_, aurora_core::rusqlite::types::Value>(i))
            .collect();
        Ok(format!("{:?}", cells?))
    });
    rows.unwrap().map(Result::unwrap).collect()
}

/// Everything a move may touch, to tell that nothing did.
async fn everything(state: &AppState) -> Vec<String> {
    let mut all = rows_of(state, "SELECT * FROM songs ORDER BY id").await;
    all.extend(rows_of(state, "SELECT * FROM playlists ORDER BY id").await);
    all.extend(rows_of(state, "SELECT * FROM watched_folders ORDER BY id").await);
    all
}

const PATHS: &str = "SELECT id, file_path, missing_since FROM songs ORDER BY id";
const KEPT: &str = "SELECT s.id, s.title, t.tag_id, p.playlist_id, p.position, p.start_time_ms, p.end_time_ms,
        x.play_count, e.started_at
    FROM songs s
    LEFT JOIN song_tags t ON t.song_id = s.id
    LEFT JOIN playlist_songs p ON p.song_id = s.id
    LEFT JOIN aurora_ext x ON x.song_id = s.id
    LEFT JOIN play_events e ON e.song_id = s.id
    ORDER BY s.id, p.playlist_id";

fn expect_paths(rows: &[String], files: &[std::path::PathBuf]) {
    assert_eq!(rows.len(), files.len(), "{rows:?}");
    for file in files {
        let wanted = format!("Text({:?})", on_record(file));
        assert!(rows.iter().any(|r| r.contains(&wanted)), "{wanted} not in {rows:?}");
    }
}

/// `Rock/a.wav` and `Rock/live/b.wav`, watched and imported.
async fn rock(app: &axum::Router, root: &Path) -> i64 {
    let id = watch(app, &root.join("Rock")).await;
    import(app, &root.join("Rock")).await;
    id
}

fn rename(root: &Path, from: &str, to: &str) {
    std::fs::rename(root.join(from), root.join(to)).unwrap();
}

#[tokio::test]
async fn a_renamed_folder_keeps_its_songs_and_all_that_belongs_to_them() {
    let (app, state) = app();
    let root = library(&["Rock/a.wav", "Rock/live/b.wav"]);
    let id = rock(&app, root.path()).await;
    state.conn.lock().await.execute_batch(
        "INSERT INTO tags (name, created_at) VALUES ('fav', '');
         INSERT INTO song_tags (song_id, tag_id) VALUES (1, 1);
         INSERT INTO playlists (name, created_at, updated_at) VALUES ('Mine', '', '');
         INSERT INTO playlist_songs (playlist_id, song_id, position, added_at, start_time_ms, end_time_ms)
           VALUES (1, 2, 0, '', 100, 900), (1, 1, 1, '', 0, 0);
         INSERT INTO aurora_ext (song_id, play_count) VALUES (1, 4);
         INSERT INTO play_events (song_id, started_at, listened_ms) VALUES (1, 1000, 60000);
         UPDATE songs SET missing_since = 'then' WHERE id = 2;",
    ).unwrap();
    let before = rows_of(&state, KEPT).await;
    rename(root.path(), "Rock", "Metal");
    let metal = root.path().join("Metal");

    let answer = move_to(&app, id, &metal).await;

    assert_eq!(answer["moved"], 2);
    assert_eq!(answer["id"], id);
    assert_eq!(answer["folder_path"], on_record(&metal));
    assert_eq!(answer["is_active"], true);
    assert_eq!(rows_of(&state, KEPT).await, before);
    let paths = rows_of(&state, PATHS).await;
    expect_paths(&paths, &[metal.join("a.wav"), metal.join("live").join("b.wav")]);
    assert!(paths.iter().all(|p| p.ends_with("Null]")), "{paths:?}");
    assert_eq!(folder(&app, id).await["song_count"], 2);
    // the scan that follows finds nothing new
    import(&app, &metal).await;
    assert_eq!(rows_of(&state, PATHS).await, paths);
}

#[tokio::test]
async fn a_file_missing_at_the_new_place_stays_as_it_was() {
    let (app, state) = app();
    let root = library(&["Rock/a.wav", "Rock/live/b.wav"]);
    let id = rock(&app, root.path()).await;
    let before = rows_of(&state, "SELECT * FROM songs WHERE title = 'b'").await;
    rename(root.path(), "Rock", "Metal");
    std::fs::remove_file(root.path().join("Metal").join("live").join("b.wav")).unwrap();

    let answer = move_to(&app, id, &root.path().join("Metal")).await;

    assert_eq!(answer["moved"], 1);
    assert_eq!(rows_of(&state, "SELECT * FROM songs WHERE title = 'b'").await, before);
}

#[tokio::test]
async fn a_sibling_whose_name_starts_the_same_is_not_touched() {
    let (app, state) = app();
    let root = library(&["Rock/a.wav", "Rock2/c.wav"]);
    let id = rock(&app, root.path()).await;
    import(&app, &root.path().join("Rock2")).await;
    let sibling = rows_of(&state, "SELECT * FROM songs WHERE title = 'c'").await;
    // gone too, and with a file of its name waiting at the new place
    rename(root.path(), "Rock", "Metal");
    rename(root.path(), "Rock2", "Elsewhere");
    std::fs::copy(root.path().join("Elsewhere").join("c.wav"), root.path().join("Metal").join("c.wav")).unwrap();

    let answer = move_to(&app, id, &root.path().join("Metal")).await;

    assert_eq!(answer["moved"], 1);
    assert_eq!(rows_of(&state, "SELECT * FROM songs WHERE title = 'c'").await, sibling);
}

#[tokio::test]
async fn folder_playlists_follow_and_are_not_made_again() {
    let (app, state) = app();
    let root = library(&["Rock/a.wav", "Rock/live/b.wav"]);
    let rock_path = root.path().join("Rock");
    let added = send(&app, "POST", "/api/watch", json!({ "path": rock_path.to_str().unwrap(), "folder_playlists": true })).await;
    let id = added["data"]["id"].as_i64().unwrap();
    import(&app, &rock_path).await;
    const LISTS: &str = "SELECT id, folder_path FROM playlists ORDER BY id";
    assert_eq!(rows_of(&state, LISTS).await.len(), 2);
    let songs = rows_of(&state, "SELECT * FROM playlist_songs ORDER BY id").await;
    rename(root.path(), "Rock", "Metal");
    let metal = root.path().join("Metal");

    move_to(&app, id, &metal).await;
    let lists = rows_of(&state, LISTS).await;
    expect_paths(&lists, &[metal.clone(), metal.join("live")]);
    import(&app, &metal).await;

    assert_eq!(rows_of(&state, LISTS).await, lists);
    assert_eq!(rows_of(&state, "SELECT * FROM playlist_songs ORDER BY id").await, songs);
}

#[tokio::test]
async fn a_folder_playlist_stays_if_the_new_place_has_one_already() {
    let (app, state) = app();
    let root = library(&["Rock/a.wav"]);
    let id = rock(&app, root.path()).await;
    let old = on_record(&root.path().join("Rock"));
    rename(root.path(), "Rock", "Metal");
    let new = on_record(&root.path().join("Metal"));
    for (name, path) in [("old", &old), ("new", &new)] {
        state.conn.lock().await.execute(
            "INSERT INTO playlists (name, folder_path, created_at, updated_at) VALUES (?1, ?2, '', '')",
            [name, path.as_str()],
        ).unwrap();
    }
    let lists = rows_of(&state, "SELECT * FROM playlists ORDER BY id").await;

    move_to(&app, id, &root.path().join("Metal")).await;

    assert_eq!(rows_of(&state, "SELECT * FROM playlists ORDER BY id").await, lists);
}

#[tokio::test]
async fn a_new_place_that_is_watched_already_takes_over() {
    let (app, state) = app();
    let root = library(&["Rock/a.wav"]);
    let id = rock(&app, root.path()).await;
    state.conn.lock().await
        .execute("UPDATE watched_folders SET folder_playlists = 1", [])
        .unwrap();
    rename(root.path(), "Rock", "Metal");
    let metal = root.path().join("Metal");
    let other = watch(&app, &metal).await;

    let answer = move_to(&app, id, &metal).await;

    assert_eq!(answer["id"], other);
    assert_eq!(answer["moved"], 1);
    let watched = rows_of(&state, "SELECT id, folder_playlists, folder_path FROM watched_folders").await;
    assert_eq!(watched, [format!("[Integer({other}), Integer(1), Text({:?})]", on_record(&metal))]);
}

#[tokio::test]
async fn a_row_that_has_the_new_path_keeps_it_to_itself() {
    let (app, state) = app();
    let root = library(&["Rock/a.wav", "Rock/live/b.wav"]);
    let id = rock(&app, root.path()).await;
    rename(root.path(), "Rock", "Metal");
    let taken = on_record(&root.path().join("Metal").join("a.wav"));
    state.conn.lock().await
        .execute(
            "INSERT INTO songs (title, artist, created_at, updated_at, file_path) VALUES ('x', 'y', '', '', ?1)",
            [&taken],
        )
        .unwrap();
    let rows = rows_of(&state, "SELECT * FROM songs WHERE title IN ('a', 'x') ORDER BY id").await;

    let answer = move_to(&app, id, &root.path().join("Metal")).await;

    assert_eq!(answer["moved"], 1);
    assert_eq!(rows_of(&state, "SELECT * FROM songs WHERE title IN ('a', 'x') ORDER BY id").await, rows);
}

#[tokio::test]
async fn another_song_under_the_same_name_is_not_taken_for_it() {
    let (app, state) = app();
    let root = library(&["Rock/a.wav", "Rock/live/b.wav"]);
    let id = rock(&app, root.path()).await;
    let before = rows_of(&state, "SELECT * FROM songs WHERE title = 'a'").await;
    rename(root.path(), "Rock", "Metal");
    // ten times as long: another recording that happens to be called a.wav
    let mut other = aurora_core::scanner::db::create_minimal_wav();
    let data = 10 * (other.len() - 44);
    other.resize(44 + data, 0);
    other[4..8].copy_from_slice(&(36 + data as u32).to_le_bytes());
    other[40..44].copy_from_slice(&(data as u32).to_le_bytes());
    std::fs::write(root.path().join("Metal").join("a.wav"), other).unwrap();

    let answer = move_to(&app, id, &root.path().join("Metal")).await;

    assert_eq!(answer["moved"], 1);
    assert_eq!(rows_of(&state, "SELECT * FROM songs WHERE title = 'a'").await, before);
}

#[tokio::test]
async fn a_copy_that_lost_the_time_of_the_file_is_still_the_song() {
    let (app, state) = app();
    let root = library(&["Rock/a.wav"]);
    let id = rock(&app, root.path()).await;
    state.conn.lock().await.execute("UPDATE songs SET file_mtime = 1", []).unwrap();
    rename(root.path(), "Rock", "Metal");

    assert_eq!(move_to(&app, id, &root.path().join("Metal")).await["moved"], 1);
    assert_eq!(rows_of(&state, PATHS).await.len(), 1);
}

#[tokio::test]
async fn an_old_folder_that_is_still_there_changes_nothing() {
    let (app, state) = app();
    let root = library(&["Rock/a.wav", "Metal/a.wav"]);
    let id = rock(&app, root.path()).await;
    std::fs::remove_file(root.path().join("Rock").join("a.wav")).unwrap();
    let before = everything(&state).await;

    let (status, _) = ask(&app, id, &root.path().join("Metal")).await;

    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(everything(&state).await, before);
}

#[tokio::test]
async fn an_old_place_that_cannot_be_asked_about_does_not_hold_the_songs_back() {
    let (app, state) = app();
    let root = library(&["disk/Rock/a.wav"]);
    let id = watch(&app, &root.path().join("disk").join("Rock")).await;
    import(&app, &root.path().join("disk").join("Rock")).await;
    rename(root.path(), "disk", "new");
    // a file where a folder of the path was: not "gone" on every system, as with a share that no longer answers
    std::fs::write(root.path().join("disk"), "").unwrap();

    let moved = move_to(&app, id, &root.path().join("new").join("Rock")).await;

    assert_eq!(moved["moved"], 1);
    expect_paths(&rows_of(&state, "SELECT file_path FROM songs").await, &[root.path().join("new").join("Rock").join("a.wav")]);
}

#[tokio::test]
async fn an_unknown_folder_and_a_new_place_that_is_not_there_are_not_found() {
    let (app, state) = app();
    let root = library(&["Rock/a.wav", "file.wav"]);
    let id = rock(&app, root.path()).await;
    rename(root.path(), "Rock", "Metal");
    let before = everything(&state).await;

    for (id, path) in [(id + 1, "Metal"), (id, "Nowhere"), (id, "file.wav")] {
        let (status, _) = ask(&app, id, &root.path().join(path)).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{id} {path}");
    }
    assert_eq!(everything(&state).await, before);
}

#[tokio::test]
async fn a_failure_in_the_middle_leaves_the_library_as_it_was() {
    let (app, state) = app();
    let root = library(&["Rock/a.wav", "Rock/live/b.wav"]);
    let id = rock(&app, root.path()).await;
    state.conn.lock().await
        .execute_batch(
            "CREATE TRIGGER fail BEFORE UPDATE OF file_path ON songs WHEN old.id = 2
             BEGIN SELECT RAISE(ABORT, 'boom'); END;",
        )
        .unwrap();
    rename(root.path(), "Rock", "Metal");
    let before = everything(&state).await;

    let (status, _) = ask(&app, id, &root.path().join("Metal")).await;

    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(everything(&state).await, before);
}
