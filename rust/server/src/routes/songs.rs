//! Songs router.

use aurora_core::rusqlite::Connection;
use aurora_core::scanner::levels::{extract_levels, HZ};
use aurora_core::scanner::{spectrum, waveforms};
use axum::body::{Body, Bytes};
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use chrono::{DateTime, Utc};
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{ImageFormat, ImageReader};
use md5::{Digest, Md5};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Cursor, SeekFrom};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::sync::Semaphore;
use tokio_util::io::ReaderStream;

use crate::AppState;
use super::envelope;

#[derive(Deserialize)]
pub struct ListParams {
    pub search: Option<String>,
    pub sort: Option<String>,
    pub order: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    /// Source filter: "offline" for local_scan+manual+NULL, "addon:<id>" for specific addon.
    pub source: Option<String>,
    /// Answer with the ids of the whole list, whatever `limit` and `offset` say.
    pub ids_only: Option<bool>,
}

/// GET /api/songs — list with search/sort/pagination/source-filter.
pub async fn list_songs(
    State(state): State<Arc<AppState>>,
    Query(params): Query<ListParams>,
) -> Response {
    state.read(move |conn| {
        let sort = params.sort.as_deref().unwrap_or("title");
        let order = params.order.as_deref().unwrap_or("asc");
        if params.ids_only == Some(true) {
            return song_ids(conn, &params, sort, order);
        }
        let limit = params.limit.unwrap_or(50);
        let offset = params.offset.unwrap_or(0);

        match aurora_core::db::queries::list_page(
            conn,
            params.search.as_deref(),
            params.source.as_deref(),
            sort,
            order,
            limit,
            offset,
        ) {
            Ok(page) => {
                let mut about = serde_json::json!({"total": page.total});
                if page.near {
                    about["near"] = true.into();
                }
                envelope::ok_meta(Value::Array(page.songs), "ok", about).into_response()
            }
            Err(e) => {
                eprintln!("song list failed: {e}");
                (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": "Song list failed"}))).into_response()
            }
        }
    }).await
}

fn song_ids(conn: &Connection, params: &ListParams, sort: &str, order: &str) -> Response {
    let (search, source) = (params.search.as_deref(), params.source.as_deref());
    match aurora_core::db::queries::list_song_ids(conn, search, source, sort, order) {
        Ok(ids) => {
            let total = ids.len();
            envelope::ok_meta(serde_json::json!(ids), "ok", serde_json::json!({"total": total})).into_response()
        }
        Err(e) => {
            eprintln!("song ids failed: {e}");
            (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": "Song list failed"}))).into_response()
        }
    }
}

/// GET /api/songs/{song_id} — get single song with waveform_peaks.
pub async fn get_song(
    State(state): State<Arc<AppState>>,
    Path(song_id): Path<i64>,
) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::get_song(&conn, song_id) {
        Ok(Some(song)) => envelope::ok(song, "ok").into_response(),
        Ok(None) => envelope::not_found("Song not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

const MAX_BY_IDS: usize = 5000;

#[derive(Deserialize)]
pub struct ByIdsBody {
    pub ids: Vec<i64>,
}

/// POST /api/songs/by-ids — songs for the given ids, in the requested order.
/// Unknown ids are skipped.
pub async fn songs_by_ids(
    State(state): State<Arc<AppState>>,
    Json(body): Json<ByIdsBody>,
) -> Response {
    if body.ids.len() > MAX_BY_IDS {
        return envelope::bad_request("Too many ids (max 5000)").into_response();
    }
    state.read(move |conn| {
        match aurora_core::db::queries::songs_by_ids_written(conn, &body.ids) {
            Ok(songs) => envelope::written(&songs.json, None),
            Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
        }
    }).await
}

#[derive(Deserialize)]
pub struct GoesWithBody {
    ids: Vec<i64>,
    /// What must not come, as it is there already.
    #[serde(default)]
    not: Vec<i64>,
    /// The playlist whose songs `ids` are.
    playlist: Option<i64>,
    limit: Option<usize>,
}

/// POST /api/songs/goes-with — songs of the library that go well with the given ones, the best first, each with what
/// speaks most for it.
pub async fn goes_with(State(state): State<Arc<AppState>>, Json(body): Json<GoesWithBody>) -> Response {
    let limit = body.limit.unwrap_or(30).min(200);
    state.read(move |conn| {
        match aurora_core::db::goes_with::goes_with(conn, &body.ids, &body.not, body.playlist, limit) {
            Ok(songs) => envelope::ok(serde_json::json!(songs), "ok").into_response(),
            Err(e) => {
                eprintln!("no songs that go with others: {e}");
                (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": "The library could not be read"}))).into_response()
            }
        }
    }).await
}

/// True when the extension (case-insensitive) is a supported audio extension.
/// Reuses the scanner's list, so every scanned file stays streamable.
fn has_audio_extension(path: &std::path::Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{}", e.to_ascii_lowercase()))
        .is_some_and(|e| aurora_core::scanner::db::SUPPORTED_EXTENSIONS.contains(&e.as_str()))
}

fn is_acceptable_new_file_path(fp: &str) -> bool {
    let p = std::path::Path::new(fp);
    p.is_absolute() && has_audio_extension(p)
}

#[derive(Deserialize)]
pub struct CreateSong {
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub duration: Option<i64>,
    pub file_path: Option<String>,
}

/// POST /api/songs — create a new song (201).
pub async fn create_song(
    State(state): State<Arc<AppState>>,
    Json(body): Json<CreateSong>,
) -> Response {
    // Validate non-empty title and artist
    if body.title.is_empty() {
        return envelope::unprocessable("String should have at least 1 character").into_response();
    }
    if body.artist.is_empty() {
        return envelope::unprocessable("String should have at least 1 character").into_response();
    }

    if body.file_path.as_deref().is_some_and(|fp| !is_acceptable_new_file_path(fp)) {
        return envelope::bad_request("file_path must be an absolute path to an audio file")
            .into_response();
    }

    let conn = state.conn.lock().await;
    match aurora_core::db::queries::create_song(
        &conn,
        &body.title,
        &body.artist,
        body.album.as_deref(),
        body.duration,
        body.file_path.as_deref(),
    ) {
        Ok(song_id) => {
            aurora_core::db::waiting::settle_after_change(&conn);
            // Fetch the full song to return
            match aurora_core::db::queries::get_song(&conn, song_id) {
                Ok(Some(song)) => {
                    (StatusCode::CREATED, envelope::ok(song, "Song created successfully")).into_response()
                }
                Ok(None) => envelope::not_found("Song not found").into_response(),
                Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
            }
        }
        Err(e) => {
            let msg = e.to_string();
            if msg.contains("duplicate_file_path") {
                envelope::conflict("file_path already exists").into_response()
            } else {
                (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": msg}))).into_response()
            }
        }
    }
}

#[derive(Deserialize)]
pub struct UpdateSong {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration: Option<i64>,
}

/// PUT /api/songs/{song_id} — update a song.
pub async fn update_song(
    State(state): State<Arc<AppState>>,
    Path(song_id): Path<i64>,
    Json(body): Json<UpdateSong>,
) -> Response {
    // Validate non-empty if provided
    if body.title.as_deref() == Some("") {
        return envelope::unprocessable("String should have at least 1 character").into_response();
    }
    if body.artist.as_deref() == Some("") {
        return envelope::unprocessable("String should have at least 1 character").into_response();
    }

    let conn = state.conn.lock().await;
    match aurora_core::db::queries::update_song(
        &conn,
        song_id,
        body.title.as_deref(),
        body.artist.as_deref(),
        body.album.as_deref(),
        body.duration,
    ) {
        Ok(true) => match aurora_core::db::queries::get_song(&conn, song_id) {
            Ok(Some(song)) => envelope::ok(song, "ok").into_response(),
            Ok(None) => envelope::not_found("Song not found").into_response(),
            Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
        },
        Ok(false) => envelope::not_found("Song not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

/// DELETE /api/songs/{song_id} — delete a song.
pub async fn delete_song(
    State(state): State<Arc<AppState>>,
    Path(song_id): Path<i64>,
) -> Response {
    let conn = state.conn.lock().await;
    match aurora_core::db::queries::delete_song(&conn, song_id) {
        Ok(true) => envelope::ok(Value::Null, "Song deleted successfully").into_response(),
        Ok(false) => envelope::not_found("Song not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"detail": e.to_string()}))).into_response(),
    }
}

/// Map file extension to MIME content type.
fn mime_from_extension(ext: &str) -> &'static str {
    match ext.to_lowercase().as_str() {
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        "ogg" => "audio/ogg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "opus" => "audio/opus",
        "wma" => "audio/x-ms-wma",
        _ => "application/octet-stream",
    }
}

/// Parse a Range header value. Returns (start, end_inclusive) or None if unsatisfiable.
/// Supports: `bytes=start-end`, `bytes=start-`, `bytes=-suffix`.
pub(super) fn parse_range(range_str: &str, file_size: u64) -> Option<(u64, u64)> {
    let range_str = range_str.trim();
    let range_val = range_str.strip_prefix("bytes=")?;
    let range_val = range_val.trim();

    if file_size == 0 {
        return None;
    }

    if let Some(suffix_str) = range_val.strip_prefix('-') {
        // Suffix range: bytes=-N → last N bytes
        let suffix: u64 = suffix_str.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = file_size.saturating_sub(suffix);
        Some((start, file_size - 1))
    } else if let Some((start_str, end_str)) = range_val.split_once('-') {
        let start: u64 = start_str.parse().ok()?;
        if start >= file_size {
            return None;
        }
        let end = if end_str.is_empty() {
            file_size - 1
        } else {
            let end: u64 = end_str.parse().ok()?;
            if end >= file_size {
                file_size - 1
            } else {
                end
            }
        };
        if start > end {
            return None;
        }
        Some((start, end))
    } else {
        None
    }
}

/// What is left out when a FLAC is streamed, because web engines call the whole
/// file unsupported over it. The file itself stays as it is.
#[derive(Default)]
struct FlacFix {
    /// Where the `fLaC` marker is: ID3v2 tags may stand in front of it.
    start: u64,
    /// New block headers, by offset from `start`: PICTURE turned into PADDING of
    /// the same length (an empty mime type in one is enough for a refusal).
    patches: Vec<(u64, u8)>,
}

/// More metadata blocks than this is a damaged file.
const MAX_FLAC_BLOCKS: usize = 1024;

/// Looks only at tag and block headers, seeking past what they hold.
async fn flac_fix(file: &mut tokio::fs::File, len: u64) -> std::io::Result<FlacFix> {
    let mut start = 0;
    loop {
        let mut header = [0; 10];
        if start + 10 > len {
            return Ok(FlacFix::default());
        }
        file.seek(SeekFrom::Start(start)).await?;
        file.read_exact(&mut header).await?;
        if header.starts_with(b"fLaC") {
            break;
        }
        if !header.starts_with(b"ID3") {
            return Ok(FlacFix::default());
        }
        let body = header[6..].iter().fold(0, |n, &b| (n << 7) | u64::from(b & 0x7f));
        let footer = if header[5] & 0x10 != 0 { 10 } else { 0 };
        start += 10 + body + footer;
    }
    let mut patches = Vec::new();
    let mut at = start + 4;
    for _ in 0..MAX_FLAC_BLOCKS {
        let mut header = [0; 4];
        if at + 4 > len {
            break;
        }
        file.seek(SeekFrom::Start(at)).await?;
        file.read_exact(&mut header).await?;
        let body = u64::from(u32::from_be_bytes([0, header[1], header[2], header[3]]));
        if at + 4 + body > len {
            break;
        }
        const LAST: u8 = 0x80;
        const PADDING: u8 = 1;
        const PICTURE: u8 = 6;
        if header[0] & !LAST == PICTURE {
            patches.push((at - start, header[0] & LAST | PADDING));
        }
        if header[0] & LAST != 0 {
            break;
        }
        at += 4 + body;
    }
    Ok(FlacFix { start, patches })
}

/// `chunk`, which begins at offset `at`, with the patches that fall inside it.
fn patched(chunk: Bytes, at: u64, patches: &[(u64, u8)]) -> Bytes {
    let inside = |offset: u64| offset >= at && offset < at + chunk.len() as u64;
    if !patches.iter().any(|&(offset, _)| inside(offset)) {
        return chunk;
    }
    let mut bytes = chunk.to_vec();
    for &(offset, value) in patches.iter().filter(|p| inside(p.0)) {
        bytes[(offset - at) as usize] = value;
    }
    bytes.into()
}

/// Each piece is a trip to another thread: with the usual 4 KB a song costs five times the processor time.
const PIECE: usize = 64 * 1024;

/// The body for `reader`, whose first byte is at offset `from`.
fn audio_body(
    reader: impl tokio::io::AsyncRead + Send + 'static,
    from: u64,
    patches: Vec<(u64, u8)>,
) -> Body {
    let chunks = ReaderStream::with_capacity(reader, PIECE);
    Body::from_stream(async_stream::stream! {
        let mut at = from;
        for await chunk in chunks {
            yield chunk.map(|chunk| {
                let begins = at;
                at += chunk.len() as u64;
                patched(chunk, begins, &patches)
            });
        }
    })
}

/// Why an answer with a song in it can be made.
const HEADERS: &str = "numbers, a hash and a date are valid headers";

/// Compute ETag and Last-Modified headers from file metadata.
/// ETag: `"{md5(mtime + '-' + size)}"`.
/// Last-Modified: RFC 1123 from file mtime.
fn etag_and_lm(metadata: &std::fs::Metadata, file_size: u64) -> (String, String) {
    let mtime = metadata.modified().unwrap_or(std::time::UNIX_EPOCH);
    let mtime_epoch = mtime
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64();

    // Whole seconds are written with ".0": another text is another ETag, and
    // every song would be fetched again.
    let mut mtime_str = format!("{}", mtime_epoch);
    if !mtime_str.contains('.') {
        mtime_str.push_str(".0");
    }
    let etag_base = format!("{}-{}", mtime_str, file_size);
    let mut hasher = Md5::new();
    hasher.update(etag_base.as_bytes());
    let etag = format!("\"{}\"", aurora_core::hex(&hasher.finalize()));

    // Last-Modified: RFC 1123
    let datetime: DateTime<Utc> = mtime.into();
    let last_modified = datetime.format("%a, %d %b %Y %H:%M:%S GMT").to_string();

    (etag, last_modified)
}

fn internal_error(e: impl ToString) -> Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(serde_json::json!({"detail": e.to_string()})),
    )
        .into_response()
}

/// The song's local audio file and its metadata, or the 404 to send back.
async fn song_audio_file(
    state: &AppState,
    song_id: i64,
) -> Result<(PathBuf, std::fs::Metadata), Response> {
    let conn = state.conn.lock().await;
    let file_path = match aurora_core::db::queries::get_song_file_path(&conn, song_id) {
        Ok(Some(Some(path))) => path,
        Ok(Some(None)) => return Err(envelope::not_found("No audio file available").into_response()),
        Ok(None) => return Err(envelope::not_found("Song not found").into_response()),
        Err(e) => return Err(internal_error(e)),
    };
    drop(conn);

    // Serve only a canonical regular file with an audio extension; this keeps a
    // stored path (or a symlink) from exposing arbitrary files.
    let canon = match tokio::fs::canonicalize(&file_path).await {
        Ok(c) if has_audio_extension(&c) => c,
        _ => return Err(envelope::not_found("Audio file not found on disk").into_response()),
    };
    let metadata = match tokio::fs::metadata(&canon).await {
        Ok(m) if m.is_file() => m,
        _ => return Err(envelope::not_found("Audio file not found on disk").into_response()),
    };
    Ok((canon, metadata))
}

/// GET /api/songs/{song_id}/stream — stream audio file with HTTP-range support.
///
/// - No Range header → 200 full body with Content-Type, Content-Length, Accept-Ranges
/// - Range: bytes=start-end → 206 Partial Content with Content-Range
/// - Multi-range → 416 (no player asks for several)
/// - Unsatisfiable range → 416 Range Not Satisfiable
/// - Missing file/song → 404
pub async fn stream_song(
    State(state): State<Arc<AppState>>,
    Path(song_id): Path<i64>,
    headers: axum::http::HeaderMap,
) -> Response {
    let (canon, metadata) = match song_audio_file(&state, song_id).await {
        Ok(found) => found,
        Err(resp) => return resp,
    };
    serve_audio(&canon, metadata, &headers).await
}

/// An audio file on this computer, answered as [`stream_song`] says.
pub(super) async fn serve_audio(
    path: &std::path::Path,
    metadata: std::fs::Metadata,
    headers: &axum::http::HeaderMap,
) -> Response {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    let content_type = mime_from_extension(ext);

    let Ok(mut file) = tokio::fs::File::open(path).await else {
        return envelope::not_found("Audio file not found on disk").into_response();
    };
    let fix = if ext.eq_ignore_ascii_case("flac") {
        flac_fix(&mut file, metadata.len()).await.unwrap_or_default()
    } else {
        FlacFix::default()
    };
    // Everything below speaks of the file from where the sent bytes begin.
    let file_size = metadata.len() - fix.start;
    let (mut etag, last_modified) = etag_and_lm(&metadata, file_size);
    if !fix.patches.is_empty() {
        // not to be confused with a cached copy of the file as it is
        etag.insert_str(etag.len() - 1, "-nopic");
    }

    // Helper: build a base Response::builder with common headers.
    // 200/206 include ETag + Last-Modified; 416 omits them.
    let base_headers = |status: StatusCode, content_len: u64, include_validators: bool| {
        let mut builder = Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, content_type)
            .header(header::CONTENT_LENGTH, content_len.to_string())
            .header(header::ACCEPT_RANGES, "bytes");
        if include_validators {
            builder = builder
                .header(header::ETAG, &etag)
                .header(header::LAST_MODIFIED, &last_modified);
        }
        builder
    };

    // a part of another version of this song is of no use to who has the beginning of that one
    let same = headers
        .get(header::IF_RANGE)
        .is_none_or(|v| v.as_bytes() == etag.as_bytes() || v.as_bytes() == last_modified.as_bytes());

    // Check for Range header
    if let Some(range_value) = headers.get(header::RANGE).filter(|_| same) {
        let range_str = range_value.to_str().unwrap_or("");

        // Multi-range (contains comma after "bytes=") → 416
        // No real audio client sends multi-range. The 416 Content-Range has
        // no "bytes " prefix.
        if range_str.strip_prefix("bytes=").is_some_and(|spec| spec.contains(',')) {
            return base_headers(StatusCode::RANGE_NOT_SATISFIABLE, 0, false)
                .header(header::CONTENT_RANGE, format!("*/{}", file_size))
                .body(Body::empty())
                .expect(HEADERS);
        }

        if let Some((start, end)) = parse_range(range_str, file_size) {
            let len = end - start + 1;
            let content_range = format!("bytes {}-{}/{}", start, end, file_size);

            if file.seek(SeekFrom::Start(fix.start + start)).await.is_err() {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({"detail": "seek failed"})),
                )
                    .into_response();
            }
            let body = audio_body(file.take(len), start, fix.patches);

            return base_headers(StatusCode::PARTIAL_CONTENT, len, true)
                .header(header::CONTENT_RANGE, content_range)
                .body(body)
                .expect(HEADERS);
        } else {
            // Unsatisfiable range — no "bytes " prefix, no validators
            return base_headers(StatusCode::RANGE_NOT_SATISFIABLE, 0, false)
                .header(header::CONTENT_RANGE, format!("*/{}", file_size))
                .body(Body::empty())
                .expect(HEADERS);
        }
    }

    // Full response (no Range header)
    if file.seek(SeekFrom::Start(fix.start)).await.is_err() {
        return internal_error("seek failed");
    }
    base_headers(StatusCode::OK, file_size, true)
        .body(audio_body(file, 0, fix.patches))
        .expect(HEADERS)
}

/// Newest cache files kept in `cache/levels`.
const LEVELS_CACHE_KEEP: usize = 500;

/// One extraction at a time: decoding a whole song is the heaviest request.
static LEVELS_GATE: Semaphore = Semaphore::const_new(1);

/// GET /api/songs/{song_id}/levels — bass/mid/treble bytes at 25 frames a second.
pub async fn song_levels(
    State(state): State<Arc<AppState>>,
    Path(song_id): Path<i64>,
) -> Response {
    let online = super::addons::held_song(&state, &*state.conn.lock().await, song_id);
    if let Some(song) = online {
        return super::addons::levels_of(&state, &song);
    }
    let (path, metadata) = match song_audio_file(&state, song_id).await {
        Ok(found) => found,
        Err(resp) => return resp,
    };
    let dir = aurora_core::paths::DATA_DIR.join("cache").join("levels");
    let cache = dir.join(format!("{song_id}-{}.bin", source_key(&metadata)));
    match cached_or_extract(path, cache).await {
        Some(levels) => levels_answer(&levels, true),
        None => envelope::not_found("No levels available").into_response(),
    }
}

/// `whole`: false for a song that is still coming, and has more to give later.
pub(super) fn levels_answer(levels: &[u8], whole: bool) -> Response {
    let answer = serde_json::json!({"hz": HZ, "frames": levels.len() / 3, "levels": STANDARD.encode(levels), "whole": whole});
    envelope::ok(answer, "ok").into_response()
}

/// One waveform at a time for the trim editor, beside the ones made in the background.
static WAVEFORM_GATE: Semaphore = Semaphore::const_new(1);

/// GET /api/songs/{song_id}/waveform — the song's loudness as bars of 0 to 1, none if it has none to show.
/// Made here and now if the background has not come to it yet.
pub async fn song_waveform(State(state): State<Arc<AppState>>, Path(song_id): Path<i64>) -> Response {
    let online = super::addons::held_song(&state, &*state.conn.lock().await, song_id);
    if let Some(song) = online {
        return envelope::ok(serde_json::json!(super::addons::waveform_of(&state, &song).await), "ok").into_response();
    }
    let (stored, waiting) = {
        let conn = state.conn.lock().await;
        match waveforms::stored(&conn, song_id).and_then(|s| Ok((s, waveforms::waiting(&conn, song_id)?))) {
            Ok(found) => found,
            Err(e) => return internal_error(e),
        }
    };
    let Some(mut waveform) = stored else { return envelope::not_found("Song not found").into_response() };
    if let Some(song) = waiting {
        let (path, _) = match song_audio_file(&state, song_id).await {
            Ok(found) => found,
            Err(resp) => return resp,
        };
        waveform = gated_blocking(&WAVEFORM_GATE, move || waveforms::make(&path)).await;
        if let Some(made) = &waveform
            && let Err(e) = waveforms::store(&*state.conn.lock().await, &song, made)
        {
            // it is made again the next time
            eprintln!("A waveform was not kept: {e}");
        }
    }
    let bars: Vec<f64> = waveform.and_then(|w| serde_json::from_str(&w).ok()).unwrap_or_default();
    envelope::ok(serde_json::json!(bars), "ok").into_response()
}

/// One song at a time: each is read from its first sample to its last.
static SPECTRUM_GATE: Semaphore = Semaphore::const_new(1);

/// GET /api/songs/{song_id}/spectrum — what the file's sound is made of, and whether it was lossy before.
pub async fn song_spectrum(State(state): State<Arc<AppState>>, Path(song_id): Path<i64>) -> Response {
    let (path, _) = match song_audio_file(&state, song_id).await {
        Ok(found) => found,
        Err(resp) => return resp,
    };
    let Some(song) = gated_blocking(&SPECTRUM_GATE, move || spectrum::measure(&path)).await else {
        return (StatusCode::UNPROCESSABLE_ENTITY, Json(serde_json::json!({"detail": "Aurora cannot read the sound of this file"}))).into_response();
    };
    let answer = serde_json::json!({
        "verdict": song.verdict(),
        "edge_hz": song.edge(),
        "sample_rate": song.rate,
        "used_bits": song.used_bits,
        "rows": spectrum::ROWS,
        "picture": STANDARD.encode(song.picture()),
    });
    envelope::ok(answer, "ok").into_response()
}

/// Run `work` off the async threads while holding one permit of `gate`. The
/// permit goes with the work, so it is released when the work returns or panics,
/// and is held until then even if the client goes away. None if it panicked.
async fn gated_blocking<T: Send + 'static>(
    gate: &'static Semaphore,
    work: impl FnOnce() -> Option<T> + Send + 'static,
) -> Option<T> {
    let permit = gate.acquire().await.ok()?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        work()
    })
    .await
    .ok()
    .flatten()
}

/// The cached levels, else decode the file and cache the result.
async fn cached_or_extract(path: PathBuf, cache: PathBuf) -> Option<Vec<u8>> {
    if let Some(levels) = tokio::fs::read(&cache).await.ok().filter(|b| is_levels(b)) {
        return Some(levels);
    }
    gated_blocking(&LEVELS_GATE, move || {
        // Another request may have written it while this one waited.
        if let Some(levels) = std::fs::read(&cache).ok().filter(|b| is_levels(b)) {
            return Some(levels);
        }
        let levels = extract_levels(&path)?;
        // A failed write only costs a recompute next time.
        if write_atomic(&cache, &levels).is_ok()
            && let Some(dir) = cache.parent()
        {
            prune_levels(dir, LEVELS_CACHE_KEEP);
        }
        Some(levels)
    })
    .await
}

fn is_levels(bytes: &[u8]) -> bool {
    !bytes.is_empty() && bytes.len().is_multiple_of(3)
}

/// `{mtime_secs}-{file_size}`: changes whenever the source file does.
fn source_key(metadata: &std::fs::Metadata) -> String {
    let mtime = metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_secs());
    format!("{mtime}-{}", metadata.len())
}

/// Write through a uniquely named temp file, so readers never see half a file.
fn write_atomic(target: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);
    let dir = target.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    std::fs::create_dir_all(dir)?;
    let temp = dir.join(format!(
        ".{}-{}.tmp",
        std::process::id(),
        SEQUENCE.fetch_add(1, Ordering::Relaxed)
    ));
    let written = std::fs::write(&temp, bytes).and_then(|()| std::fs::rename(&temp, target));
    if written.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    written
}

/// Delete all but the `keep` most recently written `.bin` files in `dir`.
fn prune_levels(dir: &std::path::Path, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<_> = entries
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "bin"))
        // `file_type` does not follow symlinks.
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    files.sort_by_key(|f| std::cmp::Reverse(f.0));
    for (_, path) in files.into_iter().skip(keep) {
        let _ = std::fs::remove_file(path);
    }
}

#[derive(Deserialize)]
pub(super) struct PlayedBody {
    started_at: i64,
    pub(super) listened_ms: i64,
    span_s: Option<f64>,
    source: Option<String>,
}

/// POST /api/songs/{song_id}/played — record a play once the listen threshold is met.
/// Body: `{started_at, listened_ms, span_s?, source?}`; an empty or malformed body is a 400.
/// Returns the song JSON with play_count, last_played_at and `counted` injected.
pub async fn mark_played(
    State(state): State<Arc<AppState>>,
    Path(song_id): Path<i64>,
    body: axum::body::Bytes,
) -> Response {
    let body: PlayedBody = match serde_json::from_slice(&body) {
        Ok(b) => b,
        Err(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"detail": "Invalid play body"})),
            )
                .into_response()
        }
    };
    let conn = state.conn.lock().await;
    write_down(&state, &conn, song_id, &body)
}

/// Writes a listen into the history, and answers with the song.
pub(super) fn write_down(state: &Arc<AppState>, conn: &Connection, song_id: i64, body: &PlayedBody) -> Response {
    use aurora_core::db::history::{record_play, PlayError};
    let res = record_play(
        conn,
        song_id,
        body.started_at,
        body.listened_ms,
        body.span_s,
        body.source.as_deref(),
    );
    if let Ok(r) = &res {
        crate::routes::scrobble::on_play_recorded(state, conn, r.play_event_id);
    }
    match res {
        Ok(r) => match aurora_core::db::queries::get_song(conn, song_id) {
            Ok(Some(mut song)) => {
                if let Some(obj) = song.as_object_mut() {
                    obj.insert("play_count".into(), serde_json::json!(r.play_count));
                    obj.insert("last_played_at".into(), serde_json::json!(r.last_played_at));
                    obj.insert("counted".into(), serde_json::json!(r.counted));
                }
                envelope::ok(song, "ok").into_response()
            }
            Ok(None) => envelope::not_found("Song not found").into_response(),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"detail": e.to_string()})),
            )
                .into_response(),
        },
        Err(PlayError::SongNotFound) => envelope::not_found("Song not found").into_response(),
        Err(PlayError::BelowThreshold) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(serde_json::json!({"detail": "Listen below the play threshold"})),
        )
            .into_response(),
        Err(PlayError::InvalidInput(m)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"detail": m})),
        )
            .into_response(),
        Err(PlayError::Db(e)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"detail": e.to_string()})),
        )
            .into_response(),
    }
}

/// GET /api/songs/{song_id}/bleed-thumb — bleed thumbnail.
pub async fn bleed_thumb(
    State(state): State<Arc<AppState>>,
    Path(song_id): Path<i64>,
) -> Response {
    let conn = state.conn.lock().await;
    let result: Result<Option<Vec<u8>>, _> = conn.query_row(
        "SELECT bleed_thumb FROM songs WHERE id = ?1",
        [song_id],
        |row| row.get(0),
    );
    match result {
        Ok(Some(blob)) if !blob.is_empty() => {
            Response::builder()
                .status(StatusCode::OK)
                .header("content-type", "image/png")
                .header("cache-control", "public, max-age=31536000, immutable")
                .body(Body::from(blob))
                .unwrap_or_else(|_| Response::builder().status(StatusCode::INTERNAL_SERVER_ERROR).body(Body::empty()).expect("fallback"))
        }
        _ => envelope::not_found("No bleed thumb available").into_response(),
    }
}

/// GET /api/album-art/{filename} — serve album art from disk.
/// `?size=160|480` serves a smaller cached copy instead.
/// Traversal guard: strips to file name.
pub async fn album_art(
    Path(filename): Path<String>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    // Traversal guard — only use the bare filename
    let safe_name = std::path::Path::new(&filename)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("");

    if safe_name.is_empty() {
        return envelope::not_found("Album art not found").into_response();
    }

    let art_dir = aurora_core::paths::ALBUM_ART_DIR.clone();

    let art_path = art_dir.join(safe_name);
    match params.get("size").map(String::as_str) {
        None => original_art(&art_path).await,
        Some("160") => small_art(art_path, safe_name, 160).await,
        Some("480") => small_art(art_path, safe_name, 480).await,
        Some(_) => envelope::bad_request("size must be 160 or 480").into_response(),
    }
}

fn art_response(content_type: &str, bytes: Vec<u8>) -> Response {
    Response::builder()
        .status(StatusCode::OK)
        .header("content-type", content_type)
        .header("cache-control", "public, max-age=31536000, immutable")
        .body(Body::from(bytes))
        .unwrap_or_else(|_| Response::builder().status(StatusCode::INTERNAL_SERVER_ERROR).body(Body::empty()).expect("fallback"))
}

async fn original_art(art_path: &std::path::Path) -> Response {
    match tokio::fs::read(art_path).await {
        Ok(bytes) => {
            // Detect content-type from extension
            let content_type = match art_path.extension().and_then(|e| e.to_str()) {
                Some("png") => "image/png",
                Some("jpg") | Some("jpeg") => "image/jpeg",
                Some("webp") => "image/webp",
                _ => "application/octet-stream",
            };
            art_response(content_type, bytes)
        }
        Err(_) => envelope::not_found("Album art not found").into_response(),
    }
}

/// The cover fitted inside `size`×`size`; the original if it cannot be resized.
async fn small_art(art_path: PathBuf, safe_name: &str, size: u32) -> Response {
    let metadata = match tokio::fs::metadata(&art_path).await {
        Ok(m) if m.is_file() => m,
        _ => return envelope::not_found("Album art not found").into_response(),
    };
    let cache = aurora_core::paths::DATA_DIR
        .join("cache")
        .join("art")
        .join(size.to_string())
        .join(format!("{safe_name}.{}", source_key(&metadata)));
    let bytes = match tokio::fs::read(&cache).await {
        Ok(bytes) if !bytes.is_empty() => Some(bytes),
        _ => resize_and_cache(art_path.clone(), cache, size).await,
    };
    match bytes {
        Some(bytes) => {
            let png = bytes.starts_with(b"\x89PNG");
            art_response(if png { "image/png" } else { "image/jpeg" }, bytes)
        }
        None => original_art(&art_path).await,
    }
}

async fn resize_and_cache(source: PathBuf, cache: PathBuf, size: u32) -> Option<Vec<u8>> {
    // a page of a wall asks for dozens at once; each holds a whole picture in memory
    static GATE: LazyLock<Semaphore> = LazyLock::new(|| {
        let cores = std::thread::available_parallelism().map_or(2, |n| n.get());
        Semaphore::new((cores / 4).clamp(2, 4))
    });
    gated_blocking(&GATE, move || {
        let bytes = shrink(&std::fs::read(source).ok()?, size)?;
        // A failed write only costs a resize next time.
        let _ = write_atomic(&cache, &bytes);
        Some(bytes)
    })
    .await
}

/// Covers above this are served as they are rather than decoded.
const MAX_COVER_PIXELS: u64 = 64_000_000;

/// Fit inside `size`×`size` without enlarging. PNG if anything is see-through,
/// else JPEG at quality 85.
fn shrink(source: &[u8], size: u32) -> Option<Vec<u8>> {
    shrink_within(source, size, MAX_COVER_PIXELS)
}

fn shrink_within(source: &[u8], size: u32, max_pixels: u64) -> Option<Vec<u8>> {
    let reader = || ImageReader::new(Cursor::new(source)).with_guessed_format().ok();
    // Dimensions come from the header, before any pixel buffer is allocated.
    let (width, height) = reader()?.into_dimensions().ok()?;
    if u64::from(width) * u64::from(height) > max_pixels {
        return None;
    }
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(256 * 1024 * 1024);
    let mut decoder = reader()?;
    decoder.limits(limits);
    let mut image = decoder.decode().ok()?;
    if image.width() > size || image.height() > size {
        image = image.resize(size, size, FilterType::CatmullRom);
    }
    let mut out = Cursor::new(Vec::new());
    if image.color().has_alpha() && image.to_rgba8().pixels().any(|p| p[3] < u8::MAX) {
        image.write_to(&mut out, ImageFormat::Png).ok()?;
    } else {
        JpegEncoder::new_with_quality(&mut out, 85)
            .encode_image(&image.to_rgb8())
            .ok()?;
    }
    Some(out.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verify etag_and_lm produces correct ETag format on a real file.
    #[test]
    fn etag_and_lm_format_real_file() {
        let tmp = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(tmp.path(), b"test content").unwrap();
        let metadata = std::fs::metadata(tmp.path()).unwrap();
        let (etag, lm) = etag_and_lm(&metadata, metadata.len());

        // ETag must be quoted hex
        assert!(etag.starts_with('"') && etag.ends_with('"'), "ETag must be quoted: {}", etag);
        let hex = &etag[1..etag.len()-1];
        assert!(hex.chars().all(|c| c.is_ascii_hexdigit()), "ETag must be hex: {}", etag);
        assert_eq!(hex.len(), 32, "MD5 hex must be 32 chars: {}", etag);

        // Last-Modified must be RFC 1123 ending in GMT
        assert!(lm.ends_with(" GMT"), "Last-Modified must end with GMT: {}", lm);
    }

    #[test]
    fn pruning_keeps_the_newest_bin_files_and_nothing_else_is_touched() {
        use std::time::{Duration, SystemTime};
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("levels");
        std::fs::create_dir_all(dir.join("sub.bin")).unwrap();
        let outside = root.path().join("outside.bin");
        let note = dir.join("keep.txt");
        std::fs::write(&outside, b"x").unwrap();
        std::fs::write(&note, b"x").unwrap();
        for age in 0..5u64 {
            let path = dir.join(format!("{age}.bin"));
            let file = std::fs::File::create(&path).unwrap();
            file.set_modified(SystemTime::now() - Duration::from_secs(60 * age)).unwrap();
        }
        prune_levels(&dir, 2);
        let mut left: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        left.sort();
        assert_eq!(left, ["0.bin", "1.bin", "keep.txt", "sub.bin"]);
        assert!(outside.exists());
    }

    #[tokio::test]
    async fn a_panic_in_gated_work_releases_the_permit() {
        static GATE: Semaphore = Semaphore::const_new(1);
        assert_eq!(gated_blocking::<u8>(&GATE, || panic!("decoder bug")).await, None);
        let next = gated_blocking(&GATE, || Some(1u8));
        let next = tokio::time::timeout(std::time::Duration::from_secs(5), next).await;
        assert_eq!(next.expect("permit was not released"), Some(1));
    }

    #[test]
    fn a_cover_above_the_pixel_limit_is_not_decoded() {
        let mut png = Cursor::new(Vec::new());
        image::DynamicImage::from(image::RgbImage::new(200, 100))
            .write_to(&mut png, ImageFormat::Png)
            .unwrap();
        assert!(shrink_within(png.get_ref(), 160, 19_999).is_none());
        assert!(shrink_within(png.get_ref(), 160, 20_000).is_some());
    }
}
