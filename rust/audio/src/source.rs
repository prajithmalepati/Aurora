use crate::engine::Command;
use crossbeam_channel::Sender;
use rodio::source::SeekError;
use rodio::{ChannelCount, SampleRate, Source};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::time::Duration;

pub(crate) type BoxedDecoder = Box<dyn Source<Item = f32> + Send>;

/// State shared between the control thread (writer) and the audio side
/// (reader) of one playing source.
pub(crate) struct Shared {
    gain: AtomicU32,
    pub paused: AtomicBool,
    pub retired: AtomicBool,
    pub exhausted: AtomicBool,
    pos_samples: AtomicU64,
    channels: u16,
    rate: u32,
}

impl Shared {
    pub fn new(gain: f32, paused: bool, channels: u16, rate: u32) -> Self {
        Self {
            gain: AtomicU32::new(gain.to_bits()),
            paused: AtomicBool::new(paused),
            retired: AtomicBool::new(false),
            exhausted: AtomicBool::new(false),
            pos_samples: AtomicU64::new(0),
            channels,
            rate,
        }
    }

    pub fn set_gain(&self, g: f32) {
        self.gain.store(g.to_bits(), Ordering::Relaxed);
    }

    pub fn position_secs(&self) -> f64 {
        self.pos_samples.load(Ordering::Relaxed) as f64
            / (f64::from(self.rate) * f64::from(self.channels))
    }

    /// Where in the song the source starts.
    pub fn set_position_secs(&self, secs: f64) {
        let frames = (secs * f64::from(self.rate)) as u64;
        self.pos_samples
            .store(frames * u64::from(self.channels), Ordering::Relaxed);
    }
}

/// Counts the samples the output fetches, so that one that stops without a word is noticed.
pub(crate) struct Counted<S> {
    pub src: S,
    pub fetched: Arc<AtomicU64>,
}

impl<S: Source> Iterator for Counted<S> {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        self.fetched.fetch_add(1, Ordering::Relaxed);
        self.src.next()
    }
}

impl<S: Source> Source for Counted<S> {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> ChannelCount {
        self.src.channels()
    }
    fn sample_rate(&self) -> SampleRate {
        self.src.sample_rate()
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
}

/// The decoder plus the controls the engine needs. Runs on the output's pull
/// thread: it never blocks on the control thread. Pausing and resuming only
/// take effect on a frame boundary (`phase == 0`) so interleaved channels never
/// slip. A source that reaches the end of the file reports it once through the
/// command channel and then ends.
pub(crate) struct VoiceSource {
    dec: BoxedDecoder,
    shared: Arc<Shared>,
    channels: u16,
    /// Samples emitted in the current frame.
    phase: u16,
    /// Whether the current frame comes from the decoder (false: zeros).
    sounding: bool,
    done: bool,
    serial: u64,
    id: String,
    tx: Sender<Command>,
}

impl VoiceSource {
    pub fn new(
        dec: BoxedDecoder,
        shared: Arc<Shared>,
        serial: u64,
        id: String,
        tx: Sender<Command>,
    ) -> Self {
        let channels = dec.channels().get();
        Self {
            dec,
            shared,
            channels,
            phase: 0,
            sounding: false,
            done: false,
            serial,
            id,
            tx,
        }
    }

    fn fail(&mut self, message: String) -> Option<f32> {
        self.done = true;
        let _ = self.tx.send(Command::SourceFailed {
            id: std::mem::take(&mut self.id),
            serial: self.serial,
            message,
        });
        None
    }
}

impl Iterator for VoiceSource {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        if self.done || self.shared.retired.load(Ordering::Relaxed) {
            return None;
        }
        if self.phase == 0 {
            self.sounding = !self.shared.paused.load(Ordering::Relaxed);
        }
        let out = if self.sounding {
            match catch_unwind(AssertUnwindSafe(|| self.dec.next())) {
                Ok(Some(s)) => {
                    self.shared.pos_samples.fetch_add(1, Ordering::Relaxed);
                    s * f32::from_bits(self.shared.gain.load(Ordering::Relaxed))
                }
                Ok(None) => {
                    self.done = true;
                    self.shared.exhausted.store(true, Ordering::Release);
                    let _ = self.tx.send(Command::Ended {
                        id: std::mem::take(&mut self.id),
                        serial: self.serial,
                    });
                    return None;
                }
                Err(_) => return self.fail("decoder panicked".into()),
            }
        } else {
            0.0
        };
        self.phase += 1;
        if self.phase == self.channels {
            self.phase = 0;
        }
        Some(out)
    }
}

impl Source for VoiceSource {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> ChannelCount {
        self.dec.channels()
    }
    fn sample_rate(&self) -> SampleRate {
        self.dec.sample_rate()
    }
    fn total_duration(&self) -> Option<Duration> {
        self.dec.total_duration()
    }
    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
        Source::try_seek(&mut *self.dec, pos)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crossbeam_channel::unbounded;

    struct Panicker(rodio::source::Zero);
    impl Iterator for Panicker {
        type Item = f32;
        fn next(&mut self) -> Option<f32> {
            panic!("boom")
        }
    }
    impl Source for Panicker {
        fn current_span_len(&self) -> Option<usize> {
            None
        }
        fn channels(&self) -> ChannelCount {
            self.0.channels()
        }
        fn sample_rate(&self) -> SampleRate {
            self.0.sample_rate()
        }
        fn total_duration(&self) -> Option<Duration> {
            None
        }
        fn try_seek(&mut self, _: Duration) -> Result<(), SeekError> {
            Ok(())
        }
    }

    #[test]
    fn a_panicking_decoder_ends_the_voice_and_reports_instead_of_unwinding() {
        let (tx, rx) = unbounded();
        let z = rodio::source::Zero::new(
            std::num::NonZero::new(2).unwrap(),
            std::num::NonZero::new(44100).unwrap(),
        );
        let shared = Arc::new(Shared::new(1.0, false, 2, 44100));
        let mut s = VoiceSource::new(Box::new(Panicker(z)), shared, 7, "v".into(), tx);
        assert_eq!(s.next(), None);
        assert_eq!(s.next(), None, "stays ended");
        match rx.try_recv() {
            Ok(Command::SourceFailed { id, serial, .. }) => {
                assert_eq!((id.as_str(), serial), ("v", 7))
            }
            _ => panic!("expected SourceFailed"),
        }
        assert!(rx.try_recv().is_err(), "reported once");
    }
}
