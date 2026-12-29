//! Audius: music its makers put online to be heard for free. No key and no account.

use axum::http::StatusCode;
use serde_json::{Value, json};

use super::super::addons::{AddonState, ask_json};
use super::{Answer, Call, Refusal, Source};

const GENRES: &[&str] = &[
    "Electronic", "Hip-Hop/Rap", "Pop", "R&B/Soul", "Rock", "Alternative", "House", "Techno", "Drum & Bass", "Ambient",
    "Lo-Fi", "Jazz", "Classical", "Folk", "Metal", "Latin", "World", "Funk", "Reggae", "Country",
];

/// Its terms for apps ask that listeners are given both.
const LINKS: &[(&str, &str)] = &[
    ("Privacy policy", "https://audius.co/legal/privacy-policy"),
    ("Terms", "https://audius.co/legal/api-terms"),
];

pub struct Audius {
    base: String,
}

impl Default for Audius {
    fn default() -> Self {
        // another place for tests, which never ask the real one; a phone's app is given it when it is built
        let other = std::env::var("AURORA_AUDIUS_URL").ok();
        Self::at(other.as_deref().or(option_env!("AURORA_AUDIUS_URL")).unwrap_or("https://api.audius.co/v1"))
    }
}

impl Audius {
    pub fn at(base: &str) -> Self {
        Self { base: base.to_string() }
    }

    async fn tracks(&self, addons: &AddonState, path: &str, params: &[(&str, &str)]) -> Result<Value, Refusal> {
        let answer = ask_json(addons, &self.base, path, params).await?;
        let Some(found) = answer["data"].as_array() else {
            return Err((StatusCode::BAD_GATEWAY, "Audius gave no list of songs".to_string()));
        };
        Ok(json!({"tracks": found.iter().filter_map(track).collect::<Vec<_>>()}))
    }

    /// An address that stays: it leads to the file anew each time it is asked.
    fn stream(&self, id: &str) -> Result<Value, Refusal> {
        if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return Err((StatusCode::BAD_REQUEST, "Invalid external id".to_string()));
        }
        Ok(json!({"url": format!("{}/tracks/{id}/stream", self.base), "format": "mp3"}))
    }
}

impl Source for Audius {
    fn manifest(&self) -> Value {
        json!({
            "id": "aurora.audius",
            "name": "Audius",
            "version": "1.0.0",
            "resources": ["search", "stream"],
            "aurora": {"stream_ttl_seconds": 2_592_000},
        })
    }

    fn genres(&self) -> &'static [&'static str] {
        GENRES
    }

    fn links(&self) -> &'static [(&'static str, &'static str)] {
        LINKS
    }

    fn base(&self) -> &str {
        &self.base
    }

    fn answer<'a>(&'a self, call: Call<'a>, addons: &'a AddonState) -> Answer<'a> {
        Box::pin(async move {
            match call {
                Call::Search { q, limit } => {
                    self.tracks(addons, "/tracks/search", &[("query", q), ("limit", &limit.to_string())]).await
                }
                Call::Popular { genre, limit } => {
                    let limit = limit.to_string();
                    let mut params = vec![("limit", limit.as_str())];
                    params.extend(genre.map(|g| ("genre", g)));
                    self.tracks(addons, "/tracks/trending", &params).await
                }
                Call::Stream(id) => self.stream(id),
                Call::Lyrics { .. } => Ok(json!({"lyrics": ""})),
            }
        })
    }
}

/// A song as an add-on gives it; `None` for one that not everybody may hear.
fn track(song: &Value) -> Option<Value> {
    let kept_for_some = |key: &str| song[key].as_array().is_some_and(|names| !names.is_empty());
    if song["access"]["stream"] == false
        || song["is_delete"] == true
        || song["is_available"] == false
        || kept_for_some("allowed_api_keys")
        || kept_for_some("access_authorities")
    {
        return None;
    }
    let text = |value: &Value| value.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    Some(json!({
        "id": text(&song["id"])?,
        "title": text(&song["title"])?,
        "artist": text(&song["user"]["name"])?,
        "album": text(&song["album_backlink"]["playlist_name"]),
        "duration": song["duration"],
        "artworkURL": cover(&song["artwork"]),
        "format": "mp3",
        "isrc": text(&song["isrc"]),
    }))
}

/// A cover's address with the other hosts that have it after `#`: one in twenty does not come from the first.
fn cover(artwork: &Value) -> Option<String> {
    let first = artwork["480x480"].as_str().filter(|s| !s.is_empty())?;
    let hosts: Vec<&str> = artwork["mirrors"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    Some(if hosts.is_empty() { first.to_string() } else { format!("{first}#{}", hosts.join(",")) })
}
