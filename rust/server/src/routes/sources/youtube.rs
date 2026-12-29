//! YouTube, asked through the yt-dlp a listener has installed. Off until it is switched on.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use aurora_core::db::queries::ImportSong;
use aurora_core::db::waiting::{Outside, is_surely};
use aurora_core::scanner::parse_artists;
use axum::http::StatusCode;
use chrono::Utc;
use serde_json::{Value, json};

use super::super::addons::AddonState;
use super::yt_dlp::{YtDlp, no, out_of_date};
use super::{Answer, Call, Refusal, Source};

/// Longer than this it is an album, a mix or a talk.
const LONGEST_SONG: i64 = 20 * 60;
const MOST_FOUND: u32 = 20;
const LONGEST_SEARCH: usize = 200;
/// An address is not begun with when it ends this soon.
const LEAST_LEFT: i64 = 60;
/// Whoever asks again right after a refusal, as a player does, gets the same one.
const REFUSED_FOR: Duration = Duration::from_secs(5);
/// What was not there is not searched for again so soon.
const NOT_THERE_FOR: Duration = Duration::from_secs(60 * 60);
const MOST_KEPT: usize = 300;
/// A waiting song is looked for among this many.
const LOOKED_AT: u32 = 10;

pub struct YouTube {
    program: YtDlp,
    /// A place on this computer that files may come from, for tests.
    files: Option<String>,
    known: OnePerQuestion<Known>,
    found: OnePerQuestion<(Result<Outside, Refusal>, Instant)>,
}

/// The last answer to each question. Whoever asks holds its place, so that others wait for the same answer.
struct OnePerQuestion<T>(Mutex<HashMap<String, Arc<tokio::sync::Mutex<Option<T>>>>>);

impl<T> Default for OnePerQuestion<T> {
    fn default() -> Self {
        Self(Mutex::default())
    }
}

impl<T> OnePerQuestion<T> {
    fn place(&self, question: &str) -> Arc<tokio::sync::Mutex<Option<T>>> {
        let mut all = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if all.len() >= MOST_KEPT {
            all.retain(|_, place| Arc::strong_count(place) > 1);
        }
        all.entry(question.to_string()).or_default().clone()
    }
}

/// What yt-dlp said last about a song.
enum Known {
    At(Address),
    Refused(Refusal, Instant),
}

#[derive(Clone)]
struct Address {
    url: String,
    format: String,
    ends: i64,
}

impl Default for YouTube {
    fn default() -> Self {
        // for tests, which never start the real one
        let given = std::env::var_os("AURORA_YTDLP").map(PathBuf::from);
        let files = given.is_some().then(|| std::env::var("AURORA_YTDLP_FILES").ok()).flatten();
        Self::with(given, files, None)
    }
}

impl YouTube {
    /// With this program instead of the one that is found, which may name files at `files`, and with another time limit.
    pub fn with(program: Option<PathBuf>, files: Option<String>, patience: Option<Duration>) -> Self {
        Self { program: YtDlp::new(program, patience), files, known: OnePerQuestion::default(), found: OnePerQuestion::default() }
    }

    async fn search(&self, words: &str, limit: u32, ahead: bool) -> Result<Vec<Video>, Refusal> {
        let words: String = words.chars().map(|c| if c.is_control() { ' ' } else { c }).take(LONGEST_SEARCH).collect();
        let what = format!("ytsearch{}:{}", limit.clamp(1, MOST_FOUND), words.trim());
        let answer = self.program.ask(&["--flat-playlist", "-J"], &what, ahead).await?;
        let answer: Value = serde_json::from_slice(&answer).map_err(|_| out_of_date())?;
        let found = answer["entries"].as_array().ok_or_else(out_of_date)?;
        let mut songs: Vec<Video> = found.iter().filter_map(Video::read).collect();
        songs.sort_by_key(|song| !song.official);
        Ok(songs)
    }

    /// The address of a song's sound, asked for once however many wait for it. `ended`: one that does not work any more.
    async fn address(&self, id: &str, ended: Option<&str>, ahead: bool) -> Result<Address, Refusal> {
        let place = self.known.place(id);
        let mut known = place.lock().await;
        match &*known {
            Some(Known::At(at)) if ended != Some(at.url.as_str()) && at.ends > Utc::now().timestamp() + LEAST_LEFT => return Ok(at.clone()),
            Some(Known::Refused(refusal, when)) if when.elapsed() < REFUSED_FOR => return Err(refusal.clone()),
            _ => {}
        }
        let answer = self.ask_address(id, ahead).await;
        *known = Some(match &answer {
            Ok(at) => Known::At(at.clone()),
            Err(refusal) => Known::Refused(refusal.clone(), Instant::now()),
        });
        answer
    }

    async fn ask_address(&self, id: &str, ahead: bool) -> Result<Address, Refusal> {
        let options = ["-f", "bestaudio[ext=m4a]/bestaudio", "--print", "%(.{url,ext,live_status})j"];
        let answer = self.program.ask(&options, &format!("https://www.youtube.com/watch?v={id}"), ahead).await?;
        let answer: Value = serde_json::from_slice(&answer).map_err(|_| out_of_date())?;
        if answer["live_status"] == "is_live" {
            return Err(no(StatusCode::NOT_FOUND, "This is a live stream, not a song."));
        }
        let url = answer["url"].as_str().ok_or_else(out_of_date)?.to_string();
        let ends = url::Url::parse(&url)
            .ok()
            .and_then(|url| url.query_pairs().find(|(name, _)| name == "expire").and_then(|(_, at)| at.parse().ok()))
            .unwrap_or_else(|| Utc::now().timestamp() + 3600);
        Ok(Address { url, format: answer["ext"].as_str().unwrap_or("m4a").to_string(), ends })
    }
}

impl Source for YouTube {
    fn manifest(&self) -> Value {
        json!({"id": "aurora.youtube", "name": "YouTube", "version": "1.0.0", "resources": ["search", "stream"]})
    }

    fn files(&self) -> Option<&str> {
        self.files.as_deref()
    }

    fn has_song(&self, id: &str) -> bool {
        id.len() == 11 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    }

    fn is_ready(&self) -> bool {
        self.program.program().is_some()
    }

    fn refused(&self) -> Refusal {
        out_of_date()
    }

    fn answer<'a>(&'a self, call: Call<'a>, _: &'a AddonState) -> Answer<'a> {
        Box::pin(async move {
            match call {
                Call::Search { q, .. } if q.trim().is_empty() => Ok(json!({"tracks": []})),
                Call::Search { q, limit } => {
                    let found = self.search(q, limit, false).await?;
                    Ok(json!({"tracks": found.iter().map(Video::track).collect::<Vec<_>>()}))
                }
                Call::Stream { id, .. } if !self.has_song(id) => Err(no(StatusCode::BAD_REQUEST, "Invalid external id")),
                Call::Stream { id, ended, ahead } => {
                    let at = self.address(id, ended, ahead).await?;
                    Ok(json!({"url": at.url, "format": at.format, "expiresAt": at.ends}))
                }
                Call::Lyrics { .. } => Ok(json!({"lyrics": ""})),
            }
        })
    }

    fn find<'a>(&'a self, wanted: &'a ImportSong, ahead: bool) -> Answer<'a, Outside> {
        Box::pin(async move {
            let wanted = &with_artist(wanted);
            if wanted.artist.trim().is_empty() || wanted.title.trim().is_empty() {
                return Err(not_there());
            }
            let words = format!("{} {}", wanted.artist, wanted.title);
            let place = self.found.place(&format!("{words}\n{:?}\n{:?}", wanted.album, wanted.duration));
            let mut found = place.lock().await;
            if let Some((answer, when)) = &*found {
                let not_there = answer.as_ref().is_err_and(|(status, _)| *status == StatusCode::NOT_FOUND);
                if when.elapsed() < if not_there { NOT_THERE_FOR } else { REFUSED_FOR } {
                    return answer.clone();
                }
            }
            let answer = self.search(&words, LOOKED_AT, ahead).await.and_then(|videos| {
                let video = videos.into_iter().find(|video| video.is_surely(wanted)).ok_or_else(not_there)?;
                Ok(Outside { id: video.id, cover: video.cover })
            });
            *found = Some((answer.clone(), Instant::now()));
            answer
        })
    }
}

fn not_there() -> Refusal {
    no(StatusCode::NOT_FOUND, "YouTube has nothing that surely is this song.")
}

/// A line that names no artist may have it in front of its title: "Mira Vale - Paper Boats".
fn with_artist(line: &ImportSong) -> ImportSong {
    match line.title.split_once(" - ") {
        Some((artist, title)) if line.artist.trim().is_empty() => {
            ImportSong { artist: artist.trim().to_string(), title: title.trim().to_string(), ..line.clone() }
        }
        _ => line.clone(),
    }
}

/// One that a search found and that may be a song.
struct Video {
    id: String,
    title: String,
    channel: String,
    seconds: i64,
    cover: Option<String>,
    /// From a channel YouTube has checked, or one it made for an artist.
    official: bool,
}

/// What YouTube calls the channels it makes for artists: "Mira Vale - Topic".
const TOPIC: &str = " - Topic";

impl Video {
    fn read(entry: &Value) -> Option<Self> {
        let text = |key: &str| entry[key].as_str().map(str::trim).filter(|s| !s.is_empty());
        let seconds = entry["duration"].as_f64()? as i64;
        let live = matches!(entry["live_status"].as_str(), Some("is_live" | "is_upcoming" | "post_live"));
        if live || !(1..=LONGEST_SONG).contains(&seconds) {
            return None;
        }
        let channel = text("channel").or_else(|| text("uploader"))?;
        let covers = entry["thumbnails"].as_array();
        let cover = covers.into_iter().flatten().filter(|c| c["url"].is_string()).max_by_key(|c| c["width"].as_u64().unwrap_or(0));
        Some(Self {
            id: text("id")?.to_string(),
            title: text("title")?.to_string(),
            channel: channel.to_string(),
            seconds,
            cover: cover.and_then(|c| c["url"].as_str()).map(str::to_string),
            official: entry["channel_is_verified"] == true || channel.ends_with(TOPIC),
        })
    }

    /// The title and artist fit in one of the ways they are written here, and the length does. Without a length to go by
    /// it has to come from a channel that is known to be the artist's or a label's.
    fn is_surely(&self, wanted: &ImportSong) -> bool {
        if !self.official && wanted.duration.is_none_or(|seconds| seconds <= 0.0) {
            return false;
        }
        let title = without_notes(&self.title);
        let channel = self.channel.strip_suffix(TOPIC).unwrap_or(&self.channel);
        let artist = parse_artists(&wanted.artist).0;
        // "MiraValeVEVO" is Mira Vale
        let channel = if plain(channel) == plain(&artist) { &artist } else { channel };
        let halves = halves(&title);
        let written = [(title.as_str(), channel)].into_iter().chain(halves).chain(halves.map(|(a, b)| (b, a)));
        let seconds = Some(self.seconds as f64);
        written.into_iter().any(|(title, artist)| is_surely(wanted, title, artist, seconds))
    }

    /// Title and artist. They are taken apart only where the channel itself is the artist that stands before the dash.
    fn names(&self) -> (&str, &str) {
        if let Some(artist) = self.channel.strip_suffix(TOPIC) {
            return (&self.title, artist);
        }
        match halves(&self.title) {
            Some((artist, title)) if plain(artist) == plain(&self.channel) && !title.trim().is_empty() => (title.trim(), artist.trim()),
            _ => (&self.title, &self.channel),
        }
    }

    fn track(&self) -> Value {
        let (title, artist) = self.names();
        json!({
            "id": self.id, "title": title, "artist": artist, "duration": self.seconds, "artworkURL": self.cover, "format": "m4a",
        })
    }
}

/// What stands before the first dash of a title, and what after it.
fn halves(title: &str) -> Option<(&str, &str)> {
    let first = [" - ", " – ", " — "].into_iter().filter_map(|dash| Some((title.find(dash)?, dash))).min();
    first.and_then(|(_, dash)| title.split_once(dash))
}

/// "Paper Boats (Official Video)" is "Paper Boats": brackets that only say what sort of video it is.
fn without_notes(title: &str) -> String {
    const NOTES: [&str; 15] = [
        "official", "music", "video", "audio", "lyric", "lyrics", "visualizer", "visualiser", "clip", "mv", "hd", "hq", "4k", "with", "original",
    ];
    let mut left = String::new();
    let mut rest = title;
    while let Some(open) = rest.find(['(', '[']) {
        let Some(end) = rest[open..].find([')', ']']).map(|n| open + n) else { break };
        let mut words = rest[open + 1..end].split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty());
        let note = words.all(|w| NOTES.contains(&w.to_lowercase().as_str()));
        left.push_str(if note { &rest[..open] } else { &rest[..=end] });
        rest = &rest[end + 1..];
    }
    left.push_str(rest);
    left.trim().to_string()
}

/// "Mira Vale", "MiraValeVEVO" and "Mira Vale Official" are one name.
fn plain(name: &str) -> String {
    let name: String = name.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect();
    let short = name.strip_suffix("vevo").or_else(|| name.strip_suffix("official")).unwrap_or(&name);
    if short.is_empty() { name } else { short.to_string() }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn video(title: &str, channel: &str) -> Value {
        json!({"id": "aaaaaaaaaaa", "title": title, "channel": channel, "duration": 200.0})
    }

    #[test]
    fn title_and_artist_are_taken_apart_only_where_it_is_safe() {
        for (title, channel, names) in [
            ("Paper Boats", "Mira Vale - Topic", ("Paper Boats", "Mira Vale")),
            ("Low - High", "Mira Vale - Topic", ("Low - High", "Mira Vale")),
            ("Mira Vale - Paper Boats", "Mira Vale", ("Paper Boats", "Mira Vale")),
            ("Mira Vale – Paper Boats - Live", "MiraValeVEVO", ("Paper Boats - Live", "Mira Vale")),
            ("Mira Vale - Paper Boats", "Harbor Records", ("Mira Vale - Paper Boats", "Harbor Records")),
            ("Paper Boats - Mira Vale", "Mira Vale", ("Paper Boats - Mira Vale", "Mira Vale")),
            ("Paper Boats", "Mira Vale", ("Paper Boats", "Mira Vale")),
        ] {
            assert_eq!(Video::read(&video(title, channel)).unwrap().names(), names, "{title}");
        }
    }

    #[test]
    fn a_waiting_song_is_found_only_where_title_artist_and_length_fit() {
        let wanted = |title: &str, artist: &str, duration| ImportSong { title: title.into(), artist: artist.into(), duration, ..ImportSong::default() };
        let boats = wanted("Paper Boats", "Mira Vale", Some(203.0));
        for (title, channel, surely) in [
            ("Paper Boats", "Mira Vale - Topic", true),
            ("Paper Boats (Official Music Video) [4K]", "MiraValeVEVO", true),
            ("Mira Vale - Paper Boats (Lyrics)", "Some Fan", true),
            ("Paper Boats – Mira Vale", "Some Fan", true),
            ("Mira Vale - Paper Boats (Live at the Harbor)", "Mira Vale", false),
            ("Mira Vale - Paper Boats (Piano Cover)", "Some Fan", false),
            ("Paper Boats", "Some Fan", false),
            ("Oro Lind - Paper Boats", "Mira Vale", false),
        ] {
            assert_eq!(Video::read(&video(title, channel)).unwrap().is_surely(&boats), surely, "{title} of {channel}");
        }
        let topic = Video::read(&video("Paper Boats", "Mira Vale - Topic")).unwrap();
        let fan = Video::read(&video("Mira Vale - Paper Boats", "Some Fan")).unwrap();
        for (duration, by_topic, by_fan) in [(Some(205.0), true, true), (Some(206.0), false, false), (None, true, false), (Some(0.0), true, false)] {
            let line = wanted("Paper Boats", "Mira Vale", duration);
            assert_eq!((topic.is_surely(&line), fan.is_surely(&line)), (by_topic, by_fan), "{duration:?}");
        }
        assert!(topic.is_surely(&with_artist(&wanted("Mira Vale - Paper Boats", "", None))));
    }

    #[test]
    fn live_streams_and_long_ones_are_no_songs() {
        assert!(Video::read(&video("A", "B")).is_some());
        for (key, value) in [("duration", json!(1201)), ("duration", json!(null)), ("live_status", json!("is_live")), ("channel", json!(null))] {
            let mut entry = video("A", "B");
            entry[key] = value;
            assert!(Video::read(&entry).is_none(), "{key}");
        }
    }

    #[test]
    fn an_id_is_eleven_letters() {
        let source = YouTube::with(None, None, None);
        assert!(source.has_song("a-_4567890Z"));
        for id in ["", "short", "twelveletter", "../../../ab", "aaaaaaaaaa ", "--exec=abcd", "ääääää"] {
            assert!(!source.has_song(id), "{id}");
        }
    }
}
