//! The requests. A request address holds the token or the API key, so it is
//! never kept, printed or copied into an error.

use md5::{Digest, Md5};
use reqwest::Url;
use reqwest::header::HeaderMap;
use serde_json::Value;

use super::wire::{Limits, Wire, is_audio, part, picture_type};
use super::{Credential, Error, RemoteSong, ServerInfo};
use crate::db::servers::KnownSong;
use crate::lyrics::lrc::{ParsedLrc, SyncedLine};
use crate::recording;

/// Longest song, album or cover id taken from a server, in bytes.
const MAX_ID_LEN: usize = 512;

pub struct Client {
    wire: Wire,
    cred: Credential,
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

pub(crate) fn text(v: &Value, key: &str) -> Option<String> {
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

pub(crate) fn int(v: &Value, key: &str) -> Option<i64> {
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

fn entries(list: &Value) -> Result<&[Value], Error> {
    match list {
        Value::Null => Ok(&[]),
        Value::Array(list) => Ok(list),
        _ => Err(Error::NotSubsonic("its song list cannot be read")),
    }
}

fn songs(list: &Value) -> Result<Vec<RemoteSong>, Error> {
    entries(list)?.iter().filter_map(|v| song(v).transpose()).collect()
}

/// One page of a search.
#[derive(Debug)]
pub struct Page {
    pub songs: Vec<RemoteSong>,
    /// How many the server listed, videos and folders too: the next page starts after them.
    pub listed: usize,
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
        Ok(Self { wire: Wire::new(base_url, limits)?, cred })
    }

    /// The server address, without anything secret.
    pub fn base_url(&self) -> &str {
        self.wire.base.as_str()
    }

    /// The address of one call. Holds the token or key: never keep or print it.
    fn url(&self, endpoint: &str, params: &[(&str, &str)], signed: bool) -> Result<Url, Error> {
        let mut url = self.wire.base.endpoint(&["rest", endpoint]);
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

    async fn read_envelope(&self, resp: reqwest::Response) -> Result<Value, Error> {
        let status = resp.status().as_u16();
        let body = self.wire.json_body(resp).await?;
        envelope(status, &body)
    }

    async fn call(&self, endpoint: &str, params: &[(&str, &str)]) -> Result<Value, Error> {
        let url = self.url(endpoint, params, true)?;
        let resp = self.wire.get(url, HeaderMap::new()).await?;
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
        let resp = self.wire.get(url, HeaderMap::new()).await?;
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
    pub async fn search_songs(&self, offset: usize, size: usize) -> Result<Page, Error> {
        let (offset, size) = (offset.to_string(), size.to_string());
        let params = [
            ("query", ""),
            ("artistCount", "0"),
            ("albumCount", "0"),
            ("songCount", size.as_str()),
            ("songOffset", offset.as_str()),
        ];
        let r = self.call("search3", &params).await?;
        let list = &r["searchResult3"]["song"];
        Ok(Page { songs: songs(list)?, listed: entries(list)?.len() })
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

    /// One song as the server has it now.
    pub async fn song(&self, song_id: &str) -> Result<RemoteSong, Error> {
        let r = self.call("getSong", &[("id", song_id)]).await?;
        song(&r["song"])?.ok_or(Error::NotFound)
    }

    /// Whether this is the server that had `songs` at the last look.
    pub async fn has(&self, songs: &[KnownSong]) -> Result<bool, Error> {
        let mut fit = 0;
        for known in songs {
            match self.song(&known.id).await {
                Ok(s) if s.title == known.title && s.duration == known.duration => fit += 1,
                Ok(_) | Err(Error::NotFound | Error::Server(_)) => {}
                Err(e) => return Err(e),
            }
        }
        // one or two may have changed since then
        Ok(fit * 2 > songs.len())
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
        let resp = self.wire.get(url, HeaderMap::new()).await?;
        let Some(ct) = picture_type(&resp) else {
            self.read_envelope(resp).await?;
            return Err(Error::NotSubsonic("the answer is not a picture"));
        };
        Ok((ct, self.wire.cover_body(resp).await?))
    }

    /// The original audio file. The answer is 200, 206 or 416; the caller
    /// reads the body and stops at `limits.stream_bytes`.
    pub async fn stream(&self, song_id: &str, range: Option<&str>) -> Result<reqwest::Response, Error> {
        let resp = self.ask_audio(song_id, range, None).await?;
        self.wire.within(self.check_audio(resp).await?)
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
        self.wire.get_audio(url, part(range, if_range)).await
    }

    async fn check_audio(&self, resp: reqwest::Response) -> Result<reqwest::Response, Error> {
        if !is_audio(&resp) {
            self.read_envelope(resp).await?;
            return Err(Error::NotSubsonic("the answer is not audio"));
        }
        Ok(resp)
    }

    pub fn limits(&self) -> Limits {
        self.wire.limits
    }
}
