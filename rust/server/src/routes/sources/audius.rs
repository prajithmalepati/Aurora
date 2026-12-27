//! Audius: music its makers put online to be heard for free. No key and no account.

use axum::http::StatusCode;
use serde_json::{Value, json};

use super::super::addons::{AddonState, ask_json};
use super::{Answer, Call, Refusal, Source};

const GENRES: &[&str] = &[
    "Electronic", "Hip-Hop/Rap", "Pop", "R&B/Soul", "Rock", "Alternative", "House", "Techno", "Drum & Bass", "Ambient",
    "Lo-Fi", "Jazz", "Classical", "Folk", "Metal", "Latin", "World", "Funk", "Reggae", "Country",
];

pub struct Audius {
    base: String,
}

impl Default for Audius {
    fn default() -> Self {
        Self::at("https://api.audius.co/v1")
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
    if song["access"]["stream"] == false || song["is_delete"] == true {
        return None;
    }
    let text = |value: &Value| value.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    Some(json!({
        "id": text(&song["id"])?,
        "title": text(&song["title"])?,
        "artist": text(&song["user"]["name"])?,
        "album": text(&song["album_backlink"]["playlist_name"]),
        "duration": song["duration"],
        "artworkURL": text(&song["artwork"]["480x480"]),
        "format": "mp3",
        "isrc": text(&song["isrc"]),
    }))
}
