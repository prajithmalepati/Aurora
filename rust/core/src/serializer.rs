//! Canonical song serializer.
//!
//! Every endpoint that returns song data uses these functions.
//! No HTTP dependencies — pure data transformation.

use std::borrow::Cow;

use serde_json::Value;

/// Parse a comma-separated tag string into a deduplicated, ordered list.
///
/// Preserves first-occurrence order.
pub(crate) fn parse_tags(tags_str: Option<&str>) -> Vec<String> {
    let csv = match tags_str {
        Some(s) => s,
        None => return Vec::new(),
    };
    let mut seen = std::collections::HashSet::new();
    let mut result = Vec::new();
    for name in csv.split(',') {
        let trimmed = name.trim().to_string();
        if !trimmed.is_empty() && seen.insert(trimmed.clone()) {
            result.push(trimmed);
        }
    }
    result
}

/// The playlists joined by `SONG_SELECT` (`id:name,...`), each once, in their order. A comma inside a name is written
/// as the unit separator there.
pub(crate) fn playlist_refs(joined: Option<&str>) -> Vec<(i64, Cow<'_, str>)> {
    let mut lists: Vec<(i64, Cow<str>)> = Vec::new();
    for item in joined.unwrap_or_default().split(',') {
        let Some((id, name)) = item.split_once(':') else { continue };
        let Ok(id) = id.trim().parse() else { continue };
        if lists.iter().any(|&(other, _)| other == id) {
            continue;
        }
        let name = name.trim();
        lists.push((id, if name.contains('\u{1f}') { name.replace('\u{1f}', ",").into() } else { name.into() }));
    }
    lists
}

fn playlists_to_json(joined: Option<&str>) -> Vec<Value> {
    playlist_refs(joined).into_iter().map(|(id, name)| serde_json::json!({ "id": id, "name": name })).collect()
}

/// Safely parse a JSON string, returning None on failure.
fn safe_json_loads(raw: Option<&str>) -> Option<Value> {
    let s = raw?;
    if s.is_empty() {
        return None;
    }
    serde_json::from_str(s).ok()
}

/// Serialize a song row into the canonical response shape.
///
/// All ~37 fields are always present (nulls for missing values).
/// `include_peaks`: true for single-song GET (has waveform_peaks),
///                  false for list/filter endpoints (no waveform_peaks).
///
/// # Parameters
/// All values come directly from SQLite row columns.
#[expect(clippy::too_many_arguments, reason = "one for each column")]
pub(crate) fn song_to_json(
    id: i64,
    title: &str,
    artist: &str,
    album: Option<&str>,
    duration: Option<i64>,
    file_path: Option<&str>,
    file_format: Option<&str>,
    album_art_path: Option<&str>,
    source: &str,
    bitrate: Option<i64>,
    sample_rate: Option<i64>,
    bit_depth: Option<i64>,
    file_size: Option<i64>,
    waveform_peaks: Option<&str>,
    dominant_color: Option<&str>,
    dominant_color_2: Option<&str>,
    replaygain_track_gain: Option<f64>,
    replaygain_track_peak: Option<f64>,
    replaygain_album_gain: Option<f64>,
    replaygain_album_peak: Option<f64>,
    artists: Option<&str>,
    featured_artists: Option<&str>,
    stream_url: Option<&str>,
    stream_url_expires_at: Option<&str>,
    artwork_url: Option<&str>,
    tags_csv: Option<&str>,
    playlists_csv: Option<&str>,
    created_at: &str,
    updated_at: &str,
    include_peaks: bool,
) -> Value {
    let mut map = serde_json::Map::new();

    map.insert("id".into(), Value::Number(id.into()));
    map.insert("title".into(), Value::String(title.to_string()));
    map.insert("artist".into(), Value::String(artist.to_string()));
    map.insert("album".into(), album.into());
    map.insert("artists".into(), safe_json_loads(artists).unwrap_or(Value::Null));
    map.insert("featured_artists".into(), safe_json_loads(featured_artists).unwrap_or(Value::Null));
    map.insert("duration".into(), duration.into());
    map.insert("file_path".into(), file_path.into());
    map.insert("file_format".into(), file_format.into());
    map.insert("album_art_path".into(), json_opt_nullable_str(album_art_path));
    map.insert("source".into(), Value::String(source.to_string()));
    map.insert("tags".into(), Value::Array(parse_tags(tags_csv).into_iter().map(Value::String).collect()));
    map.insert("playlists".into(), Value::Array(playlists_to_json(playlists_csv)));
    map.insert("created_at".into(), Value::String(created_at.to_string()));
    map.insert("updated_at".into(), Value::String(updated_at.to_string()));
    map.insert("start_time_ms".into(), Value::Number(0.into()));
    map.insert("end_time_ms".into(), Value::Number(0.into()));
    map.insert("position".into(), Value::Null);
    map.insert("bitrate".into(), bitrate.into());
    map.insert("sample_rate".into(), sample_rate.into());
    map.insert("bit_depth".into(), bit_depth.into());
    map.insert("file_size".into(), file_size.into());
    map.insert("dominant_color".into(), dominant_color.into());
    map.insert("dominant_color_2".into(), dominant_color_2.into());
    map.insert("replaygain_track_gain".into(), replaygain_track_gain.into());
    map.insert("replaygain_track_peak".into(), replaygain_track_peak.into());
    map.insert("replaygain_album_gain".into(), replaygain_album_gain.into());
    map.insert("replaygain_album_peak".into(), replaygain_album_peak.into());
    map.insert("stream_url".into(), stream_url.into());
    map.insert("stream_url_expires_at".into(), stream_url_expires_at.into());
    map.insert("artwork_url".into(), artwork_url.into());

    if include_peaks {
        map.insert("waveform_peaks".into(), safe_json_loads(waveform_peaks).unwrap_or(Value::Null));
    }

    Value::Object(map)
}

/// The database may hold "" where the answer says null (`album_art_path`).
fn json_opt_nullable_str(v: Option<&str>) -> Value {
    v.filter(|s| !s.is_empty()).into()
}

/// Serialize a playlist for the list view (no songs array).
#[expect(clippy::too_many_arguments, reason = "one for each column")]
pub(crate) fn playlist_to_json(
    id: i64,
    name: &str,
    color: Option<&str>,
    emoji: Option<&str>,
    image_url: Option<&str>,
    crossfade_enabled: Option<i64>,
    crossfade_duration_s: Option<i64>,
    song_count: i64,
    dominant_color: Option<&str>,
    dominant_color_2: Option<&str>,
    created_at: &str,
    updated_at: &str,
    crossfade_curve: Option<&str>,
) -> Value {
    let mut playlist = serde_json::json!({
        "id": id,
        "name": name,
        "color": color,
        "emoji": emoji,
        "image_url": image_url,
        "crossfade_enabled": crossfade_enabled,
        "crossfade_duration_s": crossfade_duration_s,
        "song_count": song_count,
        "dominant_color": dominant_color,
        "dominant_color_2": dominant_color_2,
        "created_at": created_at,
        "updated_at": updated_at,
    });
    // there only for a playlist with a shape of its own
    if let Some(curve) = crossfade_curve {
        playlist["crossfade_curve"] = curve.into();
    }
    playlist
}

/// Serialize a song in playlist context.
///
/// Like `song_to_json` but:
/// - `created_at` / `updated_at` are empty strings (PLAYLIST_SONG_SELECT omits them)
/// - `playlists` is always `[]` (no playlist aggregation in playlist context)
/// - `position`, `start_time_ms`, `end_time_ms` come from playlist_songs
/// - No `waveform_peaks` field
#[expect(clippy::too_many_arguments, reason = "one for each column")]
pub(crate) fn song_to_playlist_json(
    id: i64,
    title: &str,
    artist: &str,
    album: Option<&str>,
    duration: Option<i64>,
    file_path: Option<&str>,
    file_format: Option<&str>,
    album_art_path: Option<&str>,
    source: &str,
    bitrate: Option<i64>,
    sample_rate: Option<i64>,
    bit_depth: Option<i64>,
    file_size: Option<i64>,
    dominant_color: Option<&str>,
    dominant_color_2: Option<&str>,
    replaygain_track_gain: Option<f64>,
    replaygain_track_peak: Option<f64>,
    replaygain_album_gain: Option<f64>,
    replaygain_album_peak: Option<f64>,
    artists: Option<&str>,
    featured_artists: Option<&str>,
    stream_url: Option<&str>,
    stream_url_expires_at: Option<&str>,
    artwork_url: Option<&str>,
    tags_csv: Option<&str>,
    start_time_ms: i64,
    end_time_ms: i64,
    position: i64,
) -> Value {
    let mut map = serde_json::Map::new();

    map.insert("id".into(), Value::Number(id.into()));
    map.insert("title".into(), Value::String(title.to_string()));
    map.insert("artist".into(), Value::String(artist.to_string()));
    map.insert("album".into(), album.into());
    map.insert("artists".into(), safe_json_loads(artists).unwrap_or(Value::Null));
    map.insert("featured_artists".into(), safe_json_loads(featured_artists).unwrap_or(Value::Null));
    map.insert("duration".into(), duration.into());
    map.insert("file_path".into(), file_path.into());
    map.insert("file_format".into(), file_format.into());
    map.insert("album_art_path".into(), json_opt_nullable_str(album_art_path));
    map.insert("source".into(), Value::String(source.to_string()));
    map.insert("tags".into(), Value::Array(parse_tags(tags_csv).into_iter().map(Value::String).collect()));
    map.insert("playlists".into(), Value::Array(vec![]));
    map.insert("created_at".into(), Value::String("".into()));
    map.insert("updated_at".into(), Value::String("".into()));
    map.insert("start_time_ms".into(), Value::Number(start_time_ms.into()));
    map.insert("end_time_ms".into(), Value::Number(end_time_ms.into()));
    map.insert("position".into(), Value::Number(position.into()));
    map.insert("bitrate".into(), bitrate.into());
    map.insert("sample_rate".into(), sample_rate.into());
    map.insert("bit_depth".into(), bit_depth.into());
    map.insert("file_size".into(), file_size.into());
    map.insert("dominant_color".into(), dominant_color.into());
    map.insert("dominant_color_2".into(), dominant_color_2.into());
    map.insert("replaygain_track_gain".into(), replaygain_track_gain.into());
    map.insert("replaygain_track_peak".into(), replaygain_track_peak.into());
    map.insert("replaygain_album_gain".into(), replaygain_album_gain.into());
    map.insert("replaygain_album_peak".into(), replaygain_album_peak.into());
    map.insert("stream_url".into(), stream_url.into());
    map.insert("stream_url_expires_at".into(), stream_url_expires_at.into());
    map.insert("artwork_url".into(), artwork_url.into());

    Value::Object(map)
}
