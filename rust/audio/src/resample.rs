use rodio::source::SeekError;
use rodio::{ChannelCount, SampleRate, Source};
use std::f64::consts::PI;
use std::time::Duration;

/// Input frames on each side of an output frame that take part in it (more when the rate goes down).
const HALF: f64 = 64.0;
/// Middle of the slope between what stays and what goes, as a share of the lower rate. At
/// 44.1 kHz everything up to 19.8 kHz stays and nothing above 22.05 kHz is left.
const CUTOFF: f64 = 0.475;
/// Shape of the Kaiser window: about 100 dB between what stays and what goes.
const BETA: f64 = 10.06;
/// Pairs of rates that need a larger table (44 101 to 48 000 Hz) are left to the mixer.
const MAX_TABLE: usize = 1 << 20;

/// Brings a source to the output's sample rate with a windowed sinc. The mixer would do it by
/// drawing straight lines between samples, which dulls the highs and adds tones that are not in
/// the song. At the same rate every sample passes as it is. Allocates only in `new`.
pub(crate) struct Resampled<S> {
    src: S,
    rate: SampleRate,
    kernel: Option<Kernel>,
}

struct Kernel {
    /// Output frame n lies at input frame n * down / up.
    up: usize,
    down: usize,
    taps: usize,
    /// `taps` weights, oldest frame first, for each of the `up` places between two input frames.
    table: Vec<f32>,
    /// The last `taps` frames, channel by channel, each written twice so that they lie in one piece.
    past: Vec<f32>,
    write: usize,
    place: usize,
    /// Input frames to read before the next output frame.
    due: usize,
    /// Input frames read so far, with the silence after the song.
    read: u64,
    /// Length of the song in input frames, once its end was reached.
    len: Option<u64>,
    /// The current output frame, and how much of it is out.
    frame: Vec<f32>,
    sent: usize,
}

impl<S: Source> Resampled<S> {
    pub(crate) fn new(src: S, to: SampleRate) -> Self {
        let kernel = Kernel::new(src.sample_rate().get(), to.get(), src.channels().get().into());
        let rate = if kernel.is_some() { to } else { src.sample_rate() };
        Self { src, rate, kernel }
    }
}

impl Kernel {
    fn new(from: u32, to: u32, channels: usize) -> Option<Self> {
        if from == to {
            return None;
        }
        let shared = gcd(from, to);
        let (up, down) = ((to / shared) as usize, (from / shared) as usize);
        let scale = (f64::from(to) / f64::from(from)).min(1.0);
        // a multiple of 4, so that `dot` gets whole groups of 8
        let half = (HALF / scale / 4.0).ceil() as usize * 4;
        let taps = 2 * half;
        if up * taps > MAX_TABLE {
            return None;
        }
        let mut table = Vec::with_capacity(up * taps);
        for place in 0..up {
            let weights: Vec<f64> = (0..taps)
                .map(|k| {
                    let x = k as f64 - (half - 1) as f64 - place as f64 / up as f64;
                    sinc(2.0 * CUTOFF * scale * x) * kaiser(x / half as f64)
                })
                .collect();
            let sum: f64 = weights.iter().sum();
            table.extend(weights.iter().map(|w| (w / sum) as f32));
        }
        Some(Self {
            up,
            down,
            taps,
            table,
            past: vec![0.0; 2 * taps * channels],
            write: 0,
            place: 0,
            due: half + 1,
            read: 0,
            len: None,
            frame: vec![0.0; channels],
            sent: channels,
        })
    }

    /// Reads one frame; silence once the song is over.
    fn read(&mut self, src: &mut impl Iterator<Item = f32>) {
        for past in self.past.chunks_exact_mut(2 * self.taps) {
            let sample = if self.len.is_none() { src.next() } else { None };
            if sample.is_none() && self.len.is_none() {
                self.len = Some(self.read);
            }
            let sample = sample.unwrap_or(0.0);
            past[self.write] = sample;
            past[self.write + self.taps] = sample;
        }
        self.write = (self.write + 1) % self.taps;
        self.read += 1;
    }

    /// Works out the next output frame; false when the song is over.
    fn advance(&mut self, src: &mut impl Iterator<Item = f32>) -> bool {
        for _ in 0..self.due {
            self.read(src);
        }
        // The output is half a window behind what was read.
        let at = self.read - 1 - (self.taps / 2) as u64;
        if self.len.is_some_and(|len| at >= len) {
            self.due = 0;
            return false;
        }
        let weights = &self.table[self.place * self.taps..][..self.taps];
        for (out, past) in self.frame.iter_mut().zip(self.past.chunks_exact(2 * self.taps)) {
            *out = dot(weights, &past[self.write..][..self.taps]);
        }
        self.place += self.down;
        self.due = self.place / self.up;
        self.place %= self.up;
        true
    }
}

impl<S: Source> Iterator for Resampled<S> {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        let Some(kernel) = &mut self.kernel else {
            return self.src.next();
        };
        if kernel.sent == kernel.frame.len() {
            if !kernel.advance(&mut self.src) {
                return None;
            }
            kernel.sent = 0;
        }
        kernel.sent += 1;
        Some(kernel.frame[kernel.sent - 1])
    }
}

impl<S: Source> Source for Resampled<S> {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> ChannelCount {
        self.src.channels()
    }
    fn sample_rate(&self) -> SampleRate {
        self.rate
    }
    fn total_duration(&self) -> Option<Duration> {
        self.src.total_duration()
    }
    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
        self.src.try_seek(pos)
    }
}

/// In groups of 8, which the compiler turns into vector instructions.
fn dot(a: &[f32], b: &[f32]) -> f32 {
    let mut sums = [0.0f32; 8];
    for (a, b) in a.as_chunks::<8>().0.iter().zip(b.as_chunks::<8>().0) {
        for ((sum, a), b) in sums.iter_mut().zip(a).zip(b) {
            *sum += a * b;
        }
    }
    sums.iter().sum()
}

fn gcd(a: u32, b: u32) -> u32 {
    if b == 0 { a } else { gcd(b, a % b) }
}

fn sinc(x: f64) -> f64 {
    if x == 0.0 { 1.0 } else { (PI * x).sin() / (PI * x) }
}

/// Kaiser window over -1..=1.
fn kaiser(x: f64) -> f64 {
    bessel(BETA * (1.0 - x * x).max(0.0).sqrt()) / bessel(BETA)
}

/// Modified Bessel function of the first kind, order 0.
fn bessel(x: f64) -> f64 {
    let (mut sum, mut term, mut k) = (1.0f64, 1.0f64, 1.0f64);
    while term > sum * 1e-17 {
        term *= (x / 2.0 / k).powi(2);
        sum += term;
        k += 1.0;
    }
    sum
}
