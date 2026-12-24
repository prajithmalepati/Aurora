//! Client for storage the user reaches over WebDAV (RFC 4918). Read only: the
//! only methods sent are `PROPFIND` and `GET`.
//!
//! The password goes in a header to the typed address and nowhere else. Errors
//! are [`subsonic::Error`](crate::subsonic::Error), whose texts are fixed, so no
//! answer or address can leak through one.

pub mod listing;
pub mod walk;
#[cfg(test)]
mod tests;

use std::time::Duration;

use reqwest::header::{self, HeaderMap, HeaderValue};
use reqwest::{Method, Url};
use tokio::sync::{Mutex, Semaphore, SemaphorePermit};
use tokio::time::Instant;

pub use listing::Entry;

use crate::subsonic::client::{NO_ANSWER, transport};
use crate::subsonic::{Address, Error};

const MAX_REDIRECTS: usize = 3;
const PROPFIND: &str = r#"<?xml version="1.0" encoding="utf-8"?><D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/><D:getcontentlength/><D:getlastmodified/><D:getetag/></D:prop></D:propfind>"#;
const BUSY: Error = Error::Unreachable("it says it is too busy");

/// Caps on answers, waits and how fast the storage is asked.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub listing_bytes: u64,
    pub stream_bytes: u64,
    pub connect: Duration,
    /// Whole request, except audio.
    pub timeout: Duration,
    /// Longest wait for audio to begin to be answered.
    pub first_byte: Duration,
    /// Longest silence inside an audio body.
    pub idle: Duration,
    /// Requests of a pass running at once, and the time between two starts.
    pub at_once: usize,
    pub gap: Duration,
    /// Longest single wait a 429 or 503 is given, and how often it is asked again.
    pub max_wait: Duration,
    pub tries: u32,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            listing_bytes: 16 * 1024 * 1024,
            stream_bytes: 4 * 1024 * 1024 * 1024,
            connect: Duration::from_secs(10),
            timeout: Duration::from_secs(30),
            first_byte: Duration::from_secs(10),
            idle: Duration::from_secs(30),
            at_once: 3,
            gap: Duration::from_millis(250),
            max_wait: Duration::from_secs(120),
            tries: 6,
        }
    }
}

/// Spreads a pass's requests out.
struct Pace {
    slots: Semaphore,
    next: Mutex<Instant>,
}

impl Pace {
    /// Waits for a free place and for this request's moment.
    async fn turn(&self, gap: Duration) -> Result<SemaphorePermit<'_>, Error> {
        // never closed
        let permit = self.slots.acquire().await.map_err(|_| BUSY)?;
        loop {
            let at = {
                let mut next = self.next.lock().await;
                if *next <= Instant::now() {
                    *next = Instant::now() + gap;
                    return Ok(permit);
                }
                *next
            };
            tokio::time::sleep_until(at).await;
        }
    }

    /// Nothing more starts for this long.
    async fn hold(&self, wait: Duration) {
        let mut next = self.next.lock().await;
        *next = (*next).max(Instant::now() + wait);
    }
}

pub struct Client {
    base: Address,
    username: String,
    password: String,
    api: reqwest::Client,
    audio: reqwest::Client,
    limits: Limits,
    pace: Pace,
}

impl std::fmt::Debug for Client {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Client").field("base", &self.base_url()).finish_non_exhaustive()
    }
}

/// How long a refusal asks to wait, in seconds or until a date.
fn retry_after(headers: &HeaderMap) -> Option<Duration> {
    let v = headers.get(header::RETRY_AFTER)?.to_str().ok()?.trim();
    match v.parse::<u64>() {
        Ok(seconds) => Some(Duration::from_secs(seconds)),
        Err(_) => {
            let at = httpdate::parse_http_date(v).ok()?;
            Some(at.duration_since(std::time::SystemTime::now()).unwrap_or_default())
        }
    }
}

/// What a status that is not the awaited one says.
fn refusal(status: u16) -> Error {
    match status {
        401 => Error::Auth("Wrong user name or password"),
        404 | 410 => Error::NotFound,
        429 => BUSY,
        403 | 500.. => Error::Server(i64::from(status)),
        _ => Error::NotWebdav("it did not answer like it"),
    }
}

async fn read_capped(mut resp: reqwest::Response, max: u64) -> Result<Vec<u8>, Error> {
    const TOO_LARGE: Error = Error::NotWebdav("the answer is too large");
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

impl Client {
    pub fn new(base_url: &str, username: &str, password: &str) -> Result<Self, Error> {
        Self::with_limits(base_url, username, password, Limits::default())
    }

    pub fn with_limits(base_url: &str, username: &str, password: &str, limits: Limits) -> Result<Self, Error> {
        let base = Address::parse(base_url)?;
        // Redirects are followed by hand: each one decides whether the login goes along.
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
            username: username.to_string(),
            password: password.to_string(),
            api: builder().timeout(limits.timeout).build().map_err(failed)?,
            audio: builder().read_timeout(limits.idle).build().map_err(failed)?,
            limits,
            pace: Pace { slots: Semaphore::new(limits.at_once), next: Mutex::new(Instant::now()) },
        })
    }

    /// The address, without anything secret.
    pub fn base_url(&self) -> &str {
        self.base.as_str()
    }

    pub fn limits(&self) -> Limits {
        self.limits
    }

    /// The address of a file or folder below the typed one. `path` is as an
    /// [`Entry`] gives it, already encoded.
    fn url_of(&self, path: &str, folder: bool) -> Result<Url, Error> {
        let slash = if folder && !path.is_empty() { "/" } else { "" };
        Url::parse(&format!("{}/{path}{slash}", self.base_url()))
            .map_err(|_| Error::BadAddress("That is not a web address"))
    }

    /// Runs `send` at the pace, and again after the wait a 429 or 503 asks for.
    pub async fn paced<F, T>(&self, send: impl Fn() -> F) -> Result<T, Error>
    where
        F: Future<Output = Result<T, Error>>,
        T: Busy,
    {
        for attempt in 0..self.limits.tries {
            let _turn = self.pace.turn(self.limits.gap).await?;
            let got = send().await?;
            let Some(asked) = got.busy() else { return Ok(got) };
            let wait = asked.unwrap_or(Duration::from_secs(1 << attempt.min(6)));
            self.pace.hold(wait.min(self.limits.max_wait)).await;
        }
        Err(BUSY)
    }

    /// One folder, not those inside it: many servers refuse `Depth: infinity`.
    pub async fn list(&self, folder: &str) -> Result<Vec<Entry>, Error> {
        let asked = self.url_of(folder, true)?;
        let resp = self.paced(|| self.propfind(asked.clone())).await?;
        let status = resp.status().as_u16();
        if status != 207 {
            return Err(refusal(status));
        }
        let body = read_capped(resp, self.limits.listing_bytes).await?;
        let body = std::str::from_utf8(&body).map_err(|_| Error::NotWebdav("its answer cannot be read"))?;
        listing::entries(body, &self.url_of("", true)?, folder)
    }

    async fn propfind(&self, mut url: Url) -> Result<reqwest::Response, Error> {
        let method = Method::from_bytes(b"PROPFIND").map_err(|_| Error::NotWebdav("it cannot be asked"))?;
        for _ in 0..=MAX_REDIRECTS {
            let resp = self
                .api
                .request(method.clone(), url.clone())
                .basic_auth(&self.username, Some(&self.password))
                .header("Depth", "1")
                .header(header::CONTENT_TYPE, HeaderValue::from_static("application/xml; charset=utf-8"))
                .body(PROPFIND)
                .send()
                .await
                .map_err(|e| transport(&e))?;
            if !resp.status().is_redirection() {
                return Ok(resp);
            }
            // a listing stays on the typed origin
            url = self.base.follow(&url, location(&resp)?)?;
        }
        Err(Error::Unreachable("it redirects too many times"))
    }

    /// Sign in: the folder typed has to be there and readable.
    pub async fn connect(&self) -> Result<Vec<Entry>, Error> {
        self.list("").await.map_err(|e| match e {
            Error::Server(403) => Error::Auth("The server refused the sign-in"),
            Error::NotFound => Error::NotWebdav("there is no folder at this address"),
            other => other,
        })
    }
}

/// An answer that may ask to be asked again later; `Some(None)` names no wait.
pub trait Busy {
    fn busy(&self) -> Option<Option<Duration>>;
}

impl Busy for reqwest::Response {
    fn busy(&self) -> Option<Option<Duration>> {
        matches!(self.status().as_u16(), 429 | 503).then(|| retry_after(self.headers()))
    }
}

fn location(resp: &reqwest::Response) -> Result<&str, Error> {
    resp.headers()
        .get(header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .ok_or(Error::NotWebdav("it sent an unreadable redirect"))
}
