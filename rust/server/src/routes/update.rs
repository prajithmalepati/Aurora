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
    let client = proxy::internet(|b| b.timeout(Duration::from_secs(20)).user_agent(lyrics::USER_AGENT)).ok()?;
    let answer = client.get(NEWEST).send().await.ok()?;
    if !answer.status().is_success() {
        return None;
    }
    let body = super::addons::read_body_capped(answer, MOST_BYTES).await.ok()?;
    said(&serde_json::from_slice(&body).ok()?)
}

/// `phone` is the address of the app for Android, null in a release that has none.
fn said(release: &Value) -> Option<Value> {
    let files = release["assets"].as_array().into_iter().flatten();
    let phone = files.filter_map(|file| file["browser_download_url"].as_str()).find(|url| url.ends_with(".apk"));
    Some(json!({ "version": release["tag_name"].as_str()?, "page": release["html_url"].as_str()?, "phone": phone }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_release_says_whether_it_has_an_app_for_the_phone() {
        let of = |files: &[&str]| {
            let assets: Vec<Value> = files.iter().map(|name| json!({ "browser_download_url": format!("https://g/{name}") })).collect();
            said(&json!({ "tag_name": "v9.9.9", "html_url": "https://g", "assets": assets })).unwrap()["phone"].clone()
        };
        assert_eq!(of(&["a.exe", "a.exe.sig", "a.apk"]), "https://g/a.apk");
        assert_eq!(of(&["a.exe", "a.apk.sig"]), Value::Null);
        assert_eq!(said(&json!({ "tag_name": "v9.9.9" })), None);
    }
}
