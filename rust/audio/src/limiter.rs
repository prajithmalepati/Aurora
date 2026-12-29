use crate::equalizer::{Equalizer, toward};
use rodio::source::SeekError;
use rodio::{ChannelCount, SampleRate, Source};
use std::collections::VecDeque;
use std::sync::Arc;
use std::time::Duration;

/// Nothing leaves the limiter above this: -0.3 dBFS.
const CEILING: f64 = 0.966_050_878_989_813_3;
/// Seconds the sound waits, so that the gain is down before a peak is there.
const LOOK_AHEAD: f64 = 0.005;
/// Seconds the gain stays down after a peak. Longer than half a wave of the lowest notes:
/// between the two peaks of a wave the gain must not move, or it bends the wave.
const HOLD: f64 = 0.017;
/// Seconds in which the gain comes most of the way back.
const RELEASE: f64 = 0.15;
/// Seconds from the plain sound to the limited one, and back.
const FADE: f64 = 0.03;
/// Seconds the limiter stays once it is not needed: the voices take less to turn their bands down.
const LINGER: f64 = 0.12;

/// The mix of all voices, held below the ceiling while the equalizer may push it above.
/// Otherwise every sample passes as it is, at once. Allocates only in `new`.
pub(crate) struct Limited<S> {
    src: S,
    shared: Arc<Equalizer>,
    gain: Gain,
    /// The last frames, one sample after the other.
    late: Vec<f32>,
    at: usize,
    /// Samples of silence at the end of what was read, up to all of `late`.
    quiet: usize,
    /// How much of the output is the limited sound.
    share: f64,
    step: f64,
    /// Frames the limiter stays on.
    stay: u32,
    linger: u32,
    frame: Vec<f32>,
    sent: usize,
}

impl<S: Source> Limited<S> {
    pub(crate) fn new(src: S, shared: Arc<Equalizer>) -> Self {
        let rate = f64::from(src.sample_rate().get());
        let channels = usize::from(src.channels().get());
        let ahead = (LOOK_AHEAD * rate).ceil() as usize;
        Self {
            src,
            shared,
            gain: Gain::new(rate, ahead),
            late: vec![0.0; ahead * channels],
            at: 0,
            quiet: ahead * channels,
            share: 0.0,
            step: 1.0 / (FADE * rate),
            stay: 0,
            linger: (LINGER * rate) as u32,
            frame: vec![0.0; channels],
            sent: channels,
        }
    }

    /// In or out by one frame. In silence the change is made at once: nobody can hear it.
    fn turn(&mut self) {
        self.stay = if self.shared.needs_limiter() { self.linger } else { self.stay.saturating_sub(1) };
        let goal = if self.stay > 0 { 1.0 } else { 0.0 };
        if self.share == goal {
            return;
        }
        self.share = if self.quiet == self.late.len() { goal } else { toward(self.share, goal, self.step) };
        self.shared.set_limited(self.share == 1.0);
        if self.share == 0.0 {
            self.gain.reset();
        }
    }

    fn advance(&mut self) -> Option<()> {
        // Before the voices are asked for this frame, so that none is lifted without a limiter.
        self.turn();
        let mut peak = 0f32;
        for sample in &mut self.frame {
            *sample = self.src.next()?;
            peak = peak.max(sample.abs());
        }
        self.quiet = if peak == 0.0 { (self.quiet + self.frame.len()).min(self.late.len()) } else { 0 };
        let gain = if self.share > 0.0 { self.gain.follow(f64::from(peak)) } else { 1.0 };
        for (sample, late) in self.frame.iter_mut().zip(&mut self.late[self.at..]) {
            let waited = std::mem::replace(late, *sample);
            if self.share > 0.0 {
                *sample = (f64::from(waited) * gain * self.share + f64::from(*sample) * (1.0 - self.share)) as f32;
            }
        }
        self.at = (self.at + self.frame.len()) % self.late.len();
        Some(())
    }
}

/// Works out the gain from the peak of each frame, `ahead` frames before that frame is played.
struct Gain {
    /// The gains the latest frames call for: rising, each with the time it was asked for.
    asked: VecDeque<(u64, f64)>,
    clock: u64,
    window: u64,
    /// The lowest of them, on its slow way back to 1.
    held: f64,
    release: f64,
    /// The last `ahead + 1` values of `held`, whose mean is the gain: an even way down that is
    /// at its end when the peak is played.
    recent: Vec<f64>,
    at: usize,
    sum: f64,
}

impl Gain {
    fn new(rate: f64, ahead: usize) -> Self {
        let window = ahead + (HOLD * rate) as usize;
        Self {
            asked: VecDeque::with_capacity(window + 1),
            clock: 0,
            window: window as u64,
            held: 1.0,
            release: 1.0 - (-1.0 / (RELEASE * rate)).exp(),
            recent: vec![1.0; ahead + 1],
            at: 0,
            sum: (ahead + 1) as f64,
        }
    }

    fn reset(&mut self) {
        self.asked.clear();
        self.held = 1.0;
        self.recent.fill(1.0);
        self.sum = self.recent.len() as f64;
    }

    fn follow(&mut self, peak: f64) -> f64 {
        let needed = if peak > CEILING { CEILING / peak } else { 1.0 };
        while self.asked.back().is_some_and(|(_, gain)| *gain >= needed) {
            self.asked.pop_back();
        }
        self.asked.push_back((self.clock, needed));
        if self.asked.front().is_some_and(|(at, _)| at + self.window <= self.clock) {
            self.asked.pop_front();
        }
        self.clock += 1;
        let lowest = self.asked.front().map_or(1.0, |(_, gain)| *gain);
        self.held = if lowest < self.held { lowest } else { self.held + (lowest - self.held) * self.release };
        self.sum += self.held - self.recent[self.at];
        self.recent[self.at] = self.held;
        self.at = (self.at + 1) % self.recent.len();
        self.sum / self.recent.len() as f64
    }
}

impl<S: Source> Iterator for Limited<S> {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        if self.sent == self.frame.len() {
            self.advance()?;
            self.sent = 0;
        }
        self.sent += 1;
        Some(self.frame[self.sent - 1])
    }
}

impl<S: Source> Source for Limited<S> {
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
    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
        self.src.try_seek(pos)
    }
}
