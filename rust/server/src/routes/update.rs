//! The newest Aurora, for installs that the updater cannot replace. The window
//! asks here and not at GitHub, so that the question takes the listener's proxy.

use std::sync::Arc;
use std::time::Duration;

use axum::response::{IntoResponse, Response};
use axum::routing::get;
use serde_json::{Value, json};

use aurora_core::proxy;

use super::{envelope, lyrics};
use crate::AppState;

const NEWEST: &str = "https://api.github.com/repos/prajithmalepati/Aurora/releases/latest";
const MOST_BYTES: u64 = 1024 * 1024;

pub(crate) fn router() -> axum::Router<Arc<AppState>> {
    axum::Router::new().route("/api/update/newest", get(newest))
}

async fn newest() -> Response {
    match ask().await {
        Some(found) => envelope::ok(found, "ok").into_response(),
        None => envelope::bad_gateway("GitHub did not answer").into_response(),
    }
}

async fn ask() -> Option<Value> {
    let builder = reqwest::Client::builder().timeout(Duration::from_secs(20)).user_agent(lyrics::USER_AGENT);
    let answer = proxy::on(builder).build().ok()?.get(NEWEST).send().await.ok()?;
    if !answer.status().is_success() {
        return None;
    }
    let body = super::addons::read_body_capped(answer, MOST_BYTES).await.ok()?;
    let release: Value = serde_json::from_slice(&body).ok()?;
    Some(json!({ "version": release["tag_name"].as_str()?, "page": release["html_url"].as_str()? }))
}
