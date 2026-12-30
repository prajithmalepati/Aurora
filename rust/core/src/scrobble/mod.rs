//! Scrobbling: ListenBrainz and Last.fm clients, a durable send queue worker,
//! and the credential store. Queue persistence lives in `db::scrobble`.

pub mod lastfm;
pub mod listenbrainz;
pub mod secrets;
pub mod sender;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, OnceLock};

pub use crate::db::scrobble::Listen;
pub use sender::{PassState, SenderHandle, now_playing, run_pass, start_sender};

pub const LISTENBRAINZ: &str = "listenbrainz";
pub const LASTFM: &str = "lastfm";
pub const PROVIDERS: [&str; 2] = [LISTENBRAINZ, LASTFM];

/// Result of one batch submission: one verdict for the whole request, or (Last.fm)
/// one per listen, in request order.
#[derive(Debug, Clone, PartialEq)]
pub enum Reply {
    Whole(Outcome),
    Items(Vec<Outcome>),
}

/// Result of one provider request.
#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    Ok,
    /// 401/403 or an invalid session: stop using this credential.
    Unauthorized,
    /// 429: retry after this many seconds.
    RateLimited(u64),
    /// 5xx or network failure: back off and retry.
    Transient(String),
    /// Any other rejection: never retried.
    Permanent(String),
}

/// Provider endpoints and Last.fm application credentials.
#[derive(Clone)]
pub struct Config {
    pub listenbrainz_url: String,
    pub lastfm_url: String,
    pub lastfm_key: Option<String>,
    pub lastfm_secret: Option<String>,
}

impl Config {
    /// Real services unless `AURORA_LISTENBRAINZ_URL` / `AURORA_LASTFM_URL` override;
    /// Last.fm key and secret come from the build (`AURORA_LASTFM_API_KEY`, `AURORA_LASTFM_SECRET`).
    pub fn from_env() -> Config {
        let env = |k: &str, d: &str| std::env::var(k).ok().filter(|v| !v.is_empty()).unwrap_or_else(|| d.to_string());
        Config {
            listenbrainz_url: env("AURORA_LISTENBRAINZ_URL", "https://api.listenbrainz.org"),
            lastfm_url: env("AURORA_LASTFM_URL", "https://ws.audioscrobbler.com/2.0/"),
            lastfm_key: option_env!("AURORA_LASTFM_API_KEY").filter(|v| !v.is_empty()).map(String::from),
            lastfm_secret: option_env!("AURORA_LASTFM_SECRET").filter(|v| !v.is_empty()).map(String::from),
        }
    }

    pub fn lastfm_available(&self) -> bool {
        self.lastfm_key.is_some() && self.lastfm_secret.is_some()
    }

    pub fn available(&self, provider: &str) -> bool {
        match provider {
            LISTENBRAINZ => true,
            LASTFM => self.lastfm_available(),
            _ => false,
        }
    }
}

/// A sign-in that is in use, read in one go: its credential goes to its own address only.
#[derive(Clone)]
pub struct Account {
    pub provider: &'static str,
    /// What its listens wait under, see [`queue_name`].
    pub queue: String,
    pub url: String,
    pub credential: String,
}

/// The `provider` of rows in the queue. Listens for a server of the user's own
/// carry its address, so they never go to another.
pub fn queue_name(provider: &str, base_url: Option<&str>) -> String {
    base_url.map_or_else(|| provider.to_string(), |url| format!("{provider} {url}"))
}

/// Per-database scrobbling state shared by the routes and the sender.
pub struct Runtime {
    pub config: Config,
    pub secrets_path: PathBuf,
    wake: (Mutex<bool>, Condvar),
}

impl Runtime {
    /// Wake the sender (a no-op when none is running).
    pub fn wake(&self) {
        let (m, cv) = &self.wake;
        *m.lock().unwrap_or_else(|e| e.into_inner()) = true;
        cv.notify_all();
    }

    /// The sign-ins that are connected, usable and available in this build.
    pub fn accounts(&self) -> Vec<Account> {
        let mut s = secrets::load(&self.secrets_path);
        PROVIDERS
            .into_iter()
            .filter(|p| self.config.available(p))
            .filter_map(|provider| {
                let c = s.connections.remove(provider).filter(|c| c.valid)?;
                let usual = if provider == LASTFM { &self.config.lastfm_url } else { &self.config.listenbrainz_url };
                Some(Account {
                    provider,
                    queue: queue_name(provider, c.base_url.as_deref()),
                    url: c.base_url.unwrap_or_else(|| usual.clone()),
                    credential: c.credential,
                })
            })
            .collect()
    }

    /// The account whose listens wait under `queue`, if it is still in use.
    pub fn account(&self, queue: &str) -> Option<Account> {
        self.accounts().into_iter().find(|a| a.queue == queue)
    }
}

static REGISTRY: OnceLock<Mutex<HashMap<PathBuf, Arc<Runtime>>>> = OnceLock::new();

fn registry() -> &'static Mutex<HashMap<PathBuf, Arc<Runtime>>> {
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

fn build(db_path: &Path, config: Config) -> Arc<Runtime> {
    Arc::new(Runtime {
        config,
        secrets_path: secrets::path_for(db_path),
        wake: (Mutex::new(false), Condvar::new()),
    })
}

/// The runtime for a database file, created from the environment on first use.
pub fn runtime_for(db_path: &Path) -> Arc<Runtime> {
    let mut reg = registry().lock().unwrap_or_else(|e| e.into_inner());
    reg.entry(db_path.to_path_buf())
        .or_insert_with(|| build(db_path, Config::from_env()))
        .clone()
}

/// Register a runtime with an explicit config (tests).
pub fn install(db_path: &Path, config: Config) -> Arc<Runtime> {
    let rt = build(db_path, config);
    registry().lock().unwrap_or_else(|e| e.into_inner()).insert(db_path.to_path_buf(), rt.clone());
    rt
}

/// Connection summary for the settings UI. Never contains a credential.
pub fn status(conn: &rusqlite::Connection, rt: &Runtime) -> Vec<serde_json::Value> {
    let s = secrets::load(&rt.secrets_path);
    PROVIDERS
        .into_iter()
        .map(|p| {
            let c = s.connections.get(p);
            let address = c.and_then(|c| c.base_url.as_deref());
            serde_json::json!({
                "provider": p,
                "available": rt.config.available(p),
                "connected": c.is_some(),
                "valid": c.is_some_and(|c| c.valid),
                "user_name": c.and_then(|c| c.user_name.clone()),
                "last_success_at": c.and_then(|c| c.last_success_at),
                "address": address,
                "pending": crate::db::scrobble::pending_count(conn, &queue_name(p, address)).unwrap_or(0),
            })
        })
        .collect()
}

pub(crate) fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub(crate) fn http_client() -> Result<reqwest::blocking::Client, String> {
    build_client(reqwest::blocking::Client::builder())
}

/// For a token that belongs to one address: a redirect is not followed.
pub(crate) fn staying_client() -> Result<reqwest::blocking::Client, String> {
    build_client(reqwest::blocking::Client::builder().redirect(reqwest::redirect::Policy::none()))
}

fn build_client(builder: reqwest::blocking::ClientBuilder) -> Result<reqwest::blocking::Client, String> {
    crate::proxy::on_blocking(builder.timeout(std::time::Duration::from_secs(15)).user_agent("Aurora"))
        .build()
        .map_err(|e| e.to_string())
}

/// Cap on a Retry-After wait.
pub(crate) const MAX_RETRY_AFTER_S: u64 = 6 * 3600;
pub(crate) const MIN_RETRY_AFTER_S: u64 = 30;

/// Retry-After seconds (or `X-RateLimit-Reset-In`), default 60, capped at 6 h.
pub(crate) fn retry_after(h: &reqwest::header::HeaderMap) -> u64 {
    ["retry-after", "x-ratelimit-reset-in"]
        .iter()
        .find_map(|k| h.get(*k)?.to_str().ok()?.trim().parse::<u64>().ok())
        .unwrap_or(60)
        .clamp(MIN_RETRY_AFTER_S, MAX_RETRY_AFTER_S)
}

/// Map an HTTP status (ListenBrainz semantics) to an outcome.
pub(crate) fn classify(status: u16, headers: &reqwest::header::HeaderMap, body: &str) -> Outcome {
    match status {
        200..=299 => Outcome::Ok,
        401 | 403 => Outcome::Unauthorized,
        429 => Outcome::RateLimited(retry_after(headers)),
        300..=399 | 408 | 500..=599 => Outcome::Transient(format!("HTTP {status}")),
        _ => Outcome::Permanent(format!("HTTP {status}: {}", body.chars().take(200).collect::<String>())),
    }
}
