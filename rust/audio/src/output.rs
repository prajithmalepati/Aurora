use crate::AudioError;
use crate::engine::Command;
use crate::mixdown::{Mean, STEREO};
use crossbeam_channel::Sender;
use rodio::mixer::{Mixer, mixer};
use rodio::source::Zero;
use rodio::{ChannelCount, SampleRate};
use std::any::Any;
use std::num::NonZero;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

/// Sample rate and channel count the null output mixes at.
const NULL_RATE: u32 = 48_000;
const NULL_CHANNELS: u16 = 2;

/// Opens the sound device, again and again: devices come and go. Devices go by a name of the
/// output's own choice.
pub trait Output: Send + Sync + 'static {
    /// The device new sound goes to; `None` when there is none at all.
    fn default_device(&self) -> Option<String>;

    /// Whether a device can still be heard, default or not.
    fn is_there(&self, device: &str) -> bool {
        self.default_device().as_deref() == Some(device)
    }

    /// Opens the default device. Runs on the engine's control thread.
    fn open(&self, errors: ErrorSink) -> Result<OpenOutput, AudioError>;
}

/// Lets an output say that it is over (a device unplugged, a stream that broke off). The engine
/// then looks for a device to go on with.
#[derive(Clone)]
pub struct ErrorSink {
    tx: Sender<Command>,
    /// Which opening this belongs to.
    number: u64,
}

impl ErrorSink {
    pub(crate) fn new(tx: Sender<Command>, number: u64) -> Self {
        Self { tx, number }
    }

    pub fn report(&self, message: impl Into<String>) {
        let _ = self.tx.send(Command::OutputFailed {
            number: self.number,
            message: message.into(),
        });
    }
}

/// An opened output: the mixer voices are added to, plus whatever must stay
/// alive for the output to keep running.
pub struct OpenOutput {
    pub(crate) mixer: Mixer,
    /// The mixer's own channels and sample rate, which it does not tell. Never one channel: a
    /// device with one gets the mean of both sides.
    pub(crate) channels: ChannelCount,
    pub(crate) rate: SampleRate,
    pub(crate) name: &'static str,
    pub(crate) device: String,
    pub(crate) _guard: Box<dyn Any + Send>,
}

impl OpenOutput {
    pub fn new(
        mixer: Mixer,
        channels: ChannelCount,
        rate: SampleRate,
        name: &'static str,
        device: String,
        guard: Box<dyn Any + Send>,
    ) -> Self {
        let (mixer, channels) = if channels.get() == 1 {
            (both_sides(&mixer, rate), STEREO)
        } else {
            (mixer, channels)
        };
        Self {
            mixer,
            channels,
            rate,
            name,
            device,
            _guard: guard,
        }
    }
}

/// A stereo mixer in front of one with a single channel.
fn both_sides(one: &Mixer, rate: SampleRate) -> Mixer {
    let (stereo, mix) = mixer(STEREO, rate);
    // Without a never-ending source the mix is over before the first song comes.
    stereo.add(Zero::new(STEREO, rate));
    one.add(Mean(mix));
    stereo
}

/// `AURORA_AUDIO_OUTPUT=null` selects [`NullOutput`] (real time); otherwise
/// the default device when the `device` feature is on, else the null output.
pub fn from_env() -> Box<dyn Output> {
    let null = std::env::var("AURORA_AUDIO_OUTPUT").is_ok_and(|v| v.eq_ignore_ascii_case("null"));
    #[cfg(feature = "device")]
    if !null {
        return Box::new(CpalOutput);
    }
    let _ = null;
    Box::new(NullOutput::new(1.0))
}

/// Counters over everything the null output has pulled from the mixer.
#[derive(Default)]
pub struct Meter {
    peak_bits: AtomicU32,
    channel_peak_bits: [AtomicU32; NULL_CHANNELS as usize],
    index: AtomicU64,
    active_samples: AtomicU64,
}

impl Meter {
    /// Largest absolute sample seen since the last reset.
    pub fn peak(&self) -> f32 {
        f32::from_bits(self.peak_bits.load(Ordering::Relaxed))
    }

    /// Largest absolute sample seen on one channel (0 = left) since the last reset.
    pub fn peak_channel(&self, channel: usize) -> f32 {
        f32::from_bits(self.channel_peak_bits[channel].load(Ordering::Relaxed))
    }

    /// Seconds of output that were not digital silence.
    pub fn active_seconds(&self) -> f64 {
        self.active_samples.load(Ordering::Relaxed) as f64
            / (f64::from(NULL_RATE) * f64::from(NULL_CHANNELS))
    }

    pub fn reset(&self) {
        self.peak_bits.store(0, Ordering::Relaxed);
        for c in &self.channel_peak_bits {
            c.store(0, Ordering::Relaxed);
        }
        self.active_samples.store(0, Ordering::Relaxed);
    }

    fn feed(&self, s: f32) {
        let a = s.abs();
        let ch = (self.index.fetch_add(1, Ordering::Relaxed) % u64::from(NULL_CHANNELS)) as usize;
        if a > self.peak_channel(ch) {
            self.channel_peak_bits[ch].store(a.to_bits(), Ordering::Relaxed);
        }
        if a > 1e-6 {
            self.active_samples.fetch_add(1, Ordering::Relaxed);
            if a > self.peak() {
                self.peak_bits.store(a.to_bits(), Ordering::Relaxed);
            }
        }
    }
}

/// The pretended devices of a [`NullOutput`]. A test plugs them in and pulls them out.
pub struct Devices {
    desk: Mutex<Desk>,
}

struct Desk {
    present: Vec<String>,
    default: Option<String>,
    /// Every device that was opened, in order.
    opened: Vec<String>,
    /// Streams say so when their device is pulled out.
    tells: bool,
    refuses: bool,
    holds: bool,
    /// Raised to end all streams of the moment.
    breaks: u32,
}

/// What a pretended stream does next.
enum Stream {
    Runs,
    StandsStill,
    Ends,
}

impl Devices {
    fn new() -> Self {
        Self {
            desk: Mutex::new(Desk {
                present: vec!["null".into()],
                default: Some("null".into()),
                opened: Vec::new(),
                tells: true,
                refuses: false,
                holds: false,
                breaks: 0,
            }),
        }
    }

    fn desk(&self) -> MutexGuard<'_, Desk> {
        self.desk.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// A new device is the default at once.
    pub fn plug_in(&self, name: &str) {
        let mut desk = self.desk();
        desk.present.push(name.into());
        desk.default = Some(name.into());
    }

    /// The device plugged in before it is the default again; its streams end with an error.
    pub fn pull_out(&self, name: &str) {
        self.remove(name, true);
    }

    /// The same, but its streams only stand still.
    pub fn pull_out_without_a_word(&self, name: &str) {
        self.remove(name, false);
    }

    /// The user chooses another device; the one before stays.
    pub fn choose(&self, name: &str) {
        self.desk().default = Some(name.into());
    }

    fn remove(&self, name: &str, tells: bool) {
        let mut desk = self.desk();
        desk.tells = tells;
        desk.present.retain(|d| d != name);
        desk.default = desk.present.last().cloned();
    }

    /// Ends the streams with an error; the devices stay, as after a sleep or a change of format.
    pub fn break_off(&self) {
        self.desk().breaks += 1;
    }

    /// Whether opening a device fails.
    pub fn refuse(&self, refuses: bool) {
        self.desk().refuses = refuses;
    }

    /// Whether streams stand still without a word.
    pub fn hold(&self, holds: bool) {
        self.desk().holds = holds;
    }

    pub fn opened(&self) -> Vec<String> {
        self.desk().opened.clone()
    }

    /// Opens the default device: its name, and the number of breaks so far.
    fn open(&self) -> Result<(String, u32), AudioError> {
        let mut desk = self.desk();
        let device = desk.default.clone().ok_or(AudioError::NoDevice)?;
        if desk.refuses {
            return Err(AudioError::Output("pretended refusal".into()));
        }
        desk.opened.push(device.clone());
        Ok((device, desk.breaks))
    }

    fn stream(&self, device: &str, breaks: u32) -> Stream {
        let desk = self.desk();
        let present = desk.present.iter().any(|d| d == device);
        if desk.breaks != breaks || (!present && desk.tells) {
            Stream::Ends
        } else if desk.holds || !present {
            Stream::StandsStill
        } else {
            Stream::Runs
        }
    }
}

/// Drains the mixer on a thread and discards the samples. `speed` is the
/// multiple of real time: 1.0 is real time, 50.0 plays a 1 s file in 20 ms,
/// `f64::INFINITY` never sleeps and `0.0` never pulls (a stalled device).
pub struct NullOutput {
    speed: f64,
    meter: Arc<Meter>,
    devices: Arc<Devices>,
}

impl NullOutput {
    pub fn new(speed: f64) -> Self {
        Self {
            speed,
            meter: Arc::new(Meter::default()),
            devices: Arc::new(Devices::new()),
        }
    }

    pub fn meter(&self) -> Arc<Meter> {
        self.meter.clone()
    }

    pub fn devices(&self) -> Arc<Devices> {
        self.devices.clone()
    }
}

struct NullGuard {
    stop: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
}

impl Drop for NullGuard {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(j) = self.join.take() {
            let _ = j.join();
        }
    }
}

impl Output for NullOutput {
    fn default_device(&self) -> Option<String> {
        self.devices.desk().default.clone()
    }

    fn is_there(&self, device: &str) -> bool {
        self.devices.desk().present.iter().any(|d| d == device)
    }

    fn open(&self, errors: ErrorSink) -> Result<OpenOutput, AudioError> {
        let (device, breaks) = self.devices.open()?;
        let channels = NonZero::new(NULL_CHANNELS).expect("not zero");
        let rate = NonZero::new(NULL_RATE).expect("not zero");
        let (handle, mut source) = mixer(channels, rate);
        // Without a never-ending source the mixer reports end-of-stream.
        handle.add(Zero::new(channels, rate));
        let stop = Arc::new(AtomicBool::new(false));
        let (speed, meter, devices) = (self.speed, self.meter.clone(), self.devices.clone());
        let name = device.clone();
        let flag = stop.clone();
        let join = thread::Builder::new()
            .name("aurora-null-output".into())
            .spawn(move || {
                const CHUNK_SECS: f64 = 0.01;
                let chunk =
                    (f64::from(NULL_RATE) * CHUNK_SECS) as usize * usize::from(NULL_CHANNELS);
                // when the next chunk is due: a sleep that lasted too long is made up for, as by a real device
                let mut due = Instant::now();
                while !flag.load(Ordering::Relaxed) {
                    match devices.stream(&name, breaks) {
                        Stream::Runs if speed > 0.0 => {}
                        Stream::Runs | Stream::StandsStill => {
                            thread::sleep(Duration::from_millis(5));
                            due = Instant::now();
                            continue;
                        }
                        Stream::Ends => {
                            errors.report("pretended device failure");
                            break;
                        }
                    }
                    for _ in 0..chunk {
                        match source.next() {
                            Some(s) => meter.feed(s),
                            None => break,
                        }
                    }
                    if speed.is_finite() {
                        due += Duration::from_secs_f64(CHUNK_SECS / speed);
                        thread::sleep(due.saturating_duration_since(Instant::now()));
                    } else {
                        thread::yield_now();
                    }
                }
            })
            .map_err(|e| AudioError::Output(e.to_string()))?;
        Ok(OpenOutput::new(
            handle,
            channels,
            rate,
            "null",
            device,
            Box::new(NullGuard {
                stop,
                join: Some(join),
            }),
        ))
    }
}

/// The system default output device.
#[cfg(feature = "device")]
pub struct CpalOutput;

#[cfg(feature = "device")]
impl Output for CpalOutput {
    /// On Windows the id of the device. Elsewhere always the same word for "the default": there
    /// the sound server takes the stream along when another device becomes it.
    fn default_device(&self) -> Option<String> {
        default_id().map(|id| id.to_string())
    }

    fn is_there(&self, device: &str) -> bool {
        use rodio::cpal::traits::{DeviceTrait, HostTrait};
        rodio::cpal::default_host()
            .devices()
            .is_ok_and(|mut all| all.any(|d| d.id().is_ok_and(|id| id.to_string() == device)))
    }

    fn open(&self, errors: ErrorSink) -> Result<OpenOutput, AudioError> {
        use rodio::cpal::traits::HostTrait;
        let id = default_id().ok_or(AudioError::NoDevice)?;
        // A stream on "the default device" ends on Windows as soon as another one becomes the
        // default (cpal 0.18); on a named device it goes on where it is until the engine moves it.
        let builder = match rodio::cpal::default_host().device_by_id(&id) {
            Some(device) => rodio::DeviceSinkBuilder::from_device(device),
            None => rodio::DeviceSinkBuilder::from_default_device(),
        };
        let mut sink = builder
            .map_err(|e| AudioError::Output(e.to_string()))?
            .with_error_callback(move |e: rodio::CpalError| {
                if ends_the_stream(e.kind()) {
                    errors.report(e.to_string());
                }
            })
            .open_sink_or_fallback()
            .map_err(|e| AudioError::Output(e.to_string()))?;
        sink.log_on_drop(false);
        Ok(OpenOutput::new(
            sink.mixer().clone(),
            sink.config().channel_count(),
            sink.config().sample_rate(),
            "cpal",
            id.to_string(),
            Box::new(sink),
        ))
    }
}

#[cfg(feature = "device")]
fn default_id() -> Option<rodio::cpal::DeviceId> {
    use rodio::cpal::traits::{DeviceTrait, HostTrait};
    rodio::cpal::default_host().default_output_device()?.id().ok()
}

/// cpal also reports what the stream lives through: a buffer that ran dry, no real-time
/// scheduling, a new route. On Linux it goes on after every error but the loss of the device.
#[cfg(feature = "device")]
fn ends_the_stream(kind: rodio::CpalErrorKind) -> bool {
    use rodio::CpalErrorKind as Kind;
    match kind {
        Kind::Xrun | Kind::RealtimeDenied | Kind::DeviceChanged => false,
        Kind::DeviceNotAvailable => true,
        _ => cfg!(windows),
    }
}

#[cfg(all(test, feature = "device"))]
mod tests {
    use super::ends_the_stream;
    use rodio::CpalErrorKind as Kind;

    #[test]
    fn only_a_stream_that_is_over_is_reported() {
        for kind in [Kind::Xrun, Kind::RealtimeDenied, Kind::DeviceChanged] {
            assert!(!ends_the_stream(kind), "{kind:?}");
        }
        assert!(ends_the_stream(Kind::DeviceNotAvailable));
        for kind in [Kind::StreamInvalidated, Kind::BackendError] {
            assert_eq!(ends_the_stream(kind), cfg!(windows), "{kind:?}");
        }
    }
}
