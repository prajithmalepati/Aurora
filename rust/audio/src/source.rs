use crate::ahead::Ring;
use rodio::{ChannelCount, SampleRate, Source};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

/// How long the way to silence and back takes, and the way to another volume.
const EDGE_SECS: f64 = 0.008;

/// State shared between the control thread (writer) and the audio side
/// (reader) of one playing source.
pub(crate) struct Shared {
    /// The gain's bits, and above them the number of jumps so far.
    gain: AtomicU64,
    pub paused: AtomicBool,
    /// Where in the song the source starts, in seconds.
    start: f64,
    pub ring: Arc<Ring>,
}

impl Shared {
    pub(crate) fn new(gain: f32, paused: bool, start: f64, ring: Arc<Ring>) -> Self {
        Self {
            gain: AtomicU64::new(gain.to_bits().into()),
            paused: AtomicBool::new(paused),
            start,
            ring,
        }
    }

    /// The next step of a fade: heard as it is.
    pub(crate) fn step_gain(&self, g: f32) {
        let jumps = self.gain.load(Ordering::Relaxed) >> 32;
        self.gain.store((jumps << 32) | u64::from(g.to_bits()), Ordering::Relaxed);
    }

    /// Another volume at once: heard as a short way there.
    pub(crate) fn jump_gain(&self, g: f32) {
        let jumps = (self.gain.load(Ordering::Relaxed) >> 32) as u32;
        let next = u64::from(jumps.wrapping_add(1));
        self.gain.store((next << 32) | u64::from(g.to_bits()), Ordering::Relaxed);
    }

    /// The place that is heard, not the one that is decoded.
    pub(crate) fn position_secs(&self) -> f64 {
        self.start + self.ring.heard_secs()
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

/// The gain on its way from one volume to the next.
struct Gain {
    seen: u64,
    now: f32,
    to: f32,
    /// Frames until it is there.
    left: u32,
}

impl Gain {
    /// Takes what is set without a way there: nothing was heard before.
    fn take(&mut self, set: u64) {
        self.seen = set;
        self.to = f32::from_bits(set as u32);
        self.now = self.to;
        self.left = 0;
    }

    fn advance(&mut self, set: u64, edge: u32) {
        if set != self.seen {
            if (set >> 32) != (self.seen >> 32) {
                self.left = edge;
            }
            self.seen = set;
            self.to = f32::from_bits(set as u32);
        }
        if self.left > 1 {
            self.now += (self.to - self.now) / self.left as f32;
            self.left -= 1;
        } else {
            self.now = self.to;
            self.left = 0;
        }
    }
}

/// What the callback pulls: copies samples out of the ring of [`crate::ahead`] and gives them
/// their volume. It neither waits, allocates nor touches a file. Everything is decided on a frame
/// boundary (`phase == 0`) so that interleaved channels never slip. While the ring is empty but
/// not complete it gives silence and the position stands.
pub(crate) struct VoiceSource {
    shared: Arc<Shared>,
    channels: u16,
    /// Samples emitted in the current frame.
    phase: u16,
    /// Whether the current frame comes from the ring (false: zeros).
    sounding: bool,
    /// What the current frame is multiplied by.
    level: f32,
    gain: Gain,
    /// Frames from silence to full sound, and how many of them are done.
    edge: u32,
    up: u32,
    /// Where `up` goes when it begins to sound: at the start of a song at once to the top.
    begin: u32,
    done: bool,
}

impl VoiceSource {
    pub(crate) fn new(shared: Arc<Shared>) -> Self {
        let edge = ((EDGE_SECS * f64::from(shared.ring.rate.get())) as u32).max(1);
        let mut gain = Gain { seen: 0, now: 0.0, to: 0.0, left: 0 };
        gain.take(shared.gain.load(Ordering::Relaxed));
        Self {
            channels: shared.ring.channels.get(),
            phase: 0,
            sounding: false,
            level: 0.0,
            gain,
            edge,
            up: 0,
            begin: if shared.start > 0.0 { 1 } else { edge },
            done: false,
            shared,
        }
    }

    /// Decides about the next frame; false when the source is over.
    fn frame(&mut self) -> bool {
        let ring = &self.shared.ring;
        // In this order, so that nothing written in between is missed.
        let complete = ring.is_complete();
        let there = ring.len() >= usize::from(self.channels);
        let stopped = ring.is_stopped();
        self.sounding = false;
        if stopped || self.shared.paused.load(Ordering::Relaxed) {
            self.up = if there { self.up.saturating_sub(1) } else { 0 };
            self.sounding = self.up > 0;
        } else if there {
            let set = self.shared.gain.load(Ordering::Relaxed);
            if self.up == 0 {
                self.gain.take(set);
                self.up = std::mem::replace(&mut self.begin, 1);
            } else {
                self.gain.advance(set, self.edge);
                self.up = (self.up + 1).min(self.edge);
            }
            self.sounding = true;
        } else if complete {
            ring.drain();
            return false;
        } else {
            // The disk was too slow: the sound comes back quietly.
            self.up = 0;
        }
        if self.sounding {
            self.level = self.gain.now;
            if self.up < self.edge {
                self.level *= self.up as f32 / self.edge as f32;
            }
        }
        self.sounding || !stopped
    }
}

impl Iterator for VoiceSource {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        if self.done {
            return None;
        }
        if self.phase == 0 && !self.frame() {
            self.done = true;
            return None;
        }
        self.phase += 1;
        if self.phase == self.channels {
            self.phase = 0;
        }
        Some(if self.sounding { self.shared.ring.pop() * self.level } else { 0.0 })
    }
}

impl Source for VoiceSource {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> ChannelCount {
        self.shared.ring.channels
    }
    fn sample_rate(&self) -> SampleRate {
        self.shared.ring.rate
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::num::NonZero;

    const EDGE: usize = 80;

    /// A paused or playing mono source of ones at 10 kHz.
    fn ones(count: usize, start: f64, gain: f32) -> (Arc<Shared>, VoiceSource) {
        let (one, rate) = (NonZero::new(1).unwrap(), NonZero::new(10_000).unwrap());
        let ring = Arc::new(Ring::new(one, rate, Arc::new(AtomicBool::new(false))));
        (0..count).for_each(|_| ring.push(1.0));
        let shared = Arc::new(Shared::new(gain, false, start, ring));
        (shared.clone(), VoiceSource::new(shared))
    }

    fn take(source: &mut VoiceSource, n: usize) -> Vec<f32> {
        source.by_ref().take(n).collect()
    }

    #[test]
    fn a_fade_is_heard_step_by_step_as_it_is_set() {
        let (shared, mut source) = ones(1_000, 0.0, 0.5);
        assert_eq!(take(&mut source, 10), [0.5; 10], "from the first sample of the song");
        for gain in [0.75, 0.25, 0.0, 1.0] {
            shared.step_gain(gain);
            assert_eq!(take(&mut source, 10), [gain; 10]);
        }
    }

    #[test]
    fn a_volume_jump_takes_a_moment_and_arrives_exactly() {
        let (shared, mut source) = ones(1_000, 0.0, 1.0);
        take(&mut source, 10);
        shared.jump_gain(0.3);
        // a fade that begins right after it does not cut it short
        shared.step_gain(0.2);
        let mut last = 1.0;
        for y in take(&mut source, EDGE) {
            assert!(y < last && last - y < 0.011, "{last} to {y}");
            last = y;
        }
        assert_eq!(last, 0.2);
        assert_eq!(take(&mut source, 10), [0.2; 10]);
    }

    #[test]
    fn a_pause_goes_down_and_up_again_and_loses_nothing() {
        let (shared, mut source) = ones(1_000, 0.0, 1.0);
        take(&mut source, 100);
        shared.paused.store(true, Ordering::Relaxed);
        let down = take(&mut source, 500);
        assert!(down.windows(2).all(|w| w[0] >= w[1] && w[0] - w[1] < 0.013));
        assert_eq!(down[EDGE..], [0.0; 420]);
        assert!((shared.position_secs() - 0.0179).abs() < 1e-9, "{}", shared.position_secs());
        // the volume of the meantime is there at once
        shared.jump_gain(0.5);
        shared.paused.store(false, Ordering::Relaxed);
        let up = take(&mut source, 100);
        assert!(up.windows(2).all(|w| w[0] <= w[1] && w[1] - w[0] < 0.007));
        assert_eq!(up[EDGE..], [0.5; 20]);
    }

    #[test]
    fn a_place_in_mid_song_begins_quietly() {
        let (_shared, mut source) = ones(1_000, 3.0, 1.0);
        let up = take(&mut source, 100);
        assert!(up[0] < 0.013 && up.windows(2).all(|w| w[1] - w[0] < 0.013));
        assert_eq!(up[EDGE..], [1.0; 20]);
    }

    #[test]
    fn after_a_hole_the_sound_comes_back_quietly_from_the_same_place() {
        let (shared, mut source) = ones(100, 0.0, 1.0);
        assert_eq!(take(&mut source, 100), [1.0; 100]);
        assert_eq!(take(&mut source, 50), [0.0; 50]);
        assert!((shared.position_secs() - 0.01).abs() < 1e-9, "{}", shared.position_secs());
        (0..200).for_each(|_| shared.ring.push(1.0));
        let up = take(&mut source, 100);
        assert!(up[0] < 0.013 && up.windows(2).all(|w| w[1] - w[0] < 0.013));
        assert_eq!(up[EDGE..], [1.0; 20]);
    }

    #[test]
    fn a_pause_at_the_very_end_is_no_end() {
        let (shared, mut source) = ones(100, 0.0, 1.0);
        shared.ring.complete(false);
        take(&mut source, 90);
        shared.paused.store(true, Ordering::Relaxed);
        assert_eq!(take(&mut source, 50).len(), 50);
        assert!(!shared.ring.is_over());
        shared.paused.store(false, Ordering::Relaxed);
        assert_eq!(source.next(), None);
        assert!(shared.ring.is_over());
    }
}
