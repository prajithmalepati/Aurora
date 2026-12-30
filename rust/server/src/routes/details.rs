//! "Edit details": change the words of one or several songs, take that back, or
//! go back to what the file says. Aurora never writes into a music file here.

use std::sync::Arc;

use aurora_core::db::edits::{self, Before, EditError};
use aurora_core::db::{queries, servers};
use aurora_core::rusqlite::Connection;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::envelope;
use crate::AppState;

const MAX_SONGS: usize = 5000;

#[derive(Deserialize)]
pub struct EditBody {
    pub ids: Vec<i64>,
    /// Only the fields that are to change; null or "" clears one.
    pub fields: Map<String, Value>,
}

#[derive(Deserialize)]
pub struct RestoreBody {
    pub before: Vec<Before>,
}

fn fail(status: StatusCode, detail: &str) -> Response {
    (status, Json(json!({ "detail": detail }))).into_response()
}

fn refused(e: EditError) -> Response {
    match e {
        EditError::NotFound => envelope::not_found("Song not found").into_response(),
        EditError::Invalid(what) => envelope::unprocessable(what).into_response(),
        EditError::Db(e) => {
            eprintln!("edit details failed: {e}");
            fail(StatusCode::INTERNAL_SERVER_ERROR, "Could not save the details")
        }
    }
}

/// The songs as they are now, and what Undo needs to send back.
fn answer(conn: &Connection, ids: &[i64], before: Vec<Before>) -> Response {
    match queries::get_songs_by_ids(conn, ids) {
        Ok(mut songs) => {
            // only the words are of use here, and 5000 waveforms are not small
            for song in songs.iter_mut().filter_map(Value::as_object_mut) {
                song.remove("waveform_peaks");
            }
            envelope::ok(json!({ "songs": songs, "before": before }), "ok").into_response()
        }
        Err(e) => {
            eprintln!("edit details failed: {e}");
            fail(StatusCode::INTERNAL_SERVER_ERROR, "Could not read the songs")
        }
    }
}

/// PUT /api/songs/details — all named songs or none.
pub async fn edit_details(State(state): State<Arc<AppState>>, Json(body): Json<EditBody>) -> Response {
    if body.ids.is_empty() || body.ids.len() > MAX_SONGS {
        return envelope::unprocessable("Between 1 and 5000 songs").into_response();
    }
    let conn = state.conn.lock().await;
    match edits::edit(&conn, &body.ids, &body.fields) {
        Ok(before) => answer(&conn, &body.ids, before),
        Err(e) => refused(e),
    }
}

/// POST /api/songs/details/restore — Undo.
pub async fn restore_details(State(state): State<Arc<AppState>>, Json(body): Json<RestoreBody>) -> Response {
    if body.before.len() > MAX_SONGS {
        return envelope::unprocessable("Between 1 and 5000 songs").into_response();
    }
    let conn = state.conn.lock().await;
    match edits::restore(&conn, &body.before) {
        Ok(ids) => answer(&conn, &ids, Vec::new()),
        Err(e) => refused(e),
    }
}

const UNREADABLE: &str = "Aurora cannot read the file right now";

/// POST /api/songs/{song_id}/details/file — forget what was typed.
pub async fn use_file_details(State(state): State<Arc<AppState>>, Path(song_id): Path<i64>) -> Response {
    let info = {
        let conn = state.conn.lock().await;
        queries::get_song_resolve_info(&conn, song_id)
    };
    let (path, source) = match info {
        Ok(Some((path, _, _, source, _))) => (path, source),
        Ok(None) => return envelope::not_found("Song not found").into_response(),
        Err(e) => {
            eprintln!("edit details failed: {e}");
            return fail(StatusCode::INTERNAL_SERVER_ERROR, "Could not read the song");
        }
    };
    // a server's words are noted in the library; a file is read now, off the lock
    let file = if servers::id_of(&source).is_some() {
        None
    } else {
        let Some(path) = path.filter(|p| !p.is_empty()) else {
            return envelope::bad_request("This song has no file").into_response();
        };
        match tokio::task::spawn_blocking(move || edits::read_file(&path)).await {
            Ok(Some(words)) => Some(words),
            _ => return fail(StatusCode::CONFLICT, UNREADABLE),
        }
    };
    let conn = state.conn.lock().await;
    match edits::take_file(&conn, song_id, file.as_ref()) {
        Ok(before) => answer(&conn, &[song_id], vec![before]),
        Err(e) => refused(e),
    }
}
