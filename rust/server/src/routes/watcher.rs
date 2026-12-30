//! Watcher router — ported from the Python backend.
//!
//! GET /watch — list watched folders.
//! POST /watch — add folder to watch list.
//! PUT /watch/{id} — a watched folder is now somewhere else.
//! DELETE /watch/{id} — remove watched folder.
//! POST /watch/{id}/scan — trigger scan of watched folder.
//! GET /watch/changes — a number that rises when the watcher changed the library.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;
use tokio::time::{Instant, timeout_at};

use super::envelope;
use crate::AppState;

#[derive(Deserialize)]
pub struct WatchFolderRequest {
    pub path: String,
    /// Whether new folders below get playlists of their own; left as it is if absent.
    pub folder_playlists: Option<bool>,
}

#[derive(Deserialize)]
pub struct MoveFolderRequest {
    pub path: String,
}

/// A folder that is there, in the form paths are stored.
pub(crate) fn existing_folder(path: &str) -> Option<String> {
    let folder = std::path::Path::new(path).canonicalize().ok()?;
    folder
        .is_dir()
        .then(|| aurora_core::paths::strip_verbatim_prefix(&folder.to_string_lossy()))
}

fn no_such_folder() -> Response {
    envelope::not_found("Path does not exist or is not a directory").into_response()
}

fn failed(e: impl std::fmt::Display) -> Response {
    (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response()
}

/// Build the scan result JSON envelope (shared by trigger_scan paths).
fn build_scan_response(result: aurora_core::scanner::db::ScanResult) -> Value {
    serde_json::json!({
        "folders_scanned": 1,
        "imported": result.imported,
        "replaced": result.replaced,
        "skipped": result.skipped,
        "deleted": 0,
        "errors": result.errors.len(),
    })
}

/// Signal the background watcher to reconfigure (if handle exists).
async fn signal_reconfigure(state: &AppState) {
    if let Some(ref handle) = state.watcher_handle {
        let _ = handle.reconfigure_tx.try_send(());
    }
}

/// How long all folders together may take to answer; a dead network drive hangs.
const PROBE_LIMIT: Duration = Duration::from_millis(1500);
/// A drive that hangs keeps its thread until the system gives up: no more than this many.
static PROBES: Semaphore = Semaphore::const_new(32);

/// Ask `probe` about every path at once; no answer within `limit` is a no.
async fn probe_all(
    paths: Vec<String>,
    limit: Duration,
    probe: impl Fn(&str) -> bool + Copy + Send + 'static,
) -> Vec<bool> {
    let deadline = Instant::now() + limit;
    let tasks: Vec<_> = paths
        .into_iter()
        .map(|path| {
            tokio::spawn(timeout_at(deadline, async move {
                let permit = PROBES.acquire().await.ok()?;
                let asked = tokio::task::spawn_blocking(move || {
                    let _permit = permit;
                    probe(&path)
                });
                asked.await.ok()
            }))
        })
        .collect();
    let mut answers = Vec::with_capacity(tasks.len());
    for task in tasks {
        answers.push(matches!(task.await, Ok(Ok(Some(true)))));
    }
    answers
}

/// GET /api/watch — list all watched folders.
pub async fn list_watched_folders(State(state): State<Arc<AppState>>) -> Response {
    // the lock is let go before the disk is asked
    let listed = aurora_core::db::queries::list_watched_folders(&*state.conn.lock().await);
    match listed {
        Ok(mut data) => {
            let paths = data
                .iter()
                .map(|f| f["folder_path"].as_str().unwrap_or_default().to_string())
                .collect();
            let readable = probe_all(paths, PROBE_LIMIT, |p| std::fs::read_dir(p).is_ok()).await;
            for (folder, exists) in data.iter_mut().zip(readable) {
                folder["exists"] = exists.into();
            }
            envelope::ok(Value::Array(data), "ok").into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"detail": e.to_string()})),
        )
            .into_response(),
    }
}

/// POST /api/watch — add a folder to the watch list.
pub async fn add_watched_folder(
    State(state): State<Arc<AppState>>,
    Json(req): Json<WatchFolderRequest>,
) -> Response {
    let Some(path_str) = existing_folder(&req.path) else {
        return no_such_folder();
    };
    let added = put_on_watch_list(&*state.conn.lock().await, &path_str, req.folder_playlists);
    match added {
        Ok((id, message)) => {
            signal_reconfigure(&state).await;
            envelope::ok(
                serde_json::json!({"id": id, "folder_path": path_str, "is_active": true}),
                message,
            )
            .into_response()
        }
        Err(e) => failed(e),
    }
}

/// The folder and its setting are kept together or not at all.
fn put_on_watch_list(
    conn: &aurora_core::rusqlite::Connection,
    path: &str,
    folder_playlists: Option<bool>,
) -> anyhow::Result<(i64, &'static str)> {
    use aurora_core::db::queries;
    let tx = aurora_core::db::servers::write_tx(conn)?;
    let (id, message) = match queries::get_watched_folder_by_path(conn, path)? {
        Some((id, true)) => (id, "Folder already watched"),
        Some((id, false)) => {
            queries::reactivate_watched_folder(conn, id)?;
            (id, "Folder reactivated")
        }
        None => (queries::insert_watched_folder(conn, path)?, "ok"),
    };
    if let Some(wanted) = folder_playlists {
        queries::set_watched_folder_playlists(conn, id, wanted)?;
    }
    tx.commit()?;
    Ok((id, message))
}

/// PUT /api/watch/{id} — this watched folder is now there. Its songs follow;
/// what else is there is left to the next scan.
pub async fn move_watched_folder(
    State(state): State<Arc<AppState>>,
    Path(folder_id): Path<i64>,
    Json(req): Json<MoveFolderRequest>,
) -> Response {
    let Some(new_path) = existing_folder(&req.path) else {
        return no_such_folder();
    };
    use aurora_core::scanner::moved_folder::{MoveError, move_watched_folder};

    let moved = match state.db_path.clone() {
        // its own connection: looking at the files must not hold up other requests
        Some(db_path) => {
            let new_path = new_path.clone();
            let task = tokio::task::spawn_blocking(move || {
                let conn = aurora_core::db::open_and_migrate(&db_path)?;
                anyhow::Ok(move_watched_folder(&conn, folder_id, &new_path))
            });
            match task.await {
                Ok(Ok(moved)) => moved,
                Ok(Err(e)) => return failed(e),
                Err(e) => return failed(e),
            }
        }
        // Test harness: use shared connection
        None => move_watched_folder(&*state.conn.lock().await, folder_id, &new_path),
    };

    match moved {
        Ok(moved) => {
            signal_reconfigure(&state).await;
            envelope::ok(
                serde_json::json!({"id": moved.id, "folder_path": new_path, "is_active": moved.is_active, "moved": moved.songs}),
                "ok",
            )
            .into_response()
        }
        Err(MoveError::UnknownFolder) => envelope::not_found("Watched folder not found").into_response(),
        Err(MoveError::StillThere) => envelope::conflict("The old folder is still there").into_response(),
        Err(MoveError::Db(e)) => failed(e),
    }
}

/// GET /api/watch/changes — asked for every few seconds, so it touches no database.
pub async fn library_changes(State(state): State<Arc<AppState>>) -> Response {
    let handle = state.watcher_handle.as_ref();
    let changes = handle.map_or(0, |h| h.changes.load(std::sync::atomic::Ordering::Relaxed));
    envelope::ok(serde_json::json!({ "changes": changes }), "ok").into_response()
}

/// DELETE /api/watch/{id} — remove a watched folder.
pub async fn remove_watched_folder(
    State(state): State<Arc<AppState>>,
    Path(folder_id): Path<i64>,
) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::watched_folder_exists(&conn, folder_id) {
        Ok(true) => {}
        Ok(false) => return envelope::not_found("Watched folder not found").into_response(),
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"detail": e.to_string()})),
            )
                .into_response();
        }
    }

    if let Err(e) = aurora_core::db::queries::delete_watched_folder(&conn, folder_id) {
        return failed(e);
    }
    drop(conn);
    signal_reconfigure(&state).await;
    envelope::ok(serde_json::json!({"id": folder_id}), "ok").into_response()
}

/// POST /api/watch/{id}/scan — trigger scan of a specific watched folder.
///
/// Uses spawn_blocking for the scan+decode work so the tokio worker is not
/// pinned. Opens a dedicated DB connection inside the blocking task (same
/// pattern as the SSE scan path).
pub async fn trigger_scan(
    State(state): State<Arc<AppState>>,
    Path(folder_id): Path<i64>,
) -> Response {
    // Phase 1: Get folder path while holding the lock, then release
    let folder_path: String = {
        let conn = state.conn.lock().await;
        match aurora_core::db::queries::get_watched_folder_path(&conn, folder_id) {
            Ok(Some(p)) => p,
            Ok(None) => return envelope::not_found("Watched folder not found").into_response(),
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({"detail": e.to_string()})),
                )
                    .into_response();
            }
        }
    };
    // Lock released — other routes can proceed

    // Phase 2: Open dedicated scan connection and run scan on blocking thread
    let db_path = match state.db_path.clone() {
        Some(p) => p,
        None => {
            // Test harness: use shared connection (lock briefly)
            let conn = state.conn.lock().await;
            let result = aurora_core::scanner::db::import_scanned_songs(
                &conn,
                &folder_path,
                None,
                None,
                None,
            );
            return match result {
                Ok(scan_result) => {
                    envelope::ok(build_scan_response(scan_result), "ok").into_response()
                }
                Err(e) => (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({"detail": e.to_string()})),
                )
                    .into_response(),
            };
        }
    };

    // Scan using dedicated connection on blocking thread (AppState.conn NOT held)
    let scan_result = tokio::task::spawn_blocking(move || {
        let conn = aurora_core::db::open_and_migrate(&db_path)?;
        aurora_core::scanner::db::import_scanned_songs(&conn, &folder_path, None, None, None)
    })
    .await;

    match scan_result {
        Ok(Ok(result)) => envelope::ok(build_scan_response(result), "ok").into_response(),
        Ok(Err(e)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"detail": e.to_string()})),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"detail": e.to_string()})),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn folders_that_do_not_answer_in_time_share_one_wait_and_are_a_no() {
        let paths = ["hung", "here", "hung"].map(String::from).to_vec();
        let started = std::time::Instant::now();

        let answers = probe_all(paths, Duration::from_millis(100), |path| {
            if path == "hung" {
                std::thread::sleep(Duration::from_millis(600));
            }
            true
        })
        .await;

        assert_eq!(answers, [false, true, false]);
        assert!(started.elapsed() < Duration::from_millis(500));
    }

    #[test]
    fn a_folder_is_watched_also_while_the_ones_before_are_read() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("aurora.db");
        let conn = aurora_core::db::open_and_migrate(&db_path).unwrap();
        let done = std::sync::atomic::AtomicBool::new(false);
        let both = std::sync::Barrier::new(2);
        std::thread::scope(|threads| {
            threads.spawn(|| {
                let reader = aurora_core::db::open_and_migrate(&db_path).unwrap();
                both.wait();
                while !done.load(std::sync::atomic::Ordering::Relaxed) {
                    for _ in 0..20 {
                        // on a slow disk it may wait in vain: only the other side has to get through
                        let _ = reader.execute("UPDATE watched_folders SET last_scan_at = CURRENT_TIMESTAMP", []);
                    }
                    std::thread::sleep(std::time::Duration::from_millis(1));
                }
            });
            both.wait();
            let lost = (0..300).filter(|n| put_on_watch_list(&conn, &format!("/music/{n}"), Some(true)).is_err()).count();
            done.store(true, std::sync::atomic::Ordering::Relaxed);
            assert_eq!(lost, 0);
        });
    }
}
