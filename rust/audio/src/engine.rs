use crate::equalizer::{Equalized, Equalizer, Gains};
use crate::limiter::Limited;
use crate::output::{ErrorSink, OpenOutput, Output};
use crate::probe::{TrackInfo, probe_file};
use crate::resample::Resampled;
use crate::source::{BoxedDecoder, Shared, VoiceSource};
use crate::{AudioError, validate_audio_path};
use crossbeam_channel::{Receiver, Sender, bounded, unbounded};
use rodio::Source;
use rodio::mixer::{Mixer, mixer};
use rodio::source::Zero;
use serde::Serialize;
use std::collections::HashMap;
use std::fs::File;
use std::io::BufReader;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

/// Caller-chosen voice name.
pub type VoiceId = String;

/// Granularity of fades and the position clock.
const TICK: Duration = Duration::from_millis(5);
const POSITION_EVERY: Duration = Duration::from_millis(100);

/// Events are not replayed to late subscribers. Serialised as
/// `{"type":"load","voice":"a","duration":1.0}`, the type being the name the
/// frontend's `PlaybackEvent` uses.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Event {
    Load {
        voice: VoiceId,
        duration: f64,
    },
    LoadError {
        voice: VoiceId,
        message: String,
    },
    Play {
        voice: VoiceId,
    },
    Pause {
        voice: VoiceId,
    },
    End {
        voice: VoiceId,
    },
    PlayError {
        voice: VoiceId,
        message: String,
    },
    Buffering {
        voice: VoiceId,
        buffering: bool,
    },
    /// About 10 Hz while playing; consumers extrapolate in between.
    Position {
        voice: VoiceId,
        secs: f64,
    },
}

/// Snapshot of one voice.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VoiceState {
    pub position: f64,
    pub volume: f32,
    pub duration: f64,
    pub playing: bool,
    pub loaded: bool,
    /// It stands where it was told to. False while the way there still takes time.
    pub ready: bool,
}

pub(crate) enum Command {
    Load {
        id: VoiceId,
        path: PathBuf,
        reply: Option<Sender<Result<f64, AudioError>>>,
    },
    Play(VoiceId),
    Pause(VoiceId),
    Stop(VoiceId),
    Unload(VoiceId),
    Seek(VoiceId, f64),
    SetVolume(VoiceId, f32),
    Fade {
        id: VoiceId,
        from: f32,
        to: f32,
        ms: u32,
    },
    SetEqualizer(Option<Gains>),
    State(VoiceId, Sender<VoiceState>),
    /// The decoder of [`Control::prepare`], or why there is none.
    Ready {
        id: VoiceId,
        serial: u64,
        decoder: Result<BoxedDecoder, AudioError>,
    },
    Ended {
        id: VoiceId,
        serial: u64,
    },
    SourceFailed {
        id: VoiceId,
        serial: u64,
        message: String,
    },
    OutputFailed(String),
    Shutdown,
}

/// Handle to the audio-control thread. All methods are cheap: they enqueue a
/// command and (for `load` and the queries) wait for the answer. Dropping the
/// handle stops the thread and closes the output.
pub struct Engine {
    tx: Sender<Command>,
    join: Option<JoinHandle<()>>,
    output_name: &'static str,
}

impl Engine {
    pub fn new(output: Box<dyn Output>) -> Result<(Engine, Receiver<Event>), AudioError> {
        let (tx, rx) = unbounded();
        let (events_tx, events_rx) = unbounded();
        let (ready_tx, ready_rx) = bounded(1);
        let self_tx = tx.clone();
        let join = thread::Builder::new()
            .name("aurora-audio-control".into())
            .spawn(move || match output.open(ErrorSink::new(self_tx.clone())) {
                Ok(open) => {
                    let _ = ready_tx.send(Ok(open.name));
                    Control::new(open, self_tx, events_tx).run(rx);
                }
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                }
            })
            .map_err(|e| AudioError::Output(e.to_string()))?;
        let output_name = ready_rx.recv().map_err(|_| AudioError::Closed)??;
        Ok((
            Engine {
                tx,
                join: Some(join),
                output_name,
            },
            events_rx,
        ))
    }

    /// `"null"` or `"cpal"`.
    pub fn output_name(&self) -> &'static str {
        self.output_name
    }

    /// Decode-probe `path` and attach it to the voice, replacing any previous
    /// source. Commands sent after this call see the loaded source.
    pub fn load(&self, id: &str, path: &Path) -> Result<f64, AudioError> {
        let (reply, rx) = bounded(1);
        self.send(Command::Load {
            id: id.into(),
            path: path.into(),
            reply: Some(reply),
        });
        rx.recv().map_err(|_| AudioError::Closed)?
    }

    /// Like [`Engine::load`] but does not wait; the outcome arrives as an event.
    pub fn load_nowait(&self, id: &str, path: &Path) {
        self.send(Command::Load {
            id: id.into(),
            path: path.into(),
            reply: None,
        });
    }

    pub fn play(&self, id: &str) {
        self.send(Command::Play(id.into()));
    }
    pub fn pause(&self, id: &str) {
        self.send(Command::Pause(id.into()));
    }
    /// Pause and rewind to 0.
    pub fn stop(&self, id: &str) {
        self.send(Command::Stop(id.into()));
    }
    /// Idempotent; unknown ids are ignored.
    pub fn unload(&self, id: &str) {
        self.send(Command::Unload(id.into()));
    }
    pub fn seek(&self, id: &str, secs: f64) {
        self.send(Command::Seek(id.into(), secs));
    }
    /// Cancels a running fade. May be called before `load`.
    pub fn set_volume(&self, id: &str, volume: f32) {
        self.send(Command::SetVolume(id.into(), volume));
    }
    /// Ramp `from` -> `to` over `ms`, replacing any running fade.
    pub fn fade(&self, id: &str, from: f32, to: f32, ms: u32) {
        self.send(Command::Fade {
            id: id.into(),
            from,
            to,
            ms,
        });
    }

    /// One setting for all voices, in decibels for each band (31 Hz to 16 kHz, an octave apart);
    /// `None` is off and leaves the sound bit for bit as it is.
    pub fn set_equalizer(&self, gains: Option<Gains>) {
        self.send(Command::SetEqualizer(gains));
    }

    pub fn state(&self, id: &str) -> VoiceState {
        let (reply, rx) = bounded(1);
        self.send(Command::State(id.into(), reply));
        rx.recv().unwrap_or(VoiceState::UNKNOWN)
    }
    pub fn position(&self, id: &str) -> f64 {
        self.state(id).position
    }
    /// Includes the in-flight fade.
    pub fn volume(&self, id: &str) -> f32 {
        self.state(id).volume
    }
    pub fn duration(&self, id: &str) -> f64 {
        self.state(id).duration
    }
    pub fn is_playing(&self, id: &str) -> bool {
        self.state(id).playing
    }
    pub fn is_loaded(&self, id: &str) -> bool {
        self.state(id).loaded
    }

    fn send(&self, cmd: Command) {
        let _ = self.tx.send(cmd);
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        let _ = self.tx.send(Command::Shutdown);
        if let Some(j) = self.join.take() {
            let _ = j.join();
        }
    }
}

impl VoiceState {
    const UNKNOWN: VoiceState = VoiceState {
        position: 0.0,
        volume: 1.0,
        duration: 0.0,
        playing: false,
        loaded: false,
        ready: false,
    };
}

struct Fade {
    from: f32,
    to: f32,
    started: Instant,
    len: Duration,
}

/// A source in the mixer.
struct Playing {
    shared: Arc<Shared>,
    serial: u64,
}

/// A decoder on its way to a place in the song.
struct Next {
    serial: u64,
    to: f64,
    /// `to` was changed since: this decoder comes too late.
    again: bool,
}

struct Loaded {
    path: PathBuf,
    info: TrackInfo,
    source: Option<Playing>,
    /// Takes the place of `source` once it is ready; until then the sound goes on.
    next: Option<Next>,
    /// Where the song stands while it has no source.
    at: f64,
    /// The source reached the end of the file and was dropped from the mixer.
    ended: bool,
}

impl Loaded {
    fn place(&self) -> f64 {
        let secs = match (&self.next, &self.source) {
            (Some(next), _) => next.to,
            _ if self.ended => self.info.duration_secs,
            (None, Some(source)) => source.shared.position_secs(),
            (None, None) => self.at,
        };
        secs.min(self.info.duration_secs)
    }

    /// Played to its end, even if the word of it is still on its way.
    fn is_over(&self) -> bool {
        self.next.is_none()
            && (self.ended || self.source.as_ref().is_some_and(|s| s.shared.exhausted.load(Ordering::Acquire)))
    }

    fn drop_source(&mut self) {
        if let Some(source) = self.source.take() {
            source.shared.retired.store(true, Ordering::Relaxed);
        }
    }
}

struct Voice {
    loaded: Option<Loaded>,
    volume: f32,
    fade: Option<Fade>,
    playing: bool,
    buffering: bool,
}

impl Voice {
    fn new() -> Self {
        Voice {
            loaded: None,
            volume: 1.0,
            fade: None,
            playing: false,
            buffering: false,
        }
    }

    fn current_volume(&self, now: Instant) -> f32 {
        match &self.fade {
            Some(f) => {
                let t =
                    now.saturating_duration_since(f.started).as_secs_f32() / f.len.as_secs_f32();
                f.from + (f.to - f.from) * t.clamp(0.0, 1.0)
            }
            None => self.volume,
        }
    }

    fn apply_gain(&self, g: f32) {
        if let Some(source) = self.loaded.as_ref().and_then(|l| l.source.as_ref()) {
            source.shared.set_gain(g);
        }
    }

    fn set_volume(&mut self, v: f32) {
        self.fade = None;
        self.volume = sanitize(v);
        self.apply_gain(v);
    }

    fn silence(&mut self) {
        self.playing = false;
        if let Some(source) = self.loaded.as_ref().and_then(|l| l.source.as_ref()) {
            source.shared.paused.store(true, Ordering::Relaxed);
        }
    }

    fn retire(&mut self) {
        if let Some(mut l) = self.loaded.take() {
            l.drop_source();
        }
        self.playing = false;
    }
}

/// Volumes live in 0..=1; anything that is not a number is silence.
fn sanitize(v: f32) -> f32 {
    if v.is_finite() {
        v.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

/// Turn a panic inside probing/decoder construction into an error.
fn contain<T>(f: impl FnOnce() -> Result<T, AudioError>) -> Result<T, AudioError> {
    catch_unwind(AssertUnwindSafe(f))
        .unwrap_or_else(|_| Err(AudioError::Decode("decoder panicked".into())))
}

/// The decoder of a file, `start` seconds in. For a long MP3 that takes a while: its frames are
/// counted one by one.
fn decoder_at(path: &Path, start: f64) -> Result<BoxedDecoder, AudioError> {
    contain(|| {
        let file = File::open(path).map_err(|e| AudioError::Decode(e.to_string()))?;
        let len = file
            .metadata()
            .map_err(|e| AudioError::Decode(e.to_string()))?
            .len();
        let mut builder = rodio::Decoder::builder()
            .with_data(BufReader::new(file))
            .with_byte_len(len);
        if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
            builder = builder.with_hint(ext);
        }
        let mut decoder = builder
            .build()
            .map_err(|e| AudioError::Decode(e.to_string()))?;
        if start >= START_EPS {
            Source::try_seek(&mut decoder, Duration::from_secs_f64(start))
                .map_err(|e| AudioError::Seek(e.to_string()))?;
        }
        Ok(Box::new(decoder) as BoxedDecoder)
    })
}

/// Seeks closer to the end than this are clamped (decoders reject the exact end).
const END_MARGIN: f64 = 0.01;
/// Closer to the start than this there is nothing to seek to: a zero-offset seek is not reliable
/// in the underlying decoder.
const START_EPS: f64 = 0.001;

struct Control {
    open: OpenOutput,
    /// Where the voices meet, before the limiter and the output's own mixer.
    voices_mixer: Mixer,
    equalizer: Arc<Equalizer>,
    tx: Sender<Command>,
    events: Sender<Event>,
    voices: HashMap<VoiceId, Voice>,
    next_serial: u64,
    last_position_event: Instant,
    /// Set once the output device reported a failure.
    dead: Option<String>,
}

impl Control {
    fn new(open: OpenOutput, tx: Sender<Command>, events: Sender<Event>) -> Self {
        let equalizer = Arc::new(Equalizer::new(open.rate));
        let (voices_mixer, mix) = mixer(open.channels, open.rate);
        // Without a never-ending source the mix is over when no song is loaded.
        voices_mixer.add(Zero::new(open.channels, open.rate));
        open.mixer.add(Limited::new(mix, equalizer.clone()));
        Control {
            equalizer,
            open,
            voices_mixer,
            tx,
            events,
            voices: HashMap::new(),
            next_serial: 0,
            last_position_event: Instant::now(),
            dead: None,
        }
    }

    fn run(mut self, rx: Receiver<Command>) {
        loop {
            let busy = self.voices.values().any(|v| v.playing || v.fade.is_some());
            let next = if busy {
                match rx.recv_timeout(TICK) {
                    Ok(c) => Some(c),
                    Err(crossbeam_channel::RecvTimeoutError::Timeout) => None,
                    Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
                }
            } else {
                // Nothing to tick: sleep until a command arrives.
                match rx.recv() {
                    Ok(c) => Some(c),
                    Err(_) => break,
                }
            };
            match next {
                Some(Command::Shutdown) => break,
                Some(cmd) => self.handle(cmd),
                None => {}
            }
            self.tick();
        }
        for v in self.voices.values_mut() {
            v.retire();
        }
    }

    fn emit(&self, e: Event) {
        let _ = self.events.send(e);
    }

    fn play_error(&self, id: &str, message: String) {
        self.emit(Event::PlayError {
            voice: id.into(),
            message,
        });
    }

    fn tick(&mut self) {
        let now = Instant::now();
        for v in self.voices.values_mut() {
            if let Some(f) = &v.fade {
                if now.saturating_duration_since(f.started) >= f.len {
                    let to = f.to;
                    v.set_volume(to);
                } else {
                    let g = v.current_volume(now);
                    v.apply_gain(g);
                }
            }
        }
        if now.duration_since(self.last_position_event) >= POSITION_EVERY {
            self.last_position_event = now;
            for (id, v) in &self.voices {
                if v.playing {
                    self.emit(Event::Position {
                        voice: id.clone(),
                        secs: v.loaded.as_ref().map_or(0.0, Loaded::place),
                    });
                }
            }
        }
    }

    /// A natural end: the voice stops and `End` fires, once per source.
    fn finish(&mut self, id: &str) {
        let Some(v) = self.voices.get_mut(id) else {
            return;
        };
        let Some(l) = v.loaded.as_mut() else { return };
        // On its way to another place it does not end here.
        if l.ended || l.next.is_some() {
            return;
        }
        l.ended = true;
        if v.playing {
            v.playing = false;
            self.emit(Event::End { voice: id.into() });
        }
    }

    fn handle(&mut self, cmd: Command) {
        match cmd {
            Command::Load { id, path, reply } => {
                let r = self.load(&id, &path);
                if let Some(reply) = reply {
                    let _ = reply.send(r);
                }
            }
            Command::Play(id) => self.play(&id),
            Command::Pause(id) => {
                let Some(v) = self.voices.get_mut(&id) else {
                    return;
                };
                if let Some(f) = v.fade.take() {
                    v.set_volume(f.to);
                }
                if !v.playing {
                    return;
                }
                // A pause that races the natural end counts as the end: End
                // fires once and the voice is finished, not paused.
                if v.loaded.as_ref().is_some_and(Loaded::is_over) {
                    self.finish(&id);
                    return;
                }
                v.silence();
                self.emit(Event::Pause { voice: id });
            }
            Command::Stop(id) => {
                if let Some(v) = self.voices.get_mut(&id) {
                    v.silence();
                    self.seek(&id, 0.0);
                }
            }
            Command::Unload(id) => {
                if let Some(mut v) = self.voices.remove(&id) {
                    v.retire();
                }
            }
            Command::Seek(id, secs) => self.seek(&id, secs),
            Command::SetVolume(id, vol) => {
                self.voices
                    .entry(id)
                    .or_insert_with(Voice::new)
                    .set_volume(vol);
            }
            Command::Fade { id, from, to, ms } => {
                let v = self.voices.entry(id).or_insert_with(Voice::new);
                let (from, to) = (sanitize(from), sanitize(to));
                if ms == 0 {
                    v.set_volume(to);
                } else {
                    v.volume = from;
                    v.apply_gain(from);
                    v.fade = Some(Fade {
                        from,
                        to,
                        started: Instant::now(),
                        len: Duration::from_millis(u64::from(ms)),
                    });
                }
            }
            Command::SetEqualizer(gains) => self.equalizer.set(gains),
            Command::State(id, reply) => {
                let now = Instant::now();
                let st = match self.voices.get(&id) {
                    None => VoiceState::UNKNOWN,
                    Some(v) => VoiceState {
                        position: v.loaded.as_ref().map_or(0.0, Loaded::place),
                        volume: v.current_volume(now),
                        duration: v.loaded.as_ref().map_or(0.0, |l| l.info.duration_secs),
                        playing: v.playing,
                        loaded: v.loaded.is_some(),
                        ready: v.loaded.as_ref().is_some_and(|l| l.next.is_none()),
                    },
                };
                let _ = reply.send(st);
            }
            Command::Ready { id, serial, decoder } => self.ready(&id, serial, decoder),
            Command::Ended { id, serial } => {
                if self.sounds(&id, serial) {
                    self.finish(&id);
                }
            }
            Command::SourceFailed {
                id,
                serial,
                message,
            } => {
                if !self.sounds(&id, serial) {
                    return;
                }
                match self.voices.get_mut(&id).and_then(|v| v.loaded.as_mut()) {
                    // The next source is on its way.
                    Some(l) if l.next.is_some() => l.drop_source(),
                    _ => self.fail(&id, message),
                }
            }
            Command::OutputFailed(message) => {
                let mut failed = Vec::new();
                for (id, v) in &mut self.voices {
                    if v.playing {
                        v.silence();
                        failed.push(id.clone());
                    }
                }
                for id in failed {
                    self.play_error(&id, format!("audio output failed: {message}"));
                }
                self.dead = Some(message);
            }
            Command::Shutdown => {}
        }
    }

    /// Whether the voice's sound comes from this source.
    fn sounds(&self, id: &str, serial: u64) -> bool {
        self.voices
            .get(id)
            .and_then(|v| v.loaded.as_ref()?.source.as_ref())
            .is_some_and(|s| s.serial == serial)
    }

    /// Makes a decoder ready at `to`, on a thread of its own: neither the sound nor the other
    /// voices wait for it.
    fn prepare(&mut self, id: &str, to: f64) {
        let Some(l) = self.voices.get_mut(id).and_then(|v| v.loaded.as_mut()) else {
            return;
        };
        l.ended = false;
        if let Some(next) = &mut l.next {
            next.to = to;
            next.again = true;
            return;
        }
        self.next_serial += 1;
        let serial = self.next_serial;
        l.next = Some(Next { serial, to, again: false });
        let (path, voice, tx) = (l.path.clone(), id.to_string(), self.tx.clone());
        let started = thread::Builder::new().name("aurora-audio-seek".into()).spawn(move || {
            let decoder = decoder_at(&path, to);
            let _ = tx.send(Command::Ready { id: voice, serial, decoder });
        });
        if let Err(e) = started {
            l.next = None;
            self.fail(id, e.to_string());
        }
    }

    fn ready(&mut self, id: &str, serial: u64, decoder: Result<BoxedDecoder, AudioError>) {
        let Some(l) = self.voices.get_mut(id).and_then(|v| v.loaded.as_mut()) else {
            return;
        };
        let Some(next) = l.next.take_if(|next| next.serial == serial) else {
            return;
        };
        if next.again {
            self.prepare(id, next.to);
            return;
        }
        match decoder {
            Ok(decoder) => self.attach(id, decoder, next.to),
            Err(e) => {
                l.drop_source();
                l.at = next.to;
                self.fail(id, e.to_string());
            }
        }
    }

    /// Puts the decoder into the mixer as the voice's source, in place of the one before.
    fn attach(&mut self, id: &str, decoder: BoxedDecoder, at: f64) {
        let Some(v) = self.voices.get_mut(id) else {
            return;
        };
        let (gain, paused) = (v.current_volume(Instant::now()), !v.playing);
        let Some(l) = &mut v.loaded else { return };
        l.drop_source();
        l.at = at;
        self.next_serial += 1;
        let serial = self.next_serial;
        let shared = Arc::new(Shared::new(gain, paused, l.info.channels, l.info.sample_rate));
        shared.set_position_secs(at);
        l.source = Some(Playing { shared: shared.clone(), serial });
        let voice = VoiceSource::new(decoder, shared, serial, id.into(), self.tx.clone());
        let voice = Resampled::new(voice, self.open.rate);
        self.voices_mixer.add(Equalized::new(voice, self.equalizer.clone()));
    }

    /// The voice cannot go on; it keeps its place.
    fn fail(&mut self, id: &str, message: String) {
        if let Some(v) = self.voices.get_mut(id) {
            v.silence();
            if let Some(l) = &mut v.loaded {
                l.at = l.place();
                l.drop_source();
            }
        }
        self.play_error(id, message);
    }

    fn load(&mut self, id: &str, path: &Path) -> Result<f64, AudioError> {
        let voice = self.voices.entry(id.into()).or_insert_with(Voice::new);
        voice.retire();
        if let Some(why) = &self.dead {
            let e = AudioError::Output(format!("audio output failed: {why}"));
            self.emit(Event::LoadError {
                voice: id.into(),
                message: e.to_string(),
            });
            return Err(e);
        }
        voice.buffering = true;
        self.emit(Event::Buffering {
            voice: id.into(),
            buffering: true,
        });
        let result = validate_audio_path(path).and_then(|p| {
            let info = contain(|| probe_file(&p))?;
            let decoder = decoder_at(&p, 0.0)?;
            Ok((p, info, decoder))
        });
        let voice = self.voices.get_mut(id).expect("voice exists");
        match result {
            Ok((path, info, decoder)) => {
                let d = info.duration_secs;
                voice.loaded = Some(Loaded {
                    path,
                    info,
                    source: None,
                    next: None,
                    at: 0.0,
                    ended: false,
                });
                self.attach(id, decoder, 0.0);
                self.emit(Event::Load {
                    voice: id.into(),
                    duration: d,
                });
                Ok(d)
            }
            Err(e) => {
                voice.buffering = false;
                self.emit(Event::LoadError {
                    voice: id.into(),
                    message: e.to_string(),
                });
                self.emit(Event::Buffering {
                    voice: id.into(),
                    buffering: false,
                });
                Err(e)
            }
        }
    }

    fn play(&mut self, id: &str) {
        let Some(v) = self.voices.get(id) else { return };
        if v.loaded.is_none() || v.playing {
            return;
        }
        if let Some(why) = &self.dead {
            let msg = format!("audio output failed: {why}");
            self.play_error(id, msg);
            return;
        }
        let v = self.voices.get_mut(id).expect("voice exists");
        v.playing = true;
        let l = v.loaded.as_ref().expect("loaded");
        let start = match (&l.next, &l.source) {
            // It sounds once it is there, not from the old place before.
            (Some(_), _) => None,
            _ if l.is_over() => Some(0.0),
            (None, Some(source)) => {
                source.shared.paused.store(false, Ordering::Relaxed);
                None
            }
            (None, None) => Some(l.at),
        };
        if std::mem::take(&mut v.buffering) {
            self.emit(Event::Buffering {
                voice: id.into(),
                buffering: false,
            });
        }
        self.emit(Event::Play { voice: id.into() });
        if let Some(start) = start {
            self.prepare(id, start);
        }
    }

    fn seek(&mut self, id: &str, secs: f64) {
        let Some(v) = self.voices.get(id) else { return };
        let Some(l) = &v.loaded else { return };
        let target = if secs.is_finite() {
            secs.clamp(0.0, (l.info.duration_secs - END_MARGIN).max(0.0))
        } else {
            0.0
        };
        self.prepare(id, target);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn contain_turns_a_panic_into_an_error() {
        let r: Result<(), _> = contain(|| panic!("boom"));
        assert!(matches!(r, Err(AudioError::Decode(_))));
        assert_eq!(contain(|| Ok(3)).unwrap(), 3);
    }

    #[test]
    fn sanitize_maps_non_finite_to_zero_and_clamps() {
        assert_eq!(sanitize(f32::NAN), 0.0);
        assert_eq!(sanitize(f32::INFINITY), 0.0);
        assert_eq!(sanitize(f32::NEG_INFINITY), 0.0);
        assert_eq!(sanitize(7.0), 1.0);
        assert_eq!(sanitize(-1.0), 0.0);
        assert_eq!(sanitize(0.25), 0.25);
    }
}
