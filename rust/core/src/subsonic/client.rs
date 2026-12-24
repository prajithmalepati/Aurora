//! The requests. A request address holds the token or the API key, so it is
//! never kept, printed or copied into an error.

use std::time::Duration;

use md5::{Digest, Md5};
use reqwest::Url;
use serde_json::Value;

use super::{Address, Credential, Error, RemoteSong, ServerInfo};
use crate::lyrics::lrc::{ParsedLrc, SyncedLine};
use crate::recording;

const MAX_REDIRECTS: usize = 3;
/// Longest song, album or cover id taken from a server, in bytes.
const MAX_ID_LEN: usize = 512;
const NO_ANSWER: &str = "it did not answer in time";

/// Caps on every answer.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub json_bytes: u64,
    pub cover_bytes: u64,
    pub stream_bytes: u64,
    pub connect: Duration,
    /// Whole request, except audio.
    pub timeout: Duration,
    /// Longest wait for audio to begin to be answered.
    pub first_byte: Duration,
    /// Longest silence inside an audio body.
    pub idle: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            json_bytes: 16 * 1024 * 1024,
            cover_bytes: 10 * 1024 * 1024,
            stream_bytes: 4 * 1024 * 1024 * 1024,
            connect: Duration::from_secs(10),
            timeout: Duration::from_secs(30),
            first_byte: Duration::from_secs(10),
            idle: Duration::from_secs(30),
        }
    }
}

pub struct Client {
    base: Address,
    cred: Credential,
    api: reqwest::Client,
    audio: reqwest::Client,
    limits: Limits,
}

impl std::fmt::Debug for Client {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Client").field("base", &self.base_url()).finish_non_exhaustive()
    }
}

/// `md5(password + salt)` in hex, as the API defines it.
pub(super) fn token(password: &str, salt: &str) -> String {
    crate::hex(&Md5::digest(format!("{password}{salt}")))
}

fn fresh_salt() -> Result<String, Error> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| Error::Unreachable("no random numbers for signing in"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// A transport failure, reduced to fixed text: reqwest's own message can carry
/// the request address.
pub(crate) fn transport(e: &reqwest::Error) -> Error {
    Error::Unreachable(if e.is_timeout() {
        NO_ANSWER
    } else if e.is_connect() {
        "the connection failed"
    } else {
        "the connection broke"
    })
}

async fn read_capped(mut resp: reqwest::Response, max: u64) -> Result<Vec<u8>, Error> {
    const TOO_LARGE: Error = Error::NotSubsonic("the answer is too large");
    if resp.content_length().is_some_and(|n| n > max) {
        return Err(TOO_LARGE);
    }
    let mut body = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| transport(&e))? {
        if body.len() as u64 + chunk.len() as u64 > max {
            return Err(TOO_LARGE);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

fn api_error(code: i64) -> Error {
    match code {
        40 => Error::Auth("Wrong user name or password"),
        41 => Error::Auth("The server does not accept token sign-in for this user; use an API key"),
        42 => Error::Auth("The server does not accept this way of signing in"),
        44 => Error::Auth("Wrong API key"),
        50 => Error::Auth("This user is not allowed to do that on the server"),
        70 => Error::NotFound,
        other => Error::Server(other),
    }
}

/// The `subsonic-response` object of a successful answer.
fn envelope(status: u16, body: &[u8]) -> Result<Value, Error> {
    let parsed: Option<Value> = serde_json::from_slice(body).ok();
    let Some(mut root) = parsed.and_then(|v| v.get("subsonic-response").cloned()) else {
        return Err(match status {
            401 | 403 => Error::Auth("The server refused the sign-in"),
            500..=599 => Error::Server(i64::from(status)),
            _ => Error::NotSubsonic("it did not answer like one"),
        });
    };
    match root.get("status").and_then(Value::as_str) {
        Some("ok") => Ok(root.take()),
        Some("failed") => Err(api_error(root["error"]["code"].as_i64().unwrap_or(0))),
        _ => Err(Error::NotSubsonic("it did not answer like one")),
    }
}

fn text(v: &Value, key: &str) -> Option<String> {
    let s = match v.get(key)? {
        Value::String(s) => s.trim().to_string(),
        Value::Number(n) => n.to_string(),
        _ => return None,
    };
    (!s.is_empty()).then_some(s)
}

/// An id from the server. Too long is an error: a cut one would name another
/// thing.
fn id(v: &Value, key: &str) -> Result<Option<String>, Error> {
    match text(v, key) {
        Some(s) if s.len() > MAX_ID_LEN => Err(Error::NotSubsonic("it gave an id that is too long")),
        other => Ok(other),
    }
}

fn int(v: &Value, key: &str) -> Option<i64> {
    v.get(key).and_then(Value::as_i64).filter(|n| *n > 0)
}

fn names(v: &Value, key: &str) -> Vec<String> {
    let list = v.get(key).and_then(Value::as_array);
    list.into_iter().flatten().filter_map(|a| text(a, "name")).collect()
}

/// A list by the protocol; some servers give one text.
fn isrc(v: &Value) -> Option<String> {
    match v.get("isrc")? {
        Value::Array(list) => list.iter().filter_map(Value::as_str).find_map(recording::isrc),
        one => one.as_str().and_then(recording::isrc),
    }
}

/// One `Child`; `None` for folders, videos and entries without an id.
fn song(v: &Value) -> Result<Option<RemoteSong>, Error> {
    if v["isDir"].as_bool() == Some(true) || v["isVideo"].as_bool() == Some(true) {
        return Ok(None);
    }
    let Some(song_id) = id(v, "id")? else { return Ok(None) };
    let gain = |key: &str| v["replayGain"].get(key).and_then(Value::as_f64);
    Ok(Some(RemoteSong {
        id: song_id,
        title: text(v, "title").unwrap_or_else(|| "Unknown Title".into()),
        artist: text(v, "displayArtist")
            .or_else(|| text(v, "artist"))
            .unwrap_or_else(|| "Unknown Artist".into()),
        artists: names(v, "artists"),
        album: text(v, "album"),
        album_artist: text(v, "displayAlbumArtist").or_else(|| names(v, "albumArtists").into_iter().next()),
        duration: int(v, "duration"),
        year: int(v, "year"),
        genre: text(v, "genre"),
        track_number: int(v, "track"),
        disc_number: int(v, "discNumber"),
        format: text(v, "suffix").map(|s| s.to_ascii_lowercase()),
        bitrate: int(v, "bitRate"),
        sample_rate: int(v, "samplingRate"),
        bit_depth: int(v, "bitDepth"),
        size: int(v, "size"),
        cover_id: id(v, "coverArt")?,
        replaygain_track_gain: gain("trackGain"),
        replaygain_track_peak: gain("trackPeak"),
        replaygain_album_gain: gain("albumGain"),
        replaygain_album_peak: gain("albumPeak"),
        isrc: isrc(v),
        mbid: text(v, "musicBrainzId").and_then(|id| recording::mbid(&id)),
    }))
}

fn songs(list: &Value) -> Result<Vec<RemoteSong>, Error> {
    let list = list.as_array().into_iter().flatten();
    list.filter_map(|v| song(v).transpose()).collect()
}

/// The first synced main entry, else the first with any text.
fn lyrics_from(list: &Value) -> Option<ParsedLrc> {
    let entries: Vec<&Value> = list
        .as_array()?
        .iter()
        .filter(|e| e["kind"].as_str().is_none_or(|k| k == "main"))
        .collect();
    let synced = entries.iter().find(|e| e["synced"].as_bool() == Some(true));
    let entry = synced.or_else(|| entries.first())?;
    let lines = entry["line"].as_array()?;
    // A positive offset makes lines appear sooner.
    let offset = entry["offset"].as_i64().unwrap_or(0);
    let mut out = ParsedLrc::default();
    if entry["synced"].as_bool() == Some(true) {
        out.synced = lines
            .iter()
            .filter_map(|l| {
                let t_ms = l["start"].as_i64()?.saturating_sub(offset).max(0);
                Some(SyncedLine { t_ms, line: l["value"].as_str()?.to_string() })
            })
            .collect();
        out.synced.sort_by_key(|l| l.t_ms);
    }
    if out.synced.is_empty() {
        let plain: Vec<&str> = lines.iter().filter_map(|l| l["value"].as_str()).collect();
        let plain = plain.join("\n").trim().to_string();
        out.plain = (!plain.is_empty()).then_some(plain);
    }
    (!out.synced.is_empty() || out.plain.is_some()).then_some(out)
}

impl Client {
    pub fn new(base_url: &str, cred: Credential) -> Result<Self, Error> {
        Self::with_limits(base_url, cred, Limits::default())
    }

    pub fn with_limits(base_url: &str, cred: Credential, limits: Limits) -> Result<Self, Error> {
        let base = Address::parse(base_url)?;
        // Redirects are followed by hand, and there is no proxy or Referer:
        // each could hand the address, token included, to another host.
        let builder = || {
            reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .referer(false)
                .no_proxy()
                .connect_timeout(limits.connect)
                .user_agent(concat!("Aurora/", env!("CARGO_PKG_VERSION")))
        };
        let failed = |_| Error::Unreachable("the connection could not be set up");
        Ok(Self {
            base,
            cred,
            api: builder().timeout(limits.timeout).build().map_err(failed)?,
            audio: builder().read_timeout(limits.idle).build().map_err(failed)?,
            limits,
        })
    }

    /// The server address, without anything secret.
    pub fn base_url(&self) -> &str {
        self.base.as_str()
    }

    /// The address of one call. Holds the token or key: never keep or print it.
    fn url(&self, endpoint: &str, params: &[(&str, &str)], signed: bool) -> Result<Url, Error> {
        let mut url = self.base.endpoint(endpoint);
        let mut q = url.query_pairs_mut();
        q.clear().append_pair("v", "1.16.1").append_pair("c", "Aurora").append_pair("f", "json");
        match &self.cred {
            _ if !signed => {}
            Credential::Password { username, password } => {
                let salt = fresh_salt()?;
                q.append_pair("u", username)
                    .append_pair("t", &token(password, &salt))
                    .append_pair("s", &salt);
            }
            Credential::ApiKey(key) => {
                q.append_pair("apiKey", key);
            }
        }
        for (k, v) in params {
            q.append_pair(k, v);
        }
        drop(q);
        Ok(url)
    }

    /// GET, following redirects that stay on the typed origin.
    async fn send(
        &self,
        http: &reqwest::Client,
        mut url: Url,
        range: Option<&str>,
        if_range: Option<&str>,
    ) -> Result<reqwest::Response, Error> {
        for _ in 0..=MAX_REDIRECTS {
            let mut req = http.get(url.clone());
            if let Some(r) = range {
                req = req.header(reqwest::header::RANGE, r);
            }
            if let Some(etag) = if_range {
                req = req.header(reqwest::header::IF_RANGE, etag);
            }
            let resp = req.send().await.map_err(|e| transport(&e))?;
            if !resp.status().is_redirection() {
                return Ok(resp);
            }
            let location = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or(Error::NotSubsonic("it sent an unreadable redirect"))?;
            url = self.base.follow(&url, location)?;
        }
        Err(Error::Unreachable("it redirects too many times"))
    }

    async fn read_envelope(&self, resp: reqwest::Response) -> Result<Value, Error> {
        let status = resp.status().as_u16();
        let body = read_capped(resp, self.limits.json_bytes).await?;
        envelope(status, &body)
    }

    async fn call(&self, endpoint: &str, params: &[(&str, &str)]) -> Result<Value, Error> {
        let url = self.url(endpoint, params, true)?;
        let resp = self.send(&self.api, url, None, None).await?;
        self.read_envelope(resp).await
    }

    pub async fn ping(&self) -> Result<ServerInfo, Error> {
        let r = self.call("ping", &[]).await?;
        Ok(ServerInfo {
            // Stored and shown, so only a short plain name is taken.
            kind: text(&r, "type")
                .map(|k| k.chars().filter(|c| c.is_ascii_alphanumeric() || " -_.".contains(*c)).take(40).collect())
                .unwrap_or_else(|| "subsonic".into()),
            server_version: text(&r, "serverVersion").map(|v| v.chars().take(60).collect()),
            open_subsonic: r["openSubsonic"].as_bool().unwrap_or(false),
        })
    }

    /// Names of the server's OpenSubsonic extensions. Public: sent unsigned.
    async fn extensions(&self) -> Result<Vec<String>, Error> {
        let url = self.url("getOpenSubsonicExtensions", &[], false)?;
        let resp = self.send(&self.api, url, None, None).await?;
        let r = self.read_envelope(resp).await?;
        Ok(names(&r, "openSubsonicExtensions"))
    }

    /// Sign in for the first time: an API key is only sent to a server that
    /// says it takes one.
    pub async fn connect(&self) -> Result<ServerInfo, Error> {
        if matches!(self.cred, Credential::ApiKey(_)) {
            let offered = match self.extensions().await {
                Ok(names) => names.iter().any(|n| n == "apiKeyAuthentication"),
                Err(e @ (Error::Unreachable(_) | Error::NotSubsonic(_))) => return Err(e),
                Err(_) => false,
            };
            if !offered {
                return Err(Error::Auth("This server does not offer API key sign-in"));
            }
        }
        self.ping().await
    }

    /// One page of every song: `search3` with an empty query.
    pub async fn search_songs(&self, offset: usize, size: usize) -> Result<Vec<RemoteSong>, Error> {
        let (offset, size) = (offset.to_string(), size.to_string());
        let params = [
            ("query", ""),
            ("artistCount", "0"),
            ("albumCount", "0"),
            ("songCount", size.as_str()),
            ("songOffset", offset.as_str()),
        ];
        let r = self.call("search3", &params).await?;
        songs(&r["searchResult3"]["song"])
    }

    pub async fn album_ids(&self, offset: usize, size: usize) -> Result<Vec<String>, Error> {
        let (offset, size) = (offset.to_string(), size.to_string());
        let params = [("type", "alphabeticalByName"), ("size", size.as_str()), ("offset", offset.as_str())];
        let r = self.call("getAlbumList2", &params).await?;
        let list = r["albumList2"]["album"].as_array();
        list.into_iter().flatten().filter_map(|a| id(a, "id").transpose()).collect()
    }

    pub async fn album_songs(&self, album_id: &str) -> Result<Vec<RemoteSong>, Error> {
        let r = self.call("getAlbum", &[("id", album_id)]).await?;
        songs(&r["album"]["song"])
    }

    pub async fn lyrics(&self, song_id: &str) -> Result<Option<ParsedLrc>, Error> {
        let r = self.call("getLyricsBySongId", &[("id", song_id)]).await?;
        Ok(lyrics_from(&r["lyricsList"]["structuredLyrics"]))
    }

    /// The cover's media type and bytes. SVG can carry script and is refused.
    pub async fn cover_art(&self, cover_id: &str, size: Option<u32>) -> Result<(String, Vec<u8>), Error> {
        let size = size.map(|s| s.to_string());
        let mut params = vec![("id", cover_id)];
        if let Some(s) = &size {
            params.push(("size", s));
        }
        let url = self.url("getCoverArt", &params, true)?;
        let resp = self.send(&self.api, url, None, None).await?;
        let ct = media_type(&resp);
        if !resp.status().is_success() || !ct.starts_with("image/") || ct.starts_with("image/svg") {
            self.read_envelope(resp).await?;
            return Err(Error::NotSubsonic("the answer is not a picture"));
        }
        Ok((ct, read_capped(resp, self.limits.cover_bytes).await?))
    }

    /// The original audio file. The answer is 200, 206 or 416; the caller
    /// reads the body and stops at `limits.stream_bytes`.
    pub async fn stream(&self, song_id: &str, range: Option<&str>) -> Result<reqwest::Response, Error> {
        let resp = self.ask_audio(song_id, range, None).await?;
        let resp = self.check_audio(resp).await?;
        if resp.content_length().is_some_and(|n| n > self.limits.stream_bytes) {
            return Err(Error::NotSubsonic("the answer is too large"));
        }
        Ok(resp)
    }

    /// Like [`Client::stream`], to copy the file: the answer may also be a 429 or 503 to wait for, or larger than
    /// `limits.stream_bytes`, and a range is only given out while the file still has the ETag `if_range`.
    pub async fn file(&self, song_id: &str, range: Option<&str>, if_range: Option<&str>) -> Result<reqwest::Response, Error> {
        let resp = self.ask_audio(song_id, range, if_range).await?;
        if matches!(resp.status().as_u16(), 429 | 503) {
            return Ok(resp);
        }
        self.check_audio(resp).await
    }

    async fn ask_audio(&self, song_id: &str, range: Option<&str>, if_range: Option<&str>) -> Result<reqwest::Response, Error> {
        let url = self.url("stream", &[("id", song_id), ("format", "raw")], true)?;
        tokio::time::timeout(self.limits.first_byte, self.send(&self.audio, url, range, if_range))
            .await
            .map_err(|_| Error::Unreachable(NO_ANSWER))?
    }

    async fn check_audio(&self, resp: reqwest::Response) -> Result<reqwest::Response, Error> {
        let status = resp.status().as_u16();
        if status == 416 {
            return Ok(resp);
        }
        let ct = media_type(&resp);
        let audio = ["audio/", "video/", "application/octet-stream", "application/ogg", "binary/octet-stream"]
            .iter()
            .any(|p| ct.starts_with(p));
        if !matches!(status, 200 | 206) || !audio {
            self.read_envelope(resp).await?;
            return Err(Error::NotSubsonic("the answer is not audio"));
        }
        Ok(resp)
    }

    pub fn limits(&self) -> Limits {
        self.limits
    }
}

/// `Content-Type` without parameters, lower case.
fn media_type(resp: &reqwest::Response) -> String {
    let ct = resp.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok());
    ct.unwrap_or("").split(';').next().unwrap_or("").trim().to_ascii_lowercase()
}
