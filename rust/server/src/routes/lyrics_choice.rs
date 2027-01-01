//! Words the listener chooses for a song: one of what LRCLIB has, a text of their own, or none at all. They stay until the
//! listener takes them back; no lookup and no file replaces them.

use std::sync::Arc;
use std::time::Duration;

use aurora_core::db::lyrics::{self as store, SongLookup};
use aurora_core::db::videos;
use aurora_core::lyrics::lrc::parse_lrc;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Value, json};

use super::envelope;
use super::lyrics::{self, Found};
use super::sources::YOUTUBE_SONG;
use crate::AppState;

const CHOSEN: &str = "chosen";
const TYPED: &str = "typed";
/// The listener said that the song has no words, or that all there are are wrong.
const REFUSED: &str = "refused";
/// No song has as many words.
const LONGEST: usize = 200_000;
const PATIENCE: Duration = Duration::from_secs(10);

pub(crate) fn router() -> axum::Router<Arc<AppState>> {
    use axum::routing::get;
    axum::Router::new()
        .route("/api/songs/{song_id}/lyrics/search", get(search))
        .route("/api/songs/{song_id}/lyrics/choice", axum::routing::put(choose).delete(take_back))
        .route("/api/songs/{song_id}/lyrics/shift", axum::routing::put(shift))
}

async fn song_of(state: &AppState, song_id: i64) -> Result<SongLookup, Response> {
    match store::song_lookup(&*state.conn.lock().await, song_id) {
        Ok(Some(song)) => Ok(song),
        Ok(None) => Err(envelope::not_found("Song not found").into_response()),
        Err(e) => Err(lyrics::internal(e)),
    }
}

fn usual_words(song: &SongLookup) -> String {
    let from_video = (song.source.as_deref() == Some(YOUTUBE_SONG)).then(|| videos::lyric_names(&lyrics::names_of(song))).flatten();
    let (title, other) = from_video.unwrap_or_else(|| (song.title.clone(), song.artist.clone()));
    format!("{title} {other}").trim().to_string()
}

#[derive(Deserialize)]
struct Asked {
    /// Nothing: what Aurora itself looks for.
    q: Option<String>,
}

async fn lrclib(state: &AppState, path: &str, query: &[(&str, String)]) -> Result<Option<Value>, Response> {
    let unreachable = || {
        let why = Json(json!({ "detail": "The lyrics could not be looked up just now" }));
        (axum::http::StatusCode::BAD_GATEWAY, why).into_response()
    };
    let client = lyrics::client(PATIENCE).ok_or_else(unreachable)?;
    lyrics::ask(&client, &lyrics::lookup_address(state), path, query).await.map_err(|()| unreachable())
}

/// GET /api/songs/{id}/lyrics/search?q= — what LRCLIB has under these words, those as long as the song first.
async fn search(State(state): State<Arc<AppState>>, Path(song_id): Path<i64>, Query(asked): Query<Asked>) -> Response {
    let song = match song_of(&state, song_id).await {
        Ok(song) => song,
        Err(answer) => return answer,
    };
    let q = asked.q.map(|q| q.trim().to_string()).filter(|q| !q.is_empty()).unwrap_or_else(|| usual_words(&song));
    let found = match lrclib(&state, "/api/search", &[("q", q.clone())]).await {
        Ok(found) => found,
        Err(answer) => return answer,
    };
    let away = |hit: &Value| Some((hit["duration"].as_f64()? - song.duration?).abs());
    let mut hits: Vec<(bool, Value)> = found
        .as_ref()
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|hit| {
            let words = lyrics::words_of(hit)?;
            let lines: Vec<&str> = match &words.synced {
                Some(timed) => timed.iter().map(|l| l.line.as_str()).collect(),
                None => words.plain.iter().flat_map(|p| p.lines()).collect(),
            };
            let first: Vec<&str> = lines.into_iter().map(str::trim).filter(|l| !l.is_empty()).take(2).collect();
            let shown = json!({
                "id": hit["id"].as_i64()?, "title": hit["trackName"], "artist": hit["artistName"], "album": hit["albumName"],
                "duration": hit["duration"], "timed": words.synced.is_some(), "first": first,
            });
            Some((away(hit).is_none_or(|s| s > 3.0), shown))
        })
        .collect();
    hits.sort_by_key(|(another_length, _)| *another_length);
    let hits: Vec<Value> = hits.into_iter().map(|(_, hit)| hit).collect();
    envelope::ok(json!({ "q": q, "hits": hits }), "ok").into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Choice {
    /// The number LRCLIB gives it.
    Hit(i64),
    /// With or without times, as in an .lrc file.
    Text(String),
    /// What was found in the letters of another language.
    Others,
    Nothing,
}

/// PUT /api/songs/{id}/lyrics/choice — `{"hit": 1}`, `{"text": "…"}`, `"others"` or `"nothing"`. Answers with the words as the song has them now.
async fn choose(State(state): State<Arc<AppState>>, Path(song_id): Path<i64>, Json(choice): Json<Choice>) -> Response {
    if let Err(answer) = song_of(&state, song_id).await {
        return answer;
    }
    let found = match choice {
        Choice::Others => {
            let held = store::get_cached(&*state.conn.lock().await, song_id);
            match held.map(|c| c.filter(|c| c.source == lyrics::IN_OTHERS).as_ref().and_then(lyrics::from_cache)) {
                Ok(Some(words)) => Found { source: CHOSEN.into(), ..words },
                Ok(None) => return envelope::not_found("These lyrics are gone").into_response(),
                Err(e) => return lyrics::internal(e),
            }
        }
        Choice::Nothing => Found { source: REFUSED.into(), synced: None, plain: None },
        Choice::Text(text) => {
            if text.trim().is_empty() || text.len() > LONGEST {
                return envelope::bad_request("These are no lyrics").into_response();
            }
            let parsed = parse_lrc(&text);
            Found { source: TYPED.into(), synced: Some(parsed.synced).filter(|s| !s.is_empty()), plain: parsed.plain }
        }
        Choice::Hit(id) => match lrclib(&state, &format!("/api/get/{id}"), &[]).await {
            Err(answer) => return answer,
            Ok(track) => match track.as_ref().and_then(lyrics::words_of) {
                Some(words) => Found { source: CHOSEN.into(), ..words },
                None => return envelope::not_found("These lyrics are gone").into_response(),
            },
        },
    };
    let conn = state.conn.lock().await;
    let kept = store::put_cached(&conn, song_id, &lyrics::to_cache(Some(&found), false)).and_then(|()| store::set_shift(&conn, song_id, 0));
    drop(conn);
    match kept {
        Ok(()) => lyrics::reply(Some(found), 0).await,
        Err(e) => lyrics::internal(e),
    }
}

/// DELETE /api/songs/{id}/lyrics/choice — Aurora looks for the words itself again.
async fn take_back(State(state): State<Arc<AppState>>, Path(song_id): Path<i64>) -> Response {
    let conn = state.conn.lock().await;
    match store::forget(&conn, song_id).and_then(|()| store::set_shift(&conn, song_id, 0)) {
        Ok(()) => envelope::ok(json!({}), "ok").into_response(),
        Err(e) => lyrics::internal(e),
    }
}

/// A song and its words can lie an opening apart, no more.
const FARTHEST_MS: i64 = 10 * 60_000;

#[derive(Deserialize)]
struct Shift {
    ms: i64,
}

/// PUT /api/songs/{id}/lyrics/shift — `{"ms": 500}`: the words are shown that much later than their times say, less than 0 is earlier.
async fn shift(State(state): State<Arc<AppState>>, Path(song_id): Path<i64>, Json(Shift { ms }): Json<Shift>) -> Response {
    if let Err(answer) = song_of(&state, song_id).await {
        return answer;
    }
    match store::set_shift(&*state.conn.lock().await, song_id, ms.clamp(-FARTHEST_MS, FARTHEST_MS)) {
        Ok(()) => envelope::ok(json!({}), "ok").into_response(),
        Err(e) => lyrics::internal(e),
    }
}
