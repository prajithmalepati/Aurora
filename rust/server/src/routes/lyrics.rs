//! Lyrics routes: words with times before words without, the user's own (files,
//! or the song's own server) before LRCLIB's, and LRCLIB only when the request
//! opts in.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::extract::{Path as AxPath, Query, State};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use aurora_core::db::lyrics::{
    self as store, CachedLyrics, SongLookup, NEGATIVE_TTL_SECS, NONE_TIMED, SOURCE_NONE,
};
use aurora_core::db::queries::ImportSong;
use aurora_core::db::videos::{self, Sung};
use aurora_core::db::waiting;
use aurora_core::home_address;
use aurora_core::lyrics::latin::latin_lines;
use aurora_core::lyrics::local::{LocalSource, find_lrc, resolve_local};
use aurora_core::lyrics::lrc::{parse_lrc, SyncedLine};
use aurora_core::proxy;
use aurora_core::scanner::parse_artists;
use aurora_core::scrobble::secrets;

use super::envelope;
use super::sources::YOUTUBE_SONG;
use crate::AppState;

pub(super) const DEFAULT_LRCLIB_URL: &str = "https://lrclib.net";
const LRCLIB: &str = "lrclib";
const SERVER: &str = "server";
pub(super) const USER_AGENT: &str =
    concat!("Aurora/", env!("CARGO_PKG_VERSION"), " (+https://github.com/prajithmalepati/Aurora)");
/// Twenty hits of a search with all their words stay far below this.
const MOST_BYTES: u64 = 4 * 1024 * 1024;
/// A search hit is this song only if their lengths differ by no more.
const SAME_LENGTH_SECS: f64 = 2.0;

/// Routes owned by this module, merged into the API router.
pub(crate) fn router() -> axum::Router<Arc<AppState>> {
    use axum::routing::get;
    axum::Router::new()
        .route("/api/songs/{song_id}/lyrics", get(get_lyrics))
        .route("/api/lyrics/address", get(get_address).put(set_address))
        .route("/api/lyrics/outside", get(get_outside))
}

fn address_body(own: Option<&str>) -> Value {
    json!({ "address": own, "usual": DEFAULT_LRCLIB_URL })
}

fn own_address(state: &AppState) -> Option<String> {
    secrets::load(&secrets::path_for(state.db_path.as_deref()?)).lyrics_url
}

/// Where lyrics are looked up: the environment, the user's own address, lrclib.net.
pub(super) fn lookup_address(state: &AppState) -> String {
    std::env::var("AURORA_LRCLIB_URL")
        .ok()
        .or_else(|| own_address(state))
        .unwrap_or_else(|| DEFAULT_LRCLIB_URL.into())
}

async fn get_address(State(state): State<Arc<AppState>>) -> Response {
    envelope::ok(address_body(own_address(&state).as_deref()), "ok").into_response()
}

#[derive(serde::Deserialize)]
struct AddressBody {
    /// None or empty: the usual one again.
    address: Option<String>,
}

async fn set_address(State(state): State<Arc<AppState>>, Json(body): Json<AddressBody>) -> Response {
    let Some(db_path) = state.db_path.as_deref() else {
        return internal("There is no data folder to keep the address in");
    };
    let typed = body.address.as_deref().map(str::trim).filter(|a| !a.is_empty());
    let own = match typed.map(home_address::parse).transpose() {
        Ok(own) => own.filter(|a| a != DEFAULT_LRCLIB_URL),
        Err(why) => return envelope::bad_request(why).into_response(),
    };
    let conn = state.conn.lock().await;
    let kept = secrets::update(&secrets::path_for(db_path), |s| {
        let changed = s.lyrics_url != own;
        s.lyrics_url.clone_from(&own);
        changed
    });
    match kept {
        Ok(true) => match store::forget_misses(&conn) {
            Ok(()) => envelope::ok(address_body(own.as_deref()), "ok").into_response(),
            Err(e) => internal(e),
        },
        Ok(false) => envelope::ok(address_body(own.as_deref()), "ok").into_response(),
        Err(_) => internal("Could not save the address"),
    }
}

/// One lyrics result before it is stored or serialised.
#[derive(Clone)]
struct Found {
    source: String,
    synced: Option<Vec<SyncedLine>>,
    plain: Option<String>,
}

fn now_secs() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn mtime_secs(p: &Path) -> i64 {
    std::fs::metadata(p)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// True when the audio file or a `.lrc` beside it changed after `fetched_at`.
fn local_files_newer(audio: &Path, fetched_at: i64) -> bool {
    mtime_secs(audio) > fetched_at
        || find_lrc(audio)
            .is_some_and(|p| mtime_secs(&p) > fetched_at)
}

/// Words Aurora took from a file or the internet by itself: only these are looked at again.
/// Any others are the listener's own, and no file replaces them.
fn taken_by_itself(source: &str) -> bool {
    [SOURCE_NONE, LRCLIB, SERVER, LocalSource::LrcFile.as_str(), LocalSource::Embedded.as_str()].contains(&source)
}

/// Whether the words in the song's files stand above the kept ones, or are the same file's with other words.
fn stand_above(own: &Found, kept: &CachedLyrics) -> bool {
    let asked = kept.synced.as_deref() == Some(NONE_TIMED);
    if own.source == kept.source {
        let now = to_cache(Some(own), asked);
        return (now.synced, now.plain) != (kept.synced.clone(), kept.plain.clone());
    }
    own.synced.is_some() || asked || kept.synced.is_none()
}

/// How each line sounds in Latin letters, or null for words that need none.
fn latin<S: AsRef<str>>(lines: &[S]) -> Option<Vec<Option<String>>> {
    Some(latin_lines(lines)).filter(|all| all.iter().any(Option::is_some))
}

fn to_json(f: Option<&Found>) -> Value {
    let Some(f) = f else {
        return json!({ "source": null, "synced": null, "plain": null, "latin": null, "latin_plain": null });
    };
    let synced = f.synced.as_ref().and_then(|s| latin(&s.iter().map(|l| l.line.as_str()).collect::<Vec<_>>()));
    let plain = f.plain.as_ref().and_then(|p| latin(&p.split('\n').collect::<Vec<_>>()));
    json!({ "source": f.source, "synced": f.synced, "plain": f.plain, "latin": synced, "latin_plain": plain })
}

/// The answer's body. A dictionary may have to be unpacked for it: off the request thread.
async fn body(f: Option<Found>) -> Result<Value, Response> {
    tokio::task::spawn_blocking(move || to_json(f.as_ref())).await.map_err(internal)
}

async fn reply(f: Option<Found>) -> Response {
    match body(f).await {
        Ok(data) => envelope::ok(data, "ok").into_response(),
        Err(e) => e,
    }
}

fn from_cache(c: &CachedLyrics) -> Option<Found> {
    if c.source == SOURCE_NONE {
        return None;
    }
    let synced = c
        .synced
        .as_deref()
        .and_then(|s| serde_json::from_str::<Vec<SyncedLine>>(s).ok())
        .filter(|s| !s.is_empty());
    Some(Found { source: c.source.clone(), synced, plain: c.plain.clone() })
}

/// The stored row, when it answers this request without looking anywhere.
/// `Some(None)` is a remembered "nothing".
fn cached_answer(c: &CachedLyrics, online: bool) -> Option<Option<Found>> {
    if !taken_by_itself(&c.source) {
        return Some(from_cache(c));
    }
    let fresh = now_secs() - c.fetched_at < NEGATIVE_TTL_SECS;
    let asked = c.synced.as_deref() == Some(NONE_TIMED);
    let timed = !asked && c.synced.is_some();
    let answers = match c.source.as_str() {
        SOURCE_NONE => online && fresh,
        LRCLIB => online && (timed || (asked && fresh)),
        // no file to read again: without the lookup the stored words are the answer
        SERVER => timed || !online || (asked && fresh),
        _ => timed || (asked && (fresh || !online)),
    };
    answers.then(|| from_cache(c))
}

/// `asked`: LRCLIB has answered, so words without times are not asked about again for a while.
fn to_cache(f: Option<&Found>, asked: bool) -> CachedLyrics {
    let fetched_at = now_secs();
    let Some(f) = f else {
        return CachedLyrics { source: SOURCE_NONE.into(), synced: None, plain: None, fetched_at };
    };
    let synced = match &f.synced {
        Some(s) => serde_json::to_string(s).ok(),
        None => asked.then(|| NONE_TIMED.into()),
    };
    CachedLyrics { source: f.source.clone(), synced, plain: f.plain.clone(), fetched_at }
}

enum Online {
    Timed(Found),
    /// LRCLIB answered and has nothing with times.
    Untimed(Option<Found>),
    /// Network error or 5xx: nothing is remembered.
    Failed(Option<Found>),
}

/// The lyrics of a song of the user's server: `Ok(None)` for other songs and
/// songs without any, `Err` when the server could not say.
async fn server_lookup(state: &AppState, song: &SongLookup) -> Result<Option<Found>, ()> {
    let server = song.source.as_deref().and_then(aurora_core::db::servers::id_of);
    let (Some(server), Some(external_id)) = (server, song.external_id.as_deref()) else {
        return Ok(None);
    };
    let super::servers::Remote::Music(client) = super::servers::client_for(state, server).await.map_err(|_| ())?
    else {
        return Ok(None);
    };
    let parsed = client.lyrics(external_id).await.map_err(|_| ())?;
    Ok(parsed.map(|p| Found {
        source: SERVER.into(),
        synced: (!p.synced.is_empty()).then_some(p.synced),
        plain: p.plain,
    }))
}

pub(super) fn client(longest: Duration) -> Option<reqwest::Client> {
    // what is asked goes to the address the user knows of, and nowhere else
    let stay = reqwest::redirect::Policy::custom(|next| {
        let first = next.previous().first().map(reqwest::Url::origin);
        if next.previous().len() > 3 || first != Some(next.url().origin()) {
            return next.error("it redirects to another address");
        }
        next.follow()
    });
    proxy::internet(|b| b.timeout(longest).redirect(stay).user_agent(USER_AGENT)).ok()
}

/// One GET. `Ok(None)` is LRCLIB's "no such track".
async fn ask(client: &reqwest::Client, base: &str, path: &str, query: &[(&str, String)]) -> Result<Option<Value>, ()> {
    let url = format!("{}{path}", base.trim_end_matches('/'));
    let resp = client.get(&url).query(query).send().await.map_err(drop)?;
    let status = resp.status();
    if status == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !status.is_success() {
        return Err(());
    }
    let body = super::addons::read_body_capped(resp, MOST_BYTES).await.map_err(drop)?;
    serde_json::from_slice(&body).map(Some).map_err(drop)
}

/// The words of one LRCLIB track, if it has any.
fn words_of(track: &Value) -> Option<Found> {
    let text = |k: &str| {
        track
            .get(k)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
    };
    let synced = text("syncedLyrics")
        .map(|s| parse_lrc(s).synced)
        .filter(|s| !s.is_empty());
    let plain = text("plainLyrics").map(str::to_string);
    (synced.is_some() || plain.is_some()).then(|| Found { source: LRCLIB.into(), synced, plain })
}

/// A title or artist without case, spaces and punctuation.
fn bare(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric() || (!c.is_ascii() && !matches!(c, '\u{a0}'..='\u{bf}' | '\u{2000}'..='\u{206f}' | '\u{3000}'..='\u{303f}')))
        .flat_map(char::to_lowercase)
        .collect()
}

/// The search hit with times that is this song, the closest in length.
fn best_hit(hits: &[Value], title: &str, artist: &str, duration: f64) -> Option<Found> {
    let same = |hit: &Value, key: &str, ours: &str| {
        hit.get(key).and_then(Value::as_str).is_some_and(|theirs| bare(theirs) == ours)
    };
    hits.iter()
        .filter(|h| same(h, "trackName", title) && same(h, "artistName", artist))
        .filter_map(|h| {
            let off = (h.get("duration")?.as_f64()? - duration).abs();
            let found = words_of(h).filter(|f| f.synced.is_some())?;
            (off <= SAME_LENGTH_SECS).then_some((off, found))
        })
        .min_by(|a, b| a.0.total_cmp(&b.0))
        .map(|(_, found)| found)
}

fn names_of(song: &SongLookup) -> ImportSong {
    let SongLookup { title, artist, album, duration, .. } = song.clone();
    ImportSong { title, artist, album, duration, ..ImportSong::default() }
}

async fn lrclib_lookup(base: &str, song: &SongLookup) -> Online {
    let Some(client) = client(Duration::from_secs(8)) else {
        return Online::Failed(None);
    };
    let names = vec![("artist_name", song.artist.clone()), ("track_name", song.title.clone())];
    let mut query = names.clone();
    if let Some(a) = song.album.as_ref().filter(|a| !a.is_empty()) {
        query.push(("album_name", a.clone()));
    }
    let duration = song.duration.filter(|d| *d >= 1.0);
    if let Some(d) = duration {
        query.push(("duration", format!("{}", d.round() as i64)));
    }
    let exact = match ask(&client, base, "/api/get", &query).await {
        Ok(track) => track.as_ref().and_then(words_of),
        Err(()) => return Online::Failed(None),
    };
    let exact = match exact {
        Some(found) if found.synced.is_some() => return Online::Timed(found),
        untimed => untimed,
    };
    // Without a length or a name no hit could be told to be this song: nothing more is sent.
    let (title, artist) = (bare(&song.title), bare(&song.artist));
    let Some(duration) = duration.filter(|_| !title.is_empty() && !artist.is_empty()) else {
        return Online::Untimed(exact);
    };
    match ask(&client, base, "/api/search", &names).await {
        Ok(hits) => hits
            .as_ref()
            .and_then(Value::as_array)
            .and_then(|hits| best_hit(hits, &title, &artist, duration))
            .map_or(Online::Untimed(exact), Online::Timed),
        Err(()) => Online::Failed(exact),
    }
}

/// The words of a song from YouTube, whose names are a playlist's or the video's.
async fn video_lookup(base: &str, song: &ImportSong) -> Online {
    let Some((title, other)) = videos::lyric_names(song).filter(|_| song.duration.is_some_and(|d| d >= 1.0)) else {
        return Online::Untimed(None);
    };
    let Some(client) = client(Duration::from_secs(8)) else {
        return Online::Failed(None);
    };
    let mut ways = vec![vec![("q", format!("{title} {other}"))]];
    let artist = parse_artists(&song.artist).0;
    if !song.artist.trim().is_empty() && !artist.eq_ignore_ascii_case(&other) {
        ways.push(vec![("track_name", title), ("artist_name", artist)]);
    }
    let mut untimed = None;
    for way in ways {
        let Ok(hits) = ask(&client, base, "/api/search", &way).await else { return Online::Failed(untimed) };
        let mut hits: Vec<Value> = hits.and_then(|hits| hits.as_array().cloned()).unwrap_or_default();
        while let Some(at) = videos::by_words(song, &hits.iter().map(sung).collect::<Vec<_>>()) {
            match words_of(&hits.remove(at)) {
                Some(found) if found.synced.is_some() => return Online::Timed(found),
                found => untimed = untimed.or(found),
            }
        }
    }
    Online::Untimed(untimed)
}

fn sung(hit: &Value) -> Sung<'_> {
    let text = |key: &str| hit[key].as_str().unwrap_or_default();
    // one without a length is of no song
    let seconds = hit["duration"].as_f64().unwrap_or(f64::MAX);
    Sung { title: text("trackName"), artist: text("artistName"), album: text("albumName"), seconds }
}

/// Answers about songs that are not in the library, for as long as Aurora runs.
#[derive(Default)]
pub(crate) struct Remembered(std::sync::Mutex<HashMap<String, Option<Found>>>);

const MOST_REMEMBERED: usize = 200;

impl Remembered {
    fn all(&self) -> std::sync::MutexGuard<'_, HashMap<String, Option<Found>>> {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

#[derive(serde::Deserialize)]
struct Outside {
    /// What its source calls it, or the waiting row of a playlist.
    external_id: String,
    title: String,
    artist: String,
    album: Option<String>,
    duration: Option<f64>,
    online: Option<String>,
}

/// GET /api/lyrics/outside: the words of a song from YouTube that is not in the library. It has no file to look into.
async fn get_outside(State(state): State<Arc<AppState>>, Query(asked): Query<Outside>) -> Response {
    let mut song = ImportSong {
        title: asked.title,
        artist: asked.artist,
        album: asked.album,
        duration: asked.duration,
        ..ImportSong::default()
    };
    if let Some(row) = super::addons::waiting_row(&asked.external_id) {
        match waiting::wanted(&*state.conn.lock().await, row) {
            Ok(Some((wanted, _))) => song = wanted,
            // it has been removed; what the player knows of it will do
            Ok(None) => {}
            Err(e) => return internal(e),
        }
    }
    if asked.online.as_deref() != Some("1") {
        return reply(None).await;
    }
    let remembered = &state.addon_state.words;
    let base = lookup_address(&state);
    let key = format!("{base}\n{}\n{}\n{:?}\n{:?}", song.title, song.artist, song.album, song.duration);
    let known = remembered.all().get(&key).cloned();
    if let Some(known) = known {
        return reply(known).await;
    }
    match video_lookup(&base, &song).await {
        Online::Timed(found) => {
            remember(remembered, key, Some(found.clone()));
            reply(Some(found)).await
        }
        Online::Untimed(found) => {
            remember(remembered, key, found.clone());
            reply(found).await
        }
        Online::Failed(found) => reply_failed(found).await,
    }
}

fn remember(remembered: &Remembered, key: String, found: Option<Found>) {
    let mut all = remembered.all();
    if all.len() >= MOST_REMEMBERED {
        all.clear();
    }
    all.insert(key, found);
}

/// What there is, though the lookup did not work.
async fn reply_failed(found: Option<Found>) -> Response {
    match body(found).await {
        Ok(mut data) => {
            data["failed"] = json!(true);
            envelope::ok(data, "ok").into_response()
        }
        Err(e) => e,
    }
}

fn internal(e: impl ToString) -> Response {
    (
        axum::http::StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({"detail": e.to_string()})),
    )
        .into_response()
}

/// The words the user's own files hold.
async fn own_words(audio: Option<PathBuf>) -> Option<Found> {
    let audio = audio?;
    let (src, parsed) = tokio::task::spawn_blocking(move || resolve_local(&audio)).await.ok()??;
    Some(Found {
        source: src.as_str().into(),
        synced: Some(parsed.synced).filter(|s| !s.is_empty()),
        plain: parsed.plain,
    })
}

async fn keep(state: &AppState, song_id: i64, found: Option<&Found>, asked: bool) {
    let conn = state.conn.lock().await;
    let _ = store::put_cached(&conn, song_id, &to_cache(found, asked));
}

async fn get_lyrics(
    State(state): State<Arc<AppState>>,
    AxPath(song_id): AxPath<i64>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let online = params.get("online").is_some_and(|v| v == "1");

    let (song, cached) = {
        let conn = state.conn.lock().await;
        let song = match store::song_lookup(&conn, song_id) {
            Ok(Some(s)) => s,
            Ok(None) => return envelope::not_found("Song not found").into_response(),
            Err(e) => return internal(e),
        };
        match store::get_cached(&conn, song_id) {
            Ok(c) => (song, c),
            Err(e) => return internal(e),
        }
    };
    let audio: Option<PathBuf> = song.file_path.as_deref().map(PathBuf::from);

    // A cache row is usable only if neither the audio file nor a .lrc beside
    // it changed since it was written.
    let mut cached = cached.filter(|c| match &audio {
        Some(a) => !taken_by_itself(&c.source) || !local_files_newer(a, c.fetched_at),
        None => true,
    });
    // A .lrc copied in may be older than the row: what it holds is looked at, not its date.
    if let (Some(kept), Some(file)) = (&cached, &audio)
        && taken_by_itself(&kept.source)
        && find_lrc(file).is_some()
        && own_words(audio.clone()).await.is_some_and(|own| stand_above(&own, kept))
    {
        cached = None;
    }
    if let Some(found) = cached.as_ref().and_then(|c| cached_answer(c, online)) {
        return reply(found).await;
    }
    // a song of the user's server has no file: its words are what the server holds
    let server = server_lookup(&state, &song).await;
    let unheard = server.is_err();
    // words fetched before: shown when nothing else holds any, lookup on or off
    let earlier = cached
        .as_ref()
        .filter(|c| c.source == LRCLIB || (unheard && c.source == SERVER))
        .and_then(from_cache);

    let own = match server {
        Ok(Some(found)) => Some(found),
        _ => own_words(audio).await,
    };
    if let Some(found) = own.as_ref().filter(|f| f.synced.is_some()) {
        keep(&state, song_id, Some(found), false).await;
        return reply(own).await;
    }
    if !online {
        // the server's words are kept, or a server that is off would take them along
        if let Some(found) = own.as_ref().filter(|f| f.source == SERVER) {
            keep(&state, song_id, Some(found), false).await;
        }
        return reply(own.or(earlier)).await;
    }

    let base = lookup_address(&state);
    let looked_up = if song.source.as_deref() == Some(YOUTUBE_SONG) {
        video_lookup(&base, &names_of(&song)).await
    } else {
        lrclib_lookup(&base, &song).await
    };
    match looked_up {
        Online::Timed(found) => {
            keep(&state, song_id, Some(&found), true).await;
            reply(Some(found)).await
        }
        Online::Untimed(theirs) => {
            let found = own.or(theirs).or(earlier);
            // Not remembered while the song's server is still unheard.
            if !unheard {
                keep(&state, song_id, found.as_ref(), true).await;
            }
            reply(found).await
        }
        Online::Failed(theirs) => reply_failed(own.or(theirs).or(earlier)).await,
    }
}

#[cfg(test)]
mod tests {
    use super::bare;

    #[test]
    fn names_are_compared_without_case_and_marks() {
        assert_eq!(bare("Paper Boats (Live!)"), bare("paper boats - live"));
        assert_eq!(bare("Don’t Stop"), bare("dont stop"));
        assert_ne!(bare("Paper Boats"), bare("Paper Boat"));
        assert_eq!(bare("?!"), "");
    }
}
