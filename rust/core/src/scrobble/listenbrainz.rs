//! ListenBrainz native API: `GET /1/validate-token`, `POST /1/submit-listens`.

use serde_json::{Value, json};

use super::{Outcome, classify, staying_client};
use crate::db::scrobble::{Listen, Snapshot};

fn track_metadata(title: &str, artist: &str, album: Option<&str>, duration_s: Option<i64>) -> Value {
    let mut info = json!({"submission_client": "Aurora", "media_player": "Aurora"});
    if let Some(d) = duration_s {
        info["duration"] = json!(d);
    }
    let mut m = json!({"artist_name": artist, "track_name": title, "additional_info": info});
    if let Some(a) = album {
        m["release_name"] = json!(a);
    }
    m
}

/// `single` for one fresh listen, `import` for a backlog or retried batch.
pub fn build_listens(listens: &[Listen]) -> Value {
    let single = listens.len() == 1 && listens[0].attempts == 0;
    let payload: Vec<Value> = listens
        .iter()
        .map(|l| {
            json!({
                "listened_at": l.listened_at,
                "track_metadata": track_metadata(&l.title, &l.artist, l.album.as_deref(), l.duration_s),
            })
        })
        .collect();
    json!({"listen_type": if single { "single" } else { "import" }, "payload": payload})
}

/// `playing_now`: exactly one track, no `listened_at`.
pub fn build_now_playing(s: &Snapshot) -> Value {
    json!({
        "listen_type": "playing_now",
        "payload": [{"track_metadata": track_metadata(&s.title, &s.artist, s.album.as_deref(), s.duration_s)}],
    })
}

fn post(base: &str, token: &str, body: &Value) -> Outcome {
    let client = match staying_client() {
        Ok(c) => c,
        Err(e) => return Outcome::Transient(e),
    };
    let url = format!("{}/1/submit-listens", base.trim_end_matches('/'));
    match client.post(url).header("Authorization", format!("Token {token}")).json(body).send() {
        Ok(resp) => {
            let status = resp.status().as_u16();
            let headers = resp.headers().clone();
            let text = resp.text().unwrap_or_default();
            classify(status, &headers, &text)
        }
        Err(e) => Outcome::Transient(e.without_url().to_string()),
    }
}

pub fn submit(base: &str, token: &str, listens: &[Listen]) -> Outcome {
    post(base, token, &build_listens(listens))
}

pub fn now_playing(base: &str, token: &str, s: &Snapshot) -> Outcome {
    post(base, token, &build_now_playing(s))
}

/// Ok(Some(user_name)) = valid, Ok(None) = rejected, Err = could not ask.
pub fn validate_token(base: &str, token: &str) -> Result<Option<String>, String> {
    let client = staying_client()?;
    let url = format!("{}/1/validate-token", base.trim_end_matches('/'));
    let resp = client
        .get(url)
        .header("Authorization", format!("Token {token}"))
        .send()
        .map_err(|e| e.without_url().to_string())?;
    let status = resp.status().as_u16();
    if status == 401 || status == 403 {
        return Ok(None);
    }
    if status != 200 {
        return Err(format!("the server answered HTTP {status}"));
    }
    let v: Value = resp.json().map_err(|_| "the answer is not one of a ListenBrainz server".to_string())?;
    if v["valid"].as_bool() == Some(true) {
        Ok(Some(v["user_name"].as_str().unwrap_or("").to_string()))
    } else {
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn l(attempts: i64) -> Listen {
        Listen { queue_id: 1, title: "T".into(), artist: "A".into(), album: None, duration_s: Some(45), listened_at: 100, attempts }
    }

    #[test]
    fn single_vs_import() {
        assert_eq!(build_listens(&[l(0)])["listen_type"], "single");
        assert_eq!(build_listens(&[l(1)])["listen_type"], "import");
        assert_eq!(build_listens(&[l(0), l(0)])["listen_type"], "import");
        let p = &build_listens(&[l(0)])["payload"][0];
        assert_eq!(p["listened_at"], 100);
        assert!(p["track_metadata"].get("release_name").is_none());
    }

    #[test]
    fn now_playing_has_no_timestamp() {
        let s = Snapshot { title: "T".into(), artist: "A".into(), album: Some("X".into()), duration_s: None };
        let v = build_now_playing(&s);
        assert_eq!(v["listen_type"], "playing_now");
        assert!(v["payload"][0].get("listened_at").is_none());
    }
}
