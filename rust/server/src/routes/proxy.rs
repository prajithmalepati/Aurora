//! The listener's proxy: `/api/proxy`. No answer carries its name or password.

use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::State;
use axum::extract::rejection::JsonRejection;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use serde::Deserialize;
use serde_json::{Value, json};

use aurora_core::home_address;
use aurora_core::proxy::{self, Proxy, Way};
use aurora_core::scrobble::secrets;
use aurora_core::subsonic::Address;

use super::{envelope, lyrics};
use crate::AppState;

pub(crate) fn router() -> axum::Router<Arc<AppState>> {
    axum::Router::new().route("/api/proxy", get(show).put(set))
}

fn body() -> Value {
    let way = proxy::way();
    let set = match &way {
        Way::Through(proxy) => Some(proxy),
        _ => None,
    };
    json!({
        "address": set.map(Proxy::shown),
        "signs_in": set.is_some_and(Proxy::signs_in),
        "unreadable": matches!(way, Way::Nowhere),
    })
}

async fn show(State(state): State<Arc<AppState>>) -> Response {
    // the file may be whole again
    if let (Way::Nowhere, Some(db_path)) = (proxy::way(), state.db_path.as_deref()) {
        proxy::load(&secrets::path_for(db_path));
    }
    envelope::ok(body(), "ok").into_response()
}

/// No `Debug`: it holds the password.
#[derive(Deserialize)]
struct Form {
    /// None or empty: no proxy.
    address: Option<String>,
    username: Option<String>,
    password: Option<String>,
}

/// PUT /api/proxy: keeps it, then tries it once. `works` is null when there is none.
async fn set(State(state): State<Arc<AppState>>, form: Result<Json<Form>, JsonRejection>) -> Response {
    // serde's own words repeat what it could not read, a password included
    let Ok(Json(form)) = form else {
        return envelope::bad_request("The request body is not what this expects").into_response();
    };
    let failed = |why: &str| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"detail": why}))).into_response();
    let Some(db_path) = state.db_path.as_deref() else {
        return failed("There is no data folder to keep the proxy in");
    };
    let typed = form.address.as_deref().map(str::trim).filter(|a| !a.is_empty());
    let (name, password) = (form.username.unwrap_or_default(), form.password.unwrap_or_default());
    let proxy = match typed.map(|address| Proxy::parse(address, &name, &password)).transpose() {
        Ok(proxy) => proxy,
        Err(why) => return envelope::bad_request(why).into_response(),
    };
    let is_one = proxy.is_some();
    if proxy::keep(&secrets::path_for(db_path), proxy).is_err() {
        return failed("The proxy could not be saved");
    }
    let mut data = body();
    data["works"] = if is_one { json!(works(&lyrics::lookup_address(&state)).await) } else { Value::Null };
    envelope::ok(data, "ok").into_response()
}

/// Whether the lyrics address answers by way of the proxy. One at home is not
/// asked that way, so the usual one stands in for it.
async fn works(lyrics_at: &str) -> bool {
    let outside = Address::parse(lyrics_at).is_ok_and(|a| a.host().is_some_and(|h| !home_address::is_at_home(&h)));
    let address = if outside { lyrics_at } else { lyrics::DEFAULT_LRCLIB_URL };
    let builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(lyrics::USER_AGENT);
    let Ok(client) = proxy::on(builder).build() else { return false };
    // over http the proxy itself says so when it gets nowhere
    client.get(address).send().await.is_ok_and(|answer| !matches!(answer.status().as_u16(), 407 | 502..=504))
}
