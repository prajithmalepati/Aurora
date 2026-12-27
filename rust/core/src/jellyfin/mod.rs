//! Client for a Jellyfin server, from version 10.10 on.
//!
//! The token goes in a header, never into an address. As with the Subsonic
//! client nothing is logged, and an [`Error`] carries only fixed text.

use reqwest::Url;
use reqwest::header::{AUTHORIZATION, HeaderMap, HeaderValue};
use serde_json::{Value, json};

use crate::lyrics::lrc::{ParsedLrc, SyncedLine};
use crate::recording;
use crate::subsonic::client::{Page, int, text};
use crate::subsonic::wire::{Limits, Wire, is_audio, part, picture_type};
use crate::subsonic::{Error, RemoteSong};

#[cfg(test)]
mod tests;

/// `servers.kind` of such a server.
pub const KIND: &str = "jellyfin";
pub const NO_KEYS: &str = "Jellyfin needs your user name and password, not an API key";
const ANOTHER: Error = Error::Unreachable("another server answers at its address");
const STRANGE: Error = Error::NotSubsonic("it did not answer like one");
const OLDEST: (u32, u32) = (10, 10);
/// Songs or albums in one answer; Jellyfin takes long over more.
const PAGE: usize = 200;
/// Jellyfin counts time in units of 100 ns.
const TICKS_PER_MS: i64 = 10_000;

/// What a Jellyfin server tells everybody.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Found {
    pub id: String,
    pub version: String,
}

pub struct Client {
    wire: Wire,
    /// The id of the server the token is for.
    server_id: String,
    /// Holds the token: marked so that it is never printed.
    signed: HeaderValue,
}

impl std::fmt::Debug for Client {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Client").field("base", &self.base_url()).finish_non_exhaustive()
    }
}

/// An id, picture tag or token: nothing that could change a path or a header.
fn is_plain(s: &str) -> bool {
    (1..=128).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn plain(v: &Value, key: &str) -> Option<String> {
    text(v, key).filter(|s| is_plain(s))
}

/// Who is asking. The device has no name but the program's.
fn credentials(device: &str, token: Option<&str>) -> Result<HeaderValue, Error> {
    let version = env!("CARGO_PKG_VERSION");
    let mut said = format!(r#"MediaBrowser Client="Aurora", Device="Aurora", DeviceId="{device}", Version="{version}""#);
    if let Some(token) = token {
        said.push_str(&format!(r#", Token="{token}""#));
    }
    let mut value = HeaderValue::from_str(&said).map_err(|_| STRANGE)?;
    value.set_sensitive(true);
    Ok(value)
}

fn headers(credentials: &HeaderValue) -> HeaderMap {
    HeaderMap::from_iter([(AUTHORIZATION, credentials.clone())])
}

/// A random name for this program on one server.
pub fn new_device() -> Result<String, Error> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| Error::Unreachable("no random numbers for signing in"))?;
    Ok(crate::hex(&bytes))
}

/// What an answer that is not a success means.
fn refusal(status: u16) -> Option<Error> {
    Some(match status {
        200..=299 => return None,
        401 => Error::Auth("The server refused the sign-in"),
        403 => Error::Auth("This user is not allowed to do that on the server"),
        404 => Error::NotFound,
        _ => Error::Server(i64::from(status)),
    })
}

async fn read(wire: &Wire, resp: reqwest::Response) -> Result<Value, Error> {
    if let Some(e) = refusal(resp.status().as_u16()) {
        return Err(e);
    }
    serde_json::from_slice(&wire.json_body(resp).await?).map_err(|_| STRANGE)
}

async fn look(wire: &Wire) -> Result<Option<Found>, Error> {
    let url = wire.base.endpoint(&["System", "Info", "Public"]);
    let answer = async { read(wire, wire.get(url, HeaderMap::new()).await?).await };
    let v = match answer.await {
        Ok(v) => v,
        Err(e) if e.is_transport() => return Err(e),
        Err(_) => return Ok(None),
    };
    if !text(&v, "ProductName").is_some_and(|name| name.starts_with("Jellyfin")) {
        return Ok(None);
    }
    Ok(plain(&v, "Id").map(|id| Found { id, version: text(&v, "Version").unwrap_or_default() }))
}

/// Ask who answers at an address, without any sign-in. `None` for anything but
/// Jellyfin; an error when nobody answered, so that nothing is known.
pub async fn find(base_url: &str, limits: Limits) -> Result<Option<Found>, Error> {
    look(&Wire::new(base_url, limits)?).await
}

fn is_too_old(version: &str) -> bool {
    let mut numbers = version.split('.').map(|n| n.parse::<u32>().ok());
    matches!((numbers.next().flatten(), numbers.next().flatten()), (Some(a), Some(b)) if (a, b) < OLDEST)
}

/// Sign in to a server that [`find`] has found. Only the token it gives is kept.
pub async fn sign_in(
    base_url: &str,
    found: &Found,
    username: &str,
    password: &str,
    device: &str,
    limits: Limits,
) -> Result<String, Error> {
    if is_too_old(&found.version) {
        return Err(Error::BadAddress("This Jellyfin server is too old for Aurora, which needs version 10.10 or newer"));
    }
    let wire = Wire::new(base_url, limits)?;
    let url = wire.base.endpoint(&["Users", "AuthenticateByName"]);
    let form = json!({"Username": username, "Pw": password});
    let resp = wire.post(url, headers(&credentials(device, None)?), &form).await?;
    if resp.status().as_u16() == 401 {
        return Err(Error::Auth("Wrong user name or password"));
    }
    plain(&read(&wire, resp).await?, "AccessToken").ok_or(STRANGE)
}

/// Of a list such as `mov,mp4,m4a` the one that is a music file's.
fn format_of(container: &str) -> String {
    let container = container.to_ascii_lowercase();
    let mut all = container.split(',');
    let first = all.next().unwrap_or_default();
    if all.any(|c| c == "m4a") { "m4a".into() } else { first.into() }
}

/// The album's cover, else the song's own: `<item>_<tag>`. The tag changes with
/// the picture, so a new one is not taken for the old.
fn cover_id(v: &Value) -> Option<String> {
    let of = |item: Option<String>, tag: Option<String>| Some(format!("{}_{}", item?, tag?));
    of(plain(v, "AlbumId"), plain(v, "AlbumPrimaryImageTag"))
        .or_else(|| of(plain(v, "Id"), plain(&v["ImageTags"], "Primary")))
}

fn song(v: &Value) -> Result<RemoteSong, Error> {
    let list = |key: &str| -> Vec<String> {
        let all = v[key].as_array().into_iter().flatten().filter_map(Value::as_str);
        all.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).collect()
    };
    let artists = list("Artists");
    let album_artist = text(v, "AlbumArtist");
    let file = &v["MediaSources"][0];
    let sound = file["MediaStreams"].as_array().and_then(|all| all.iter().find(|s| s["Type"] == "Audio"));
    let of_sound = |key: &str| sound.and_then(|s| int(s, key));
    Ok(RemoteSong {
        // without one the song cannot be told from a song that is gone
        id: plain(v, "Id").ok_or(Error::NotSubsonic("it gave a song without an id"))?,
        title: text(v, "Name").unwrap_or_else(|| "Unknown Title".into()),
        artist: if artists.is_empty() {
            album_artist.clone().unwrap_or_else(|| "Unknown Artist".into())
        } else {
            artists.join(", ")
        },
        artists,
        album: text(v, "Album"),
        album_artist,
        duration: int(v, "RunTimeTicks").map(|t| t / (1000 * TICKS_PER_MS)),
        year: int(v, "ProductionYear"),
        genre: list("Genres").into_iter().next(),
        track_number: int(v, "IndexNumber"),
        disc_number: int(v, "ParentIndexNumber"),
        format: text(file, "Container").or_else(|| text(v, "Container")).map(|c| format_of(&c)),
        bitrate: int(file, "Bitrate").or_else(|| of_sound("BitRate")).map(|b| b / 1000),
        sample_rate: of_sound("SampleRate"),
        bit_depth: of_sound("BitDepth"),
        size: int(file, "Size"),
        cover_id: cover_id(v),
        // both against -18 LUFS, as ReplayGain is; the album's from version 12 on
        replaygain_track_gain: v["NormalizationGain"].as_f64(),
        replaygain_album_gain: v["AlbumNormalizationGain"].as_f64(),
        replaygain_track_peak: None,
        replaygain_album_peak: None,
        // Jellyfin does not give it
        isrc: None,
        // "MusicBrainzTrack" is the song's place on a release, not the recording
        mbid: text(&v["ProviderIds"], "MusicBrainzRecording").and_then(|id| recording::mbid(&id)),
    })
}

fn lyrics_from(v: &Value) -> Option<ParsedLrc> {
    let lines = v["Lyrics"].as_array()?;
    let line = |l: &Value| l["Text"].as_str().unwrap_or("").trim().to_string();
    let mut synced: Vec<SyncedLine> = lines
        .iter()
        .filter_map(|l| Some(SyncedLine { t_ms: (l["Start"].as_i64()? / TICKS_PER_MS).max(0), line: line(l) }))
        .collect();
    synced.sort_by_key(|l| l.t_ms);
    if !synced.is_empty() {
        return Some(ParsedLrc { synced, ..ParsedLrc::default() });
    }
    let plain = lines.iter().map(line).collect::<Vec<_>>().join("\n").trim().to_string();
    (!plain.is_empty()).then(|| ParsedLrc { plain: Some(plain), ..ParsedLrc::default() })
}

impl Client {
    pub fn with_limits(base_url: &str, server_id: &str, device: &str, token: &str, limits: Limits) -> Result<Self, Error> {
        let signed = credentials(device, Some(token))?;
        Ok(Self { wire: Wire::new(base_url, limits)?, server_id: server_id.to_string(), signed })
    }

    pub fn base_url(&self) -> &str {
        self.wire.base.as_str()
    }

    pub fn limits(&self) -> Limits {
        self.wire.limits
    }

    /// Whether its server answers here; asked without the token.
    pub async fn confirm(&self) -> Result<(), Error> {
        let found = look(&self.wire).await?;
        if found.is_some_and(|f| f.id == self.server_id) { Ok(()) } else { Err(ANOTHER) }
    }

    /// The address of one call. Ids in it come from the server or the window.
    fn url(&self, parts: &[&str], params: &[(&str, &str)]) -> Result<Url, Error> {
        if !parts.iter().all(|p| is_plain(p)) {
            return Err(Error::NotFound);
        }
        let mut url = self.wire.base.endpoint(parts);
        if !params.is_empty() {
            url.query_pairs_mut().extend_pairs(params);
        }
        Ok(url)
    }

    async fn get(&self, parts: &[&str], params: &[(&str, &str)]) -> Result<Value, Error> {
        let resp = self.wire.get(self.url(parts, params)?, headers(&self.signed)).await?;
        read(&self.wire, resp).await
    }

    /// End this sign-in on the server.
    pub async fn sign_out(&self) -> Result<(), Error> {
        let url = self.url(&["Sessions", "Logout"], &[])?;
        let resp = self.wire.post(url, headers(&self.signed), &Value::Null).await?;
        refusal(resp.status().as_u16()).map_or(Ok(()), Err)
    }

    async fn items(&self, kind: &str, more: &[(&str, &str)]) -> Result<Value, Error> {
        let mut params = vec![
            ("includeItemTypes", kind),
            ("recursive", "true"),
            ("sortBy", "DateCreated,SortName"),
            ("fields", "Genres,MediaSources,ProviderIds"),
            ("enableUserData", "false"),
        ];
        params.extend(more);
        self.get(&["Items"], &params).await
    }

    /// One page; a page that is not the one asked for, or is empty before the
    /// end, says nothing about the rest and is an error.
    async fn page(&self, kind: &str, offset: usize, size: usize) -> Result<Vec<Value>, Error> {
        let (start, limit) = (offset.to_string(), size.min(PAGE).to_string());
        let r = self.items(kind, &[("startIndex", start.as_str()), ("limit", limit.as_str())]).await?;
        let items = r["Items"].as_array().ok_or(STRANGE)?;
        let offset = offset as u64;
        let another = r["StartIndex"].as_u64().is_some_and(|at| at != offset);
        let early = items.is_empty() && r["TotalRecordCount"].as_u64().is_some_and(|all| all > offset);
        if another || early {
            return Err(Error::NotSubsonic("its song list breaks off"));
        }
        Ok(items.clone())
    }

    pub async fn search_songs(&self, offset: usize, size: usize) -> Result<Page, Error> {
        let items = self.page("Audio", offset, size).await?;
        Ok(Page { songs: items.iter().map(song).collect::<Result<_, _>>()?, listed: items.len() })
    }

    pub async fn album_ids(&self, offset: usize, size: usize) -> Result<Vec<String>, Error> {
        let albums = self.page("MusicAlbum", offset, size).await?;
        albums.iter().map(|a| plain(a, "Id").ok_or(STRANGE)).collect()
    }

    pub async fn album_songs(&self, album_id: &str) -> Result<Vec<RemoteSong>, Error> {
        let r = self.items("Audio", &[("parentId", album_id)]).await?;
        r["Items"].as_array().ok_or(STRANGE)?.iter().map(song).collect()
    }

    pub async fn lyrics(&self, song_id: &str) -> Result<Option<ParsedLrc>, Error> {
        match self.get(&["Audio", song_id, "Lyrics"], &[]).await {
            Ok(v) => Ok(lyrics_from(&v)),
            Err(Error::NotFound) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// The cover's media type and bytes.
    pub async fn cover_art(&self, cover_id: &str, size: Option<u32>) -> Result<(String, Vec<u8>), Error> {
        let (item, tag) = cover_id.split_once('_').ok_or(Error::NotFound)?;
        let size = size.map(|s| s.to_string());
        let mut params = vec![("tag", tag)];
        if let Some(s) = &size {
            params.extend([("maxWidth", s.as_str()), ("maxHeight", s.as_str()), ("quality", "90")]);
        }
        let url = self.url(&["Items", item, "Images", "Primary"], &params)?;
        let resp = self.wire.get(url, headers(&self.signed)).await?;
        let Some(ct) = picture_type(&resp) else {
            let e = refusal(resp.status().as_u16());
            return Err(e.unwrap_or(Error::NotSubsonic("the answer is not a picture")));
        };
        Ok((ct, self.wire.cover_body(resp).await?))
    }

    async fn ask_audio(&self, song_id: &str, range: Option<&str>, if_range: Option<&str>) -> Result<reqwest::Response, Error> {
        let mut headers = part(range, if_range);
        headers.insert(AUTHORIZATION, self.signed.clone());
        self.wire.get_audio(self.url(&["Items", song_id, "File"], &[])?, headers).await
    }

    fn check_audio(resp: reqwest::Response) -> Result<reqwest::Response, Error> {
        if is_audio(&resp) {
            return Ok(resp);
        }
        Err(refusal(resp.status().as_u16()).unwrap_or(Error::NotSubsonic("the answer is not audio")))
    }

    /// The original audio file: 200, 206 or 416.
    pub async fn stream(&self, song_id: &str, range: Option<&str>) -> Result<reqwest::Response, Error> {
        self.wire.within(Self::check_audio(self.ask_audio(song_id, range, None).await?)?)
    }

    /// Like [`Client::stream`], to copy the file: also a 429 or 503 to wait for, or a file of any size.
    pub async fn file(&self, song_id: &str, range: Option<&str>, if_range: Option<&str>) -> Result<reqwest::Response, Error> {
        let resp = self.ask_audio(song_id, range, if_range).await?;
        if matches!(resp.status().as_u16(), 429 | 503) {
            return Ok(resp);
        }
        Self::check_audio(resp)
    }
}
