//! One server address and the requests to it, for every kind of music server.

use std::error::Error as StdError;
use std::io;
use std::time::Duration;

use reqwest::Url;
use reqwest::header::{CONTENT_TYPE, HeaderMap, HeaderValue, IF_RANGE, LOCATION, RANGE};
use serde_json::Value;

use super::{Address, Error};
use crate::proxy;

const MAX_REDIRECTS: usize = 3;
const NO_ANSWER: &str = "it did not answer in time";
const NO_CONNECTION: &str = "the connection failed";
const NOT_SECURE: &str = "the secure connection failed, its certificate may be wrong or out of date";
const BROKE: &str = "the connection broke";
const NO_CLIENT: Error = Error::Unreachable("the connection could not be set up");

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

/// A transport failure, reduced to fixed text: reqwest's own message can carry
/// the request address.
pub(crate) fn transport(e: &reqwest::Error) -> Error {
    Error::Unreachable(if e.is_timeout() {
        NO_ANSWER
    } else if e.is_connect() && is_tls(e) {
        NOT_SECURE
    } else if e.is_connect() {
        NO_CONNECTION
    } else {
        BROKE
    })
}

/// Whether somebody was there, but not with a secure connection to trust.
fn is_tls(e: &reqwest::Error) -> bool {
    let mut next: Option<&(dyn StdError + 'static)> = Some(e);
    while let Some(err) = next {
        let io = err.downcast_ref::<io::Error>();
        if io.is_some_and(|io| matches!(io.kind(), io::ErrorKind::InvalidData | io::ErrorKind::UnexpectedEof)) {
            return true;
        }
        // `source` of an io::Error leaves out the error it wraps
        let wrapped = io.and_then(io::Error::get_ref).map(|inner| inner as &(dyn StdError + 'static));
        next = wrapped.or_else(|| err.source());
    }
    false
}

impl Error {
    /// Nobody answered: no connection, or time over. A certificate that is not trusted is an answer.
    pub(crate) fn is_silence(&self) -> bool {
        matches!(self, Error::Unreachable(NO_ANSWER | NO_CONNECTION))
    }

    /// No whole answer came, so nothing is known about who is there.
    pub(crate) fn is_transport(&self) -> bool {
        self.is_silence() || matches!(self, Error::Unreachable(NOT_SECURE | BROKE))
    }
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

/// `Content-Type` without parameters, lower case.
fn media_type(resp: &reqwest::Response) -> String {
    let ct = resp.headers().get(CONTENT_TYPE).and_then(|v| v.to_str().ok());
    ct.unwrap_or("").split(';').next().unwrap_or("").trim().to_ascii_lowercase()
}

/// The media type of a picture. SVG can carry script and is none.
pub(crate) fn picture_type(resp: &reqwest::Response) -> Option<String> {
    let ct = media_type(resp);
    (resp.status().is_success() && ct.starts_with("image/") && !ct.starts_with("image/svg")).then_some(ct)
}

/// Audio, or the word that there is no such part of it.
pub(crate) fn is_audio(resp: &reqwest::Response) -> bool {
    let ct = media_type(resp);
    let audio = ["audio/", "video/", "application/octet-stream", "application/ogg", "binary/octet-stream"]
        .iter()
        .any(|p| ct.starts_with(p));
    let status = resp.status().as_u16();
    status == 416 || (matches!(status, 200 | 206) && audio)
}

/// The headers that ask for a part of a file, while it still has the ETag `if_range`.
pub(crate) fn part(range: Option<&str>, if_range: Option<&str>) -> HeaderMap {
    let mut headers = HeaderMap::new();
    for (name, value) in [(RANGE, range), (IF_RANGE, if_range)] {
        if let Some(value) = value.and_then(|v| HeaderValue::from_str(v).ok()) {
            headers.insert(name, value);
        }
    }
    headers
}

pub(crate) struct Wire {
    pub base: Address,
    pub limits: Limits,
    api: proxy::Client,
    audio: proxy::Client,
}

impl Wire {
    pub(crate) fn new(base_url: &str, limits: Limits) -> Result<Self, Error> {
        let base = Address::parse(base_url)?;
        // Redirects are followed by hand, and there is no Referer and no proxy
        // but the listener's own: each could hand the address, token included,
        // to another host.
        let settings = move |builder: reqwest::ClientBuilder| {
            builder
                .redirect(reqwest::redirect::Policy::none())
                .referer(false)
                .no_proxy()
                .connect_timeout(limits.connect)
                .user_agent(concat!("Aurora/", env!("CARGO_PKG_VERSION")))
        };
        Ok(Self {
            base,
            limits,
            api: proxy::Client::new(move |b| settings(b).timeout(limits.timeout)).map_err(|_| NO_CLIENT)?,
            audio: proxy::Client::new(move |b| settings(b).read_timeout(limits.idle)).map_err(|_| NO_CLIENT)?,
        })
    }

    /// GET, following redirects that stay on the typed origin.
    async fn send(&self, http: &proxy::Client, mut url: Url, headers: HeaderMap) -> Result<reqwest::Response, Error> {
        let http = http.now().map_err(|_| NO_CLIENT)?;
        for _ in 0..=MAX_REDIRECTS {
            let resp = http.get(url.clone()).headers(headers.clone()).send().await.map_err(|e| transport(&e))?;
            if !resp.status().is_redirection() {
                return Ok(resp);
            }
            let location = resp
                .headers()
                .get(LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or(Error::NotSubsonic("it sent an unreadable redirect"))?;
            url = self.base.follow(&url, location)?;
        }
        Err(Error::Unreachable("it redirects too many times"))
    }

    pub(crate) async fn get(&self, url: Url, headers: HeaderMap) -> Result<reqwest::Response, Error> {
        self.send(&self.api, url, headers).await
    }

    /// GET for audio: it has to begin soon, and may then take as long as it needs.
    pub(crate) async fn get_audio(&self, url: Url, headers: HeaderMap) -> Result<reqwest::Response, Error> {
        tokio::time::timeout(self.limits.first_byte, self.send(&self.audio, url, headers))
            .await
            .map_err(|_| Error::Unreachable(NO_ANSWER))?
    }

    /// POST, to this very address: a redirect is an answer like any other.
    pub(crate) async fn post(&self, url: Url, headers: HeaderMap, body: &Value) -> Result<reqwest::Response, Error> {
        self.api.now().map_err(|_| NO_CLIENT)?.post(url).headers(headers).json(body).send().await.map_err(|e| transport(&e))
    }

    pub(crate) async fn json_body(&self, resp: reqwest::Response) -> Result<Vec<u8>, Error> {
        read_capped(resp, self.limits.json_bytes).await
    }

    pub(crate) async fn cover_body(&self, resp: reqwest::Response) -> Result<Vec<u8>, Error> {
        read_capped(resp, self.limits.cover_bytes).await
    }

    /// `resp`, if it is not larger than any song.
    pub(crate) fn within(&self, resp: reqwest::Response) -> Result<reqwest::Response, Error> {
        if resp.content_length().is_some_and(|n| n > self.limits.stream_bytes) {
            return Err(Error::NotSubsonic("the answer is too large"));
        }
        Ok(resp)
    }
}
