//! Watcher router — ported from the Python backend.
//!
//! GET /watch — list watched folders.
//! POST /watch — add folder to watch list.
//! DELETE /watch/{id} — remove watched folder.
//! POST /watch/{id}/scan — trigger scan of watched folder.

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
    let folder_path = std::path::Path::new(&req.path).canonicalize();
    let folder_path = match folder_path {
        Ok(p) => p,
        Err(_) => {
            return envelope::not_found("Path does not exist or is not a directory").into_response();
        }
    };

    if !folder_path.is_dir() {
        return envelope::not_found("Path does not exist or is not a directory").into_response();
    }

    let path_str = aurora_core::paths::strip_verbatim_prefix(&folder_path.to_string_lossy());
    let conn = state.conn.lock().await;

    let existing = aurora_core::db::queries::get_watched_folder_by_path(&conn, &path_str);

    match existing {
        Ok(Some((id, is_active))) => {
            if !is_active {
                let _ = aurora_core::db::queries::reactivate_watched_folder(&conn, id);
            }
            let message = if is_active {
                "Folder already watched"
            } else {
                "Folder reactivated"
            };
            if let Err(e) = remember_folder_playlists(&conn, id, req.folder_playlists) {
                return (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()})))
                    .into_response();
            }
            drop(conn);
            signal_reconfigure(&state).await;
            envelope::ok(
                serde_json::json!({"id": id, "folder_path": path_str, "is_active": true}),
                message,
            )
            .into_response()
        }
        Ok(None) => match aurora_core::db::queries::insert_watched_folder(&conn, &path_str) {
            Ok(id) => {
                if let Err(e) = remember_folder_playlists(&conn, id, req.folder_playlists) {
                    return (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()})))
                        .into_response();
                }
                drop(conn);
                signal_reconfigure(&state).await;
                envelope::ok(
                    serde_json::json!({"id": id, "folder_path": path_str, "is_active": true}),
                    "ok",
                )
                .into_response()
            }
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"detail": e.to_string()})),
            )
                .into_response(),
        },
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"detail": e.to_string()})),
        )
            .into_response(),
    }
}

fn remember_folder_playlists(
    conn: &aurora_core::rusqlite::Connection,
    folder_id: i64,
    wanted: Option<bool>,
) -> anyhow::Result<()> {
    match wanted {
        Some(wanted) => aurora_core::db::queries::set_watched_folder_playlists(conn, folder_id, wanted),
        None => Ok(()),
    }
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

    let _ = aurora_core::db::queries::delete_watched_folder(&conn, folder_id);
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
            if result.is_ok() {
                let _ =
                    aurora_core::db::queries::update_watched_folder_last_scan(&conn, folder_id);
            }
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

    // Phase 3: Update last_scan_at (re-acquire lock briefly)
    if matches!(scan_result, Ok(Ok(_))) {
        let conn = state.conn.lock().await;
        let _ = aurora_core::db::queries::update_watched_folder_last_scan(&conn, folder_id);
    }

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
}
