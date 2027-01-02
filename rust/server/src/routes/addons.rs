//! Addons router.
//!
//! CRUD + proxy endpoints for music addon protocol.
//! SSRF two-layer defense, rate limiter, circuit breaker.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::extract::{Path, Query, State};
use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::Value;
use tokio::sync::Mutex;

use aurora_core::addons::is_private_ip;
use aurora_core::db::sought::{self, Outside};
use aurora_core::db::waiting;
use aurora_core::home_address::is_at_home;
use aurora_core::proxy;
use aurora_core::scrobble::secrets::{self, AddonKey};
use crate::AppState;
use crate::kept::played;
use crate::translator::Translator;
use super::envelope;
use super::finding::Finding;
use super::lyrics::Remembered;
use super::songs::{PlayedBody, levels_answer, write_down};
use super::sources::{Call, Refusal, Sources, When};

mod held;
mod owner;
mod renew;
#[cfg(test)]
mod home_tests;

use held::Held;
use owner::{Owner, Place, is_allowed_loopback, is_localhost_name};
use renew::{Heard, Renewal};

// ── Constants ─────────────────────────────────────────────────────────

const _MAX_REDIRECTS: usize = 3;
const _MAX_BODY_MANIFEST: u64 = 1024 * 1024; // 1 MB
const _MAX_BODY_PROXY: u64 = 4 * 1024 * 1024;    // 4 MB
const _COOLDOWN_SECONDS: i64 = 300; // 5 min
const _FAIL_THRESHOLD: i64 = 3;

// ── SSRF-Validating DNS Resolver ──────────────────────────────────────

/// `is_private_ip` plus the IPv4 ranges it does not cover: the three TEST-NET
/// documentation blocks and 198.18.0.0/15 (benchmarking).
fn is_blocked_ip(ip: IpAddr) -> bool {
    if is_private_ip(ip) {
        return true;
    }
    let v4 = match ip {
        IpAddr::V4(v4) => Some(v4),
        IpAddr::V6(v6) => v6.to_ipv4_mapped(),
    };
    match v4 {
        Some(v4) => is_extra_blocked_v4(v4),
        None => false,
    }
}

fn is_extra_blocked_v4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    matches!((o[0], o[1], o[2]), (192, 0, 2) | (198, 51, 100) | (203, 0, 113))
        || (o[0] == 198 && (o[1] & 0xFE) == 18)
}

/// Resolve `host` without blocking the runtime and reject it when ANY resolved
/// address is blocked. Returns the vetted addresses.
async fn resolve_and_vet(host: &str) -> Result<Vec<SocketAddr>, String> {
    let addrs = tokio::net::lookup_host((host, 0u16))
        .await
        .map_err(|_| format!("Cannot resolve hostname: {}", host))?;
    let mut vetted = Vec::new();
    for addr in addrs {
        if is_blocked_ip(addr.ip()) {
            return Err(format!("URL resolves to private/reserved IP: {}", addr.ip()));
        }
        vetted.push(addr);
    }
    if vetted.is_empty() {
        return Err(format!("Could not resolve {}", host));
    }
    Ok(vetted)
}

/// reqwest DNS resolver that blocks private/resolved IPs.
/// Implements the connect-time anti-rebinding defense.
struct SsrfResolver {
    /// Only set on the clients used for an addon's own loopback origin.
    allow_localhost: bool,
}

impl reqwest::dns::Resolve for SsrfResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let allow_localhost = self.allow_localhost;
        Box::pin(async move {
            let host = name.as_str().to_string();
            if allow_localhost && is_localhost_name(&host) {
                let addrs = tokio::net::lookup_host((host.as_str(), 0u16))
                    .await
                    .map_err(|e| Box::new(e) as Box<dyn std::error::Error + Send + Sync>)?;
                let addrs: Vec<_> = addrs.filter(|a| a.ip().is_loopback()).collect();
                return Ok(Box::new(addrs.into_iter()) as Box<_>);
            }

            let vetted = resolve_and_vet(&host)
                .await
                .map_err(|m| Box::new(std::io::Error::other(format!("SSRF blocked: {m}"))) as Box<dyn std::error::Error + Send + Sync>)?;
            Ok(Box::new(vetted.into_iter()) as Box<_>)
        })
    }
}

// ── Rate Limiter ──────────────────────────────────────────────────────

pub struct TokenBucket {
    capacity: f64,
    tokens: f64,
    fill_rate: f64, // tokens per second
    last_fill: Instant,
}

impl TokenBucket {
    fn new(rpm: u32) -> Self {
        Self {
            capacity: rpm as f64,
            tokens: rpm as f64,
            fill_rate: rpm as f64 / 60.0,
            last_fill: Instant::now(),
        }
    }

    fn consume(&mut self) -> bool {
        let now = Instant::now();
        let elapsed = now.duration_since(self.last_fill).as_secs_f64();
        self.tokens = (self.capacity).min(self.tokens + elapsed * self.fill_rate);
        self.last_fill = now;

        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            true
        } else {
            false
        }
    }
}

// ── Shared State ──────────────────────────────────────────────────────

/// A client for remote hosts, one for an addon's own loopback origin and one for
/// its origin at home, so a strict connection can never resolve or reuse a path
/// to this machine or network. The last two never go through a proxy; with one,
/// the first leaves names to it, and [`SsrfResolver`] has no say.
struct Clients {
    remote: proxy::Client,
    loopback: reqwest::Client,
    home: reqwest::Client,
}

const NO_CLIENT: &str = "failed to build SSRF-safe HTTP client";
type Configure = fn(reqwest::ClientBuilder) -> reqwest::ClientBuilder;

impl Clients {
    fn new(configure: Configure) -> Self {
        Self {
            remote: proxy::Client::new(move |b| configure(Self::guarded(b, false))).expect(NO_CLIENT),
            loopback: configure(Self::guarded(proxy::direct(), true)).build().expect(NO_CLIENT),
            home: configure(Self::guarded(proxy::direct(), false)).build().expect(NO_CLIENT),
        }
    }

    fn guarded(builder: reqwest::ClientBuilder, allow_localhost: bool) -> reqwest::ClientBuilder {
        builder
            .dns_resolver(Arc::new(SsrfResolver { allow_localhost }))
            .redirect(reqwest::redirect::Policy::none()) // followed by hand, each hop is checked
            .connect_timeout(Duration::from_secs(10))
            .pool_max_idle_per_host(5)
    }

    fn at(&self, place: Place) -> Result<reqwest::Client, (StatusCode, String)> {
        match place {
            Place::Remote => self.remote.now().map_err(|_| (StatusCode::BAD_GATEWAY, NO_CLIENT.to_string())),
            Place::Loopback => Ok(self.loopback.clone()),
            Place::Home => Ok(self.home.clone()),
        }
    }
}

/// Addon-specific state — HTTP clients + rate limiters.
pub struct AddonState {
    http: Clients,
    /// Same SSRF guards as `http` but no overall timeout, so long audio
    /// bodies are not cut off (only connect and per-read timeouts apply).
    stream: Clients,
    pub rate_limiters: Mutex<HashMap<String, TokenBucket>>,
    heard: Heard,
    held: Held,
    pub translator: Translator,
    /// Those Aurora brings along.
    pub sources: Sources,
    pub(super) finding: Finding,
    pub(super) words: Remembered,
}

impl AddonState {
    pub fn new() -> Self {
        Self::with_translator(Translator::default())
    }

    /// For the library behind `conn`, with the sources Aurora brings along listed in it.
    pub fn of(conn: &aurora_core::rusqlite::Connection) -> Self {
        let state = Self::new();
        if let Err(e) = state.sources.settle(conn) {
            eprintln!("  Sources: not listed ({e:#})");
        }
        waiting::settle_after_change(conn);
        state
    }

    pub fn with_translator(translator: Translator) -> Self {
        Self {
            http: Clients::new(|b| b.timeout(Duration::from_secs(30))),
            stream: Clients::new(|b| b.read_timeout(Duration::from_secs(30))),
            rate_limiters: Mutex::new(HashMap::new()),
            heard: Heard::default(),
            held: Held::default(),
            translator,
            sources: Sources::default(),
            finding: Finding::default(),
            words: Remembered::default(),
        }
    }
}

impl Default for AddonState {
    fn default() -> Self {
        Self::new()
    }
}

// ── SSRF Validation (pre-flight) ─────────────────────────────────────

/// Validate a URL against SSRF. Returns error detail string on rejection, else
/// where the URL is. Loopback, and an address at home, are refused unless they
/// are exactly the origin the requesting addon, `owner`, was registered with;
/// at home the user must have said yes to it as well.
async fn validate_url_for_ssrf(
    url: &str,
    owner: Option<&Owner>,
) -> Result<Place, (StatusCode, String)> {
    let parsed = match url::Url::parse(url) {
        Ok(u) => u,
        Err(_) => return Err((StatusCode::BAD_REQUEST, "Invalid URL".to_string())),
    };

    let scheme = parsed.scheme();
    if scheme != "https" && scheme != "http" {
        return Err((StatusCode::BAD_REQUEST, format!("Unsupported URL scheme: {}", scheme)));
    }

    let host = match parsed.host() {
        Some(h) => h,
        None => return Err((StatusCode::BAD_REQUEST, "URL has no hostname".to_string())),
    };

    let loopback = is_allowed_loopback(&host);

    if owner.is_some_and(|o| o.owns_at_home(&parsed)) {
        return Ok(Place::Home);
    }

    // With a proxy this is also what keeps a name from leading into the home: the
    // proxy looks it up, but no device there has a certificate for it.
    if scheme == "http" && !loopback {
        let outside = parsed.host_str().is_some_and(|h| !is_at_home(h));
        let why = if outside && proxy::is_set() {
            "With a proxy set, an add-on's address has to start with https://"
        } else {
            "HTTP is only allowed for localhost; use HTTPS for remote addons"
        };
        return Err((StatusCode::BAD_REQUEST, why.to_string()));
    }

    if loopback {
        if !owner.is_some_and(|o| o.owns_loopback(&parsed)) {
            return Err((
                StatusCode::BAD_REQUEST,
                "Loopback URLs are only allowed for the local addon that owns them".to_string(),
            ));
        }
        return Ok(Place::Loopback);
    }

    match host {
        url::Host::Ipv4(ip) => {
            if is_blocked_ip(IpAddr::V4(ip)) {
                return Err((StatusCode::BAD_REQUEST, format!("URL resolves to private/reserved IP: {}", ip)));
            }
        }
        url::Host::Ipv6(ip) => {
            if is_blocked_ip(IpAddr::V6(ip)) {
                return Err((StatusCode::BAD_REQUEST, format!("URL resolves to private/reserved IP: {}", ip)));
            }
        }
        // the proxy looks the name up: only how it is written can be judged here
        url::Host::Domain(d) if proxy::is_set() => {
            if is_at_home(d) {
                return Err((StatusCode::BAD_REQUEST, "This address is on your home network".to_string()));
            }
        }
        url::Host::Domain(d) => {
            resolve_and_vet(d).await.map_err(|m| (StatusCode::BAD_REQUEST, m))?;
        }
    }

    Ok(Place::Remote)
}

/// Validate one request of a redirect chain. `from` is where the hop was
/// that redirected here (`None` for the first request).
async fn check_hop(
    url: &str,
    owner: Option<&Owner>,
    from: Option<Place>,
) -> Result<Place, (StatusCode, String)> {
    let place = validate_url_for_ssrf(url, owner).await?;
    if place != Place::Remote && from == Some(Place::Remote) {
        return Err((
            StatusCode::BAD_REQUEST,
            "Redirect from a remote host to loopback or the home network refused".to_string(),
        ));
    }
    Ok(place)
}

// ── Safe Fetch with Redirect + Size Cap ───────────────────────────────

/// Read the response body with a running byte count, aborting past max_bytes.
pub(super) async fn read_body_capped(
    mut resp: reqwest::Response,
    max_bytes: u64,
) -> Result<Vec<u8>, (StatusCode, String)> {
    let mut body = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| {
        (StatusCode::BAD_GATEWAY, format!("Read error: {}", e.without_url()))
    })? {
        if (body.len() as u64) + (chunk.len() as u64) > max_bytes {
            return Err((
                StatusCode::BAD_GATEWAY,
                format!("Addon response exceeded size limit ({max_bytes} bytes)"),
            ));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

/// Fetch a URL with manual redirect following + SSRF validation on every hop.
/// An address may hold a key: no error, here or later, names it.
async fn safe_get(
    clients: &Clients,
    owner: Option<&Owner>,
    url: &str,
    params: Option<&[(&str, &str)]>,
    max_body_bytes: u64,
) -> Result<reqwest::Response, (StatusCode, String)> {
    safe_get_ranged(clients, owner, url, params, max_body_bytes, None, None).await
}

/// `safe_get` with an optional `Range` header, and its `If-Range`, forwarded on every hop.
async fn safe_get_ranged(
    clients: &Clients,
    owner: Option<&Owner>,
    url: &str,
    params: Option<&[(&str, &str)]>,
    max_body_bytes: u64,
    range: Option<&str>,
    if_range: Option<&str>,
) -> Result<reqwest::Response, (StatusCode, String)> {
    let mut current_url = url.to_string();
    let mut current_params = params;
    let mut from = None;
    let mut own = true;

    for _hop in 0..=_MAX_REDIRECTS {
        let place = check_hop(&current_url, owner, from).await?;
        from = Some(place);

        let mut req = clients.at(place)?.get(&current_url);
        if let Some((name, value)) = owner.and_then(|o| o.key_for(&current_url, &mut own)) {
            req = req.header(name.clone(), value.clone());
        }
        if let Some(r) = range {
            req = req.header(reqwest::header::RANGE, r);
        }
        if let Some(etag) = if_range {
            req = req.header(reqwest::header::IF_RANGE, etag);
        }
        if let Some(p) = current_params {
            req = req.query(p);
        }
        current_params = None;

        let resp = req.send().await.map_err(|e| {
            (StatusCode::BAD_GATEWAY, format!("Addon unreachable: {}", e.without_url()))
        })?;

        let status = resp.status();

        // Check size via Content-Length header first
        if let Some(cl) = resp.headers().get("content-length")
            && let Ok(size) = cl.to_str().unwrap_or("0").parse::<u64>()
            && size > max_body_bytes
        {
            return Err((
                StatusCode::BAD_GATEWAY,
                format!("Addon response too large ({} bytes, max {})", size, max_body_bytes),
            ));
        }

        if status.is_redirection() {
            let location = resp.headers().get("location").and_then(|v| v.to_str().ok());
            let location = match location {
                Some(l) => l.to_string(),
                None => return Err((StatusCode::BAD_GATEWAY, "Redirect with no Location header".to_string())),
            };
            current_url = match url::Url::parse(&current_url) {
                Ok(base) => base.join(&location).unwrap_or_else(|_| url::Url::parse(&location).unwrap_or(base)).to_string(),
                Err(_) => location,
            };
            continue;
        }

        return Ok(resp);
    }

    Err((StatusCode::BAD_GATEWAY, format!("Too many redirects (>{})", _MAX_REDIRECTS)))
}

/// A file another service passes on: fetched under the rules for remote add-ons
/// (https, no private addresses, every redirect checked), with nothing of the
/// user's sign-in. The error is dropped, as it would carry the address.
pub(crate) async fn fetch_public(
    state: &AddonState,
    url: &str,
    range: Option<&str>,
    if_range: Option<&str>,
) -> Option<reqwest::Response> {
    safe_get_ranged(&state.stream, None, url, None, u64::MAX, range, if_range).await.ok()
}

/// A file under `base`, by the same rules. `base` itself may be on this computer, as an add-on's address may.
pub(crate) async fn fetch_from(state: &AddonState, base: &str, file: &str) -> Option<reqwest::Response> {
    let owner = Owner::new(base, false, None);
    safe_get(&state.stream, owner.as_ref(), &format!("{base}{file}"), None, u64::MAX).await.ok()
}

/// Whether the host of a song gives anything at this address already. YouTube also has addresses that only ever give a
/// little: those pass, as waiting would not help, and the player asks for another one. `files`: as [`super::sources::Source::files`].
pub(super) async fn is_open(state: &AddonState, files: Option<&str>, url: &str) -> bool {
    let owner = files.and_then(|files| Owner::new(files, false, None));
    let answer = safe_get_ranged(&state.stream, owner.as_ref(), url, None, u64::MAX, Some("bytes=0-0"), None).await;
    answer.is_ok_and(|answer| answer.status().is_success())
}

// ── Circuit Breaker ───────────────────────────────────────────────────

/// Returns true if circuit is OPEN (request should be blocked).
fn check_circuit(fail_count: i64, last_fail_at: Option<&str>) -> bool {
    if fail_count < _FAIL_THRESHOLD {
        return false;
    }
    let Some(fail_str) = last_fail_at else {
        return true;
    };
    match chrono::DateTime::parse_from_rfc3339(fail_str) {
        Ok(fail_dt) => {
            let elapsed = chrono::Utc::now().signed_duration_since(fail_dt);
            elapsed.num_seconds() < _COOLDOWN_SECONDS
        }
        Err(_) => true,
    }
}

// ── Manifest Validation ───────────────────────────────────────────────

fn validate_manifest(data: &Value) -> Result<(), (StatusCode, String)> {
    let required = ["id", "name", "version", "resources"];
    let missing: Vec<_> = required.iter().filter(|f| data.get(**f).is_none()).collect();
    if !missing.is_empty() {
        let fields: Vec<_> = missing.iter().map(|s| s.to_string()).collect();
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            format!("Manifest missing required fields: {}", fields.join(", ")),
        ));
    }

    if data["id"].as_str().is_none_or(|id| id.trim().is_empty()) {
        return Err((StatusCode::UNPROCESSABLE_ENTITY, "Manifest field id must be a text that is not empty".to_string()));
    }

    let valid_types = ["track", "album", "artist", "playlist"];
    // Optional in the Eclipse format; a manifest without it offers tracks.
    let default_types = serde_json::json!(["track"]);
    if let Some(types) = data.get("types").unwrap_or(&default_types).as_array() {
        let invalid: Vec<_> = types
            .iter()
            .filter_map(|t| t.as_str())
            .filter(|t| !valid_types.contains(t))
            .collect();
        if !invalid.is_empty() {
            return Err((
                StatusCode::UNPROCESSABLE_ENTITY,
                format!(
                    "Invalid content types: {}. Valid: {}",
                    invalid.join(", "),
                    valid_types.join(", ")
                ),
            ));
        }
    }

    Ok(())
}

// ── Response Normalization ────────────────────────────────────────────

const _SEARCH_FIELDS: &[&str] = &["tracks", "albums", "artists", "playlists"];
const _STREAM_FIELDS: &[&str] = &["url"];
const _LYRICS_FIELDS: &[&str] = &["lyrics"];

/// An add-on answers with the fields themselves or with the same fields inside `data`.
fn payload<'a>(raw: &'a Value, fields: &[&str]) -> &'a Value {
    let bare = fields.iter().any(|f| raw.get(f).is_some_and(|v| !v.is_null()));
    raw.get("data").filter(|d| !bare && d.is_object()).unwrap_or(raw)
}

/// A track as the window can show and add it, or `None` without an id, a title or an artist.
/// Fields Aurora does not know pass through.
fn clean_track(track: &Value) -> Option<Value> {
    let mut track = track.as_object()?.clone();
    // some number their tracks
    if let Some(id) = track.get_mut("id").filter(|id| id.is_number()) {
        *id = id.to_string().into();
    }
    let text = |key: &str| track.get(key).and_then(Value::as_str).filter(|s| !s.is_empty());
    text("id")?;
    if !["title", "artist"].iter().all(|key| track.get(*key).is_some_and(Value::is_string)) {
        return None;
    }
    // the window reads a cover from `artworkURL` only
    let cover = ["artworkURL", "image", "cover", "albumCover"].into_iter().find_map(text).map(str::to_string);
    for key in ["album", "artworkURL", "streamURL"] {
        if let Some(value) = track.get_mut(key).filter(|v| v.as_str().is_none_or(str::is_empty)) {
            *value = Value::Null;
        }
    }
    if let Some(cover) = cover {
        track.insert("artworkURL".into(), cover.into());
    }
    if let Some(seconds) = track.get_mut("duration") {
        *seconds = seconds.as_f64().filter(|s| (0.0..1e9).contains(s)).map(|s| s.round() as i64).into();
    }
    Some(track.into())
}

fn normalize_search_response(raw: &Value, addon_id: &str) -> Value {
    let raw = payload(raw, _SEARCH_FIELDS);
    let tracks: Vec<Value> = raw.get("tracks").and_then(Value::as_array).into_iter().flatten().filter_map(clean_track).collect();
    let list = |key: &str| raw.get(key).filter(|l| l.is_array()).cloned().unwrap_or_else(|| Value::Array(vec![]));
    serde_json::json!({
        "data": {
            "tracks": tracks,
            "albums": list("albums"),
            "artists": list("artists"),
            "playlists": list("playlists"),
        },
        "meta": {"addon_id": addon_id},
        "message": "ok",
    })
}

fn normalize_stream_response(raw: &Value, addon_id: &str) -> Value {
    let raw = payload(raw, _STREAM_FIELDS);
    serde_json::json!({
        "data": {
            "url": raw.get("url"),
            "format": raw.get("format"),
            "quality": raw.get("quality"),
            "expiresAt": raw.get("expiresAt"),
        },
        "meta": {"addon_id": addon_id},
        "message": "ok",
    })
}

fn normalize_lyrics_response(raw: &Value, addon_id: &str) -> Value {
    let raw = payload(raw, _LYRICS_FIELDS);
    serde_json::json!({
        "data": {
            "lyrics": raw.get("lyrics").cloned().unwrap_or(Value::String(String::new())),
        },
        "meta": {"addon_id": addon_id, "format": "lrc"},
        "message": "ok",
    })
}

/// Whether `addon_id` is switched on; `None` when it is not there (any more).
fn is_enabled(conn: &aurora_core::rusqlite::Connection, addon_id: &str) -> Option<bool> {
    let addon = aurora_core::db::queries::get_addon(conn, addon_id).ok().flatten()?;
    addon["enabled"].as_bool()
}

/// What `addon` may reach besides public addresses, and the header the user gave it.
fn owner_of(state: &AppState, addon: &Value) -> Option<Owner> {
    let (id, base_url) = (addon["id"].as_str()?, addon["base_url"].as_str()?);
    if let Some(source) = state.addon_state.sources.at(base_url) {
        return source.files().and_then(|files| Owner::new(files, false, None));
    }
    let key = kept_key(state, id, base_url).and_then(|k| owner::header(&k.name, &k.value).ok());
    Owner::new(base_url, addon["at_home"].as_bool().unwrap_or(false), key)
}

/// As above, and only while the addon is enabled.
fn enabled_owner(
    state: &AppState,
    conn: &aurora_core::rusqlite::Connection,
    addon_id: &str,
) -> Option<Owner> {
    let addon = aurora_core::db::queries::get_addon(conn, addon_id).ok().flatten()?;
    if !addon["enabled"].as_bool().unwrap_or(false) {
        return None;
    }
    owner_of(state, &addon)
}

// ── The user's header for an add-on ───────────────────────────────────

/// Never for another address than the one it was typed for.
fn kept_key(state: &AppState, addon_id: &str, base_url: &str) -> Option<AddonKey> {
    let file = secrets::path_for(state.db_path.as_deref()?);
    secrets::load(&file).addons.remove(addon_id).filter(|k| k.base_url == base_url)
}

fn change_key(state: &AppState, addon_id: &str, key: Option<AddonKey>) -> std::io::Result<()> {
    let db_path = state.db_path.as_deref().ok_or_else(|| std::io::Error::other("there is no data folder"))?;
    let file = secrets::path_for(db_path);
    if key.is_none() && !file.exists() {
        return Ok(());
    }
    secrets::update(&file, |s| {
        match key {
            Some(key) => s.addons.insert(addon_id.to_string(), key),
            None => s.addons.remove(addon_id),
        };
    })
}

/// A header's name and value, as typed. No `Debug`: the value must not be printable.
#[derive(Deserialize)]
pub struct TypedKey {
    pub name: String,
    pub value: String,
}

impl TypedKey {
    fn checked(self, base_url: &str) -> Result<AddonKey, Box<Response>> {
        let (name, value) = (self.name.trim().to_string(), self.value.trim_matches(' ').to_string());
        match owner::header(&name, &value) {
            Ok(_) => Ok(AddonKey { base_url: base_url.to_string(), name, value }),
            Err(why) => Err(Box::new(envelope::unprocessable(why).into_response())),
        }
    }
}

const KEY_NOT_KEPT: &str = "The key could not be written to secrets.json";

/// PUT /api/addons/{addon_id}/key — the answer does not repeat it.
pub async fn keep_addon_key(
    State(state): State<Arc<AppState>>,
    Path(addon_id): Path<String>,
    Json(typed): Json<TypedKey>,
) -> Response {
    let conn = state.conn.lock().await;
    let Ok(Some(addon)) = aurora_core::db::queries::get_addon(&conn, &addon_id) else {
        return envelope::not_found("Addon not found").into_response();
    };
    let key = match typed.checked(addon["base_url"].as_str().unwrap_or("")) {
        Ok(key) => key,
        Err(refused) => return *refused,
    };
    match change_key(&state, &addon_id, Some(key)) {
        Ok(()) => Json(serde_json::json!({"message": "ok"})).into_response(),
        Err(_) => detail(StatusCode::INTERNAL_SERVER_ERROR, KEY_NOT_KEPT),
    }
}

/// PUT /api/addons/{addon_id}/file — the program a source needs, where the listener hands it over.
pub async fn take_file(State(state): State<Arc<AppState>>, Path(addon_id): Path<String>, file: axum::body::Bytes) -> Response {
    let Some(source) = state.addon_state.sources.of(&addon_id) else {
        return envelope::not_found("Only a source of Aurora's own takes a file").into_response();
    };
    match source.take(file.into()).await {
        Ok(()) => envelope::ok(serde_json::json!({"version": source.handed_over().flatten()}), "ok").into_response(),
        Err((status, words)) => detail(status, words),
    }
}

/// POST /api/addons/{addon_id}/install — has the system install the program a source needs, and answers when it is there.
pub async fn install_program(State(state): State<Arc<AppState>>, Path(addon_id): Path<String>) -> Response {
    let Some(source) = state.addon_state.sources.of(&addon_id) else {
        return envelope::not_found("Only a source of Aurora's own needs a program").into_response();
    };
    match source.install().await {
        Ok(()) => envelope::ok(serde_json::json!({"deno": source.has_deno()}), "ok").into_response(),
        Err((status, words)) => detail(status, words),
    }
}

/// DELETE /api/addons/{addon_id}/key
pub async fn forget_addon_key(State(state): State<Arc<AppState>>, Path(addon_id): Path<String>) -> Response {
    match change_key(&state, &addon_id, None) {
        Ok(()) => Json(serde_json::json!({"message": "ok"})).into_response(),
        Err(_) => detail(StatusCode::INTERNAL_SERVER_ERROR, "The key could not be erased from secrets.json"),
    }
}

// ── Helper: Get Addon + Pre-Flight Checks ─────────────────────────────

pub(super) fn get_addon_checked(
    conn: &aurora_core::rusqlite::Connection,
    addon_id: &str,
) -> Result<(Value, Value), Response> {
    let (addon, manifest_str) = aurora_core::db::queries::get_addon_full(conn, addon_id)
        .map_err(|e| envelope::bad_request(&e.to_string()).into_response())?
        .ok_or_else(|| envelope::not_found("Addon not found").into_response())?;

    if !addon["enabled"].as_bool().unwrap_or(false) {
        return Err(envelope::forbidden("Addon is disabled").into_response());
    }

    let fail_count = addon["fail_count"].as_i64().unwrap_or(0);
    let last_fail_at = addon["last_fail_at"].as_str();
    if check_circuit(fail_count, last_fail_at) {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({
                "detail": format!("Addon circuit breaker open (fail_count={}). Try again later.", fail_count)
            })),
        ).into_response());
    }

    let manifest: Value = serde_json::from_str(&manifest_str)
        .unwrap_or(Value::Object(serde_json::Map::new()));

    Ok((addon, manifest))
}

fn get_addon_rpm(manifest: &Value) -> u32 {
    manifest
        .get("aurora")
        .and_then(|a| a.get("rate_limit_rpm"))
        .and_then(|v| v.as_u64())
        .unwrap_or(60)
        .clamp(1, u32::MAX.into()) as u32
}

/// Thirty days.
const _LONGEST_TTL: i64 = 30 * 24 * 3600;

fn get_stream_ttl(manifest: &Value) -> i64 {
    manifest
        .get("aurora")
        .and_then(|a| a.get("stream_ttl_seconds"))
        .and_then(|v| v.as_i64())
        .unwrap_or(3600)
        .clamp(0, _LONGEST_TTL)
}

/// The last second a four-digit year can name.
const _LAST_SECOND: i64 = 253_402_300_799;

/// When the address in a `/stream` answer runs out: as the add-on says, else after the manifest's time.
fn stream_expires_at(answer: &Value, manifest: &Value) -> String {
    answer
        .get("expiresAt")
        .and_then(Value::as_f64)
        .map(|at| at as i64)
        .filter(|at| (1..=_LAST_SECOND).contains(at))
        .and_then(|at| chrono::DateTime::from_timestamp(at, 0))
        .unwrap_or_else(|| chrono::Utc::now() + chrono::Duration::seconds(get_stream_ttl(manifest)))
        .format("%Y-%m-%dT%H:%M:%S%.3f+00:00")
        .to_string()
}

// ── Upstream stream path ──────────────────────────────────────────────

/// Build `/stream/<id>` with `id` percent-encoded as ONE path segment, so
/// `/`, `?`, `#` or `%` in an external id cannot change the upstream path.
/// `.` and `..` are refused: URL parsing treats even `%2E%2E` as a dot segment.
fn upstream_stream_path(external_id: &str) -> Result<String, (StatusCode, String)> {
    if external_id.is_empty() || external_id == "." || external_id == ".." {
        return Err((StatusCode::BAD_REQUEST, "Invalid external id".to_string()));
    }
    let mut out = String::from("/stream/");
    for b in external_id.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    Ok(out)
}

type Params = Vec<(&'static str, String)>;

/// The path and the parameters an add-on is asked with.
fn upstream(call: &Call) -> Result<(String, Params), (StatusCode, String)> {
    Ok(match call {
        Call::Search { q, limit } => ("/search".to_string(), vec![("q", q.to_string()), ("limit", limit.to_string())]),
        Call::Similar { .. } => return Err((StatusCode::NOT_FOUND, "An add-on does not know which songs are similar".to_string())),
        Call::Stream { id, .. } => (upstream_stream_path(id)?, vec![]),
        Call::Lyrics { artist, title } => {
            ("/lyrics".to_string(), vec![("artist", artist.to_string()), ("title", title.to_string())])
        }
    })
}

// ── Proxy Request ─────────────────────────────────────────────────────

async fn proxy_request(
    state: &Arc<AppState>,
    addon: &Value,
    manifest: &Value,
    call: Call<'_>,
) -> Result<Value, Box<Response>> {
    let addon_id = addon["id"].as_str().unwrap_or("");
    let base_url = addon["base_url"].as_str().unwrap_or("");
    // Not counted as failing: without a connection it would stay shut for minutes after the connection is back.
    if let Some(source) = state.addon_state.sources.at(base_url) {
        return source.answer(call, &state.addon_state).await.map_err(|(s, m)| Box::new(detail(s, m)));
    }
    let (path, params) = upstream(&call).map_err(|(s, m)| Box::new(detail(s, m)))?;
    let params: Vec<(&str, &str)> = params.iter().map(|(name, value)| (*name, value.as_str())).collect();
    let params = (!params.is_empty()).then_some(params.as_slice());
    let url = format!("{base_url}{path}");

    let owner = owner_of(state, addon);
    validate_url_for_ssrf(&url, owner.as_ref()).await.map_err(|(s, m)| (s, Json(serde_json::json!({"detail": m}))).into_response())?;

    // Rate limit
    let rpm = get_addon_rpm(manifest);
    {
        let mut limiters = state.addon_state.rate_limiters.lock().await;
        let limiter = limiters.entry(addon_id.to_string()).or_insert_with(|| TokenBucket::new(rpm));
        if !limiter.consume() {
            return Err(Box::new((
                StatusCode::TOO_MANY_REQUESTS,
                Json(serde_json::json!({
                    "detail": format!("Rate limit exceeded for addon {} ({} rpm)", addon_id, rpm)
                })),
            ).into_response()));
        }
    }

    // The answer is read to its end before the library is touched: a slow add-on holds nobody up.
    let result = fetch_json(&state.addon_state.http, owner.as_ref(), &url, params).await;
    {
        let conn = state.conn.lock().await;
        let _ = match &result {
            Ok(_) => aurora_core::db::queries::update_addon_success(&conn, addon_id),
            Err(_) => aurora_core::db::queries::update_addon_failure(&conn, addon_id),
        };
    }
    result.map_err(|(s, m)| Box::new(detail(s, m)))
}

async fn fetch_json(
    clients: &Clients,
    owner: Option<&Owner>,
    url: &str,
    params: Option<&[(&str, &str)]>,
) -> Result<Value, (StatusCode, String)> {
    let resp = safe_get(clients, owner, url, params, _MAX_BODY_PROXY).await?;
    if !resp.status().is_success() {
        return Err((StatusCode::BAD_GATEWAY, format!("Addon returned {}", resp.status().as_u16())));
    }
    let body = read_body_capped(resp, _MAX_BODY_PROXY).await?;
    serde_json::from_slice(&body).map_err(|e| (StatusCode::BAD_GATEWAY, format!("Invalid JSON: {e}")))
}

// ── Request Bodies ────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct AddonCreate {
    pub base_url: String,
    /// The user's yes to an address on the home network.
    #[serde(default)]
    pub at_home: bool,
    pub key: Option<TypedKey>,
}

#[derive(Deserialize)]
pub struct AddonToggle {
    pub enabled: bool,
}

#[derive(Deserialize)]
pub struct AddonSaveTrack {
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub duration: Option<i64>,
    pub external_id: String,
    pub artwork_url: Option<String>,
    pub stream_url: Option<String>,
}

// ── CRUD Handlers ─────────────────────────────────────────────────────

/// POST /api/addons — add a new addon.
pub async fn add_addon(
    State(state): State<Arc<AppState>>,
    Json(body): Json<AddonCreate>,
) -> Response {
    let base_url = body.base_url.trim_end_matches('/').to_string();
    let manifest_url = format!("{}/manifest.json", base_url);

    let key = match body.key.map(|k| k.checked(&base_url)).transpose() {
        Ok(key) => key,
        Err(refused) => return *refused,
    };

    let found = owner::at_home(&base_url).await;
    let at_home = found.is_some();
    // the yes is for the address that was shown, so for a number and not for a name
    if let Some(found) = found.filter(|f| !body.at_home || f.base_url != base_url) {
        return (StatusCode::BAD_REQUEST, Json(serde_json::json!({
            "detail": format!("This add-on is at {}, on your home network", found.address),
            "code": "at_home",
            "data": {"address": found.address, "base_url": found.base_url},
        }))).into_response();
    }

    // Registering a loopback addon is what grants it its own origin.
    let header = key.as_ref().and_then(|k| owner::header(&k.name, &k.value).ok());
    let owner = Owner::new(&base_url, at_home, header);
    if let Err((s, m)) = validate_url_for_ssrf(&base_url, owner.as_ref()).await {
        return (s, Json(serde_json::json!({"detail": m}))).into_response();
    }
    if let Err((s, m)) = validate_url_for_ssrf(&manifest_url, owner.as_ref()).await {
        return (s, Json(serde_json::json!({"detail": m}))).into_response();
    }

    // Check duplicate
    {
        let conn = state.conn.lock().await;
        match aurora_core::db::queries::get_addon_by_base_url(&conn, &base_url) {
            Ok(Some(_)) => return envelope::conflict("Addon already registered").into_response(),
            Ok(None) => {}
            Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
        }
    }

    // Fetch manifest
    let result = safe_get(&state.addon_state.http, owner.as_ref(), &manifest_url, None, _MAX_BODY_MANIFEST).await;
    let resp = match result {
        Ok(r) => r,
        Err((s, m)) => return (s, Json(serde_json::json!({"detail": m}))).into_response(),
    };

    if !resp.status().is_success() {
        return (StatusCode::BAD_GATEWAY, Json(serde_json::json!({"detail": format!("Addon manifest returned {}", resp.status().as_u16())}))).into_response();
    }

    let body = match read_body_capped(resp, _MAX_BODY_MANIFEST).await {
        Ok(b) => b,
        Err((s, m)) => return detail(s, m),
    };
    let manifest: Value = match serde_json::from_slice(&body) {
        Ok(m) => m,
        Err(e) => return detail(StatusCode::BAD_GATEWAY, format!("Invalid manifest JSON: {e}")),
    };

    if let Err((s, m)) = validate_manifest(&manifest) {
        return (s, Json(serde_json::json!({"detail": m}))).into_response();
    }

    let addon_id = manifest["id"].as_str().unwrap_or("").to_string();
    let addon_name = manifest["name"].as_str().map(|s| s.to_string());
    let addon_version = manifest["version"].as_str().map(|s| s.to_string());
    let manifest_json = manifest.to_string();

    let conn = state.conn.lock().await;
    match aurora_core::db::queries::insert_addon(&conn, &addon_id, &base_url, addon_name.as_deref(), addon_version.as_deref(), &manifest_json) {
        Ok(_) => {
            let has_key = key.is_some();
            let kept = key.is_none_or(|k| change_key(&state, &addon_id, Some(k)).is_ok());
            if !kept || (at_home && aurora_core::db::queries::set_addon_at_home(&conn, &addon_id).is_err()) {
                let _ = change_key(&state, &addon_id, None);
                let _ = aurora_core::db::queries::delete_addon(&conn, &addon_id);
                return detail(StatusCode::INTERNAL_SERVER_ERROR, "The add-on could not be saved");
            }
            let now = aurora_core::db::queries::chrono_now();
            envelope::ok(
                serde_json::json!({
                    "id": addon_id,
                    "base_url": base_url,
                    "name": addon_name,
                    "version": addon_version,
                    "enabled": true,
                    "fail_count": 0,
                    "last_ok_at": now,
                    "at_home": at_home,
                    "has_key": has_key,
                }),
                "ok",
            ).into_response()
        }
        Err(e) => {
            let msg = e.to_string();
            if msg.contains("UNIQUE constraint") {
                envelope::conflict("Addon already registered").into_response()
            } else {
                (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": msg}))).into_response()
            }
        }
    }
}

/// GET /api/addons — list all addons.
pub async fn list_addons(State(state): State<Arc<AppState>>) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::list_addons(&conn) {
        Ok(mut addons) => {
            for addon in &mut addons {
                let (id, base_url) = (addon["id"].as_str().unwrap_or(""), addon["base_url"].as_str().unwrap_or(""));
                let has_key = kept_key(&state, id, base_url).is_some();
                let source = state.addon_state.sources.at(base_url);
                let known = source.map(|source| (source.is_ready(), source.has_deno(), source.can_install(), source.handed_over()));
                addon["has_key"] = has_key.into();
                if let Some((ready, deno, can_install, handed_over)) = known {
                    addon["built_in"] = true.into();
                    addon["ready"] = ready.into();
                    addon["deno"] = deno.into();
                    addon["can_install"] = can_install.into();
                    if let Some(version) = handed_over {
                        addon["file"] = serde_json::json!({"version": version});
                    }
                }
            }
            envelope::ok(Value::Array(addons), "ok").into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

/// PATCH /api/addons/{addon_id} — toggle enabled.
pub async fn toggle_addon(
    State(state): State<Arc<AppState>>,
    Path(addon_id): Path<String>,
    Json(body): Json<AddonToggle>,
) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::toggle_addon(&conn, &addon_id, body.enabled) {
        Ok(true) => {
            if body.enabled {
                // it plays what playlists wait for
                waiting::settle_after_change(&conn);
            } else {
                state.addon_state.held.forget(&addon_id);
            }
            Json(serde_json::json!({"message": "ok"})).into_response()
        }
        Ok(false) => envelope::not_found("Addon not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

/// DELETE /api/addons/{addon_id} — remove addon.
pub async fn delete_addon(
    State(state): State<Arc<AppState>>,
    Path(addon_id): Path<String>,
) -> Response {
    let conn = state.conn.lock().await;
    let row = aurora_core::db::queries::get_addon(&conn, &addon_id).ok().flatten();
    if row.is_some_and(|a| a["base_url"].as_str().is_some_and(|b| state.addon_state.sources.at(b).is_some())) {
        return envelope::forbidden("This source comes with Aurora. It can be switched off, but not removed").into_response();
    }
    match aurora_core::db::queries::delete_addon(&conn, &addon_id) {
        Ok(true) => {
            // in-memory test harness: no file, no key
            if state.db_path.is_some() && change_key(&state, &addon_id, None).is_err() {
                return detail(StatusCode::INTERNAL_SERVER_ERROR, "The add-on was removed, but its key could not be erased from secrets.json");
            }
            Json(serde_json::json!({"message": "ok"})).into_response()
        }
        Ok(false) => envelope::not_found("Addon not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

// ── Proxy Handlers ────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct SearchParams {
    pub q: String,
    pub limit: Option<u32>,
}

/// GET /api/addons/{addon_id}/search — search an addon.
pub async fn addon_search(
    State(state): State<Arc<AppState>>,
    Path(addon_id): Path<String>,
    Query(params): Query<SearchParams>,
) -> Response {
    let conn = state.conn.lock().await;
    let (addon, manifest) = match get_addon_checked(&conn, &addon_id) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    drop(conn);

    let call = Call::Search { q: &params.q, limit: params.limit.unwrap_or(20) };
    let raw = match proxy_request(&state, &addon, &manifest, call).await {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    found_tracks(&state, &raw, &addon_id).await
}

#[derive(Deserialize)]
pub struct SimilarTo {
    /// What the source calls a song.
    id: Option<String>,
    /// A song of the library instead, whatever it plays from.
    song: Option<i64>,
}

/// GET /api/addons/{addon_id}/similar?id= or ?song= — songs of a source Aurora brings along that go well after this one.
pub async fn similar(State(state): State<Arc<AppState>>, Path(addon_id): Path<String>, Query(to): Query<SimilarTo>) -> Response {
    let found = get_addon_checked(&*state.conn.lock().await, &addon_id);
    let (addon, manifest) = match found {
        Ok(found) => found,
        Err(resp) => return resp,
    };
    let id = match (to.id, to.song) {
        (Some(id), _) => id,
        (None, Some(song_id)) => match place_there(&state, &addon, song_id).await {
            Ok(there) => there.id,
            Err(resp) => return *resp,
        },
        (None, None) => return detail(StatusCode::BAD_REQUEST, "To which song?"),
    };
    match proxy_request(&state, &addon, &manifest, Call::Similar { id: &id }).await {
        Ok(raw) => found_tracks(&state, &raw, &addon_id).await,
        Err(resp) => *resp,
    }
}

/// The answer to the window, in which a track that is in the library already has its `song_id`.
async fn found_tracks(state: &AppState, raw: &Value, addon_id: &str) -> Response {
    let mut answer = normalize_search_response(raw, addon_id);
    if let Some(tracks) = answer["data"]["tracks"].as_array_mut() {
        let ids: Vec<&str> = tracks.iter().filter_map(|t| t["id"].as_str()).collect();
        let saved = aurora_core::db::queries::saved_tracks(&*state.conn.lock().await, addon_id, &ids).unwrap_or_default();
        for track in tracks.iter_mut() {
            if let Some(song_id) = track["id"].as_str().and_then(|id| saved.get(id)) {
                track["song_id"] = (*song_id).into();
            }
        }
    }
    Json(answer).into_response()
}

/// GET /api/addons/{addon_id}/stream/{external_id} — resolve stream URL.
pub async fn addon_stream(
    State(state): State<Arc<AppState>>,
    Path((addon_id, external_id)): Path<(String, String)>,
) -> Response {
    let conn = state.conn.lock().await;
    let (addon, manifest) = match get_addon_checked(&conn, &addon_id) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    drop(conn);

    let raw = match proxy_request(&state, &addon, &manifest, Call::Stream { id: &external_id, ended: None, ahead: false, opus: false }).await {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    Json(normalize_stream_response(&raw, &addon_id)).into_response()
}

#[derive(Deserialize)]
pub struct LyricsParams {
    pub artist: String,
    pub title: String,
}

/// GET /api/addons/{addon_id}/lyrics — fetch lyrics.
pub async fn addon_lyrics(
    State(state): State<Arc<AppState>>,
    Path(addon_id): Path<String>,
    Query(params): Query<LyricsParams>,
) -> Response {
    let conn = state.conn.lock().await;
    let (addon, manifest) = match get_addon_checked(&conn, &addon_id) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    drop(conn);

    let call = Call::Lyrics { artist: &params.artist, title: &params.title };
    let raw = match proxy_request(&state, &addon, &manifest, call).await {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    Json(normalize_lyrics_response(&raw, &addon_id)).into_response()
}

// ── Save-as-Song + Stream Resolution ──────────────────────────────────

/// POST /api/addons/{addon_id}/save — save an addon track as a song.
pub async fn save_addon_track(
    State(state): State<Arc<AppState>>,
    Path(addon_id): Path<String>,
    Json(body): Json<AddonSaveTrack>,
) -> Response {
    let conn = state.conn.lock().await;
    let (addon, manifest) = match get_addon_checked(&conn, &addon_id) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    drop(conn);

    let source = state.addon_state.sources.at(addon["base_url"].as_str().unwrap_or(""));
    let external_id = body.external_id;
    if source.is_some_and(|s| !s.has_song(&external_id)) {
        return detail(StatusCode::BAD_REQUEST, "Invalid external id");
    }
    let (stream_url, stream_url_expires_at) = if source.is_some() {
        // it knows the address itself when the song is played
        (String::new(), stream_expires_at(&Value::Null, &manifest))
    } else if let Some(url) = body.stream_url {
        (url, stream_expires_at(&Value::Null, &manifest))
    } else {
        let raw = match proxy_request(&state, &addon, &manifest, Call::Stream { id: &external_id, ended: None, ahead: false, opus: false }).await {
            Ok(v) => v,
            Err(resp) => return *resp,
        };
        let answer = payload(&raw, _STREAM_FIELDS);
        let url = answer["url"].as_str().unwrap_or("").to_string();
        if url.is_empty() {
            return (StatusCode::BAD_GATEWAY, Json(serde_json::json!({"detail": "Addon did not return a stream URL"}))).into_response();
        }
        (url, stream_expires_at(answer, &manifest))
    };

    let conn = state.conn.lock().await;
    match aurora_core::db::queries::save_addon_track(
        &conn, &addon_id, &body.title, &body.artist,
        body.album.as_deref(), body.duration, &external_id,
        &stream_url, Some(&stream_url_expires_at), body.artwork_url.as_deref(),
    ) {
        Ok(song_id) => {
            waiting::settle_after_change(&conn);
            if let Some(singers) = source.and_then(|s| s.singers(&external_id)) {
                name_singers(&conn, &addon_id, &external_id, &singers);
            }
            match aurora_core::db::queries::get_song(&conn, song_id) {
                Ok(Some(song)) => envelope::ok(song, "ok").into_response(),
                Ok(None) => envelope::not_found("Song not found after save").into_response(),
                Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
            }
        }
        Err(e) => {
            let msg = e.to_string();
            if msg.contains("duplicate") {
                envelope::conflict("Track already saved").into_response()
            } else {
                (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": msg}))).into_response()
            }
        }
    }
}

#[derive(Deserialize)]
pub struct HeardBody {
    song: AddonSaveTrack,
    #[serde(flatten)]
    played: PlayedBody,
}

/// The id of a song that plays from a source, whether it is in the library or not.
fn id_of(state: &AppState, conn: &aurora_core::rusqlite::Connection, addon_id: &str, song: &AddonSaveTrack) -> Result<i64, Response> {
    use aurora_core::db::queries::{HeardSong, song_heard};
    let (addon, _) = get_addon_checked(conn, addon_id)?;
    let source = state.addon_state.sources.at(addon["base_url"].as_str().unwrap_or(""));
    if source.is_none_or(|s| !s.has_song(&song.external_id)) {
        return Err(detail(StatusCode::BAD_REQUEST, "Invalid external id"));
    }
    let heard = HeardSong {
        title: &song.title,
        artist: &song.artist,
        album: song.album.as_deref(),
        duration: song.duration,
        external_id: &song.external_id,
        artwork_url: song.artwork_url.as_deref(),
    };
    let id = song_heard(conn, addon_id, &heard).map_err(|e| {
        eprintln!("a song that was heard could not be kept: {e}");
        detail(StatusCode::INTERNAL_SERVER_ERROR, "The song could not be written down")
    })?;
    if let Some(singers) = source.and_then(|s| s.singers(&song.external_id)) {
        name_singers(conn, addon_id, &song.external_id, &singers);
    }
    Ok(id)
}

/// POST /api/addons/{addon_id}/known — the id under which a choice for a song is kept that is not in the library.
pub async fn known(State(state): State<Arc<AppState>>, Path(addon_id): Path<String>, Json(song): Json<AddonSaveTrack>) -> Response {
    match id_of(&state, &*state.conn.lock().await, &addon_id, &song) {
        Ok(id) => envelope::ok(serde_json::json!({ "id": id }), "ok").into_response(),
        Err(answer) => answer,
    }
}

/// POST /api/addons/{addon_id}/heard — a listen of a song that plays from a source without being in the library.
pub async fn heard(State(state): State<Arc<AppState>>, Path(addon_id): Path<String>, Json(body): Json<HeardBody>) -> Response {
    if body.played.listened_ms < aurora_core::db::history::MIN_HEARD_MS {
        return detail(StatusCode::UNPROCESSABLE_ENTITY, "Listen below the play threshold");
    }
    let conn = state.conn.lock().await;
    match id_of(&state, &conn, &addon_id, &body.song) {
        Ok(id) => write_down(&state, &conn, id, &body.played),
        Err(answer) => answer,
    }
}

/// The library's songs that were only said to be by the channel go to those who sing them.
fn name_singers(conn: &aurora_core::rusqlite::Connection, addon_id: &str, external_id: &str, singers: &super::sources::Singers) {
    if let Err(e) = sought::by_singers(conn, addon_id, external_id, &singers.channel, &singers.names) {
        eprintln!("Songs: who sings {external_id} could not be written down: {e}");
    }
}

#[derive(Deserialize)]
pub struct SaidToBeBy {
    artist: String,
}

/// POST /api/addons/{addon_id}/singers/{external_id}: who sings a song that plays, where it is only said to be by the
/// channel it was found on. Nobody outside is asked: it came with the address of its sound.
pub async fn singers(
    State(state): State<Arc<AppState>>,
    Path((addon_id, external_id)): Path<(String, String)>,
    Json(SaidToBeBy { artist }): Json<SaidToBeBy>,
) -> Response {
    let conn = state.conn.lock().await;
    let (addon, _) = match get_addon_checked(&conn, &addon_id) {
        Ok(found) => found,
        Err(resp) => return resp,
    };
    let source = state.addon_state.sources.at(addon["base_url"].as_str().unwrap_or(""));
    let Some(singers) = source.and_then(|s| s.singers(&external_id)) else { return envelope::ok(Value::Null, "ok").into_response() };
    name_singers(&conn, &addon_id, &external_id, &singers);
    let other = aurora_core::db::videos::by_channel(&singers.channel, &artist);
    envelope::ok(other.then(|| serde_json::json!({"artist": singers.names.join(", ")})).into(), "ok").into_response()
}

/// A link for a song from its addon, and when it ends. `ended`: the last one, when it does not work any more. `opus` is
/// for a source that comes with Aurora.
async fn fresh_link(
    state: &Arc<AppState>,
    addon_id: &str,
    external_id: &str,
    opus: bool,
    ended: Option<&str>,
) -> Result<(String, String), Box<Response>> {
    let (addon, manifest) = get_addon_checked(&*state.conn.lock().await, addon_id).map_err(Box::new)?;
    let raw = proxy_request(state, &addon, &manifest, Call::Stream { id: external_id, ended, ahead: false, opus }).await?;
    let answer = payload(&raw, _STREAM_FIELDS);
    let url = answer["url"].as_str().unwrap_or("");
    if url.is_empty() {
        return Err(Box::new(detail(StatusCode::BAD_GATEWAY, "Addon did not return a stream URL")));
    }
    Ok((url.to_string(), stream_expires_at(answer, &manifest)))
}

/// GET /api/songs/{song_id}/resolve — resolve playback URL.
pub async fn resolve_stream(
    State(state): State<Arc<AppState>>,
    Path(song_id): Path<i64>,
    req_headers: HeaderMap,
) -> Response {
    let conn = state.conn.lock().await;
    let info = match aurora_core::db::queries::get_song_resolve_info(&conn, song_id) {
        Ok(Some(info)) => info,
        Ok(None) => return envelope::not_found("Song not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    };

    let (file_path, stream_url, stream_url_expires_at, source, external_id) = info;

    // A song of the user's server, or of a source that comes with Aurora, is always playable through the sidecar.
    let built_in = source.strip_prefix("addon:").is_some_and(|id| built_in(&state, &conn, id).is_some());
    if built_in || aurora_core::db::servers::id_of(&source).is_some() {
        let expires = (chrono::Utc::now() + chrono::Duration::hours(1)).to_rfc3339();
        return Json(serde_json::json!({
            "data": {"type": "stream", "url": sidecar_stream_url(&state, &req_headers, song_id), "expires_at": expires},
            "message": "ok",
        })).into_response();
    }

    // 1. Local file
    if let Some(ref path) = file_path {
        return Json(serde_json::json!({
            "data": {"type": "local", "url": path},
            "message": "ok",
        })).into_response();
    }

    // An address may be good for a while yet: switched off or removed, the add-on is left alone at once.
    match source.strip_prefix("addon:").map(|id| is_enabled(&conn, id)) {
        Some(None) => return envelope::not_found("Addon not found").into_response(),
        Some(Some(false)) => return envelope::forbidden("Addon is disabled").into_response(),
        _ => {}
    }

    // 2. Fresh stream URL
    if let (Some(_), Some(expires)) = (&stream_url, &stream_url_expires_at)
        && let Ok(exp) = chrono::DateTime::parse_from_rfc3339(expires)
        && exp > chrono::Utc::now()
    {
        return Json(serde_json::json!({
            "data": {"type": "stream", "url": sidecar_stream_url(&state, &req_headers, song_id), "expires_at": expires},
            "message": "ok",
        })).into_response();
    }

    // 3. Re-resolve via addon
    if !source.starts_with("addon:") {
        return (StatusCode::BAD_REQUEST, Json(serde_json::json!({"detail": "Song has no stream URL and is not from an addon"}))).into_response();
    }

    let addon_id = source.strip_prefix("addon:").unwrap_or("");
    let ext_id = match external_id {
        Some(ref id) => id.clone(),
        None => return (StatusCode::BAD_REQUEST, Json(serde_json::json!({"detail": "Song has no external_id for re-resolution"}))).into_response(),
    };

    drop(conn);
    let (new_url, new_expires) = match fresh_link(&state, addon_id, &ext_id, false, stream_url.as_deref()).await {
        Ok(link) => link,
        Err(resp) => return *resp,
    };

    let conn = state.conn.lock().await;
    // the player is handed the kept address, not this one
    if let Err(e) = aurora_core::db::queries::update_song_stream_url(&conn, song_id, &new_url, &new_expires) {
        return detail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
    }

    Json(serde_json::json!({
        "data": {"type": "stream", "url": sidecar_stream_url(&state, &req_headers, song_id), "expires_at": new_expires, "re-resolved": true},
        "message": "ok",
    })).into_response()
}

// ── Remote stream + artwork proxies (release CSP only allows the sidecar) ──

/// URL of the sidecar's byte proxy for a remote song. The webview CSP only
/// permits media from the sidecar origin, so remote URLs are never handed out.
fn sidecar_stream_url(state: &AppState, headers: &HeaderMap, song_id: i64) -> String {
    let path = format!("/api/songs/{}/remote-stream", song_id);
    // Only a loopback Host is echoed back: the URL carries the token, so a
    // forged Host header must never redirect the client (and token) elsewhere.
    let base = match headers.get(header::HOST).and_then(|h| h.to_str().ok()) {
        Some(host) if is_loopback_host_header(host) => format!("http://{}{}", host, path),
        _ => path,
    };
    match &state.aurora_token {
        Some(t) => format!("{}?token={}", base, t),
        None => base,
    }
}

/// `127.0.0.1[:port]`, `localhost[:port]` or `[::1][:port]`, nothing else.
pub(crate) fn is_loopback_host_header(host: &str) -> bool {
    let (name, port) = match host.rsplit_once(':') {
        Some((n, p)) if !n.ends_with(':') && (n.starts_with('[') == n.ends_with(']')) => (n, Some(p)),
        _ => (host, None),
    };
    let port_ok = port.is_none_or(|p| !p.is_empty() && p.len() <= 5 && p.bytes().all(|b| b.is_ascii_digit()));
    port_ok && matches!(name, "127.0.0.1" | "localhost" | "[::1]")
}

#[cfg(test)]
mod host_header_tests {
    use super::is_loopback_host_header;

    #[test]
    fn only_loopback_hosts_are_echoed() {
        for ok in ["127.0.0.1:8001", "localhost:5", "[::1]:8001", "127.0.0.1", "localhost"] {
            assert!(is_loopback_host_header(ok), "{ok}");
        }
        for bad in ["evil.com", "evil.com:8001", "127.0.0.1.evil.com:80", "127.0.0.1:80@evil", "127.0.0.1:x", "[::1", "::1", "localhost:", "127.0.0.1:123456"] {
            assert!(!is_loopback_host_header(bad), "{bad}");
        }
    }
}

fn detail(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(serde_json::json!({"detail": msg.into()}))).into_response()
}

fn is_media_content_type(ct: &str) -> bool {
    let ct = ct.trim().to_ascii_lowercase();
    ct.starts_with("audio/")
        || ct.starts_with("video/")
        || ct.starts_with("application/octet-stream")
        || ct.starts_with("application/ogg")
        || ct.starts_with("binary/octet-stream")
}

/// Why a song's link gave no audio.
struct Refused {
    why: Refusal,
    /// The link does not work, as opposed to one that must not be opened.
    ended: bool,
}

/// The audio behind a song's link, SSRF-checked on every hop.
async fn open_link(
    addons: &AddonState,
    owner: Option<&Owner>,
    url: &str,
    range: Option<&str>,
) -> Result<reqwest::Response, Refused> {
    let ended = |message: String| Refused { why: (StatusCode::BAD_GATEWAY, message), ended: true };
    let resp = safe_get_ranged(&addons.stream, owner, url, None, u64::MAX, range, None)
        .await
        .map_err(|why| Refused { ended: why.0 == StatusCode::BAD_GATEWAY, why })?;
    let status = resp.status();
    if status != StatusCode::OK && status != StatusCode::PARTIAL_CONTENT {
        let mut refused = ended(format!("Upstream returned {}", status.as_u16()));
        refused.ended = status != StatusCode::RANGE_NOT_SATISFIABLE;
        return Err(refused);
    }
    if !is_media_content_type(content_type(&resp)) {
        return Err(ended("Upstream is not an audio stream".to_string()));
    }
    Ok(resp)
}

fn content_type(resp: &reqwest::Response) -> &str {
    resp.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("application/octet-stream")
}

/// What the player says about itself. One that says nothing gets what plays everywhere.
#[derive(Deserialize)]
pub struct Player {
    #[serde(default)]
    opus: bool,
}

/// GET /api/songs/{song_id}/remote-stream — proxy the song's stored remote
/// stream URL (SSRF-checked on every hop) with HTTP Range pass-through.
pub async fn song_remote_stream(
    State(state): State<Arc<AppState>>,
    Path(song_id): Path<i64>,
    Query(player): Query<Player>,
    req_headers: HeaderMap,
) -> Response {
    let conn = state.conn.lock().await;
    let info = match aurora_core::db::queries::get_song_resolve_info(&conn, song_id) {
        Ok(Some(info)) => info,
        Ok(None) => return envelope::not_found("Song not found").into_response(),
        Err(e) => return detail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };
    let (file_path, stream_url, _, source, external_id) = info;
    let range = req_headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    if let (Some(server_id), Some(external_id)) = (aurora_core::db::servers::id_of(&source), &external_id) {
        drop(conn);
        if let Some((path, facts)) = crate::kept::copy_of(&state, song_id, false).await {
            return super::songs::serve_audio(&path, facts, &req_headers).await;
        }
        let answer = super::servers::stream(&state, server_id, external_id, range).await;
        // the server cannot be reached or does not let us in: what was kept of an earlier version is better than nothing
        if (answer.status().is_server_error() || answer.status() == StatusCode::CONFLICT)
            && let Some((path, facts)) = crate::kept::copy_of(&state, song_id, true).await
        {
            return super::songs::serve_audio(&path, facts, &req_headers).await;
        }
        return answer;
    }
    if source.strip_prefix("addon:").is_some_and(|id| is_enabled(&conn, id) != Some(true)) {
        return detail(StatusCode::BAD_REQUEST, "Addon is switched off or removed");
    }
    if let Some(addon) = source.strip_prefix("addon:").and_then(|id| built_in(&state, &conn, id)) {
        drop(conn);
        let song = match song_there(&state, &addon, song_id, When::Now).await {
            Ok(song) => song,
            Err(resp) => return *resp,
        };
        let resp = play_source(&state, &addon, &song.id, player.opus, range).await;
        forget_gone(&state, song_id, resp.status()).await;
        return resp;
    }
    // Only the song's own addon can vouch for a loopback stream.
    let addon_id = source.strip_prefix("addon:");
    let owner = addon_id.and_then(|id| enabled_owner(&state, &conn, id));
    drop(conn);
    let url = match (file_path, stream_url) {
        (None, Some(u)) if !u.is_empty() => u,
        _ => return envelope::not_found("No remote stream for this song").into_response(),
    };

    let mut renewal = addon_id.zip(external_id).map(|(addon_id, external_id)| Renewal {
        state: state.clone(),
        song_id: Some(song_id),
        addon_id: addon_id.to_string(),
        external_id,
        opus: false,
        ended: url.clone(),
    });
    let resp = match open_link(&state.addon_state, owner.as_ref(), &url, range).await {
        Ok(r) => r,
        Err(refused) => {
            // the player asks for the rest of a song whose link has ended meanwhile
            let known = state.addon_state.heard.of(&song_id.to_string());
            let rest = match (range.and_then(renew::asked_range), known, renewal.take()) {
                (Some((from, last)), Some(file), Some(renewal)) if refused.ended && from > 0 => {
                    let end = last.map_or(file.size, |l| l.saturating_add(1).min(file.size));
                    renewal.go_on(&file, from, end).await
                }
                _ => None,
            };
            match rest {
                Some(r) => r,
                None => return detail(refused.why.0, refused.why.1),
            }
        }
    };
    if let Some(part) = renew::part_of(resp.status().as_u16(), resp.headers()) {
        state.addon_state.heard.keep(song_id.to_string(), part.file);
    }
    pass_on(resp, renewal, false)
}

/// GET /api/addons/{addon_id}/listen/{external_id} — a song of a source Aurora brings along that is not in the
/// library. An add-on would have to be asked for the address with every range the player wants.
pub async fn listen(
    State(state): State<Arc<AppState>>,
    Path((addon_id, external_id)): Path<(String, String)>,
    Query(player): Query<Player>,
    req_headers: HeaderMap,
) -> Response {
    let conn = state.conn.lock().await;
    let addon = match get_addon_checked(&conn, &addon_id) {
        Ok((addon, _)) => addon,
        Err(resp) => return resp,
    };
    drop(conn);
    if state.addon_state.sources.at(addon["base_url"].as_str().unwrap_or("")).is_none() {
        return envelope::not_found("A song of an add-on is played from the library").into_response();
    }
    let range = req_headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    play_source(&state, &addon, &external_id, player.opus, range).await
}

/// Where the source `addon` has a song of the library. One that came with a list is searched for once, and what is found
/// is kept with it.
async fn song_there(state: &AppState, addon: &Value, song_id: i64, when: When) -> Result<Outside, Box<Response>> {
    let failed = |e: anyhow::Error| Box::new(detail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()));
    let gone = |words: &str| Box::new(detail(StatusCode::NOT_FOUND, words));
    let source = state.addon_state.sources.at(addon["base_url"].as_str().unwrap_or("")).ok_or_else(|| gone("Addon not found"))?;
    let known = sought::wanted(&*state.conn.lock().await, song_id).map_err(failed)?;
    let (wanted, there) = known.ok_or_else(|| gone("Song not found"))?;
    if let Some(song) = there {
        return Ok(song);
    }
    let song = source.find(&wanted, when).await;
    if song.as_ref().err().is_none_or(|(status, _)| *status == StatusCode::NOT_FOUND) {
        sought::keep_found(&*state.conn.lock().await, song_id, song.as_ref().ok()).map_err(failed)?;
    }
    song.map_err(|(status, words)| Box::new(detail(status, words)))
}

/// Where the source `addon` has any song of the library. For one that plays from elsewhere nothing is kept.
async fn place_there(state: &AppState, addon: &Value, song_id: i64) -> Result<Outside, Box<Response>> {
    let failed = |e: anyhow::Error| Box::new(detail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()));
    let gone = |words: &str| Box::new(detail(StatusCode::NOT_FOUND, words));
    let conn = state.conn.lock().await;
    let info = aurora_core::db::queries::get_song_resolve_info(&conn, song_id).map_err(failed)?;
    let (.., from, _) = info.ok_or_else(|| gone("Song not found"))?;
    if from.strip_prefix("addon:") == addon["id"].as_str() {
        drop(conn);
        return song_there(state, addon, song_id, When::Now).await;
    }
    let (wanted, _) = sought::wanted(&conn, song_id).map_err(failed)?.ok_or_else(|| gone("Song not found"))?;
    drop(conn);
    let source = state.addon_state.sources.at(addon["base_url"].as_str().unwrap_or("")).ok_or_else(|| gone("Addon not found"))?;
    source.find(&wanted, When::Now).await.map_err(|(status, words)| Box::new(detail(status, words)))
}

/// A song that is gone from its source is searched for anew the next time.
async fn forget_gone(state: &AppState, song_id: i64, answer: StatusCode) {
    if answer != StatusCode::NOT_FOUND {
        return;
    }
    if let Err(e) = sought::forget_found(&*state.conn.lock().await, song_id) {
        eprintln!("Songs: one that is gone from its source is still said to be there: {e}");
    }
}

/// POST /api/songs/{song_id}/ahead — a song of the library that a source Aurora brings along plays comes next: what it
/// takes to find its sound is done now, and it is fetched once the one that plays is there.
pub async fn song_ahead(
    State(state): State<Arc<AppState>>,
    Path(song_id): Path<i64>,
    Query(Player { opus }): Query<Player>,
) -> Response {
    let source = match aurora_core::db::queries::get_song_resolve_info(&*state.conn.lock().await, song_id) {
        Ok(Some((.., source, _))) => source,
        Ok(None) => return envelope::not_found("Song not found").into_response(),
        Err(e) => return detail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };
    let Some(addon_id) = source.strip_prefix("addon:") else {
        return envelope::not_found("This song is not from an add-on").into_response();
    };
    let found = get_addon_checked(&*state.conn.lock().await, addon_id);
    let (addon, manifest) = match found {
        Ok(found) => found,
        Err(resp) => return resp,
    };
    let song = match song_there(&state, &addon, song_id, When::Ahead).await {
        Ok(song) => song,
        Err(resp) => return *resp,
    };
    match come_next(&state, &addon, &manifest, &song.id, opus).await {
        Ok(()) => envelope::ok(serde_json::json!({"cover": song.cover}), "ok").into_response(),
        Err(resp) => {
            forget_gone(&state, song_id, resp.status()).await;
            *resp
        }
    }
}

/// POST /api/addons/{addon_id}/ahead/{external_id} — the same for a song that is not in the library.
pub async fn ahead(
    State(state): State<Arc<AppState>>,
    Path((addon_id, external_id)): Path<(String, String)>,
    Query(Player { opus }): Query<Player>,
) -> Response {
    let found = get_addon_checked(&*state.conn.lock().await, &addon_id);
    let (addon, manifest) = match found {
        Ok(found) => found,
        Err(resp) => return resp,
    };
    if state.addon_state.sources.at(addon["base_url"].as_str().unwrap_or("")).is_none() {
        return envelope::not_found("An add-on is asked when its song plays").into_response();
    }
    match come_next(&state, &addon, &manifest, &external_id, opus).await {
        Ok(()) => envelope::ok(Value::Null, "ok").into_response(),
        Err(resp) => *resp,
    }
}

async fn come_next(state: &Arc<AppState>, addon: &Value, manifest: &Value, external_id: &str, opus: bool) -> Result<(), Box<Response>> {
    let addon_id = addon["id"].as_str().unwrap_or("");
    if !played::has(state, addon_id, external_id, opus) {
        proxy_request(state, addon, manifest, Call::Stream { id: external_id, ended: None, ahead: true, opus }).await?;
    }
    state.addon_state.held.come_next(state, addon_id, external_id, opus);
    Ok(())
}

/// The row of `addon_id` when it is a source Aurora brings along.
fn built_in(state: &AppState, conn: &aurora_core::rusqlite::Connection, addon_id: &str) -> Option<Value> {
    let addon = aurora_core::db::queries::get_addon(conn, addon_id).ok().flatten()?;
    state.addon_state.sources.at(addon["base_url"].as_str()?).is_some().then_some(addon)
}

/// The sound of a source's song, in the library or not: from memory, or as its host sends it where it cannot be held.
async fn play_source(state: &Arc<AppState>, addon: &Value, external_id: &str, opus: bool, range: Option<&str>) -> Response {
    match held::answer(state, addon["id"].as_str().unwrap_or(""), external_id, opus, range).await {
        Some(answer) => answer,
        None => pass_source(state, addon, external_id, opus, range).await,
    }
}

/// As its host sends it. The source is asked once more when the address it knew has ended.
async fn pass_source(state: &Arc<AppState>, addon: &Value, external_id: &str, opus: bool, range: Option<&str>) -> Response {
    let addon_id = addon["id"].as_str().unwrap_or("");
    let song = held::heard_as(addon_id, external_id, opus);
    let owner = owner_of(state, addon);
    let mut ended: Option<String> = None;
    loop {
        let url = match fresh_link(state, addon_id, external_id, opus, ended.as_deref()).await {
            Ok((url, _)) => url,
            Err(resp) => return *resp,
        };
        // a request for a whole file, without a range, is answered very slowly by some hosts
        match open_link(&state.addon_state, owner.as_ref(), &url, Some(range.unwrap_or("bytes=0-"))).await {
            Ok(resp) => {
                let part = renew::part_of(resp.status().as_u16(), resp.headers());
                if let Some(part) = part {
                    // the player holds the beginning of another file
                    if part.start > 0 && state.addon_state.heard.of(&song).is_some_and(|known| known != part.file) {
                        return detail(StatusCode::BAD_GATEWAY, "The song is another file now");
                    }
                    state.addon_state.heard.keep(song, part.file);
                }
                let renewal = Renewal {
                    state: state.clone(),
                    song_id: None,
                    addon_id: addon_id.to_string(),
                    external_id: external_id.to_string(),
                    opus,
                    ended: url,
                };
                return pass_on(resp, Some(renewal), range.is_none());
            }
            Err(refused) if refused.ended && ended.is_none() => ended = Some(url),
            Err(refused) if refused.ended => {
                let source = state.addon_state.sources.at(addon["base_url"].as_str().unwrap_or(""));
                return source.map_or(detail(refused.why.0, refused.why.1), |s| {
                    let (status, words) = s.refused();
                    detail(status, words)
                });
            }
            Err(refused) => return detail(refused.why.0, refused.why.1),
        }
    }
}

/// GET /api/addons/{addon_id}/levels/{external_id} — as those of a song in the library, for one that is not.
pub async fn levels(State(state): State<Arc<AppState>>, Path((addon_id, external_id)): Path<(String, String)>) -> Response {
    let conn = state.conn.lock().await;
    if built_in(&state, &conn, &addon_id).is_none() {
        return envelope::not_found("No levels available").into_response();
    }
    drop(conn);
    held_levels(&state, &addon_id, &external_id)
}

fn held_levels(state: &AppState, addon_id: &str, external_id: &str) -> Response {
    match state.addon_state.held.levels(addon_id, external_id) {
        Some((levels, whole)) => levels_answer(&levels, whole),
        None => envelope::not_found("No levels available").into_response(),
    }
}

/// The source and the id there of a song in the library whose sound is held while it plays. Without an id it is still
/// looked for.
pub(super) fn held_song(state: &AppState, conn: &aurora_core::rusqlite::Connection, song_id: i64) -> Option<(String, Option<String>)> {
    let (_, _, _, source, external_id) = aurora_core::db::queries::get_song_resolve_info(conn, song_id).ok()??;
    let addon_id = source.strip_prefix("addon:")?;
    built_in(state, conn, addon_id)?;
    Some((addon_id.to_string(), external_id))
}

/// As far as the levels of such a song are known.
pub(super) fn levels_of(state: &AppState, (addon_id, there): &(String, Option<String>)) -> Response {
    there.as_ref().map_or_else(|| levels_answer(&[], false), |id| held_levels(state, addon_id, id))
}

/// Its bars, or none while it is not all there.
pub(super) async fn waveform_of(state: &AppState, (addon_id, there): &(String, Option<String>)) -> Vec<f32> {
    let Some(sound) = there.as_ref().and_then(|id| state.addon_state.held.whole(addon_id, id)) else { return vec![] };
    let made = tokio::task::spawn_blocking(move || aurora_core::scanner::waveforms::of_bytes(sound));
    made.await.ok().flatten().unwrap_or_default()
}

/// The audio to the player, and on under a new link when this one breaks off.
///
/// `whole`: the player asked for no part of it.
fn pass_on(resp: reqwest::Response, mut renewal: Option<Renewal>, whole: bool) -> Response {
    let part = renew::part_of(resp.status().as_u16(), resp.headers());
    let whole = whole && part.as_ref().is_some_and(|p| p.start == 0 && p.end == p.file.size);
    let status = if whole { StatusCode::OK } else { resp.status() };

    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, content_type(&resp))
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    for name in [header::CONTENT_LENGTH, header::CONTENT_RANGE, header::ACCEPT_RANGES, header::ETAG, header::LAST_MODIFIED] {
        if let Some(v) = resp.headers().get(&name).filter(|_| !(whole && name == header::CONTENT_RANGE)) {
            builder = builder.header(name, v.clone());
        }
    }
    let mut resp = resp;
    let mut at = part.as_ref().map_or(0, |p| p.start);
    let body = Body::from_stream(async_stream::stream! {
        loop {
            let broke_off = match resp.chunk().await {
                Ok(Some(chunk)) => {
                    at += chunk.len() as u64;
                    yield Ok::<_, std::io::Error>(chunk);
                    continue;
                }
                Ok(None) => break,
                Err(e) => e.without_url().to_string(),
            };
            let rest = match (&part, renewal.take()) {
                (Some(part), Some(renewal)) if at > 0 && at < part.end => renewal.go_on(&part.file, at, part.end).await,
                _ => None,
            };
            match rest {
                Some(r) => resp = r,
                None => {
                    yield Err(std::io::Error::other(broke_off));
                    break;
                }
            }
        }
    });
    builder.body(body).unwrap_or_else(|_| detail(StatusCode::INTERNAL_SERVER_ERROR, "response build failed"))
}

const _MAX_ARTWORK_BYTES: u64 = 5 * 1024 * 1024;

#[derive(Deserialize)]
pub struct ArtworkParams {
    pub url: String,
    /// The addon that supplied `url`. Only needed for loopback artwork.
    pub addon: Option<String>,
    /// 480 for the large pictures.
    pub size: Option<u32>,
}

/// The largest cover there is.
async fn fetch_large_cover(addons: &AddonState, owner: Option<&Owner>, url: &str) -> Result<(String, Vec<u8>), (StatusCode, String)> {
    if let Some(larger) = crate::routes::sources::youtube::larger_cover(url)
        && let Ok(cover) = fetch_cover(addons, owner, larger).await
    {
        return Ok(cover);
    }
    fetch_cover(addons, owner, url).await
}

/// A cover's kind and bytes.
async fn fetch_cover(addons: &AddonState, owner: Option<&Owner>, url: &str) -> Result<(String, Vec<u8>), (StatusCode, String)> {
    let resp = safe_get(&addons.http, owner, url, None, _MAX_ARTWORK_BYTES).await?;
    if !resp.status().is_success() {
        return Err((StatusCode::BAD_GATEWAY, format!("Upstream returned {}", resp.status().as_u16())));
    }
    let ct = content_type(&resp).split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    // SVG can carry script, so only raster image types are proxied.
    if !ct.starts_with("image/") || ct.starts_with("image/svg") {
        return Err((StatusCode::BAD_GATEWAY, "Upstream is not a supported image".to_string()));
    }
    Ok((ct, read_body_capped(resp, _MAX_ARTWORK_BYTES).await?))
}

/// GET /api/addons/artwork?url=<encoded>&addon=<id> — fetch addon artwork (http/https,
/// SSRF-checked, image/* only, 5 MB cap) so the webview never loads it directly.
pub async fn addon_artwork(
    State(state): State<Arc<AppState>>,
    Query(params): Query<ArtworkParams>,
) -> Response {
    // Loopback artwork must sit on the origin of the addon that supplied it;
    // redirects are held to that same origin.
    let owner = match &params.addon {
        Some(id) => enabled_owner(&state, &*state.conn.lock().await, id),
        None => None,
    };
    let (ct, body) = match played::picture(&state, &params.url).await {
        Some((kind, bytes)) => (kind.to_string(), bytes),
        None => {
            let large = params.size.is_some_and(|size| size > 160);
            let cover = if large {
                fetch_large_cover(&state.addon_state, owner.as_ref(), &params.url).await
            } else {
                fetch_cover(&state.addon_state, owner.as_ref(), &params.url).await
            };
            match cover {
                Ok(cover) => cover,
                Err((status, message)) => return detail(status, message),
            }
        }
    };
    let mut out = Response::new(Body::from(body));
    let h = out.headers_mut();
    if let Ok(v) = HeaderValue::from_str(&ct) {
        h.insert(header::CONTENT_TYPE, v);
    }
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=3600"));
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extra_blocked_ranges() {
        for ip in [
            "192.0.2.1", "198.51.100.7", "203.0.113.200", "198.18.0.1", "198.19.255.254",
            "240.0.0.1", "2001:db8::1", "fc00::1", "fd12::1", "fe80::1", "::ffff:192.0.2.1",
        ] {
            assert!(is_blocked_ip(ip.parse().unwrap()), "should block {ip}");
        }
        for ip in ["8.8.8.8", "198.17.0.1", "198.20.0.1", "203.0.114.1", "2606:4700::1111"] {
            assert!(!is_blocked_ip(ip.parse().unwrap()), "should allow {ip}");
        }
    }

    #[tokio::test]
    async fn ssrf_rejects_new_literals() {
        for u in [
            "https://192.0.2.5/x", "https://198.51.100.1/", "https://203.0.113.9/",
            "https://198.18.1.1/", "https://[2001:db8::1]/", "https://[fc00::1]/",
            "https://[fe80::1]/", "https://240.0.0.1/",
        ] {
            let e = validate_url_for_ssrf(u, None).await.unwrap_err();
            assert_eq!(e.0, StatusCode::BAD_REQUEST, "{u}");
        }
    }

    #[tokio::test]
    async fn loopback_is_allowed_only_for_the_owning_origin() {
        for u in ["http://[::1]:8000/manifest.json", "http://127.0.0.1:8000/", "http://localhost:8000/", "https://localhost/"] {
            let owner = Owner::new(u, false, None).unwrap();
            assert_eq!(validate_url_for_ssrf(u, Some(&owner)).await, Ok(Place::Loopback), "{u}");
            assert!(validate_url_for_ssrf(u, None).await.is_err(), "{u}");
        }
        let owner = Owner::new("http://127.0.0.1:8000", false, None).unwrap();
        for u in ["http://127.0.0.1:8001/", "http://localhost:8000/", "http://[::1]:8000/", "http://[::2]/", "http://127.0.0.2:8000/"] {
            assert!(validate_url_for_ssrf(u, Some(&owner)).await.is_err(), "{u}");
        }
    }

    #[tokio::test]
    async fn redirect_from_remote_to_loopback_is_refused() {
        let owner = Owner::new("http://127.0.0.1:8000", false, None).unwrap();
        let target = "http://127.0.0.1:8000/x";
        assert_eq!(check_hop(target, Some(&owner), None).await, Ok(Place::Loopback));
        assert_eq!(check_hop(target, Some(&owner), Some(Place::Loopback)).await, Ok(Place::Loopback));
        assert!(check_hop(target, Some(&owner), Some(Place::Remote)).await.is_err());
    }

    #[tokio::test]
    async fn redirect_from_https_to_http_or_into_the_home_is_refused() {
        for target in ["http://shelf.example/x", "http://8.8.8.8/x", "https://192.168.1.1/x", "http://192.168.1.1/x"] {
            assert!(check_hop(target, None, Some(Place::Remote)).await.is_err(), "{target}");
        }
    }

    #[tokio::test]
    async fn only_the_loopback_client_resolves_localhost() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://localhost:{}/", listener.local_addr().unwrap().port());
        drop(listener);
        let clients = AddonState::new().http;
        let strict = format!("{:?}", clients.remote.now().unwrap().get(&url).send().await.unwrap_err());
        assert!(strict.contains("SSRF blocked"), "{strict}");
        // Nothing listens any more, so this fails at connect, not at resolve.
        let local = format!("{:?}", clients.loopback.get(&url).send().await.unwrap_err());
        assert!(!local.contains("SSRF blocked"), "{local}");
    }

    #[tokio::test]
    async fn resolved_loopback_name_is_rejected_by_vetting() {
        // The vetting step itself has no allow-list: localhost -> 127.0.0.1 is refused.
        assert!(resolve_and_vet("localhost").await.is_err());
        assert!(validate_url_for_ssrf("https://no-such-host.invalid/", None).await.is_err());
    }

    #[test]
    fn stream_path_is_one_encoded_segment() {
        assert_eq!(upstream_stream_path("abc-1_2.mp3").unwrap(), "/stream/abc-1_2.mp3");
        assert_eq!(upstream_stream_path("../admin").unwrap(), "/stream/..%2Fadmin");
        assert_eq!(upstream_stream_path("a?x=1#f").unwrap(), "/stream/a%3Fx%3D1%23f");
        assert_eq!(upstream_stream_path("a b%").unwrap(), "/stream/a%20b%25");
        assert_eq!(upstream_stream_path("é").unwrap(), "/stream/%C3%A9");
        assert!(upstream_stream_path("..").is_err());
        assert!(upstream_stream_path(".").is_err());
        assert!(upstream_stream_path("").is_err());
        // The URL parser keeps it a single segment.
        let u = url::Url::parse(&format!("https://h.example{}", upstream_stream_path("../x?y").unwrap())).unwrap();
        assert_eq!(u.path(), "/stream/..%2Fx%3Fy");
        assert_eq!(u.query(), None);
    }

    #[test]
    fn manifest_without_types_is_accepted() {
        let mut m = serde_json::json!({"id": "a", "name": "A", "version": "1", "resources": ["search"]});
        assert_eq!(validate_manifest(&m), Ok(()));
        m["types"] = serde_json::json!(["video"]);
        assert_eq!(validate_manifest(&m).unwrap_err().0, StatusCode::UNPROCESSABLE_ENTITY);
    }
}
