//! What comes out of the engine, measured sample by sample.

use aurora_audio::{AudioError, Engine, ErrorSink, OpenOutput, Output};
use rodio::mixer::{MixerSource, mixer};
use std::f64::consts::TAU;
use std::io::Write;
use std::num::NonZero;
use std::path::Path;

/// An output the test pulls by hand.
struct Hand(crossbeam_channel::Sender<MixerSource>, u32);

impl Output for Hand {
    fn open(self: Box<Self>, _: ErrorSink) -> Result<OpenOutput, AudioError> {
        let (two, rate) = (NonZero::new(2).unwrap(), NonZero::new(self.1).unwrap());
        let (mixer, source) = mixer(two, rate);
        mixer.add(rodio::source::Zero::new(two, rate));
        self.0.send(source).unwrap();
        Ok(OpenOutput::new(mixer, rate, "hand", Box::new(())))
    }
}

fn hand(rate: u32) -> (Engine, MixerSource) {
    let (tx, out) = crossbeam_channel::bounded(1);
    let (engine, _) = Engine::new(Box::new(Hand(tx, rate))).unwrap();
    (engine, out.recv().unwrap())
}

/// Writes a stereo file of 32-bit floats: `sample(frame)` on the left, its negative on the right.
fn write_wav(path: &Path, rate: u32, frames: u32, sample: impl Fn(u32) -> f32) {
    let bytes = frames * 8;
    let mut out = Vec::with_capacity(44 + bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + bytes).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&3u16.to_le_bytes()); // float
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * 8).to_le_bytes());
    out.extend_from_slice(&8u16.to_le_bytes());
    out.extend_from_slice(&32u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&bytes.to_le_bytes());
    for i in 0..frames {
        let s = sample(i);
        out.extend_from_slice(&s.to_le_bytes());
        out.extend_from_slice(&(-s).to_le_bytes());
    }
    std::fs::write(path, out).unwrap();
}

fn pull(out: &mut MixerSource, frames: usize) -> Vec<[f32; 2]> {
    (0..frames)
        .map(|_| [out.next().unwrap(), out.next().unwrap()])
        .collect()
}

/// Plays a file written by `sample` and returns what the output gets.
fn play(from: u32, to: u32, frames: u32, pulled: usize, sample: impl Fn(u32) -> f32) -> Vec<[f32; 2]> {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("t.wav");
    write_wav(&file, from, frames, sample);
    let (engine, mut out) = hand(to);
    engine.load("a", &file).unwrap();
    engine.play("a");
    assert!(engine.is_playing("a"));
    pull(&mut out, pulled)
}

fn sine(hz: f64, rate: u32, amplitude: f64) -> impl Fn(u32) -> f32 {
    move |i| (amplitude * (TAU * hz * f64::from(i) / f64::from(rate)).sin()) as f32
}

fn db(ratio: f64) -> f64 {
    20.0 * ratio.max(1e-12).log10()
}

fn rms(x: impl ExactSizeIterator<Item = f64>) -> f64 {
    let n = x.len() as f64;
    (x.map(|v| v * v).sum::<f64>() / n).sqrt()
}

/// The sine of `hz` in `heard` (least squares): its amplitude, and everything else against it in dB.
fn fit(heard: &[[f32; 2]], hz: f64, rate: u32) -> (f64, f64) {
    let wave = |i: usize| (TAU * hz * i as f64 / f64::from(rate)).sin_cos();
    let (mut ss, mut sc, mut cc, mut ys, mut yc) = (0.0, 0.0, 0.0, 0.0, 0.0);
    for (i, y) in heard.iter().enumerate() {
        let ((s, c), y) = (wave(i), f64::from(y[0]));
        ss += s * s;
        sc += s * c;
        cc += c * c;
        ys += y * s;
        yc += y * c;
    }
    let det = ss * cc - sc * sc;
    let (a, b) = ((ys * cc - yc * sc) / det, (yc * ss - ys * sc) / det);
    let amplitude = a.hypot(b);
    let rest = rms(heard.iter().enumerate().map(|(i, y)| {
        let (s, c) = wave(i);
        f64::from(y[0]) - a * s - b * c
    }));
    (amplitude, db(rest / (amplitude / 2f64.sqrt())))
}

/// Goes past the test runner, which keeps the output of a passing test to itself.
fn note(line: &str) {
    let _ = writeln!(std::io::stderr(), "{line}");
}

#[test]
fn a_changed_sample_rate_keeps_the_level_and_adds_nothing() {
    let mut wrong = Vec::new();
    for (from, to) in [(44_100, 48_000), (96_000, 48_000), (48_000, 44_100)] {
        for hz in [1_000.0, 5_000.0, 10_000.0, 15_000.0, 18_000.0] {
            let heard = play(from, to, from / 2, to as usize * 2 / 5, sine(hz, from, 0.5));
            let (amplitude, rest) = fit(&heard[to as usize / 10..], hz, to);
            let level = db(amplitude / 0.5);
            let line = format!("{from} -> {to}, {hz} Hz: level {level:+.3} dB, the rest {rest:.1} dB");
            note(&line);
            if level.abs() > 0.1 || rest > -90.0 {
                wrong.push(line);
            }
        }
    }
    // above half the new rate there is no place for a tone: it has to go, not fold back
    let heard = play(96_000, 48_000, 48_000, 19_200, sine(30_000.0, 96_000, 0.5));
    let left = db(rms(heard[4_800..].iter().map(|y| f64::from(y[0]))) / (0.5 / 2f64.sqrt()));
    let line = format!("96000 -> 48000, 30000 Hz: {left:.1} dB left");
    note(&line);
    if left > -90.0 {
        wrong.push(line);
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn a_changed_sample_rate_keeps_the_length_and_the_channels() {
    for (from, to) in [(44_100, 48_000), (96_000, 48_000), (48_000, 44_100)] {
        let heard = play(from, to, from / 10, to as usize / 5, |_| 0.5);
        let sounding = heard.iter().filter(|y| y[0] > 0.1 && y[1] < -0.1).count() as i64;
        let want = i64::from(to / 10);
        assert!((sounding - want).abs() <= 2, "{from} -> {to}: {sounding} frames for {want}");
        assert!(heard.iter().all(|y| y[0] == -y[1]), "{from} -> {to}: channels mixed up");
    }
}

/// Repeatable noise in -1..1.
fn noise(i: u32) -> f32 {
    let mut x = i.wrapping_add(1).wrapping_mul(0x9E37_79B9);
    x ^= x >> 15;
    x = x.wrapping_mul(0x85EB_CA6B);
    x ^= x >> 13;
    (f64::from(x) / f64::from(u32::MAX) * 2.0 - 1.0) as f32
}

#[test]
fn the_same_sample_rate_is_untouched() {
    let heard = play(48_000, 48_000, 4_800, 4_800, noise);
    for (i, y) in heard.iter().enumerate() {
        let want = noise(i as u32);
        assert_eq!([y[0].to_bits(), y[1].to_bits()], [want.to_bits(), (-want).to_bits()], "frame {i}");
    }
}
