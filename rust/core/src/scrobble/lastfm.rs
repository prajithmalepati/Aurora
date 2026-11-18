//! Last.fm API 2.0: md5-signed POSTs. Session via `auth.getMobileSession`;
//! `track.scrobble` (batches of up to 50) and `track.updateNowPlaying`.

use md5::{Digest, Md5};
use serde_json::Value;

use super::{Outcome, Reply, http_client};
use crate::db::scrobble::{Listen, Snapshot};

pub const MAX_BATCH: usize = 50;

/// api_sig: params sorted by name, `<name><value>` concatenated (without
/// `format` and `callback`), the secret appended, md5 as lowercase hex.
pub fn sign(params: &[(String, String)], secret: &str) -> String {
    let mut p: Vec<&(String, String)> =
        params.iter().filter(|(k, _)| k != "format" && k != "callback").collect();
    p.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
    let mut s = String::new();
    for (k, v) in p {
        s.push_str(k);
        s.push_str(v);
    }
    s.push_str(secret);
    Md5::digest(s.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

fn kv(k: &str, v: &str) -> (String, String) {
    (k.to_string(), v.to_string())
}

fn signed(mut params: Vec<(String, String)>, key: &str, secret: &str) -> Vec<(String, String)> {
    params.push(kv("api_key", key));
    let sig = sign(&params, secret);
    params.push(kv("api_sig", &sig));
    params.push(kv("format", "json"));
    params
}

pub fn scrobble_params(listens: &[Listen], sk: &str) -> Vec<(String, String)> {
    let mut p = vec![kv("method", "track.scrobble"), kv("sk", sk)];
    for (i, l) in listens.iter().enumerate() {
        p.push((format!("artist[{i}]"), l.artist.clone()));
        p.push((format!("track[{i}]"), l.title.clone()));
        p.push((format!("timestamp[{i}]"), l.listened_at.to_string()));
        if let Some(a) = &l.album {
            p.push((format!("album[{i}]"), a.clone()));
        }
        if let Some(d) = l.duration_s {
            p.push((format!("duration[{i}]"), d.to_string()));
        }
    }
    p
}

fn now_playing_params(s: &Snapshot, sk: &str) -> Vec<(String, String)> {
    let mut p = vec![kv("method", "track.updateNowPlaying"), kv("sk", sk), kv("artist", &s.artist), kv("track", &s.title)];
    if let Some(a) = &s.album {
        p.push(kv("album", a));
    }
    if let Some(d) = s.duration_s {
        p.push(kv("duration", &d.to_string()));
    }
    p
}

/// Last.fm answers errors as JSON `{"error": code, "message": ..}`, often with HTTP 200.
fn interpret(status: u16, headers: &reqwest::header::HeaderMap, body: &str) -> Outcome {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    if let Some(code) = v["error"].as_i64() {
        let msg = v["message"].as_str().unwrap_or("").chars().take(200).collect::<String>();
        return match code {
            4 | 9 | 10 | 26 => Outcome::Unauthorized,
            29 => Outcome::RateLimited(super::retry_after(headers)),
            8 | 11 | 16 => Outcome::Transient(format!("Last.fm error {code}: {msg}")),
            _ => Outcome::Permanent(format!("Last.fm error {code}: {msg}")),
        };
    }
    super::classify(status, headers, body)
}

fn post(base: &str, params: Vec<(String, String)>) -> Outcome {
    match send(base, &params) {
        Ok((status, headers, body)) => interpret(status, &headers, &body),
        Err(e) => Outcome::Transient(e),
    }
}

type Raw = (u16, reqwest::header::HeaderMap, String);

fn send(base: &str, params: &[(String, String)]) -> Result<Raw, String> {
    let resp = http_client()?.post(base).form(params).send().map_err(|e| e.without_url().to_string())?;
    let status = resp.status().as_u16();
    let headers = resp.headers().clone();
    Ok((status, headers, resp.text().unwrap_or_default()))
}

/// Per-item verdicts from a track.scrobble response: `scrobbles.scrobble` is an
/// array (an object for a single scrobble); `ignoredMessage.code` is "0" when accepted.
/// Code 5 (daily limit) is rescheduled like a rate limit; codes 1-4 are final.
fn item_outcomes(body: &str, n: usize) -> Option<Vec<Outcome>> {
    let v: Value = serde_json::from_str(body).ok()?;
    let items = match &v["scrobbles"]["scrobble"] {
        Value::Array(a) => a.clone(),
        o @ Value::Object(_) => vec![o.clone()],
        _ => return None,
    };
    if items.len() != n {
        return None;
    }
    Some(
        items
            .iter()
            .map(|it| {
                let m = &it["ignoredMessage"];
                let code = m["code"].as_str().and_then(|c| c.parse::<i64>().ok()).or(m["code"].as_i64()).unwrap_or(0);
                let text = m["#text"].as_str().unwrap_or("");
                match code {
                    0 => Outcome::Ok,
                    5 => Outcome::RateLimited(super::MAX_RETRY_AFTER_S),
                    c => Outcome::Permanent(format!("Last.fm ignored the scrobble (code {c}) {text}").trim().to_string()),
                }
            })
            .collect(),
    )
}

pub fn scrobble(base: &str, key: &str, secret: &str, sk: &str, listens: &[Listen]) -> Reply {
    match send(base, &signed(scrobble_params(listens, sk), key, secret)) {
        Ok((status, headers, body)) => {
            let whole = interpret(status, &headers, &body);
            if whole == Outcome::Ok
                && let Some(items) = item_outcomes(&body, listens.len())
            {
                return Reply::Items(items);
            }
            Reply::Whole(whole)
        }
        Err(e) => Reply::Whole(Outcome::Transient(e)),
    }
}

pub fn update_now_playing(base: &str, key: &str, secret: &str, sk: &str, s: &Snapshot) -> Outcome {
    post(base, signed(now_playing_params(s, sk), key, secret))
}

pub enum ConnectError {
    Rejected(String),
    Unreachable(String),
}

/// Exchange username and password for a session key; the password is not kept.
/// Returns (session key, user name).
pub fn mobile_session(
    base: &str,
    key: &str,
    secret: &str,
    username: &str,
    password: &str,
) -> Result<(String, String), ConnectError> {
    let params = signed(
        vec![kv("method", "auth.getMobileSession"), kv("username", username), kv("password", password)],
        key,
        secret,
    );
    let (_, _, body) = send(base, &params).map_err(ConnectError::Unreachable)?;
    let v: Value = serde_json::from_str(&body).map_err(|_| ConnectError::Unreachable("unreadable Last.fm response".into()))?;
    if let Some(code) = v["error"].as_i64() {
        let msg = v["message"].as_str().unwrap_or("rejected");
        return match code {
            11 | 16 => Err(ConnectError::Unreachable(msg.to_string())),
            _ => Err(ConnectError::Rejected(msg.to_string())),
        };
    }
    match (v["session"]["key"].as_str(), v["session"]["name"].as_str()) {
        (Some(k), Some(n)) => Ok((k.to_string(), n.to_string())),
        _ => Err(ConnectError::Unreachable("unexpected Last.fm response".into())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signature_matches_documented_example() {
        // authspec section 8: secret "ilovecher",
        // string "api_keyxxxxxxxxxxmethodauth.getSessiontokenyyyyyyilovecher"
        let p = vec![kv("token", "yyyyyy"), kv("method", "auth.getSession"), kv("api_key", "xxxxxxxxxx"), kv("format", "json")];
        assert_eq!(sign(&p, "ilovecher"), "b87d61da3cda91a8b6746c4aef55d6f8");
    }

    #[test]
    fn per_item_ignored_results() {
        let body = r##"{"scrobbles":{"@attr":{"accepted":1,"ignored":2},"scrobble":[
          {"track":{"#text":"a"},"ignoredMessage":{"code":"0","#text":""}},
          {"track":{"#text":"b"},"ignoredMessage":{"code":"5","#text":"limit"}},
          {"track":{"#text":"c"},"ignoredMessage":{"code":"1","#text":"Artist ignored"}}]}}"##;
        let o = item_outcomes(body, 3).unwrap();
        assert_eq!(o[0], Outcome::Ok);
        assert_eq!(o[1], Outcome::RateLimited(21_600));
        assert!(matches!(&o[2], Outcome::Permanent(m) if m.contains("code 1")));
        let single = r##"{"scrobbles":{"@attr":{"accepted":1,"ignored":0},"scrobble":{"ignoredMessage":{"code":"0","#text":""}}}}"##;
        assert_eq!(item_outcomes(single, 1).unwrap(), vec![Outcome::Ok]);
        assert!(item_outcomes(single, 2).is_none());
    }

    #[test]
    fn array_params_sort_by_ascii() {
        let l = |t: &str| Listen { queue_id: 1, title: t.into(), artist: "A".into(), album: None, duration_s: None, listened_at: 5, attempts: 0 };
        let many: Vec<Listen> = (0..11).map(|i| l(&format!("t{i}"))).collect();
        let p = scrobble_params(&many, "sk");
        assert!(p.iter().any(|(k, _)| k == "artist[10]"));
        // artist[10] sorts before artist[1] (documented)
        let a = vec![kv("artist[1]", "x"), kv("artist[10]", "y")];
        assert_eq!(sign(&a, "s"), sign(&[kv("artist[10]", "y"), kv("artist[1]", "x")], "s"));
    }
}
