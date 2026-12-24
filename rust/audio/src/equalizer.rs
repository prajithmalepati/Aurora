use rodio::source::SeekError;
use rodio::{ChannelCount, SampleRate, Source};
use std::f64::consts::PI;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, TryLockError};
use std::time::Duration;

pub const BANDS: usize = 10;
/// Decibels for each band, lowest first.
pub type Gains = [f32; BANDS];
/// Furthest a band goes up or down.
pub const MAX_GAIN: f32 = 12.0;

const CENTRES: [f64; BANDS] = [
    31.25, 62.5, 125.0, 250.0, 500.0, 1_000.0, 2_000.0, 4_000.0, 8_000.0, 16_000.0,
];
/// Each band is about an octave wide.
const Q: f64 = 1.41;
/// Seconds a new setting takes: the bands from one end to the other, and the level from 1 to 0.
const GLIDE: f64 = 0.03;

/// What every voice does to its sound; 1 changes nothing.
#[derive(Clone, Copy, PartialEq)]
struct Setting {
    /// Square roots of the bands' gains.
    lifts: [f64; BANDS],
    /// The whole is lowered by this so that no lift can clip.
    level: f64,
}

const FLAT: Setting = Setting {
    lifts: [1.0; BANDS],
    level: 1.0,
};

/// The one setting of all voices: written by the control thread, read by the audio side.
pub(crate) struct Equalizer {
    rate: u32,
    version: AtomicU32,
    setting: Mutex<Setting>,
}

impl Equalizer {
    pub fn new(rate: SampleRate) -> Self {
        Self {
            rate: rate.get(),
            version: AtomicU32::new(0),
            setting: Mutex::new(FLAT),
        }
    }

    /// `None` is off. Values are held to the allowed range; what is not a number is 0 dB.
    pub fn set(&self, gains: Option<Gains>) {
        let setting = gains.map_or(FLAT, |gains| {
            let lifts = gains.map(|db| {
                let db = if db.is_finite() { db.clamp(-MAX_GAIN, MAX_GAIN) } else { 0.0 };
                10f64.powf(f64::from(db) / 40.0)
            });
            Setting {
                lifts,
                level: safe_level(&lifts, self.rate),
            }
        });
        *self.setting.lock().unwrap_or_else(|p| p.into_inner()) = setting;
        self.version.fetch_add(1, Ordering::Release);
    }

    /// Audio side: never blocks; `None` when nothing is new or it is being written.
    fn newer(&self, seen: &mut u32) -> Option<Setting> {
        let version = self.version.load(Ordering::Acquire);
        if version == *seen {
            return None;
        }
        let setting = match self.setting.try_lock() {
            Ok(s) => *s,
            Err(TryLockError::Poisoned(p)) => *p.into_inner(),
            Err(TryLockError::WouldBlock) => return None,
        };
        *seen = version;
        Some(setting)
    }
}

/// The level at which even the worst full-scale sound stays within full scale: the lifted
/// bands' answer to one click, all of it added up. Lowered bands never call for less.
fn safe_level(lifts: &[f64; BANDS], rate: u32) -> f64 {
    if lifts.iter().all(|l| *l <= 1.0) {
        return 1.0;
    }
    let mut bands = CENTRES.map(|centre| Band::new(centre, rate));
    for (band, lift) in bands.iter_mut().zip(lifts) {
        band.tune(lift.max(1.0));
    }
    let mut past = [[0.0; 2]; BANDS];
    let sum: f64 = (0..rate / 2)
        .map(|i| run(&bands, &mut past, if i == 0 { 1.0 } else { 0.0 }).abs())
        .sum();
    1.0 / sum
}

/// One bell-shaped filter (a trapezoidal state variable filter, whose gain may move while it runs).
struct Band {
    g: f64,
    lift: f64,
    a: [f64; 3],
    mix: f64,
}

impl Band {
    fn new(centre: f64, rate: u32) -> Self {
        let share = centre / f64::from(rate);
        // A band too high for this rate lets everything through.
        let g = if share < 0.45 { (PI * share).tan() } else { 0.0 };
        let mut band = Self {
            g,
            lift: 1.0,
            a: [0.0; 3],
            mix: 0.0,
        };
        band.tune(1.0);
        band
    }

    fn tune(&mut self, lift: f64) {
        self.lift = lift;
        let k = 1.0 / (Q * lift);
        let a1 = 1.0 / (1.0 + self.g * (self.g + k));
        self.a = [a1, self.g * a1, self.g * self.g * a1];
        self.mix = k * (lift * lift - 1.0);
    }
}

fn run(bands: &[Band; BANDS], past: &mut [[f64; 2]; BANDS], mut x: f64) -> f64 {
    for (band, [s1, s2]) in bands.iter().zip(past) {
        let [a1, a2, a3] = band.a;
        let v3 = x - *s2;
        let v1 = a1 * *s1 + a2 * v3;
        let v2 = *s2 + a2 * *s1 + a3 * v3;
        *s1 = still(2.0 * v1 - *s1);
        *s2 = still(2.0 * v2 - *s2);
        x += band.mix * v1;
    }
    x
}

/// Ends a decay before its numbers get so small that they are slow to work with.
fn still(x: f64) -> f64 {
    if x.abs() < 1e-20 { 0.0 } else { x }
}

fn toward(from: f64, to: f64, step: f64) -> f64 {
    from + (to - from).clamp(-step, step)
}

/// A source with the equalizer in it. While it is off, every sample passes as it is.
pub(crate) struct Equalized<S> {
    src: S,
    shared: Arc<Equalizer>,
    seen: u32,
    goal: Setting,
    level: f64,
    bands: [Band; BANDS],
    /// Of each channel.
    past: Vec<[[f64; 2]; BANDS]>,
    /// The bands and the level are where they should be.
    settled: bool,
    step: f64,
    frame: Vec<f32>,
    sent: usize,
    /// Frames the filters still ring for, once the source has ended.
    tail: Option<u32>,
}

impl<S: Source> Equalized<S> {
    pub fn new(src: S, shared: Arc<Equalizer>) -> Self {
        let (rate, channels) = (src.sample_rate().get(), usize::from(src.channels().get()));
        let mut seen = 0;
        let goal = shared.newer(&mut seen).unwrap_or(FLAT);
        let mut bands = CENTRES.map(|centre| Band::new(centre, rate));
        for (band, lift) in bands.iter_mut().zip(goal.lifts) {
            band.tune(lift);
        }
        Self {
            src,
            shared,
            seen,
            goal,
            level: goal.level,
            bands,
            past: vec![[[0.0; 2]; BANDS]; channels],
            settled: true,
            step: 1.0 / (GLIDE * f64::from(rate)),
            frame: vec![0.0; channels],
            sent: channels,
            tail: None,
        }
    }

    fn off(&self) -> bool {
        self.settled && self.goal == FLAT
    }

    /// One frame closer to the goal. Down with the level first, then the bands, then up with the
    /// level: on the way nothing is louder than the level allows.
    fn glide(&mut self) {
        if self.level > self.goal.level {
            self.level = toward(self.level, self.goal.level, self.step);
        } else if self.bands.iter().zip(self.goal.lifts).any(|(b, to)| b.lift != to) {
            for (band, to) in self.bands.iter_mut().zip(self.goal.lifts) {
                band.tune(toward(band.lift, to, 1.5 * self.step));
            }
        } else if self.level < self.goal.level {
            self.level = toward(self.level, self.goal.level, self.step);
        } else {
            self.settled = true;
            if self.off() {
                self.past.fill([[0.0; 2]; BANDS]);
            }
        }
    }

    /// Fetches the next frame; false when the song is over and the filters are quiet.
    fn advance(&mut self) -> bool {
        if let Some(goal) = self.shared.newer(&mut self.seen) {
            self.goal = goal;
            self.settled = false;
        }
        for sample in &mut self.frame {
            let next = if self.tail.is_none() { self.src.next() } else { None };
            if next.is_none() && self.tail.is_none() {
                self.tail = Some(self.src.sample_rate().get() / 5);
            }
            *sample = next.unwrap_or(0.0);
        }
        if !self.settled {
            self.glide();
        }
        if let Some(left) = &mut self.tail {
            if *left == 0 {
                return false;
            }
            *left -= 1;
        }
        if self.off() {
            return self.tail.is_none();
        }
        for (sample, past) in self.frame.iter_mut().zip(&mut self.past) {
            *sample = (run(&self.bands, past, f64::from(*sample)) * self.level) as f32;
        }
        true
    }
}

impl<S: Source> Iterator for Equalized<S> {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        if self.sent == self.frame.len() {
            if !self.advance() {
                return None;
            }
            self.sent = 0;
        }
        self.sent += 1;
        Some(self.frame[self.sent - 1])
    }
}

impl<S: Source> Source for Equalized<S> {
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
        self.src.total_duration()
    }
    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
        self.src.try_seek(pos)
    }
}
