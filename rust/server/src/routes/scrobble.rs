//! Scrobbling routes: status, connect, disconnect, now-playing, and the
//! enqueue hook called by `mark_played`.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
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
    let providers = rt.active_providers();
    if providers.is_empty() {
        return;
    }
    match aurora_core::db::scrobble::enqueue_for_play(conn, id, &providers) {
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
}

/// Keep a sign-in. Waiting plays belong to the person they were waiting for:
/// for anybody else they go before the new sign-in is there to send them with.
async fn save(state: &AppState, rt: &Runtime, provider: &str, credential: String, user: String) -> Response {
    // held throughout, so that no play is queued in between
    let conn = state.conn.lock().await;
    let same = secrets::update(&rt.secrets_path, |s| {
        let before = s.connections.get(provider).and_then(|c| c.user_name.as_deref());
        let same = before.is_some_and(|name| name.to_lowercase() == user.to_lowercase());
        if !same {
            s.connections.remove(provider);
        }
        same
    });
    let ready = match same {
        Ok(true) => true,
        Ok(false) => aurora_core::db::scrobble::delete_provider(&conn, provider).is_ok(),
        Err(_) => false,
    };
    if !ready {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"detail": "Could not save the credential"}))).into_response();
    }
    let r = secrets::update(&rt.secrets_path, |s| {
        s.connections.insert(
            provider.to_string(),
            secrets::Connection { credential, user_name: Some(user), valid: true, last_success_at: None },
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
    let (url, t) = (rt.config.listenbrainz_url.clone(), token.clone());
    let checked = tokio::task::spawn_blocking(move || listenbrainz::validate_token(&url, &t)).await;
    match checked {
        Ok(Ok(Some(user))) => {
            if save(&state, &rt, LISTENBRAINZ, token, user).await.status() != StatusCode::OK {
                return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"detail": "Could not save the credential"}))).into_response();
            }
            envelope::ok(status_of(&state, &rt, LISTENBRAINZ).await, "connected").into_response()
        }
        Ok(Ok(None)) => envelope::bad_request("ListenBrainz did not accept that token").into_response(),
        Ok(Err(e)) => envelope::bad_gateway(&format!("Could not reach ListenBrainz: {e}")).into_response(),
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
            if save(&state, &rt, LASTFM, sk, name).await.status() != StatusCode::OK {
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
    // first, so that nothing is lost while the account is still connected
    if secrets::update(&rt.secrets_path, |s| s.connections.remove(&provider)).is_err() {
        let detail = "The sign-in could not be erased, so nothing was changed";
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"detail": detail}))).into_response();
    }
    if let Err(e) = aurora_core::db::scrobble::delete_provider(&conn, &provider) {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"detail": e.to_string()}))).into_response();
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
