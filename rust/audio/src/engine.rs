use crate::ahead::{BoxedDecoder, Fault, Files, Leash, Opened, Ring, Watched, decode_ahead, real_files};
use crate::opus::{OpusSource, is_opus};
use crate::equalizer::{Equalized, Equalizer, Gains};
use crate::limiter::Limited;
use crate::output::{ErrorSink, OpenOutput, Output};
use crate::probe::{TrackInfo, probe_file};
use crate::resample::Resampled;
use crate::source::{Counted, Shared, VoiceSource};
use crate::{AudioError, Reason, validate_audio_path};
use crossbeam_channel::{Receiver, Sender, bounded, unbounded};
use rodio::Source;
use rodio::mixer::{Mixer, mixer};
use rodio::source::Zero;
use serde::Serialize;
use std::collections::HashMap;
use std::io::BufReader;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

/// Caller-chosen voice name.
pub type VoiceId = String;

/// Granularity of fades and the position clock.
const TICK: Duration = Duration::from_millis(5);
const POSITION_EVERY: Duration = Duration::from_millis(100);
/// How long a device may stand still or stay away before the songs stop waiting for it.
const PATIENCE: Duration = Duration::from_secs(2);
/// The output is closed after so long without a voice that plays or loads. Play opens it again.
const REST_AFTER: Duration = Duration::from_secs(60);
/// Between two looks at which device is the default, while something plays.
const LOOK_EVERY: Duration = Duration::from_millis(500);
/// Between two tries to open a device that stopped.
const TRY_EVERY: Duration = Duration::from_millis(200);
/// A new default device that does not open is tried again after this.
const TRY_REFUSED: Duration = Duration::from_secs(5);
/// So often in a row an output that breaks off at once is opened again.
const RESTARTS: u32 = 3;
/// When the device in use is gone (headphones pulled out, Bluetooth off): true pauses the songs
/// at their place, false lets them go on over the device that is the default then.
const PAUSE_WHEN_DEVICE_IS_GONE: bool = true;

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
        reason: Reason,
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
        reason: Reason,
        message: String,
    },
    /// The song is paused at its place because there is no device to hear it on: the one in use
    /// is gone, or there was none when Play was pressed (`at_play`).
    DeviceLost {
        voice: VoiceId,
        at_play: bool,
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
    /// False while the song loads, even if Play was pressed: `Play` tells when it begins.
    pub playing: bool,
    pub loaded: bool,
    /// It stands where it was told to and has sound for a moment. False while the way there still
    /// takes time, and when the disk is slower than the song.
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
    /// What [`Control::load`] found out about the file. If it can be played, `Ready` with the same
    /// serial follows.
    Loaded {
        id: VoiceId,
        serial: u64,
        song: Result<(PathBuf, TrackInfo), AudioError>,
    },
    /// The sound of [`Control::decode`], or why there is none.
    Ready {
        id: VoiceId,
        serial: u64,
        ring: Result<Arc<Ring>, AudioError>,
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
    OutputFailed {
        number: u64,
        message: String,
    },
    /// What the default device is now.
    DefaultDevice(Option<String>),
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
    /// Without a sound device the engine is there all the same: Play looks for one again.
    pub fn new(output: Box<dyn Output>) -> Result<(Engine, Receiver<Event>), AudioError> {
        Self::with_patience(output, PATIENCE)
    }

    /// `patience` is how long a device may stand still or stay away before the songs are paused;
    /// `Duration::MAX` for an output that a test pulls by hand.
    pub fn with_patience(
        output: Box<dyn Output>,
        patience: Duration,
    ) -> Result<(Engine, Receiver<Event>), AudioError> {
        Self::with_files(output, patience, REST_AFTER, real_files())
    }

    pub(crate) fn with_files(
        output: Box<dyn Output>,
        patience: Duration,
        rest_after: Duration,
        files: Files,
    ) -> Result<(Engine, Receiver<Event>), AudioError> {
        let (tx, rx) = unbounded();
        let (events_tx, events_rx) = unbounded();
        let (ready_tx, ready_rx) = bounded(1);
        let self_tx = tx.clone();
        let join = thread::Builder::new()
            .name("aurora-audio-control".into())
            .spawn(move || {
                let mut control = Control::new(output.into(), self_tx, events_tx, patience, files);
                control.rest_after = rest_after;
                // What is wrong with the device is said when a song is to play on it.
                let _ = control.open_output();
                let _ = ready_tx.send(control.open.as_ref().map_or("none", |o| o.output.name));
                control.run(rx);
            })
            .map_err(|e| AudioError::Output(e.to_string()))?;
        let output_name = ready_rx.recv().map_err(|_| AudioError::Closed)?;
        Ok((
            Engine {
                tx,
                join: Some(join),
                output_name,
            },
            events_rx,
        ))
    }

    /// `"null"`, `"cpal"`, or `"none"` when no device could be opened.
    pub fn output_name(&self) -> &'static str {
        self.output_name
    }

    /// The control thread has ended: nothing is heard or answered any more.
    pub fn is_over(&self) -> bool {
        self.join.as_ref().is_none_or(JoinHandle::is_finished)
    }

    /// Decode-probe `path` and attach it to the voice, replacing any previous
    /// source. Commands sent after this call see the loaded source. When another load or an
    /// unload of the voice comes in between, the answer is [`AudioError::NotLoaded`].
    pub fn load(&self, id: &str, path: &Path) -> Result<f64, AudioError> {
        let (reply, rx) = bounded(1);
        self.send(Command::Load {
            id: id.into(),
            path: path.into(),
            reply: Some(reply),
        });
        rx.recv().map_err(|_| AudioError::Closed)?
    }

    /// Like [`Engine::load`] but does not wait; the outcome arrives as an event. What the voice is
    /// told in the meantime is done once the song is there.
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
    /// Dropped with it: the decoder's thread ends, and the sound within a moment.
    _leash: Leash,
}

/// A decoder on its way to a place in the song.
struct Next {
    serial: u64,
    to: f64,
    /// `to` was changed since: this decoder comes too late.
    again: bool,
    leash: Leash,
}

/// A song whose file is being looked at, on a thread of its own.
struct Loading {
    serial: u64,
    leash: Leash,
    reply: Option<Sender<Result<f64, AudioError>>>,
    /// What the voice was told since, in order: done once the song is there.
    told: Vec<Command>,
}

impl Loading {
    /// Only the last of several fades counts, and the last of seeks in a row.
    fn tell(&mut self, cmd: Command) {
        match cmd {
            Command::Fade { .. } => self.forget_fades(),
            Command::Seek(..) if matches!(self.told.last(), Some(Command::Seek(..))) => {
                self.told.pop();
            }
            _ => {}
        }
        self.told.push(cmd);
    }

    fn forget_fades(&mut self) {
        self.told.retain(|cmd| !matches!(cmd, Command::Fade { .. }));
    }

    fn forget_play(&mut self) {
        self.told.retain(|cmd| !matches!(cmd, Command::Play(_)));
    }

    /// Whether it is to sound once it is there.
    fn is_to_play(&self) -> bool {
        self.told.iter().rev().find_map(|cmd| match cmd {
            Command::Play(_) => Some(true),
            Command::Pause(_) | Command::Stop(_) => Some(false),
            _ => None,
        }) == Some(true)
    }

    /// Where it is to stand once it is there.
    fn place(&self) -> f64 {
        let place = self.told.iter().rev().find_map(|cmd| match cmd {
            Command::Seek(_, secs) => Some(*secs),
            Command::Stop(_) => Some(0.0),
            _ => None,
        });
        place.filter(|secs| secs.is_finite()).map_or(0.0, |secs| secs.max(0.0))
    }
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
            _ if self.is_over() => self.info.duration_secs,
            (None, Some(source)) => source.shared.position_secs(),
            (None, None) => self.at,
        };
        secs.min(self.info.duration_secs)
    }

    /// Played to its end, even if the word of it is still on its way.
    fn is_over(&self) -> bool {
        let exhausted = |s: &Playing| s.shared.ring.is_over();
        self.next.is_none() && (self.ended || self.source.as_ref().is_some_and(exhausted))
    }

    fn drop_source(&mut self) {
        self.source = None;
    }
}

struct Voice {
    /// `loaded` is empty meanwhile.
    loading: Option<Loading>,
    loaded: Option<Loaded>,
    /// The load failed and was reported: Play has nothing to add to that.
    refused: bool,
    volume: f32,
    fade: Option<Fade>,
    playing: bool,
    /// It plays, but there was no output yet: `Play` is still to be told.
    unannounced: bool,
    buffering: bool,
}

impl Voice {
    fn new() -> Self {
        Voice {
            loading: None,
            loaded: None,
            refused: false,
            volume: 1.0,
            fade: None,
            playing: false,
            unannounced: false,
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

    /// Plays, or will as soon as it has loaded.
    fn is_to_play(&self) -> bool {
        self.playing || self.loading.as_ref().is_some_and(Loading::is_to_play)
    }

    fn place(&self) -> f64 {
        match (&self.loading, &self.loaded) {
            (Some(loading), _) => loading.place(),
            (None, Some(loaded)) => loaded.place(),
            (None, None) => 0.0,
        }
    }

    fn shared(&self) -> Option<&Shared> {
        Some(&self.loaded.as_ref()?.source.as_ref()?.shared)
    }

    fn set_volume(&mut self, v: f32) {
        self.fade = None;
        self.volume = sanitize(v);
        if let Some(shared) = self.shared() {
            shared.jump_gain(self.volume);
        }
    }

    /// A pause: a fade jumps to its end.
    fn rest(&mut self) {
        if let Some(f) = self.fade.take() {
            self.set_volume(f.to);
        }
        self.silence();
    }

    fn silence(&mut self) {
        self.playing = false;
        if let Some(shared) = self.shared() {
            shared.paused.store(true, Ordering::Relaxed);
        }
    }

    fn retire(&mut self) {
        self.loading = None;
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

/// The decoder of a file, `start` seconds in: at the nearest frame, so that a place the song was
/// taken off at is met again. For a long MP3 that takes a while: its frames are
/// counted one by one.
fn decoder_at(files: &Files, fault: &Fault, path: &Path, start: f64) -> Result<BoxedDecoder, AudioError> {
    contain(|| {
        let (file, len) = files(path).map_err(|e| AudioError::Decode(e.to_string()))?;
        let mut file = BufReader::new(Watched { file, fault: fault.clone() });
        let opus = is_opus(&mut file).map_err(|e| AudioError::Decode(e.to_string()))?;
        let mut decoder: BoxedDecoder = if opus {
            Box::new(OpusSource::open(file)?)
        } else {
            let mut builder = rodio::Decoder::builder().with_data(file).with_byte_len(len);
            if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
                builder = builder.with_hint(ext);
            }
            Box::new(builder.build().map_err(|e| AudioError::Decode(e.to_string()))?)
        };
        if start >= START_EPS {
            // The decoder rounds down, and a frame's time is seldom a whole number of nanoseconds.
            let half_a_frame = 0.5 / f64::from(decoder.sample_rate().get());
            decoder
                .try_seek(Duration::from_secs_f64(start + half_a_frame))
                .map_err(|e| AudioError::Seek(e.to_string()))?;
        }
        // Opus names its channels only by how many there are
        Ok(crate::mixdown::to_stereo(decoder, || if opus { None } else { crate::probe::layout(path) }))
    })
}

fn open_at(files: &Files, path: &Path, start: f64) -> Result<Opened, AudioError> {
    let fault = Fault::default();
    let decoder = decoder_at(files, &fault, path, start)?;
    Ok(Opened { decoder, fault })
}

/// Seeks closer to the end than this are clamped (decoders reject the exact end).
const END_MARGIN: f64 = 0.01;
/// Closer to the start than this there is nothing to seek to: a zero-offset seek is not reliable
/// in the underlying decoder.
const START_EPS: f64 = 0.001;

struct Open {
    output: OpenOutput,
    /// Where the voices meet, before the limiter and the output's own mixer.
    voices: Mixer,
    equalizer: Arc<Equalizer>,
    /// Samples the output has fetched.
    fetched: Arc<AtomicU64>,
    /// Errors of an output opened before this one are no news.
    number: u64,
}

/// An output that stopped by itself or did not open at Play, while the songs that are to play
/// wait for it.
struct Away {
    /// Empty until there is one at all.
    device: Option<String>,
    since: Instant,
    next_try: Instant,
    message: String,
    /// It did not open at Play: why not, at the last try.
    at_play: Option<AudioError>,
}

/// Whether the output goes on fetching while a song plays.
struct Pulse {
    fetched: u64,
    still: Duration,
    at: Instant,
}

struct Control {
    files: Files,
    output: Arc<dyn Output>,
    open: Option<Open>,
    away: Option<Away>,
    /// Openings since an output last ran for a second.
    restarts: u32,
    pulse: Pulse,
    patience: Duration,
    rest_after: Duration,
    /// Since when no voice plays or loads.
    quiet_since: Option<Instant>,
    /// Asks the thread of [`watch`].
    look: Sender<()>,
    last_look: Instant,
    /// A default device that did not open.
    refused: Option<(String, Instant)>,
    outputs: u64,
    gains: Option<Gains>,
    tx: Sender<Command>,
    events: Sender<Event>,
    voices: HashMap<VoiceId, Voice>,
    next_serial: u64,
    last_position_event: Instant,
}

/// Looks up the default device whenever it is asked. A thread of its own, because the answer may
/// take a while when devices come and go.
fn watch(output: Arc<dyn Output>, tx: Sender<Command>) -> Sender<()> {
    let (look, asked) = bounded(1);
    // Without the thread the songs stay on the device they are on.
    let _ = thread::Builder::new().name("aurora-audio-watch".into()).spawn(move || {
        while asked.recv().is_ok() {
            let _ = tx.send(Command::DefaultDevice(output.default_device()));
        }
    });
    look
}

impl Control {
    fn new(
        output: Arc<dyn Output>,
        tx: Sender<Command>,
        events: Sender<Event>,
        patience: Duration,
        files: Files,
    ) -> Self {
        let now = Instant::now();
        Control {
            files,
            look: watch(output.clone(), tx.clone()),
            output,
            open: None,
            away: None,
            restarts: 0,
            pulse: Pulse { fetched: 0, still: Duration::ZERO, at: now },
            patience,
            rest_after: REST_AFTER,
            quiet_since: None,
            last_look: now,
            refused: None,
            outputs: 0,
            gains: None,
            tx,
            events,
            voices: HashMap::new(),
            next_serial: 0,
            last_position_event: now,
        }
    }

    /// Opens the default device and takes every song there, each at its place.
    fn open_output(&mut self) -> Result<(), AudioError> {
        self.outputs += 1;
        let output = self.output.open(ErrorSink::new(self.tx.clone(), self.outputs))?;
        self.close_output();
        self.away = None;
        self.quiet_since = Some(Instant::now());
        self.pulse.fetched = 0;
        self.pulse.still = Duration::ZERO;
        let equalizer = Arc::new(Equalizer::new(output.rate));
        equalizer.set(self.gains);
        let fetched = Arc::new(AtomicU64::new(0));
        let (voices, mix) = mixer(output.channels, output.rate);
        // Without a never-ending source the mix is over when no song is loaded.
        voices.add(Zero::new(output.channels, output.rate));
        output.mixer.add(Counted {
            src: Limited::new(mix, equalizer.clone()),
            fetched: fetched.clone(),
        });
        self.open = Some(Open {
            output,
            voices,
            equalizer,
            fetched,
            number: self.outputs,
        });
        let waiting: Vec<(VoiceId, f64)> = self
            .voices
            .iter()
            .filter_map(|(id, v)| {
                let l = v.loaded.as_ref()?;
                (!l.ended && l.next.is_none()).then(|| (id.clone(), l.at))
            })
            .collect();
        for (id, at) in waiting {
            self.prepare(&id, at);
        }
        Ok(())
    }

    /// Takes every song off the output; they keep their places.
    fn close_output(&mut self) {
        let Some(open) = self.open.take() else { return };
        let mut over = Vec::new();
        for (id, v) in &mut self.voices {
            let Some(l) = &mut v.loaded else { continue };
            if l.is_over() {
                over.push(id.clone());
            }
            l.at = l.place();
            l.drop_source();
        }
        for id in over {
            self.finish(&id);
        }
        // Closing waits for the audio side.
        let _ = thread::Builder::new()
            .name("aurora-audio-close".into())
            .spawn(move || drop(open));
    }

    /// Before a song starts. If no output opens, the song waits for one like those whose device
    /// stopped.
    fn see_to_output(&mut self) {
        // The watch does this while a song plays or is to play.
        if self.away.is_some() || self.any_to_play() {
            return;
        }
        let Err(e) = self.ensure_output() else { return };
        self.close_output();
        let now = Instant::now();
        self.away = Some(Away {
            device: self.output.default_device(),
            since: now,
            next_try: now + TRY_EVERY,
            message: "the device is gone".into(),
            at_play: Some(e),
        });
    }

    /// An output on the device that is the default now.
    fn ensure_output(&mut self) -> Result<(), AudioError> {
        let device = self.output.default_device().ok_or(AudioError::NoDevice)?;
        if self.open.as_ref().is_some_and(|o| o.output.device == device) {
            return Ok(());
        }
        let opened = self.open_output();
        if opened.is_err() && self.device_is_there() {
            return Ok(());
        }
        opened
    }

    fn device_is_there(&self) -> bool {
        self.open.as_ref().is_some_and(|o| self.output.is_there(&o.output.device))
    }

    fn any_to_play(&self) -> bool {
        self.voices.values().any(Voice::is_to_play)
    }

    /// Another device became the default, or none is left.
    fn default_device_is(&mut self, device: Option<String>) {
        let Some(open) = &self.open else { return };
        if !self.any_to_play() || device.as_ref() == Some(&open.output.device) {
            return;
        }
        if !self.device_is_there() {
            self.output_stopped("the device is gone".into(), RESTARTS);
            return;
        }
        let Some(device) = device else { return };
        let refused_lately =
            |(name, at): &(String, Instant)| *name == device && at.elapsed() < TRY_REFUSED;
        if !self.refused.as_ref().is_some_and(refused_lately) && self.open_output().is_err() {
            self.refused = Some((device, Instant::now()));
        }
    }

    /// The output is over. Its device may still be there (the computer slept, the format was
    /// changed, the sound service started anew); then the songs go on in a moment.
    fn output_stopped(&mut self, message: String, restarts: u32) {
        let Some(open) = &self.open else { return };
        let now = Instant::now();
        self.away = Some(Away {
            device: Some(open.output.device.clone()),
            since: now,
            next_try: now + TRY_EVERY * self.restarts,
            message,
            at_play: None,
        });
        self.close_output();
        self.restarts += 1;
        if self.restarts > restarts {
            self.give_up();
        }
    }

    fn bring_back(&mut self, now: Instant) {
        let Some(away) = &mut self.away else { return };
        if now < away.next_try {
            return;
        }
        away.next_try = now + TRY_EVERY;
        let over = now.duration_since(away.since) >= self.patience;
        let mut refusal = AudioError::NoDevice;
        if let Some(default) = self.output.default_device() {
            let device = away.device.get_or_insert_with(|| default.clone());
            let gone = default != *device && !self.output.is_there(device);
            if gone && PAUSE_WHEN_DEVICE_IS_GONE {
                away.at_play = None;
                self.give_up();
                return;
            }
            match self.open_output() {
                Ok(()) => return self.announce(),
                Err(e) => refusal = e,
            }
        }
        if let Some(at_play) = self.away.as_mut().and_then(|away| away.at_play.as_mut()) {
            *at_play = refusal;
        }
        if over {
            self.give_up();
        }
    }

    /// Tells of the songs that waited for an output since Play was pressed.
    fn announce(&mut self) {
        let mut begun = Vec::new();
        for (id, v) in &mut self.voices {
            if v.playing && std::mem::take(&mut v.unannounced) {
                begun.push((id.clone(), std::mem::take(&mut v.buffering)));
            }
        }
        for (voice, buffering) in begun {
            if buffering {
                self.emit(Event::Buffering { voice: voice.clone(), buffering: false });
            }
            self.emit(Event::Play { voice });
        }
    }

    /// The songs wait at their places until Play is pressed.
    fn give_up(&mut self) {
        let Some(Away { message, at_play, .. }) = self.away.take() else { return };
        self.restarts = 0;
        let mut waiting = Vec::new();
        for (id, v) in &mut self.voices {
            if v.playing {
                v.rest();
                waiting.push((id.clone(), v.place()));
            } else if let Some(loading) = v.loading.as_mut().filter(|l| l.is_to_play()) {
                loading.forget_play();
                loading.tell(Command::Pause(id.clone()));
                waiting.push((id.clone(), v.place()));
            }
        }
        for (voice, secs) in waiting {
            self.emit(Event::Position { voice: voice.clone(), secs });
            match &at_play {
                Some(e) if !matches!(e, AudioError::NoDevice) => self.play_error(&voice, e),
                none => self.emit(Event::DeviceLost {
                    voice,
                    at_play: none.is_some(),
                    message: none.as_ref().map_or_else(|| message.clone(), ToString::to_string),
                }),
            }
        }
    }

    /// Notices an output that stands still without a word.
    fn check_pulse(&mut self, now: Instant) {
        // The time a computer sleeps does not count.
        let awake = now.duration_since(self.pulse.at).min(TICK * 10);
        self.pulse.at = now;
        let Some(open) = &self.open else { return };
        let fetched = open.fetched.load(Ordering::Relaxed);
        if fetched != self.pulse.fetched {
            self.pulse.fetched = fetched;
            self.pulse.still = Duration::ZERO;
            let second = u64::from(open.output.rate.get()) * u64::from(open.output.channels.get());
            if fetched >= second {
                self.restarts = 0;
            }
            return;
        }
        self.pulse.still += awake;
        if self.pulse.still >= self.patience {
            self.output_stopped("the device stands still".into(), 1);
        }
    }

    fn run(mut self, rx: Receiver<Command>) {
        loop {
            let busy =
                self.away.is_some() || self.voices.values().any(|v| v.is_to_play() || v.fade.is_some());
            let wait = if busy {
                Some(TICK)
            } else {
                // An open output is closed after a while.
                let quiet = self.quiet_since.filter(|_| self.open.is_some());
                quiet.map(|since| self.rest_after.saturating_sub(since.elapsed()))
            };
            let next = if let Some(wait) = wait {
                match rx.recv_timeout(wait) {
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

    fn play_error(&self, id: &str, e: &AudioError) {
        self.emit(Event::PlayError {
            voice: id.into(),
            reason: e.reason(),
            message: e.to_string(),
        });
    }

    fn tick(&mut self) {
        let now = Instant::now();
        for v in self.voices.values_mut() {
            if let Some(f) = &v.fade {
                if now.saturating_duration_since(f.started) >= f.len {
                    v.volume = f.to;
                    v.fade = None;
                }
                if let Some(shared) = v.shared() {
                    shared.step_gain(v.current_volume(now));
                }
            }
        }
        if now.duration_since(self.last_position_event) >= POSITION_EVERY {
            self.last_position_event = now;
            for (id, v) in &self.voices {
                if v.playing {
                    self.emit(Event::Position {
                        voice: id.clone(),
                        secs: v.place(),
                    });
                }
            }
        }
        if !self.any_to_play() {
            // Play looks for a device by itself.
            self.away = None;
            self.rest(now);
            return;
        }
        self.quiet_since = None;
        if self.away.is_some() {
            self.bring_back(now);
            return;
        }
        if now.duration_since(self.last_look) >= LOOK_EVERY {
            self.last_look = now;
            let _ = self.look.try_send(());
        }
        self.check_pulse(now);
    }

    /// While nothing plays: closes the output after a while, without a word. The songs keep their
    /// places, and Play opens it again.
    fn rest(&mut self, now: Instant) {
        if self.voices.values().any(|v| v.loading.is_some()) {
            self.quiet_since = None;
            return;
        }
        let since = *self.quiet_since.get_or_insert(now);
        if now.saturating_duration_since(since) >= self.rest_after {
            self.close_output();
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

    /// Keeps what has to wait until the voice's song is there; anything else is handed back.
    fn put_off(&mut self, cmd: Command) -> Option<Command> {
        let (Command::Play(id)
        | Command::Pause(id)
        | Command::Stop(id)
        | Command::Seek(id, _)
        | Command::SetVolume(id, _)
        | Command::Fade { id, .. }) = &cmd
        else {
            return Some(cmd);
        };
        let Some(v) = self.voices.get_mut(id) else {
            return Some(cmd);
        };
        let Some(loading) = &mut v.loading else {
            return Some(cmd);
        };
        match cmd {
            // It can be set at once, and ends the fades before it.
            Command::SetVolume(..) => {
                loading.forget_fades();
                return Some(cmd);
            }
            Command::Fade { from, .. } => {
                loading.tell(cmd);
                v.set_volume(from);
            }
            _ => loading.tell(cmd),
        }
        None
    }

    fn handle(&mut self, cmd: Command) {
        // Pressed now, it belongs to the device of now, however long the song loads.
        if let Command::Play(id) = &cmd
            && self.voices.get(id).is_some_and(|v| v.loading.is_some())
        {
            self.see_to_output();
        }
        let Some(cmd) = self.put_off(cmd) else { return };
        match cmd {
            Command::Load { id, path, reply } => self.load(&id, path, reply),
            Command::Loaded { id, serial, song } => self.loaded(&id, serial, song),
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
                    // Play makes it ready from the start: an Unload often comes first.
                    if let Some(l) = &mut v.loaded {
                        l.drop_source();
                        l.next = None;
                        l.ended = false;
                        l.at = 0.0;
                    }
                }
            }
            Command::Unload(id) => {
                if let Some(mut v) = self.voices.remove(&id) {
                    if let Some(Loading { reply: Some(reply), .. }) = v.loading.take() {
                        let _ = reply.send(Err(AudioError::NotLoaded));
                    }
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
                    if v.current_volume(Instant::now()) != from {
                        v.set_volume(from);
                    }
                    v.fade = Some(Fade {
                        from,
                        to,
                        started: Instant::now(),
                        len: Duration::from_millis(u64::from(ms)),
                    });
                }
            }
            Command::SetEqualizer(gains) => {
                self.gains = gains;
                if let Some(open) = &self.open {
                    open.equalizer.set(gains);
                }
            }
            Command::State(id, reply) => {
                let now = Instant::now();
                let st = match self.voices.get(&id) {
                    None => VoiceState::UNKNOWN,
                    Some(v) => VoiceState {
                        position: v.place(),
                        volume: v.current_volume(now),
                        duration: v.loaded.as_ref().map_or(0.0, |l| l.info.duration_secs),
                        playing: v.playing,
                        loaded: v.loaded.is_some(),
                        ready: v.loaded.as_ref().is_some_and(|l| {
                            l.next.is_none()
                                && l.source.as_ref().is_none_or(|s| s.shared.ring.has_some())
                        }),
                    },
                };
                let _ = reply.send(st);
            }
            Command::Ready { id, serial, ring } => self.ready(&id, serial, ring),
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
                    _ => self.fail(&id, &AudioError::Decode(message)),
                }
            }
            Command::OutputFailed { number, message } => {
                if self.open.as_ref().is_some_and(|o| o.number == number) {
                    self.output_stopped(message, RESTARTS);
                }
            }
            Command::DefaultDevice(device) => self.default_device_is(device),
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

    /// Makes the song ready at `to`: neither the sound nor the other voices wait for it.
    fn prepare(&mut self, id: &str, to: f64) {
        let Some(l) = self.voices.get(id).and_then(|v| v.loaded.as_ref()) else {
            return;
        };
        let (files, path) = (self.files.clone(), l.path.clone());
        self.decode(id, to, move || open_at(&files, &path, to));
    }

    /// Opens and decodes on a thread of its own, from `to` on. Without an output the song only
    /// takes note of its place.
    fn decode(
        &mut self,
        id: &str,
        to: f64,
        open: impl FnOnce() -> Result<Opened, AudioError> + Send + 'static,
    ) {
        let Some(l) = self.voices.get_mut(id).and_then(|v| v.loaded.as_mut()) else {
            return;
        };
        l.ended = false;
        if let Some(next) = &mut l.next {
            next.to = to;
            next.again = true;
            // Nobody will hear it: the way to the new place begins the sooner.
            next.leash.stop();
            return;
        }
        l.at = to;
        if self.open.is_none() {
            return;
        }
        self.next_serial += 1;
        let serial = self.next_serial;
        match decode_ahead(id.into(), serial, self.tx.clone(), open) {
            Ok(leash) => l.next = Some(Next { serial, to, again: false, leash }),
            Err(e) => self.fail(id, &AudioError::Decode(e.to_string())),
        }
    }

    fn ready(&mut self, id: &str, serial: u64, ring: Result<Arc<Ring>, AudioError>) {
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
        match ring {
            Ok(ring) => self.attach(id, ring, next),
            Err(e) => {
                l.drop_source();
                l.at = next.to;
                self.fail(id, &e);
            }
        }
    }

    /// Puts the ring into the mixer as the voice's source, in place of the one before. Without
    /// an output it is not needed: opening one makes a new decoder.
    fn attach(&mut self, id: &str, ring: Arc<Ring>, next: Next) {
        let Some(v) = self.voices.get_mut(id) else {
            return;
        };
        let (gain, paused) = (v.current_volume(Instant::now()), !v.playing);
        let Some(l) = &mut v.loaded else { return };
        l.drop_source();
        l.at = next.to;
        let Some(open) = &self.open else { return };
        let shared = Arc::new(Shared::new(gain, paused, next.to, ring));
        let voice = VoiceSource::new(shared.clone());
        l.source = Some(Playing { shared, serial: next.serial, _leash: next.leash });
        let voice = Resampled::new(voice, open.output.rate);
        open.voices.add(Equalized::new(voice, open.equalizer.clone()));
    }

    /// The voice cannot go on; it keeps its place.
    fn fail(&mut self, id: &str, e: &AudioError) {
        if let Some(v) = self.voices.get_mut(id) {
            v.silence();
            if let Some(l) = &mut v.loaded {
                l.at = l.place();
                l.drop_source();
            }
        }
        self.play_error(id, e);
    }

    /// Looks at the file and opens it on the thread that then decodes it: a disk may take long to
    /// answer. The voice's song before is gone at once.
    fn load(&mut self, id: &str, path: PathBuf, reply: Option<Sender<Result<f64, AudioError>>>) {
        let voice = self.voices.entry(id.into()).or_insert_with(Voice::new);
        let overtaken = voice.loading.take();
        voice.retire();
        voice.refused = false;
        voice.buffering = true;
        if let Some(mut before) = overtaken {
            if let Some(reply) = before.reply.take() {
                let _ = reply.send(Err(AudioError::NotLoaded));
            }
            // Of what that song was told, the volume stays with the voice.
            before.forget_play();
            for cmd in before.told {
                self.handle(cmd);
            }
        }
        self.emit(Event::Buffering {
            voice: id.into(),
            buffering: true,
        });
        self.next_serial += 1;
        let serial = self.next_serial;
        let (files, tx, voice) = (self.files.clone(), self.tx.clone(), id.to_string());
        let open = move || {
            let found = contain(|| {
                let path = validate_audio_path(&path)?;
                let info = probe_file(&path)?;
                let opened = open_at(&files, &path, 0.0)?;
                Ok((path, info, opened))
            });
            let (song, opened) = match found {
                Ok((path, info, opened)) => (Ok((path, info)), Ok(opened)),
                // Told here; nobody waits for the sound any more.
                Err(e) => (Err(e), Err(AudioError::NotLoaded)),
            };
            let _ = tx.send(Command::Loaded { id: voice, serial, song });
            opened
        };
        match decode_ahead(id.into(), serial, self.tx.clone(), open) {
            Ok(leash) => {
                if let Some(v) = self.voices.get_mut(id) {
                    v.loading = Some(Loading { serial, leash, reply, told: Vec::new() });
                }
            }
            Err(e) => self.not_loaded(id, reply, AudioError::Decode(e.to_string())),
        }
    }

    fn loaded(&mut self, id: &str, serial: u64, song: Result<(PathBuf, TrackInfo), AudioError>) {
        let has_output = self.open.is_some();
        let Some(v) = self.voices.get_mut(id) else { return };
        // Another load came in between.
        let Some(loading) = v.loading.take_if(|l| l.serial == serial) else {
            return;
        };
        let Loading { leash, reply, told, .. } = loading;
        match song {
            Ok((path, info)) => {
                let duration = info.duration_secs;
                v.loaded = Some(Loaded {
                    path,
                    info,
                    source: None,
                    // Without an output the song only takes note of its place.
                    next: has_output.then_some(Next { serial, to: 0.0, again: false, leash }),
                    at: 0.0,
                    ended: false,
                });
                self.emit(Event::Load {
                    voice: id.into(),
                    duration,
                });
                if let Some(reply) = reply {
                    let _ = reply.send(Ok(duration));
                }
            }
            Err(e) => self.not_loaded(id, reply, e),
        }
        for cmd in told {
            match cmd {
                // The output was seen to when it was pressed.
                Command::Play(id) => self.start(&id),
                cmd => self.handle(cmd),
            }
        }
    }

    fn not_loaded(&mut self, id: &str, reply: Option<Sender<Result<f64, AudioError>>>, e: AudioError) {
        if let Some(v) = self.voices.get_mut(id) {
            v.buffering = false;
            v.refused = true;
        }
        self.emit(Event::LoadError {
            voice: id.into(),
            reason: e.reason(),
            message: e.to_string(),
        });
        self.emit(Event::Buffering {
            voice: id.into(),
            buffering: false,
        });
        if let Some(reply) = reply {
            let _ = reply.send(Err(e));
        }
    }

    fn play(&mut self, id: &str) {
        if self.voices.get(id).is_some_and(|v| v.loaded.is_some() && !v.playing) {
            self.see_to_output();
        }
        self.start(id);
    }

    fn start(&mut self, id: &str) {
        let waits = self.away.is_some();
        match self.voices.get(id) {
            Some(v) if v.playing || v.refused => return,
            Some(v) if v.loaded.is_some() => {}
            _ => return self.play_error(id, &AudioError::NotLoaded),
        }
        let v = self.voices.get_mut(id).expect("voice exists");
        v.playing = true;
        v.unannounced = true;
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
        if !waits {
            self.announce();
        }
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
