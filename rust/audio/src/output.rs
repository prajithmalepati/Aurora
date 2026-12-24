use crate::AudioError;
use crate::engine::Command;
use crossbeam_channel::Sender;
use rodio::{ChannelCount, SampleRate};
use rodio::mixer::{Mixer, mixer};
use rodio::source::Zero;
use std::any::Any;
use std::num::NonZero;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

/// Sample rate and channel count the null output mixes at.
const NULL_RATE: u32 = 48_000;
const NULL_CHANNELS: u16 = 2;

/// A sink for the mixed signal. `open` runs on the engine's control thread, so
/// implementations may create thread-bound resources (an audio stream) there.
pub trait Output: Send + 'static {
    fn open(self: Box<Self>, errors: ErrorSink) -> Result<OpenOutput, AudioError>;
}

/// Lets an output report a failure that happens after it opened (a device
/// unplugged, a stream error). The engine then fails every playing voice.
#[derive(Clone)]
pub struct ErrorSink {
    tx: Sender<Command>,
}

impl ErrorSink {
    pub(crate) fn new(tx: Sender<Command>) -> Self {
        Self { tx }
    }

    pub fn report(&self, message: impl Into<String>) {
        let _ = self.tx.send(Command::OutputFailed(message.into()));
    }
}

/// An opened output: the mixer voices are added to, plus whatever must stay
/// alive for the output to keep running.
pub struct OpenOutput {
    pub(crate) mixer: Mixer,
    /// The mixer's own channels and sample rate, which it does not tell.
    pub(crate) channels: ChannelCount,
    pub(crate) rate: SampleRate,
    pub(crate) name: &'static str,
    pub(crate) _guard: Box<dyn Any>,
}

impl OpenOutput {
    pub fn new(
        mixer: Mixer,
        channels: ChannelCount,
        rate: SampleRate,
        name: &'static str,
        guard: Box<dyn Any>,
    ) -> Self {
        Self {
            mixer,
            channels,
            rate,
            name,
            _guard: guard,
        }
    }
}

impl dyn Output {
    /// `AURORA_AUDIO_OUTPUT=null` selects [`NullOutput`] (real time); otherwise
    /// the default device when the `device` feature is on, else the null output.
    pub fn from_env() -> Box<dyn Output> {
        from_env()
    }
}

/// See [`Output::from_env`].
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

/// Drains the mixer on a thread and discards the samples. `speed` is the
/// multiple of real time: 1.0 is real time, 50.0 plays a 1 s file in 20 ms,
/// `f64::INFINITY` never sleeps and `0.0` never pulls (a stalled device).
pub struct NullOutput {
    speed: f64,
    meter: Arc<Meter>,
    fail: Arc<AtomicBool>,
}

impl NullOutput {
    /// Setting the returned flag simulates the device failing mid-playback.
    pub fn failure_switch(&self) -> Arc<AtomicBool> {
        self.fail.clone()
    }

    pub fn new(speed: f64) -> Self {
        Self {
            speed,
            meter: Arc::new(Meter::default()),
            fail: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn meter(&self) -> Arc<Meter> {
        self.meter.clone()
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
    fn open(self: Box<Self>, errors: ErrorSink) -> Result<OpenOutput, AudioError> {
        let channels = NonZero::new(NULL_CHANNELS).unwrap();
        let rate = NonZero::new(NULL_RATE).unwrap();
        let (handle, mut source) = mixer(channels, rate);
        // Without a never-ending source the mixer reports end-of-stream.
        handle.add(Zero::new(channels, rate));
        let stop = Arc::new(AtomicBool::new(false));
        let (speed, meter, fail) = (self.speed, self.meter.clone(), self.fail.clone());
        let flag = stop.clone();
        let join = thread::Builder::new()
            .name("aurora-null-output".into())
            .spawn(move || {
                const CHUNK_SECS: f64 = 0.01;
                let chunk =
                    (f64::from(NULL_RATE) * CHUNK_SECS) as usize * usize::from(NULL_CHANNELS);
                while !flag.load(Ordering::Relaxed) {
                    if fail.load(Ordering::SeqCst) {
                        errors.report("simulated device failure");
                        break;
                    }
                    if speed <= 0.0 {
                        thread::sleep(Duration::from_millis(5));
                        continue;
                    }
                    let started = Instant::now();
                    for _ in 0..chunk {
                        match source.next() {
                            Some(s) => meter.feed(s),
                            None => break,
                        }
                    }
                    if speed.is_finite() {
                        let budget = Duration::from_secs_f64(CHUNK_SECS / speed);
                        thread::sleep(budget.saturating_sub(started.elapsed()));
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
    fn open(self: Box<Self>, errors: ErrorSink) -> Result<OpenOutput, AudioError> {
        let on_error = errors.clone();
        let builder = match current_device() {
            Some(device) => rodio::DeviceSinkBuilder::from_device(device),
            None => rodio::DeviceSinkBuilder::from_default_device(),
        };
        let mut sink = builder
            .map_err(|e| AudioError::Output(e.to_string()))?
            .with_error_callback(move |e: rodio::CpalError| {
                if ends_the_stream(e.kind()) {
                    on_error.report(e.to_string());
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
            Box::new(sink),
        ))
    }
}

/// The device that is the default now, asked for by its own id. A stream on "the default device"
/// ends on Windows as soon as another one becomes the default (cpal 0.18); on a named device it
/// goes on where it is.
#[cfg(feature = "device")]
fn current_device() -> Option<rodio::cpal::Device> {
    use rodio::cpal::traits::{DeviceTrait, HostTrait};
    let host = rodio::cpal::default_host();
    host.device_by_id(&host.default_output_device()?.id().ok()?)
}

/// cpal also reports what the stream lives through: a buffer that ran dry, no real-time
/// scheduling, a new route.
#[cfg(feature = "device")]
fn ends_the_stream(kind: rodio::CpalErrorKind) -> bool {
    use rodio::CpalErrorKind as Kind;
    !matches!(kind, Kind::Xrun | Kind::RealtimeDenied | Kind::DeviceChanged)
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
        for kind in [Kind::DeviceNotAvailable, Kind::StreamInvalidated, Kind::BackendError] {
            assert!(ends_the_stream(kind), "{kind:?}");
        }
    }
}
