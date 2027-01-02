//! All songs of a playlist that a source Aurora brings along plays, looked for there one after the other. The server does
//! it by itself: the window only asks how far it is. Closed in the middle, Aurora goes on with it at its next start. And
//! the listener's own choice for one of them.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use aurora_core::db::queries::{get_playlist, get_song};
use aurora_core::db::sought::{self, Outside};
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::addons::get_addon_checked;
use super::sources::{Refusal, When};
use super::envelope;
use crate::AppState;

/// After the source refused to answer.
const REST: Duration = Duration::from_secs(60 * 60);
/// So many failures one after the other are not the songs' fault.
const MOST_FAILED: usize = 3;

pub(crate) fn router() -> axum::Router<Arc<AppState>> {
    use axum::routing::{get, post, put};
    axum::Router::new()
        .route("/api/playlists/finding", get(how_far).delete(stop))
        .route("/api/playlists/{playlist_id}/finding", post(start))
        .route("/api/songs/{song_id}/outside", put(choose))
}

#[derive(Default)]
pub(crate) struct Finding(Mutex<(u64, Option<Search>)>);

/// The last search for all songs of a playlist.
struct Search {
    playlist_id: i64,
    /// Its songs that the source plays, and how many of them were found or asked for.
    total: usize,
    done: usize,
    found: usize,
    stage: Stage,
    /// Each song that was asked for, with what was found, as the window takes them over.
    news: Vec<(i64, Option<Outside>)>,
}

enum Stage {
    Running,
    /// Until this time in seconds: the source refuses to answer.
    Resting(i64),
    Stopped,
    /// With what is wrong, if it is not because all were asked for.
    Ended(Option<String>),
}

impl Search {
    fn is_on(&self) -> bool {
        matches!(self.stage, Stage::Running | Stage::Resting(_))
    }

    fn as_json(&self, since: usize) -> Value {
        let (stage, until, said) = match &self.stage {
            Stage::Running => ("running", None, None),
            Stage::Resting(until) => ("resting", Some(until), None),
            Stage::Stopped => ("stopped", None, None),
            Stage::Ended(said) => ("ended", None, said.as_ref()),
        };
        let news = self.news.iter().skip(since).map(|(song, outside)| {
            let there = outside.as_ref().map(|there| json!({"cover": there.cover}));
            json!({"song": song, "there": there})
        });
        json!({
            "playlist_id": self.playlist_id, "total": self.total, "done": self.done, "found": self.found,
            "stage": stage, "until": until, "said": said, "news": news.collect::<Vec<_>>(), "next": self.news.len(),
        })
    }
}

impl Finding {
    fn now(&self) -> MutexGuard<'_, (u64, Option<Search>)> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Changes the search `run`. False when it was stopped, or another one has begun.
    fn change(&self, run: u64, change: impl FnOnce(&mut Search)) -> bool {
        let mut now = self.now();
        match &mut *now {
            (current, Some(search)) if *current == run && search.is_on() => {
                change(search);
                true
            }
            _ => false,
        }
    }

    fn as_json(&self, since: usize) -> Value {
        let now = self.now();
        let (run, search) = &*now;
        search.as_ref().map_or(Value::Null, |search| {
            let mut answer = search.as_json(since);
            answer["run"] = json!(run);
            answer
        })
    }
}

fn failed(e: impl std::fmt::Display) -> Response {
    (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"detail": e.to_string()}))).into_response()
}

#[derive(Deserialize)]
struct From {
    /// The source that is asked.
    addon_id: String,
}

/// A search that is not at its end, in a file beside the library.
#[derive(Serialize, Deserialize)]
struct Begun {
    playlist_id: i64,
    addon_id: String,
}

fn note(state: &AppState) -> Option<std::path::PathBuf> {
    Some(state.db_path.as_deref()?.with_file_name("finding.json"))
}

/// Without the note the search is not taken up again, nothing more.
fn write_note(state: &AppState, begun: &Begun) {
    if let (Some(path), Ok(text)) = (note(state), serde_json::to_vec(begun)) {
        let _ = std::fs::write(path, text);
    }
}

fn drop_note(state: &AppState) {
    if let Some(path) = note(state) {
        let _ = std::fs::remove_file(path);
    }
}

/// Goes on with the search Aurora was closed in, `after` a while: what the listener plays first is found first.
pub fn go_on(state: Arc<AppState>, after: Duration) {
    let begun = note(&state).and_then(|path| std::fs::read(path).ok()).and_then(|text| serde_json::from_slice::<Begun>(&text).ok());
    let Some(Begun { playlist_id, addon_id }) = begun else { return };
    tokio::spawn(async move {
        tokio::time::sleep(after).await;
        // the listener was quicker
        if state.addon_state.finding.now().1.is_none() {
            begin(&state, playlist_id, addon_id).await;
        }
    });
}

/// POST /api/playlists/{id}/finding: looks for all songs of it that nothing is known for.
async fn start(State(state): State<Arc<AppState>>, Path(playlist_id): Path<i64>, Json(from): Json<From>) -> Response {
    begin(&state, playlist_id, from.addon_id).await
}

async fn begin(state: &Arc<AppState>, playlist_id: i64, addon_id: String) -> Response {
    let conn = state.conn.lock().await;
    let addon = match get_addon_checked(&conn, &addon_id) {
        Ok((addon, _)) => addon,
        Err(answer) => return answer,
    };
    let finding = &state.addon_state.finding;
    if state.addon_state.sources.at(addon["base_url"].as_str().unwrap_or_default()).is_none() {
        return envelope::not_found("An add-on does not look for songs").into_response();
    }
    let (total, songs) = match sought::to_find(&conn, playlist_id) {
        Ok(found) => found,
        Err(e) => return failed(e),
    };
    let run = {
        let mut now = finding.now();
        if let Some(other) = now.1.as_ref().filter(|search| search.is_on()) {
            if other.playlist_id != playlist_id {
                let name = get_playlist(&conn, other.playlist_id).ok().flatten().and_then(|p| p["name"].as_str().map(str::to_string));
                let of = name.map_or("another playlist".into(), |name| format!("“{name}”"));
                return envelope::conflict(&format!("Aurora is still looking for the songs of {of}. Stop that first.")).into_response();
            }
            if matches!(other.stage, Stage::Running) {
                drop(now);
                return envelope::ok(finding.as_json(0), "ok").into_response();
            }
        }
        let known = total - songs.len();
        let search = Search { playlist_id, total, done: known, found: known, stage: Stage::Running, news: Vec::new() };
        now.0 += 1;
        now.1 = Some(search);
        now.0
    };
    drop(conn);
    let answer = finding.as_json(0);
    let begun = Begun { playlist_id, addon_id };
    write_note(state, &begun);
    tokio::spawn(look_for_all(state.clone(), run, begun.addon_id, songs.into()));
    envelope::ok(answer, "ok").into_response()
}

async fn look_for_all(state: Arc<AppState>, run: u64, addon_id: String, mut songs: VecDeque<i64>) {
    let finding = &state.addon_state.finding;
    let mut failures = 0;
    while let Some(song) = songs.pop_front() {
        if !finding.change(run, |search| search.stage = Stage::Running) {
            return;
        }
        match look_for(&state, &addon_id, song).await {
            Ok(outside) => {
                failures = 0;
                finding.change(run, |search| {
                    search.done += 1;
                    search.found += usize::from(outside.is_some());
                    search.news.push((song, outside));
                });
            }
            Err((StatusCode::TOO_MANY_REQUESTS, _)) => {
                songs.push_front(song);
                let until = Utc::now().timestamp() + REST.as_secs() as i64;
                finding.change(run, |search| search.stage = Stage::Resting(until));
                tokio::time::sleep(REST).await;
            }
            Err((status, words)) => {
                failures += 1;
                if failures >= MOST_FAILED || status == StatusCode::NOT_IMPLEMENTED || status == StatusCode::FORBIDDEN {
                    finding.change(run, |search| search.stage = Stage::Ended(Some(words)));
                    return;
                }
                // once more after the others
                songs.push_back(song);
            }
        }
    }
    if finding.change(run, |search| search.stage = Stage::Ended(None)) {
        drop_note(&state);
    }
}

/// Where the source has a song, kept with it. `None` when it does not, or the song is gone.
async fn look_for(state: &AppState, addon_id: &str, song: i64) -> Result<Option<Outside>, Refusal> {
    let broken = |e: anyhow::Error| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
    let conn = state.conn.lock().await;
    let off = || (StatusCode::FORBIDDEN, "YouTube is switched off.".to_string());
    let (addon, _) = get_addon_checked(&conn, addon_id).map_err(|answer| match answer.status() {
        StatusCode::FORBIDDEN => off(),
        // too many of its songs did not play lately
        status => (status, "YouTube does not work right now.".to_string()),
    })?;
    let asked = sought::wanted(&conn, song).map_err(broken)?;
    drop(conn);
    let source = state.addon_state.sources.at(addon["base_url"].as_str().unwrap_or_default()).ok_or_else(off)?;
    let wanted = match asked {
        None => return Ok(None),
        Some((_, Some(known))) => return Ok(Some(known)),
        Some((wanted, None)) => wanted,
    };
    let found = match source.find(&wanted, When::Sometime).await {
        Ok(there) => Some(there),
        Err((StatusCode::NOT_FOUND, _)) => None,
        Err(refusal) => return Err(refusal),
    };
    let conn = state.conn.lock().await;
    sought::keep_found(&conn, song, found.as_ref()).map_err(broken)?;
    // the listener may have chosen one meanwhile
    Ok(sought::wanted(&conn, song).map_err(broken)?.and_then(|(_, kept)| kept))
}

#[derive(Deserialize)]
struct Since {
    #[serde(default)]
    since: usize,
}

/// GET /api/playlists/finding: how far the last search is, with the songs after the first `since`.
async fn how_far(State(state): State<Arc<AppState>>, Query(Since { since }): Query<Since>) -> Response {
    envelope::ok(state.addon_state.finding.as_json(since), "ok").into_response()
}

/// DELETE /api/playlists/finding
async fn stop(State(state): State<Arc<AppState>>) -> Response {
    let finding = &state.addon_state.finding;
    if let Some(search) = finding.now().1.as_mut().filter(|search| search.is_on()) {
        search.stage = Stage::Stopped;
        drop_note(&state);
    }
    envelope::ok(finding.as_json(0), "ok").into_response()
}

#[derive(Deserialize)]
struct Choice {
    addon_id: String,
    id: String,
    cover: Option<String>,
}

/// PUT /api/songs/{id}/outside: the listener says which song of its source it is.
async fn choose(
    State(state): State<Arc<AppState>>,
    Path(song_id): Path<i64>,
    Json(Choice { addon_id, id, cover }): Json<Choice>,
) -> Response {
    let conn = state.conn.lock().await;
    let addon = match get_addon_checked(&conn, &addon_id) {
        Ok((addon, _)) => addon,
        Err(answer) => return answer,
    };
    let source = state.addon_state.sources.at(addon["base_url"].as_str().unwrap_or_default());
    if !source.is_some_and(|source| source.has_song(&id)) {
        return envelope::bad_request("Invalid external id").into_response();
    }
    let song = sought::choose(&conn, &addon_id, song_id, &Outside { id, cover }).and_then(|ours| if ours { get_song(&conn, song_id) } else { Ok(None) });
    match song {
        Ok(Some(song)) => envelope::ok(song, "ok").into_response(),
        Ok(None) => envelope::not_found("This song does not play from there").into_response(),
        Err(e) => failed(e),
    }
}
