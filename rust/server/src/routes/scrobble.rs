//! Scrobbling routes: status, connect, disconnect, now-playing, and the
//! enqueue hook called by `mark_played`.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use aurora_core::home_address;
use aurora_core::scrobble::{self, LASTFM, LISTENBRAINZ, Runtime, lastfm, listenbrainz, secrets};
use serde::Deserialize;
use serde_json::{Value, json};

use super::envelope;
use crate::AppState;

/// Routes owned by this module, merged into the API router.
pub fn router() -> axum::Router<Arc<AppState>> {
    use axum::routing::{delete, get, post};
    axum::Router::new()
        .route("/api/scrobble/status", get(get_status))
        .route("/api/scrobble/listenbrainz/connect", post(connect_listenbrainz))
        .route("/api/scrobble/lastfm/connect", post(connect_lastfm))
        .route("/api/scrobble/{provider}", delete(disconnect))
        .route("/api/playback/now-playing", post(now_playing))
}

fn runtime(state: &AppState) -> Option<Arc<Runtime>> {
    state.db_path.as_deref().map(scrobble::runtime_for)
}

fn no_db() -> Response {
    (StatusCode::SERVICE_UNAVAILABLE, Json(json!({"detail": "Scrobbling needs a database file"}))).into_response()
}

/// Called by `mark_played` after a play row was inserted: one queue row per
/// connected provider, then wake the sender. Runs outside `record_play`'s
/// transaction; a failure here never fails the play.
pub fn on_play_recorded(state: &AppState, conn: &aurora_core::rusqlite::Connection, play_event_id: Option<i64>) {
    let (Some(id), Some(rt)) = (play_event_id, runtime(state)) else { return };
    let accounts = rt.accounts();
    let queues: Vec<&str> = accounts.iter().map(|a| a.queue.as_str()).collect();
    if queues.is_empty() {
        return;
    }
    match aurora_core::db::scrobble::enqueue_for_play(conn, id, &queues) {
        Ok(n) if n > 0 => rt.wake(),
        Ok(_) => {}
        Err(e) => eprintln!("scrobble: enqueue failed: {e}"),
    }
}

async fn get_status(State(state): State<Arc<AppState>>) -> Response {
    let Some(rt) = runtime(&state) else { return no_db() };
    let conn = state.conn.lock().await;
    envelope::ok(Value::Array(scrobble::status(&conn, &rt)), "ok").into_response()
}

async fn status_of(state: &AppState, rt: &Runtime, provider: &str) -> Value {
    let conn = state.conn.lock().await;
    scrobble::status(&conn, rt).into_iter().find(|v| v["provider"] == provider).unwrap_or(Value::Null)
}

#[derive(Deserialize)]
struct TokenBody {
    token: String,
    /// The user's own server; none or empty for ListenBrainz itself.
    address: Option<String>,
}

fn save(rt: &Runtime, provider: &str, credential: String, user: String, base_url: Option<String>) -> Response {
    let r = secrets::update(&rt.secrets_path, |s| {
        s.connections.insert(
            provider.to_string(),
            secrets::Connection { credential, user_name: Some(user), valid: true, last_success_at: None, base_url },
        );
    });
    match r {
        Ok(()) => {
            rt.wake();
            StatusCode::OK.into_response()
        }
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"detail": "Could not save the credential"}))).into_response(),
    }
}

async fn connect_listenbrainz(State(state): State<Arc<AppState>>, Json(body): Json<TokenBody>) -> Response {
    let Some(rt) = runtime(&state) else { return no_db() };
    let token = body.token.trim().to_string();
    if token.is_empty() {
        return envelope::bad_request("Enter a token").into_response();
    }
    let usual = rt.config.listenbrainz_url.trim_end_matches('/');
    let own = match body.address.as_deref().map(str::trim).filter(|a| !a.is_empty()).map(home_address::parse).transpose() {
        Ok(own) => own.filter(|a| a != usual),
        Err(why) => return envelope::bad_request(why).into_response(),
    };
    let name = if own.is_some() { "that server" } else { "ListenBrainz" };
    let (url, t) = (own.clone().unwrap_or_else(|| usual.to_string()), token.clone());
    let checked = tokio::task::spawn_blocking(move || listenbrainz::validate_token(&url, &t)).await;
    match checked {
        Ok(Ok(Some(user))) => {
            if save(&rt, LISTENBRAINZ, token, user, own).status() != StatusCode::OK {
                return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"detail": "Could not save the credential"}))).into_response();
            }
            envelope::ok(status_of(&state, &rt, LISTENBRAINZ).await, "connected").into_response()
        }
        Ok(Ok(None)) => {
            let detail = if own.is_some() { "That server did not accept the token" } else { "ListenBrainz did not accept that token" };
            envelope::bad_request(detail).into_response()
        }
        Ok(Err(e)) => envelope::bad_gateway(&format!("Could not reach {name}: {e}")).into_response(),
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"detail": "validation failed"}))).into_response(),
    }
}

#[derive(Deserialize)]
struct LoginBody {
    username: String,
    password: String,
}

async fn connect_lastfm(State(state): State<Arc<AppState>>, Json(body): Json<LoginBody>) -> Response {
    let Some(rt) = runtime(&state) else { return no_db() };
    let (Some(key), Some(secret)) = (rt.config.lastfm_key.clone(), rt.config.lastfm_secret.clone()) else {
        return envelope::conflict("Last.fm is not available in this build").into_response();
    };
    let (url, u, p) = (rt.config.lastfm_url.clone(), body.username, body.password);
    let r = tokio::task::spawn_blocking(move || lastfm::mobile_session(&url, &key, &secret, &u, &p)).await;
    match r {
        Ok(Ok((sk, name))) => {
            if save(&rt, LASTFM, sk, name, None).status() != StatusCode::OK {
                return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"detail": "Could not save the credential"}))).into_response();
            }
            envelope::ok(status_of(&state, &rt, LASTFM).await, "connected").into_response()
        }
        Ok(Err(lastfm::ConnectError::Rejected(m))) => envelope::bad_request(&format!("Last.fm: {m}")).into_response(),
        Ok(Err(lastfm::ConnectError::Unreachable(m))) => envelope::bad_gateway(&format!("Could not reach Last.fm: {m}")).into_response(),
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"detail": "connect failed"}))).into_response(),
    }
}

async fn disconnect(State(state): State<Arc<AppState>>, Path(provider): Path<String>) -> Response {
    let Some(rt) = runtime(&state) else { return no_db() };
    if !scrobble::PROVIDERS.contains(&provider.as_str()) {
        return envelope::not_found("Unknown provider").into_response();
    }
    let conn = state.conn.lock().await;
    if let Err(e) = aurora_core::db::scrobble::delete_provider(&conn, &provider) {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"detail": e.to_string()}))).into_response();
    }
    if secrets::update(&rt.secrets_path, |s| s.connections.remove(&provider)).is_err() {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"detail": "Could not remove the credential"}))).into_response();
    }
    let v = scrobble::status(&conn, &rt).into_iter().find(|v| v["provider"] == provider.as_str()).unwrap_or(Value::Null);
    envelope::ok(v, "disconnected").into_response()
}

#[derive(Deserialize)]
struct NowPlayingBody {
    song_id: i64,
}

async fn now_playing(State(state): State<Arc<AppState>>, Json(body): Json<NowPlayingBody>) -> Response {
    let Some(rt) = runtime(&state) else { return StatusCode::ACCEPTED.into_response() };
    let snap = {
        let conn = state.conn.lock().await;
        aurora_core::db::scrobble::song_snapshot(&conn, body.song_id)
    };
    match snap {
        Ok(Some(s)) => {
            scrobble::now_playing(&rt, s);
            StatusCode::ACCEPTED.into_response()
        }
        Ok(None) => envelope::not_found("Song not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"detail": e.to_string()}))).into_response(),
    }
}
