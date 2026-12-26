//! Addons router — ported from the Python backend.
//!
//! CRUD + proxy endpoints for music addon protocol.
//! SSRF two-layer defense, rate limiter, circuit breaker.

#![allow(clippy::collapsible_if)]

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
use crate::AppState;
use super::envelope;

// ── Constants ─────────────────────────────────────────────────────────

const _MAX_REDIRECTS: usize = 3;
const _MAX_BODY_MANIFEST: u64 = 1024 * 1024; // 1 MB
const _MAX_BODY_PROXY: u64 = 4 * 1024 * 1024;    // 4 MB
const _COOLDOWN_SECONDS: i64 = 300; // 5 min
const _FAIL_THRESHOLD: i64 = 3;
const _LOCALHOST_HOSTNAMES: &[&str] = &["localhost", "127.0.0.1", "::1"];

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

/// True for the loopback hosts the dev allow-list permits. IPv6 literals are
/// matched on the parsed address, so `[::1]` (the form the url crate yields)
/// is recognised.
fn is_allowed_loopback(host: &url::Host<&str>) -> bool {
    match host {
        url::Host::Domain(d) => _LOCALHOST_HOSTNAMES.contains(d),
        url::Host::Ipv4(ip) => *ip == Ipv4Addr::LOCALHOST,
        url::Host::Ipv6(ip) => ip.is_loopback() && ip.to_string() == "::1",
    }
}

/// The loopback address an addon was registered with. Addons are third party,
/// so this is the only thing on this machine their URLs may reach.
#[derive(Debug, Clone, PartialEq, Eq)]
struct LoopbackOrigin {
    host: url::Host<String>,
    port: u16,
}

/// The origin of `url` when it names a loopback host, else `None`.
fn loopback_origin(url: &str) -> Option<LoopbackOrigin> {
    let parsed = url::Url::parse(url).ok()?;
    let host = parsed.host()?;
    if !is_allowed_loopback(&host) {
        return None;
    }
    Some(LoopbackOrigin { host: host.to_owned(), port: parsed.port_or_known_default()? })
}

/// reqwest DNS resolver that blocks private/resolved IPs.
/// Implements the connect-time anti-rebinding defense (F2).
struct SsrfResolver {
    /// Only set on the clients used for an addon's own loopback origin.
    allow_localhost: bool,
}

impl reqwest::dns::Resolve for SsrfResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let allow_localhost = self.allow_localhost;
        Box::pin(async move {
            let host = name.as_str().to_string();
            if allow_localhost && _LOCALHOST_HOSTNAMES.contains(&host.as_str()) {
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

/// A client for remote hosts and one for an addon's own loopback origin, so a
/// strict connection can never resolve or reuse a path to this machine.
struct Clients {
    remote: reqwest::Client,
    loopback: reqwest::Client,
}

impl Clients {
    fn new(configure: fn(reqwest::ClientBuilder) -> reqwest::ClientBuilder) -> Self {
        let build = |allow_localhost| {
            let builder = reqwest::Client::builder()
                .dns_resolver(Arc::new(SsrfResolver { allow_localhost }))
                .redirect(reqwest::redirect::Policy::none()) // F1: manual redirect loop
                .connect_timeout(Duration::from_secs(10))
                .pool_max_idle_per_host(5);
            configure(builder).build().expect("failed to build SSRF-safe HTTP client")
        };
        Self { remote: build(false), loopback: build(true) }
    }
}

/// Addon-specific state — HTTP clients + rate limiters.
pub struct AddonState {
    http: Clients,
    /// Same SSRF guards as `http` but no overall timeout, so long audio
    /// bodies are not cut off (only connect and per-read timeouts apply).
    stream: Clients,
    pub rate_limiters: Mutex<HashMap<String, TokenBucket>>,
}

impl AddonState {
    pub fn new() -> Self {
        Self {
            http: Clients::new(|b| b.timeout(Duration::from_secs(30))),
            stream: Clients::new(|b| b.read_timeout(Duration::from_secs(30))),
            rate_limiters: Mutex::new(HashMap::new()),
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
/// whether the URL is on loopback. Loopback is refused unless it is exactly
/// `owner`, the origin the requesting addon was registered with.
async fn validate_url_for_ssrf(
    url: &str,
    owner: Option<&LoopbackOrigin>,
) -> Result<bool, (StatusCode, String)> {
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

    if scheme == "http" && !loopback {
        return Err((
            StatusCode::BAD_REQUEST,
            "HTTP is only allowed for localhost; use HTTPS for remote addons".to_string(),
        ));
    }

    if loopback {
        if owner.is_none() || loopback_origin(url).as_ref() != owner {
            return Err((
                StatusCode::BAD_REQUEST,
                "Loopback URLs are only allowed for the local addon that owns them".to_string(),
            ));
        }
        return Ok(true);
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
        url::Host::Domain(d) => {
            resolve_and_vet(d).await.map_err(|m| (StatusCode::BAD_REQUEST, m))?;
        }
    }

    Ok(false)
}

/// Validate one request of a redirect chain. `from_loopback` describes the hop
/// that redirected here (`None` for the first request).
async fn check_hop(
    url: &str,
    owner: Option<&LoopbackOrigin>,
    from_loopback: Option<bool>,
) -> Result<bool, (StatusCode, String)> {
    let loopback = validate_url_for_ssrf(url, owner).await?;
    if loopback && from_loopback == Some(false) {
        return Err((
            StatusCode::BAD_REQUEST,
            "Redirect from a remote host to loopback refused".to_string(),
        ));
    }
    Ok(loopback)
}

// ── Safe Fetch with Redirect + Size Cap ───────────────────────────────

/// Read the response body with a running byte count, aborting past max_bytes.
/// Mirrors Python's chunked read + abort (addons.py:140-147).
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
    owner: Option<&LoopbackOrigin>,
    url: &str,
    params: Option<&[(&str, &str)]>,
    max_body_bytes: u64,
) -> Result<reqwest::Response, (StatusCode, String)> {
    safe_get_ranged(clients, owner, url, params, max_body_bytes, None).await
}

/// `safe_get` with an optional `Range` header forwarded on every hop.
async fn safe_get_ranged(
    clients: &Clients,
    owner: Option<&LoopbackOrigin>,
    url: &str,
    params: Option<&[(&str, &str)]>,
    max_body_bytes: u64,
    range: Option<&str>,
) -> Result<reqwest::Response, (StatusCode, String)> {
    let mut current_url = url.to_string();
    let mut current_params = params;
    let mut from_loopback = None;

    for _hop in 0..=_MAX_REDIRECTS {
        let loopback = check_hop(&current_url, owner, from_loopback).await?;
        from_loopback = Some(loopback);
        let client = if loopback { &clients.loopback } else { &clients.remote };

        let mut req = client.get(&current_url);
        if let Some(r) = range {
            req = req.header(reqwest::header::RANGE, r);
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
        if let Some(cl) = resp.headers().get("content-length") {
            if let Ok(size) = cl.to_str().unwrap_or("0").parse::<u64>() {
                if size > max_body_bytes {
                    return Err((
                        StatusCode::BAD_GATEWAY,
                        format!("Addon response too large ({} bytes, max {})", size, max_body_bytes),
                    ));
                }
            }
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
pub(crate) async fn fetch_public(state: &AddonState, url: &str, range: Option<&str>) -> Option<reqwest::Response> {
    safe_get_ranged(&state.stream, None, url, None, u64::MAX, range).await.ok()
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

/// The loopback origin `addon_id` may reach: the one it was registered with,
/// and only while it is enabled.
fn enabled_loopback_owner(
    conn: &aurora_core::rusqlite::Connection,
    addon_id: &str,
) -> Option<LoopbackOrigin> {
    let addon = aurora_core::db::queries::get_addon(conn, addon_id).ok().flatten()?;
    if !addon["enabled"].as_bool().unwrap_or(false) {
        return None;
    }
    addon["base_url"].as_str().and_then(loopback_origin)
}

// ── Helper: Get Addon + Pre-Flight Checks ─────────────────────────────

#[allow(clippy::result_large_err)]
fn get_addon_checked(
    conn: &aurora_core::rusqlite::Connection,
    addon_id: &str,
) -> Result<(Value, String, Value), Response> {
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

    let base_url = addon["base_url"].as_str().unwrap_or("").to_string();
    let manifest: Value = serde_json::from_str(&manifest_str)
        .unwrap_or(Value::Object(serde_json::Map::new()));

    Ok((addon, base_url, manifest))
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

#[allow(clippy::result_large_err)]
fn stream_path_or_response(external_id: &str) -> Result<String, Response> {
    upstream_stream_path(external_id)
        .map_err(|(s, m)| (s, Json(serde_json::json!({"detail": m}))).into_response())
}

// ── Proxy Request ─────────────────────────────────────────────────────

async fn proxy_request(
    state: &Arc<AppState>,
    addon_id: &str,
    base_url: &str,
    manifest: &Value,
    path: &str,
    params: Option<&[(&str, &str)]>,
) -> Result<Value, Box<Response>> {
    let url = format!("{}{}", base_url, path);

    let owner = loopback_origin(base_url);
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
    owner: Option<&LoopbackOrigin>,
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

    // Registering a loopback addon is what grants it its own origin.
    let owner = loopback_origin(&base_url);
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
        Ok(addons) => envelope::ok(Value::Array(addons), "ok").into_response(),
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
        Ok(true) => Json(serde_json::json!({"message": "ok"})).into_response(),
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
    match aurora_core::db::queries::delete_addon(&conn, &addon_id) {
        Ok(true) => Json(serde_json::json!({"message": "ok"})).into_response(),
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
    let (_addon, base_url, manifest) = match get_addon_checked(&conn, &addon_id) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    drop(conn);

    let limit = params.limit.unwrap_or(20);
    let q = params.q.clone();
    let query_params = [("q", q.as_str()), ("limit", &limit.to_string())];

    let raw = match proxy_request(&state, &addon_id, &base_url, &manifest, "/search", Some(&query_params)).await {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    Json(normalize_search_response(&raw, &addon_id)).into_response()
}

/// GET /api/addons/{addon_id}/stream/{external_id} — resolve stream URL.
pub async fn addon_stream(
    State(state): State<Arc<AppState>>,
    Path((addon_id, external_id)): Path<(String, String)>,
) -> Response {
    let conn = state.conn.lock().await;
    let (_addon, base_url, manifest) = match get_addon_checked(&conn, &addon_id) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    drop(conn);

    let path = match stream_path_or_response(&external_id) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    let raw = match proxy_request(&state, &addon_id, &base_url, &manifest, &path, None).await {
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
    let (_addon, base_url, manifest) = match get_addon_checked(&conn, &addon_id) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    drop(conn);

    let query_params = [("artist", params.artist.as_str()), ("title", params.title.as_str())];
    let raw = match proxy_request(&state, &addon_id, &base_url, &manifest, "/lyrics", Some(&query_params)).await {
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
    let (_addon, base_url, manifest) = match get_addon_checked(&conn, &addon_id) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    drop(conn);

    let (stream_url, stream_url_expires_at) = if let Some(url) = body.stream_url {
        (url, stream_expires_at(&Value::Null, &manifest))
    } else {
        let path = match stream_path_or_response(&body.external_id) {
            Ok(p) => p,
            Err(resp) => return resp,
        };
        let raw = match proxy_request(&state, &addon_id, &base_url, &manifest, &path, None).await {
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
        body.album.as_deref(), body.duration, &body.external_id,
        &stream_url, Some(&stream_url_expires_at), body.artwork_url.as_deref(),
    ) {
        Ok(song_id) => match aurora_core::db::queries::get_song(&conn, song_id) {
            Ok(Some(song)) => envelope::ok(song, "ok").into_response(),
            Ok(None) => envelope::not_found("Song not found after save").into_response(),
            Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
        },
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

    // A song of the user's server is always playable through the sidecar.
    if aurora_core::db::servers::id_of(&source).is_some() {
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
    if let (Some(_), Some(expires)) = (&stream_url, &stream_url_expires_at) {
        if let Ok(exp) = chrono::DateTime::parse_from_rfc3339(expires) {
            if exp > chrono::Utc::now() {
                return Json(serde_json::json!({
                    "data": {"type": "stream", "url": sidecar_stream_url(&state, &req_headers, song_id), "expires_at": expires},
                    "message": "ok",
                })).into_response();
            }
        }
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

    let (_addon, base_url, manifest) = match get_addon_checked(&conn, addon_id) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    drop(conn);

    let path = match stream_path_or_response(&ext_id) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    let raw = match proxy_request(&state, addon_id, &base_url, &manifest, &path, None).await {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let answer = payload(&raw, _STREAM_FIELDS);
    let new_url = answer["url"].as_str().unwrap_or("");
    if new_url.is_empty() {
        return (StatusCode::BAD_GATEWAY, Json(serde_json::json!({"detail": "Addon did not return a stream URL"}))).into_response();
    }

    let new_expires = stream_expires_at(answer, &manifest);

    let conn = state.conn.lock().await;
    // the player is handed the kept address, not this one
    if let Err(e) = aurora_core::db::queries::update_song_stream_url(&conn, song_id, new_url, &new_expires) {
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
fn is_loopback_host_header(host: &str) -> bool {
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

/// GET /api/songs/{song_id}/remote-stream — proxy the song's stored remote
/// stream URL (SSRF-checked on every hop) with HTTP Range pass-through.
pub async fn song_remote_stream(
    State(state): State<Arc<AppState>>,
    Path(song_id): Path<i64>,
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
        return super::servers::stream(&state, server_id, external_id, range).await;
    }
    if source.strip_prefix("addon:").is_some_and(|id| is_enabled(&conn, id) != Some(true)) {
        return detail(StatusCode::BAD_REQUEST, "Addon is switched off or removed");
    }
    // Only the song's own addon can vouch for a loopback stream.
    let owner = source.strip_prefix("addon:").and_then(|id| enabled_loopback_owner(&conn, id));
    drop(conn);
    let url = match (file_path, stream_url) {
        (None, Some(u)) if !u.is_empty() => u,
        _ => return envelope::not_found("No remote stream for this song").into_response(),
    };

    let resp = match safe_get_ranged(&state.addon_state.stream, owner.as_ref(), &url, None, u64::MAX, range).await {
        Ok(r) => r,
        Err((s, m)) => return detail(s, m),
    };
    let status = resp.status();
    if status != StatusCode::OK && status != StatusCode::PARTIAL_CONTENT {
        return detail(StatusCode::BAD_GATEWAY, format!("Upstream returned {}", status.as_u16()));
    }
    let ct = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    if !is_media_content_type(&ct) {
        return detail(StatusCode::BAD_GATEWAY, "Upstream is not an audio stream");
    }

    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, ct)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    for name in [header::CONTENT_LENGTH, header::CONTENT_RANGE, header::ACCEPT_RANGES, header::ETAG, header::LAST_MODIFIED] {
        if let Some(v) = resp.headers().get(&name) {
            builder = builder.header(name, v.clone());
        }
    }
    let mut resp = resp;
    let body = Body::from_stream(async_stream::stream! {
        loop {
            match resp.chunk().await {
                Ok(Some(chunk)) => yield Ok::<_, std::io::Error>(chunk),
                Ok(None) => break,
                Err(e) => {
                    yield Err(std::io::Error::other(e.without_url().to_string()));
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
        Some(id) => enabled_loopback_owner(&*state.conn.lock().await, id),
        None => None,
    };
    let resp = match safe_get(&state.addon_state.http, owner.as_ref(), &params.url, None, _MAX_ARTWORK_BYTES).await {
        Ok(r) => r,
        Err((s, m)) => return detail(s, m),
    };
    if !resp.status().is_success() {
        return detail(StatusCode::BAD_GATEWAY, format!("Upstream returned {}", resp.status().as_u16()));
    }
    let ct = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    // SVG can carry script, so only raster image types are proxied.
    if !ct.starts_with("image/") || ct.starts_with("image/svg") {
        return detail(StatusCode::BAD_GATEWAY, "Upstream is not a supported image");
    }
    let body = match read_body_capped(resp, _MAX_ARTWORK_BYTES).await {
        Ok(b) => b,
        Err((s, m)) => return detail(s, m),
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
            let owner = loopback_origin(u).unwrap();
            assert_eq!(validate_url_for_ssrf(u, Some(&owner)).await, Ok(true), "{u}");
            assert!(validate_url_for_ssrf(u, None).await.is_err(), "{u}");
        }
        let owner = loopback_origin("http://127.0.0.1:8000").unwrap();
        for u in ["http://127.0.0.1:8001/", "http://localhost:8000/", "http://[::1]:8000/", "http://[::2]/", "http://127.0.0.2:8000/"] {
            assert!(validate_url_for_ssrf(u, Some(&owner)).await.is_err(), "{u}");
        }
    }

    #[tokio::test]
    async fn redirect_from_remote_to_loopback_is_refused() {
        let owner = loopback_origin("http://127.0.0.1:8000").unwrap();
        let target = "http://127.0.0.1:8000/x";
        assert_eq!(check_hop(target, Some(&owner), None).await, Ok(true));
        assert_eq!(check_hop(target, Some(&owner), Some(true)).await, Ok(true));
        assert!(check_hop(target, Some(&owner), Some(false)).await.is_err());
    }

    #[tokio::test]
    async fn only_the_loopback_client_resolves_localhost() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://localhost:{}/", listener.local_addr().unwrap().port());
        drop(listener);
        let clients = AddonState::new().http;
        let strict = format!("{:?}", clients.remote.get(&url).send().await.unwrap_err());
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
