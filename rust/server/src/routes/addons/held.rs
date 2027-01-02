//! Songs of a source Aurora brings along, held in memory while they play. Each is fetched once, from its beginning and
//! in parts, and whatever the player asks for is answered from what is there. Nothing of it is written to disk, unless the
//! listener wants to keep what has played (`crate::kept::played`): then it comes from there the next time.

use std::collections::VecDeque;
use std::io;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use aurora_core::scanner::levels::{self, Growing, HZ};
use axum::body::{Body, Bytes};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use tokio::sync::watch;

use super::renew::{self, SameFile};
use super::{built_in, detail, enabled_owner, fetch_large_cover, name_singers, open_link, owner_of};
use crate::AppState;
use crate::kept::played;
use crate::routes::songs::parse_range;
use crate::routes::sources::{Call, Refusal};

/// What is asked for at once: some hosts send a whole file hardly faster than it plays.
const PART: u64 = 2 * 1024 * 1024;
/// The beginning, about half a minute of music. YouTube gives out addresses that answer for the first minute and refuse
/// any request that goes beyond: so the song plays at once, while another address is asked for.
const FIRST: u64 = 512 * 1024;
/// So many addresses in a row may refuse the rest before the song is given up; fewer when not even the beginning came,
/// because then all of them do.
const ADDRESSES: u8 = 6;
const FIRST_ADDRESSES: u8 = 2;
const MOST_SONGS: usize = 3;
const MOST_BYTES: u64 = 60 * 1024 * 1024;
/// A few seconds of sound. A player that has caught up gets no less at once, or it would play shreds.
const CUSHION: u64 = 96 * 1024;
/// A place this close behind what comes now is waited for, one further away is fetched first.
const NEAR: u64 = 512 * 1024;
const CHUNK: u64 = 64 * 1024;
/// So much of a song is measured before its first levels are given: they are scaled by what is known.
const FIRST_LEVELS: usize = 5 * HZ as usize;

/// Why a song does not come.
#[derive(Clone)]
pub(super) enum End {
    Refused(Refusal),
    /// It does not say how long it is, or is too long to be held.
    PassOn,
}

#[derive(Default)]
struct Shelf {
    /// The one asked for last is at the back.
    songs: VecDeque<Arc<Song>>,
    /// The song the player asked for last.
    playing: Option<Name>,
    /// The one that comes after it.
    next: Option<Name>,
}

#[derive(Default)]
pub(super) struct Held(Mutex<Shelf>);

#[derive(Clone, PartialEq, Eq)]
struct Name {
    addon_id: String,
    external_id: String,
    /// Whoever plays it can play Opus. For one who cannot it is another file.
    opus: bool,
}

/// As [`super::renew::Heard`] knows the song.
pub(super) fn heard_as(addon_id: &str, external_id: &str, opus: bool) -> String {
    format!("{addon_id}/{external_id} {opus}")
}

#[derive(Clone)]
struct File {
    same: SameFile,
    kind: HeaderValue,
    /// `ETag` and `Last-Modified`, where the host names them.
    marks: Vec<(header::HeaderName, HeaderValue)>,
}

#[derive(Default)]
struct Sound {
    file: Option<File>,
    /// As long as the file; only the stretches in `there` have come.
    bytes: Vec<u8>,
    /// Start and end of what is there: in order, and none touches another.
    there: Vec<(u64, u64)>,
    /// Those who listen, the newest last, and where each stands.
    readers: Vec<(u64, u64)>,
    counted: u64,
    fetching: bool,
    ended: Option<End>,
    /// Another song has taken its room.
    gone: bool,
    /// It is on the disk, or on its way there.
    kept: bool,
}

#[derive(Default)]
struct Measured {
    begun: bool,
    whole: bool,
    frames: Vec<[f32; 3]>,
    levels: Growing,
}

pub(super) struct Song {
    name: Name,
    sound: Mutex<Sound>,
    measured: Mutex<Measured>,
    changed: watch::Sender<()>,
}

fn lock<T>(of: &Mutex<T>) -> MutexGuard<'_, T> {
    of.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Sound {
    fn size(&self) -> u64 {
        self.bytes.len() as u64
    }

    fn is_whole(&self) -> bool {
        self.file.is_some() && self.there == [(0, self.size())]
    }

    /// The end of what is there from `at` on; `at` itself where nothing is.
    fn until(&self, at: u64) -> u64 {
        self.there.iter().find(|(start, end)| (*start..*end).contains(&at)).map_or(at, |(_, end)| *end)
    }

    fn put(&mut self, at: u64, chunk: &[u8]) {
        let end = at + chunk.len() as u64;
        let Some(place) = self.bytes.get_mut(at as usize..end as usize) else { return };
        place.copy_from_slice(chunk);
        let touches = |(start, last): &(u64, u64)| *start <= end && *last >= at;
        let start = self.there.iter().filter(|s| touches(s)).map(|s| s.0).fold(at, u64::min);
        let last = self.there.iter().filter(|s| touches(s)).map(|s| s.1).fold(end, u64::max);
        self.there.retain(|s| !touches(s));
        self.there.push((start, last));
        self.there.sort_unstable();
    }

    /// Where the newest listener waits for what is not there.
    fn waited_for(&self) -> Option<u64> {
        self.readers.last().map(|(_, at)| *at).filter(|at| *at < self.size() && self.until(*at) == *at)
    }

    /// What to fetch now: where somebody listens and on from there, then what is missing before.
    fn next_part(&self) -> Option<(u64, u64)> {
        if self.file.is_none() {
            return Some((0, FIRST));
        }
        let from = self.readers.last().map_or(0, |(_, at)| *at);
        let start = [from, 0].into_iter().map(|at| self.until(at)).find(|at| *at < self.size())?;
        let next = self.there.iter().map(|s| s.0).find(|s| *s > start).unwrap_or(self.size());
        Some((start, next.min(start + PART)))
    }
}

impl Shelf {
    fn find(&self, name: &Name) -> Option<Arc<Song>> {
        self.songs.iter().find(|s| s.name == *name).cloned()
    }

    /// Whether this song is still to come: somebody listens to it, it was chosen last, or it is next and that one is there.
    fn wants(&self, song: &Song) -> bool {
        let is = |name: &Option<Name>| name.as_ref() == Some(&song.name);
        let playing_is_there = || self.playing.as_ref().and_then(|p| self.find(p)).is_some_and(|s| lock(&s.sound).is_whole());
        let sound = lock(&song.sound);
        let listened_to = !sound.readers.is_empty();
        let gone = sound.gone;
        drop(sound);
        !gone && (listened_to || is(&self.playing) || (is(&self.next) && playing_is_there()))
    }

    /// Room for `song`, by letting go of those asked for longest ago. The one that plays stays: a next one that does
    /// not fit beside it has to go itself.
    fn make_room(&mut self, song: &Song) {
        loop {
            let bytes: u64 = self.songs.iter().map(|s| lock(&s.sound).size()).sum();
            if self.songs.len() <= MOST_SONGS && bytes <= MOST_BYTES {
                return;
            }
            let other = |s: &Arc<Song>| s.name != song.name && Some(&s.name) != self.playing.as_ref();
            let at = self.songs.iter().position(other).or_else(|| self.songs.iter().position(|s| s.name == song.name));
            match at.and_then(|at| self.songs.remove(at)) {
                Some(old) => old.let_go(),
                None => return,
            }
        }
    }

    /// The song, now the newest here.
    fn take(&mut self, name: &Name) -> Arc<Song> {
        let song = match self.songs.iter().position(|s| s.name == *name).and_then(|at| self.songs.remove(at)) {
            Some(song) => song,
            None => Arc::new(Song::new(name.clone())),
        };
        self.songs.push_back(song.clone());
        self.make_room(&song);
        song
    }

    fn tell_all(&self) {
        for song in &self.songs {
            song.changed.send_replace(());
        }
    }
}

impl Song {
    fn new(name: Name) -> Self {
        Self { name, sound: Mutex::default(), measured: Mutex::default(), changed: watch::channel(()).0 }
    }

    fn let_go(&self) {
        let mut sound = lock(&self.sound);
        sound.gone = true;
        sound.bytes = Vec::new();
        sound.there.clear();
        drop(sound);
        self.changed.send_replace(());
    }

    /// The file, once its host has answered.
    async fn file(&self) -> Result<File, End> {
        let mut changed = self.changed.subscribe();
        loop {
            changed.borrow_and_update();
            {
                let sound = lock(&self.sound);
                if let Some(file) = &sound.file {
                    return Ok(file.clone());
                }
                if let Some(end) = &sound.ended {
                    return Err(end.clone());
                }
                if sound.gone {
                    return Err(gone());
                }
            }
            if changed.changed().await.is_err() {
                return Err(gone());
            }
        }
    }

    /// The bytes from `at` on, up to `end` and no more than a chunk of them. `Ok(None)` where they are to be waited for:
    /// with `caught_up` until there are enough to play on for a while.
    fn read(&self, reader: u64, at: u64, end: u64, caught_up: &mut bool) -> io::Result<Option<Bytes>> {
        let mut sound = lock(&self.sound);
        if sound.gone {
            return Err(io::Error::other("the song is not held any more"));
        }
        if let Some(place) = sound.readers.iter_mut().find(|(id, _)| *id == reader) {
            place.1 = at;
        }
        let until = sound.until(at).min(end);
        let enough = until - at >= CUSHION || until == end || (sound.ended.is_some() && until > at);
        *caught_up = *caught_up || until == at;
        if *caught_up && !enough {
            return if sound.ended.is_some() { Err(io::Error::other("the song broke off")) } else { Ok(None) };
        }
        *caught_up = false;
        let until = until.min(at + CHUNK);
        Ok(Some(Bytes::copy_from_slice(&sound.bytes[at as usize..until as usize])))
    }
}

fn gone() -> End {
    End::Refused((StatusCode::SERVICE_UNAVAILABLE, "Another song was chosen meanwhile".to_string()))
}

/// Somebody who listens, for as long as this is there.
struct Reader {
    song: Arc<Song>,
    id: u64,
}

impl Reader {
    fn at(song: Arc<Song>, at: u64) -> Self {
        let mut sound = lock(&song.sound);
        sound.counted += 1;
        let id = sound.counted;
        sound.readers.push((id, at));
        drop(sound);
        song.changed.send_replace(());
        Self { song, id }
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        lock(&self.song.sound).readers.retain(|(id, _)| *id != self.id);
        self.song.changed.send_replace(());
    }
}

impl Held {
    /// The song was asked for by the player: it comes first now, and those before it are left.
    fn play(&self, state: &Arc<AppState>, name: &Name) -> Arc<Song> {
        let mut shelf = lock(&self.0);
        shelf.playing = Some(name.clone());
        let song = shelf.take(name);
        if shelf.next.as_ref() == Some(name) {
            shelf.next = None;
        }
        begin(state, &song);
        shelf.tell_all();
        song
    }

    /// This song comes next: it is fetched as soon as the one that plays is there.
    pub(super) fn come_next(&self, state: &Arc<AppState>, addon_id: &str, external_id: &str, opus: bool) {
        let mut shelf = lock(&self.0);
        let name = Name { addon_id: addon_id.to_string(), external_id: external_id.to_string(), opus };
        if shelf.playing.as_ref() == Some(&name) {
            return;
        }
        shelf.next = Some(name);
        shelf.tell_all();
        begin_next(&mut shelf, state);
    }

    /// Nothing of a source that was switched off stays here.
    pub(super) fn forget(&self, addon_id: &str) {
        let mut shelf = lock(&self.0);
        let (left, kept) = shelf.songs.drain(..).partition(|s| s.name.addon_id == addon_id);
        shelf.songs = kept;
        left.into_iter().for_each(|s: Arc<Song>| s.let_go());
    }

    /// The bytes of a song that is there from beginning to end.
    pub(super) fn whole(&self, addon_id: &str, external_id: &str) -> Option<Vec<u8>> {
        let song = self.find(addon_id, external_id)?;
        let sound = lock(&song.sound);
        sound.is_whole().then(|| sound.bytes.clone())
    }

    fn find(&self, addon_id: &str, external_id: &str) -> Option<Arc<Song>> {
        let shelf = lock(&self.0);
        shelf.songs.iter().rfind(|s| s.name.addon_id == addon_id && s.name.external_id == external_id).cloned()
    }

    /// The levels of what is there of a song, and whether they are all of it. None when it has none to give.
    pub(super) fn levels(&self, addon_id: &str, external_id: &str) -> Option<(Vec<u8>, bool)> {
        let Some(song) = self.find(addon_id, external_id) else { return Some((vec![], false)) };
        let mut measured = lock(&song.measured);
        if !measured.begun {
            measured.begun = true;
            let (song, runtime) = (song.clone(), tokio::runtime::Handle::current());
            // not one of the runtime's: it may wait for its song for minutes
            std::thread::spawn(move || measure(&song, runtime));
        }
        let Measured { whole, frames, levels, .. } = &mut *measured;
        if *whole || frames.len() >= FIRST_LEVELS {
            levels.grow(frames);
        }
        let none = *whole && levels.bytes().is_empty();
        (!none).then(|| (levels.bytes().to_vec(), *whole))
    }
}

/// Runs beside the song as it comes.
fn measure(song: &Arc<Song>, runtime: tokio::runtime::Handle) {
    let sound = Listening { song: song.clone(), at: 0, runtime };
    let frames = levels::follow(sound, |frames| {
        let mut measured = lock(&song.measured);
        let had = measured.frames.len();
        measured.frames.extend(&frames[had..]);
        drop(measured);
        !lock(&song.sound).gone
    });
    let gone = lock(&song.sound).gone;
    let mut measured = lock(&song.measured);
    let had = measured.frames.len();
    measured.frames.extend(frames.iter().flat_map(|all| &all[had..]));
    measured.whole = !gone;
}

/// The sound from its beginning; whoever reads it waits for what is not there yet.
struct Listening {
    song: Arc<Song>,
    at: u64,
    runtime: tokio::runtime::Handle,
}

impl io::Read for Listening {
    fn read(&mut self, into: &mut [u8]) -> io::Result<usize> {
        let mut changed = self.song.changed.subscribe();
        loop {
            changed.borrow_and_update();
            {
                let sound = lock(&self.song.sound);
                if sound.gone {
                    return Err(io::ErrorKind::ConnectionAborted.into());
                }
                let until = sound.until(self.at).min(self.at + into.len() as u64);
                if until > self.at || (sound.file.is_some() && self.at == sound.size()) {
                    let part = &sound.bytes[self.at as usize..until as usize];
                    into[..part.len()].copy_from_slice(part);
                    self.at = until;
                    return Ok(part.len());
                }
            }
            self.runtime.block_on(changed.changed()).map_err(io::Error::other)?;
        }
    }
}

/// The answer to the player, or why there is none. `None` when the song cannot be held.
pub(super) async fn answer(
    state: &Arc<AppState>,
    addon_id: &str,
    external_id: &str,
    opus: bool,
    range: Option<&str>,
) -> Option<Response> {
    let held = &state.addon_state.held;
    let name = Name { addon_id: addon_id.to_string(), external_id: external_id.to_string(), opus };
    let song = held.play(state, &name);
    keep(state, &song);
    // counts as listening while the host has not answered yet
    let waits = Reader::at(song.clone(), 0);
    let file = match song.file().await {
        Ok(file) => file,
        Err(End::PassOn) => return None,
        Err(End::Refused((status, words))) => return Some(detail(status, words)),
    };
    let size = file.same.size;
    let (start, last) = match range.map(|r| parse_range(r, size)) {
        None => (0, size - 1),
        Some(Some(part)) => part,
        Some(None) => {
            let not_there = [(header::CONTENT_RANGE, format!("bytes */{size}"))];
            return Some((StatusCode::RANGE_NOT_SATISFIABLE, not_there).into_response());
        }
    };
    let known = heard_as(addon_id, external_id, opus);
    // the player holds the beginning of another file
    if start > 0 && state.addon_state.heard.of(&known).is_some_and(|known| known != file.same) {
        return Some(detail(StatusCode::BAD_GATEWAY, "The song is another file now"));
    }
    state.addon_state.heard.keep(known, file.same);

    let mut answer = Response::builder()
        .status(if range.is_some() { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK })
        .header(header::CONTENT_TYPE, file.kind)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, last + 1 - start)
        // the window would write it to its own cache
        .header(header::CACHE_CONTROL, "no-store");
    if range.is_some() {
        answer = answer.header(header::CONTENT_RANGE, format!("bytes {start}-{last}/{size}"));
    }
    for (name, value) in file.marks {
        answer = answer.header(name, value);
    }
    let reader = Reader::at(song, start);
    drop(waits);
    let body = Body::from_stream(async_stream::stream! {
        let mut changed = reader.song.changed.subscribe();
        let (mut at, mut caught_up) = (start, true);
        while at <= last {
            changed.borrow_and_update();
            match reader.song.read(reader.id, at, last + 1, &mut caught_up) {
                Ok(Some(chunk)) => {
                    at += chunk.len() as u64;
                    yield Ok(chunk);
                }
                Ok(None) => if changed.changed().await.is_err() { break },
                Err(e) => {
                    yield Err(e);
                    break;
                }
            }
        }
    });
    Some(answer.body(body).unwrap_or_else(|_| detail(StatusCode::INTERNAL_SERVER_ERROR, "response build failed")))
}

/// Fetch what is missing of a song, unless that is being done.
fn begin(state: &Arc<AppState>, song: &Arc<Song>) {
    let mut sound = lock(&song.sound);
    if sound.fetching || sound.gone || sound.is_whole() || matches!(sound.ended, Some(End::PassOn)) {
        return;
    }
    sound.fetching = true;
    sound.ended = None;
    drop(sound);
    tokio::spawn(fetch(state.clone(), song.clone()));
}

fn begin_next(shelf: &mut Shelf, state: &Arc<AppState>) {
    let playing = shelf.playing.as_ref().and_then(|p| shelf.find(p));
    let Some(next) = shelf.next.clone().filter(|_| playing.is_some_and(|s| lock(&s.sound).is_whole())) else { return };
    let song = shelf.take(&next);
    begin(state, &song);
}

/// A song that plays and is all there goes to the disk, if the listener wants that.
fn keep(state: &Arc<AppState>, song: &Arc<Song>) {
    let (kind, bytes) = {
        let mut sound = lock(&song.sound);
        let Some(file) = sound.file.as_ref().filter(|_| sound.is_whole() && !sound.kept) else { return };
        if !played::is_on(state) {
            return;
        }
        let kind = file.kind.to_str().unwrap_or_default().split(';').next().unwrap_or_default().trim().to_ascii_lowercase();
        sound.kept = true;
        (kind, sound.bytes.clone())
    };
    let (state, song) = (state.clone(), song.clone());
    tokio::spawn(async move {
        let Name { addon_id, external_id, .. } = &song.name;
        if let Some(singers) = state.addon_state.sources.of(addon_id).and_then(|s| s.singers(external_id)) {
            name_singers(&*state.conn.lock().await, addon_id, external_id, &singers);
        }
        let Some((words, cover)) = played::wanted(&state, addon_id, external_id).await else {
            // it may come into the library while it is held
            lock(&song.sound).kept = false;
            return;
        };
        let owner = enabled_owner(&state, &*state.conn.lock().await, addon_id);
        let cover = match cover {
            Some(url) => fetch_large_cover(&state.addon_state, owner.as_ref(), &url).await.ok().map(|picture| (url, picture)),
            None => None,
        };
        let file = played::Song { source: addon_id, id: external_id, words, kind, bytes, cover };
        if let Err(e) = played::keep(&state, file).await {
            eprintln!("  {addon_id}: {external_id} is not saved on this computer: {e}");
        }
    });
}

/// The song as it was kept, if it was.
async fn from_disk(state: &Arc<AppState>, song: &Song) {
    let Name { addon_id, external_id, opus } = &song.name;
    let Some((kind, bytes)) = played::sound(state, addon_id, external_id, *opus).await else { return };
    let size = bytes.len() as u64;
    // the player may hold the beginning of it from when it came from its host
    let heard = state.addon_state.heard.of(&heard_as(addon_id, external_id, *opus));
    let same = heard.filter(|file| file.size == size).unwrap_or(SameFile { size, etag: None });
    let mut shelf = lock(&state.addon_state.held.0);
    let mut sound = lock(&song.sound);
    if sound.gone {
        return;
    }
    *sound = Sound {
        file: Some(File { same, kind: HeaderValue::from_static(kind), marks: Vec::new() }),
        bytes,
        there: vec![(0, size)],
        kept: true,
        ..std::mem::take(&mut *sound)
    };
    drop(sound);
    shelf.make_room(song);
    song.changed.send_replace(());
}

async fn fetch(state: Arc<AppState>, song: Arc<Song>) {
    let begun = lock(&song.sound).file.is_some();
    if !begun {
        from_disk(&state, &song).await;
    }
    let mut link = Link::default();
    loop {
        let part = {
            let mut shelf = lock(&state.addon_state.held.0);
            let wanted = shelf.wants(&song);
            let mut sound = lock(&song.sound);
            let part = sound.next_part().filter(|_| wanted);
            sound.fetching = part.is_some();
            drop(sound);
            if part.is_none() {
                begin_next(&mut shelf, &state);
            }
            (part, shelf.playing.as_ref() == Some(&song.name))
        };
        let (part, plays) = part;
        if part.is_none() && plays {
            keep(&state, &song);
        }
        let Some((from, end)) = part else { return };
        if let Err(end) = link.fetch(&state, &song, from, end).await {
            let mut sound = lock(&song.sound);
            sound.ended = Some(end);
            sound.fetching = false;
            break;
        }
    }
    song.changed.send_replace(());
}

/// The address a song comes from.
#[derive(Default)]
struct Link {
    url: Option<String>,
    /// The last one that did not work any more.
    ended: Option<String>,
    /// So many have refused or broken off since the last whole part.
    refused: u8,
}

impl Link {
    /// The part of the song from `from` up to `end`, or less of it when something else is needed first.
    async fn fetch(&mut self, state: &Arc<AppState>, song: &Arc<Song>, mut from: u64, end: u64) -> Result<(), End> {
        let Name { addon_id, external_id, .. } = &song.name;
        loop {
            let addon = built_in(state, &*state.conn.lock().await, addon_id).filter(|a| a["enabled"] == true);
            let addon = addon.ok_or_else(|| End::Refused((StatusCode::FORBIDDEN, "Addon is disabled".to_string())))?;
            let url = match self.url.take() {
                Some(url) => url,
                None => address(state, song, self.ended.as_deref()).await?,
            };
            let owner = owner_of(state, &addon);
            let most = if lock(&song.sound).file.is_some() { ADDRESSES } else { FIRST_ADDRESSES };
            let range = format!("bytes={from}-{}", end - 1);
            let broke_off = match open_link(&state.addon_state, owner.as_ref(), &url, Some(&range)).await {
                Ok(answer) => match song.fill(state, answer, &mut from).await? {
                    None => {
                        self.refused = 0;
                        self.url = Some(url);
                        return Ok(());
                    }
                    Some(broke_off) => broke_off,
                },
                Err(refused) if refused.ended && self.refused + 1 >= most => {
                    let source = state.addon_state.sources.of(addon_id);
                    return Err(End::Refused(source.map_or(refused.why, |s| s.refused())));
                }
                Err(refused) if refused.ended => refused.why.1,
                Err(refused) => return Err(End::Refused(refused.why)),
            };
            self.refused += 1;
            if self.refused >= most {
                eprintln!("  {addon_id}: {external_id} broke off ({broke_off})");
                return Err(End::Refused((StatusCode::BAD_GATEWAY, broke_off)));
            }
            self.ended = Some(url);
        }
    }
}

/// Where the song is.
async fn address(state: &Arc<AppState>, song: &Song, ended: Option<&str>) -> Result<String, End> {
    let Name { addon_id, external_id, opus } = &song.name;
    let none = || End::Refused((StatusCode::BAD_GATEWAY, "Addon did not return a stream URL".to_string()));
    let source = state.addon_state.sources.of(addon_id).ok_or_else(none)?;
    let ahead = lock(&state.addon_state.held.0).playing.as_ref() != Some(&song.name);
    let answer = source.answer(Call::Stream { id: external_id, ended, ahead, opus: *opus }, &state.addon_state).await.map_err(End::Refused)?;
    answer["url"].as_str().filter(|url| !url.is_empty()).map(str::to_string).ok_or_else(none)
}

impl Song {
    /// Takes in what a host sends, and moves `at` on with it. Why it broke off, if it did.
    async fn fill(&self, state: &Arc<AppState>, mut answer: reqwest::Response, at: &mut u64) -> Result<Option<String>, End> {
        let part = renew::part_of(answer.status().as_u16(), answer.headers());
        let known = lock(&self.sound).file.clone();
        let broke_off = |why: &str| End::Refused((StatusCode::BAD_GATEWAY, why.to_string()));
        let part = match (part, &known) {
            (None, None) => return Err(End::PassOn),
            (Some(part), None) if part.file.size > MOST_BYTES => return Err(End::PassOn),
            (Some(part), Some(known)) if part.file != known.same => return Err(broke_off("The song is another file now")),
            (Some(part), _) if part.start == *at => part,
            _ => return Err(broke_off("Upstream sent another part of the song")),
        };
        if known.is_none() {
            let header = |name: &header::HeaderName| answer.headers().get(name).cloned();
            let marks = [header::ETAG, header::LAST_MODIFIED].into_iter().filter_map(|n| Some((n.clone(), header(&n)?))).collect();
            let kind = header(&header::CONTENT_TYPE).unwrap_or(HeaderValue::from_static("application/octet-stream"));
            let mut shelf = lock(&state.addon_state.held.0);
            let mut sound = lock(&self.sound);
            sound.bytes = vec![0; if sound.gone { 0 } else { part.file.size as usize }];
            sound.file = Some(File { same: part.file, kind, marks });
            drop(sound);
            shelf.make_room(self);
        }
        let mut changed = self.changed.subscribe();
        loop {
            changed.borrow_and_update();
            let elsewhere = lock(&self.sound).waited_for().is_some_and(|wants| wants < *at || wants > *at + NEAR);
            if elsewhere || !lock(&state.addon_state.held.0).wants(self) {
                return Ok(None);
            }
            let chunk = tokio::select! {
                chunk = answer.chunk() => chunk,
                _ = changed.changed() => continue,
            };
            match chunk {
                Ok(Some(chunk)) => {
                    let room = part.end - *at;
                    let chunk = &chunk[..chunk.len().min(room as usize)];
                    lock(&self.sound).put(*at, chunk);
                    *at += chunk.len() as u64;
                    self.changed.send_replace(());
                }
                Ok(None) => return Ok((*at < part.end).then(|| "The song broke off".to_string())),
                Err(e) => return Ok(Some(e.without_url().to_string())),
            }
            if *at >= part.end {
                return Ok(None);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sound(size: usize, there: &[(u64, u64)], readers: &[u64]) -> Sound {
        let same = renew::part_of(200, &[(header::CONTENT_LENGTH, HeaderValue::from(size))].into_iter().collect()).unwrap().file;
        let mut sound = Sound { bytes: vec![0; size], file: Some(File { same, kind: HeaderValue::from_static("a/b"), marks: vec![] }), ..Sound::default() };
        for (start, end) in there {
            sound.put(*start, &vec![1; (end - start) as usize]);
        }
        sound.readers = readers.iter().map(|at| (*at, *at)).collect();
        sound
    }

    #[test]
    fn what_comes_grows_together() {
        let mut s = sound(100, &[(0, 10), (20, 30), (50, 60)], &[]);
        assert_eq!(s.there, [(0, 10), (20, 30), (50, 60)]);
        s.put(10, &[1; 10]);
        assert_eq!((s.there.as_slice(), s.until(5), s.until(30), s.until(55)), ([(0, 30), (50, 60)].as_slice(), 30, 30, 60));
        s.put(25, &[1; 75]);
        assert!(s.is_whole());
        s.put(95, &[1; 10]);
        assert_eq!(s.size(), 100);
    }

    #[test]
    fn first_what_is_listened_to_then_what_is_missing_before_it() {
        const M: u64 = 1024 * 1024;
        let next = |there: &[(u64, u64)], readers: &[u64]| sound(5 * M as usize, there, readers).next_part();
        assert_eq!(Sound::default().next_part(), Some((0, FIRST)));
        assert_eq!(next(&[(0, M)], &[]), Some((M, 3 * M)));
        assert_eq!(next(&[(0, M)], &[0, 4 * M]), Some((4 * M, 5 * M)));
        assert_eq!(next(&[(0, M), (4 * M, 5 * M)], &[4 * M]), Some((M, 3 * M)));
        assert_eq!(next(&[(0, M), (2 * M, 5 * M)], &[]), Some((M, 2 * M)));
        assert_eq!(next(&[(0, 5 * M)], &[M]), None);
    }

    #[test]
    fn sixty_megabytes_and_the_one_that_plays_stays() {
        let name = |id: &str| Name { addon_id: "a".to_string(), external_id: id.to_string(), opus: true };
        let mut shelf = Shelf { playing: Some(name("1")), ..Shelf::default() };
        let mut hold = |id: &str, megabytes: usize, playing: Option<&str>| {
            shelf.playing = playing.map(name).or(shelf.playing.take());
            let song = shelf.take(&name(id));
            lock(&song.sound).bytes = vec![0; megabytes * 1024 * 1024];
            shelf.make_room(&song);
            shelf.songs.iter().map(|s| s.name.external_id.clone()).collect::<String>()
        };
        assert_eq!(hold("1", 20, Some("1")), "1");
        assert_eq!(hold("2", 20, None), "12");
        assert_eq!(hold("3", 25, None), "13");
        assert_eq!(hold("4", 45, None), "1");
        assert_eq!(hold("5", 45, Some("5")), "5");
    }
}
