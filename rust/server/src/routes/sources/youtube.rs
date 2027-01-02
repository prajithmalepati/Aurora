//! YouTube, asked through the yt-dlp a listener has installed. Off until it is switched on.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use aurora_core::db::queries::ImportSong;
use aurora_core::db::videos;
use aurora_core::scanner::artists::credit;
use aurora_core::db::sought::Outside;
use axum::http::StatusCode;
use chrono::Utc;
use serde_json::{Value, json};

use super::super::addons::{AddonState, is_open};
use super::python::Python;
use super::yt_dlp::{Origin, YtDlp, no, out_of_date};
use super::{Answer, Call, Refusal, Singers, Source, When};

/// Longer than this it is an album, a mix or a talk.
const LONGEST_SONG: i64 = 20 * 60;
const MOST_FOUND: u32 = 20;
/// The first songs of the mix YouTube has for a song, which begins with the song itself.
const OF_MIX: &str = "1:25";
const LONGEST_SEARCH: usize = 200;
/// An address is not begun with when it ends this soon.
const LEAST_LEFT: i64 = 60;
/// Some addresses are opened a few seconds after they are given: until then the host refuses them, which is looked at
/// this often, and for this long at most.
const LOOK_EVERY: Duration = Duration::from_millis(400);
const LONGEST_WAIT: i64 = 15;
const OPENS_LATE: i64 = 3;
/// Whoever asks again right after a refusal, as a player does, gets the same one.
const REFUSED_FOR: Duration = Duration::from_secs(5);
/// What was not there is not searched for again so soon.
const NOT_THERE_FOR: Duration = Duration::from_secs(60 * 60);
const MOST_KEPT: usize = 300;
/// A waiting song is looked for among this many.
const LOOKED_AT: u32 = 10;
const MOST_BY_CODE: u32 = 5;

pub struct YouTube {
    program: YtDlp,
    /// A place on this computer that files may come from, for tests.
    files: Option<String>,
    known: OnePerQuestion<Known>,
    found: OnePerQuestion<(Result<Outside, Refusal>, Instant)>,
    sung: Mutex<HashMap<String, Singers>>,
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
        match super::python_here() {
            Some(starter) if given.is_none() => Self::handed_over(starter, aurora_core::paths::DB_PATH.with_file_name("python")),
            _ => {
                let winget = given.is_some().then(|| std::env::var_os("AURORA_WINGET")).flatten();
                let it = Self::with(given, files, None);
                if let Some(winget) = winget { it.installed_by(winget.into()) } else { it }
            }
        }
    }
}

impl YouTube {
    /// With this program instead of the one that is found, which may name files at `files`, and with another time limit.
    pub fn with(program: Option<PathBuf>, files: Option<String>, patience: Option<Duration>) -> Self {
        Self::of(YtDlp::new(program.map_or(Origin::Installed, Origin::Given), patience), files)
    }

    /// Through a yt-dlp the listener hands over, which the Python that `starter` starts runs from `folder`.
    pub fn handed_over(starter: PathBuf, folder: PathBuf) -> Self {
        Self::of(YtDlp::new(Origin::HandedOver(Arc::new(Python::new(starter, folder))), None), None)
    }

    fn of(program: YtDlp, files: Option<String>) -> Self {
        Self { program, files, known: OnePerQuestion::default(), found: OnePerQuestion::default(), sung: Mutex::default() }
    }

    /// With this program in place of winget.
    #[must_use]
    pub fn installed_by(mut self, winget: PathBuf) -> Self {
        self.program.installed_by(winget);
        self
    }

    /// With another pause between the searches of [`When::Sometime`].
    #[must_use]
    pub fn pausing(mut self, pause: Duration) -> Self {
        self.program.pause = pause;
        self
    }

    async fn search(&self, words: &str, limit: u32, when: When) -> Result<Vec<Video>, Refusal> {
        let words: String = words.chars().map(|c| if c.is_control() { ' ' } else { c }).take(LONGEST_SEARCH).collect();
        let what = format!("ytsearch{}:{}", limit.clamp(1, MOST_FOUND), words.trim());
        let answer = self.program.ask(&["--flat-playlist", "-J"], &what, when).await?;
        let answer: Value = serde_json::from_slice(&answer).map_err(|_| out_of_date())?;
        let found = answer["entries"].as_array().ok_or_else(out_of_date)?;
        let mut songs: Vec<Video> = found.iter().filter_map(Video::read).collect();
        songs.sort_by_key(|song| !song.official);
        Ok(songs)
    }

    /// The songs YouTube lets follow this one; none for a video it does not take for music.
    async fn similar(&self, id: &str) -> Result<Vec<Video>, Refusal> {
        let what = format!("https://www.youtube.com/watch?v={id}&list=RDAMVM{id}");
        // without a mix yt-dlp answers with the video itself, whose sound does not matter here
        let options = ["--flat-playlist", "--ignore-no-formats-error", "--playlist-items", OF_MIX, "-J"];
        let answer = self.program.ask(&options, &what, When::Ahead).await?;
        let answer: Value = serde_json::from_slice(&answer).map_err(|_| out_of_date())?;
        let found = answer["entries"].as_array().into_iter().flatten().filter_map(Video::read);
        Ok(found.filter(|song| song.id != id).collect())
    }

    /// By the code of the recording, which a label gives YouTube with the song, then by its names, then by its film.
    async fn look_for(&self, wanted: &ImportSong, names: &str, when: When) -> Result<Outside, Refusal> {
        let judge = |found: &[Video], by: fn(&ImportSong, &[videos::Video]) -> Option<usize>| {
            let read: Vec<videos::Video> = found.iter().map(Video::to_judge).collect();
            by(wanted, &read).map(|at| Outside { id: found[at].id.clone(), cover: found[at].cover.clone() })
        };
        if let Some(code) = &wanted.isrc {
            let found = self.search(&format!("\"{code}\""), MOST_BY_CODE, when).await?;
            if let Some(song) = judge(&found, videos::by_code) {
                return Ok(song);
            }
        }
        let mut found = self.search(names, LOOKED_AT, when).await?;
        if let Some(song) = judge(&found, |line, videos| videos::by_names(line, videos, false)) {
            return Ok(song);
        }
        if let Some(words) = videos::film_words(wanted) {
            found.extend(self.search(&words, LOOKED_AT, when).await?);
        }
        judge(&found, |line, videos| videos::by_names(line, videos, true)).ok_or_else(not_there)
    }

    /// The address of a song's sound, asked for once however many wait for it. `ended`: one that does not work any more.
    async fn address(&self, id: &str, opus: bool, ended: Option<&str>, when: When, addons: &AddonState) -> Result<Address, Refusal> {
        let place = self.known.place(&format!("{id} {opus}"));
        let mut known = place.lock().await;
        match &*known {
            Some(Known::At(at)) if ended != Some(at.url.as_str()) && at.ends > Utc::now().timestamp() + LEAST_LEFT => return Ok(at.clone()),
            Some(Known::Refused(refusal, when)) if when.elapsed() < REFUSED_FOR => return Err(refusal.clone()),
            _ => {}
        }
        // it goes on with the same file: what was AAC before stays so
        let was_other = matches!(&*known, Some(Known::At(at)) if ended == Some(at.url.as_str()) && at.format != "webm");
        let answer = self.ask_address(id, opus && !was_other, when, addons).await;
        *known = Some(match &answer {
            Ok(at) => Known::At(at.clone()),
            Err(refusal) => Known::Refused(refusal.clone(), Instant::now()),
        });
        answer
    }

    fn remember_singers(&self, id: &str, answer: &Value) {
        let Some(channel) = answer["channel"].as_str() else { return };
        let known: Vec<String> = answer["artists"].as_array().into_iter().flatten().filter_map(|name| name.as_str().map(str::to_string)).collect();
        let names = videos::singers(channel, &known, answer["description"].as_str().unwrap_or_default());
        if names.is_empty() {
            return;
        }
        let mut sung = self.sung.lock().unwrap_or_else(PoisonError::into_inner);
        if sung.len() >= MOST_KEPT {
            sung.clear();
        }
        sung.insert(id.to_string(), Singers { channel: channel.to_string(), names });
    }

    async fn ask_address(&self, id: &str, opus: bool, when: When, addons: &AddonState) -> Result<Address, Refusal> {
        // at the same size Opus keeps the highs that AAC leaves out
        let formats = if opus { "bestaudio[acodec=opus]/bestaudio[ext=m4a]/bestaudio" } else { "bestaudio[ext=m4a]/bestaudio" };
        let options = ["-f", formats, "--print", "%(.{url,ext,live_status,available_at,channel,artists,description})j"];
        let answer = self.program.ask(&options, &format!("https://www.youtube.com/watch?v={id}"), when).await?;
        let answer: Value = serde_json::from_slice(&answer).map_err(|_| out_of_date())?;
        if answer["live_status"] == "is_live" {
            return Err(no(StatusCode::NOT_FOUND, "This is a live stream, not a song."));
        }
        let url = answer["url"].as_str().ok_or_else(out_of_date)?.to_string();
        self.remember_singers(id, &answer);
        // it can be open well before the time yt-dlp names, or a little after it
        let opens = answer["available_at"].as_i64().unwrap_or(0) + OPENS_LATE;
        let longest = Utc::now().timestamp() + LONGEST_WAIT;
        while Utc::now().timestamp() <= opens.min(longest) && !is_open(addons, self.files(), &url).await {
            tokio::time::sleep(LOOK_EVERY).await;
        }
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

    fn handed_over(&self) -> Option<Option<String>> {
        self.program.handed_over().map(|python| python.version())
    }

    fn take(&self, file: Vec<u8>) -> Answer<'_, ()> {
        Box::pin(self.program.take(file))
    }

    fn has_deno(&self) -> Option<bool> {
        self.program.has_deno()
    }

    fn can_install(&self) -> bool {
        self.program.can_install()
    }

    fn install(&self) -> Answer<'_, ()> {
        Box::pin(self.program.install())
    }

    fn refused(&self) -> Refusal {
        out_of_date()
    }

    fn singers(&self, id: &str) -> Option<Singers> {
        self.sung.lock().unwrap_or_else(PoisonError::into_inner).get(id).cloned()
    }

    fn answer<'a>(&'a self, call: Call<'a>, addons: &'a AddonState) -> Answer<'a> {
        Box::pin(async move {
            match call {
                Call::Search { q, .. } if q.trim().is_empty() => Ok(json!({"tracks": []})),
                Call::Search { q, limit } => {
                    let found = self.search(q, limit, When::Now).await?;
                    Ok(json!({"tracks": found.iter().map(Video::track).collect::<Vec<_>>()}))
                }
                Call::Similar { id } | Call::Stream { id, .. } if !self.has_song(id) => Err(no(StatusCode::BAD_REQUEST, "Invalid external id")),
                Call::Similar { id } => {
                    let found = self.similar(id).await?;
                    Ok(json!({"tracks": found.iter().map(Video::track).collect::<Vec<_>>()}))
                }
                Call::Stream { id, ended, ahead, opus } => {
                    let when = if ahead { When::Ahead } else { When::Now };
                    let at = self.address(id, opus, ended, when, addons).await?;
                    Ok(json!({"url": at.url, "format": at.format, "expiresAt": at.ends}))
                }
                Call::Lyrics { .. } => Ok(json!({"lyrics": ""})),
            }
        })
    }

    fn find<'a>(&'a self, wanted: &'a ImportSong, when: When) -> Answer<'a, Outside> {
        Box::pin(async move {
            if wanted.title.trim().is_empty() || (wanted.artist.trim().is_empty() && videos::film_words(wanted).is_none()) {
                return Err(not_there());
            }
            let words = format!("{} {}", wanted.artist, wanted.title).trim().to_string();
            if when == When::Sometime {
                return self.look_for(wanted, &words, when).await;
            }
            let place = self.found.place(&format!("{words}\n{:?}\n{:?}\n{:?}", wanted.album, wanted.duration, wanted.isrc));
            let mut found = place.lock().await;
            if let Some((answer, when)) = &*found {
                let not_there = answer.as_ref().is_err_and(|(status, _)| *status == StatusCode::NOT_FOUND);
                if when.elapsed() < if not_there { NOT_THERE_FOR } else { REFUSED_FOR } {
                    return answer.clone();
                }
            }
            let answer = self.look_for(wanted, &words, when).await;
            *found = Some((answer.clone(), Instant::now()));
            answer
        })
    }
}

fn not_there() -> Refusal {
    no(StatusCode::NOT_FOUND, "YouTube has nothing that surely is this song.")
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

    fn to_judge(&self) -> videos::Video<'_> {
        videos::Video { title: &self.title, channel: &self.channel, seconds: self.seconds as f64, official: self.official }
    }

    /// Title and artist. They are taken apart only where the channel itself is among those that stand before the dash.
    fn names(&self) -> (&str, &str) {
        if let Some(artist) = self.channel.strip_suffix(TOPIC) {
            return (&self.title, artist);
        }
        match halves(&self.title) {
            Some((artist, title)) if self.is_by(artist) && !title.trim().is_empty() => {
                // some say it twice
                let again = halves(title.trim()).filter(|(same, rest)| plain(same) == plain(artist) && !rest.trim().is_empty());
                (again.map_or(title, |(_, rest)| rest).trim(), artist.trim())
            }
            _ => (&self.title, self.channel.strip_suffix(" Official").unwrap_or(&self.channel)),
        }
    }

    fn is_by(&self, artists: &str) -> bool {
        let channel = plain(&self.channel);
        plain(artists) == channel || credit(artists).each.iter().any(|name| plain(name) == channel)
    }

    fn track(&self) -> Value {
        let (title, artist) = self.names();
        let (title, film) = videos::song_of(title);
        json!({"id": self.id, "title": title, "artist": artist, "album": film, "duration": self.seconds, "artworkURL": self.cover})
    }
}

/// A search gives covers cut down to 720 px; the same address without its query has them whole.
pub(crate) fn larger_cover(url: &str) -> Option<&str> {
    let (whole, _) = url.split_once('?')?;
    (whole.starts_with("https://i.ytimg.com/vi/") && whole.ends_with("/hq720.jpg")).then_some(whole)
}

/// What stands before the first dash of a title, and what after it.
fn halves(title: &str) -> Option<(&str, &str)> {
    let first = [" - ", " – ", " — "].into_iter().filter_map(|dash| Some((title.find(dash)?, dash))).min();
    first.and_then(|(_, dash)| title.split_once(dash))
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
    fn only_a_cover_that_was_cut_down_has_a_larger_one() {
        assert_eq!(larger_cover("https://i.ytimg.com/vi/aaaaaaaaaaa/hq720.jpg?sqp=x&rs=y"), Some("https://i.ytimg.com/vi/aaaaaaaaaaa/hq720.jpg"));
        for other in ["https://i.ytimg.com/vi/aaaaaaaaaaa/hq720.jpg", "https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg?sqp=x", "https://shelf.example/vi/a/hq720.jpg?x"] {
            assert_eq!(larger_cover(other), None, "{other}");
        }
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
            ("Paper Boats", "Mira Vale Official", ("Paper Boats", "Mira Vale")),
            ("Mira Vale, Ines - Paper Boats", "Mira Vale", ("Paper Boats", "Mira Vale, Ines")),
            ("Mira Vale - Mira Vale - Paper Boats", "Mira Vale", ("Paper Boats", "Mira Vale")),
        ] {
            assert_eq!(Video::read(&video(title, channel)).unwrap().names(), names, "{title}");
        }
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
