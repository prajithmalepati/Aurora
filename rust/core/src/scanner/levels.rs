//! Sound levels for the visuals: bass, mid and treble loudness, 25 times a second.
//!
//! The file is decoded packet by packet; only the filter state, the sums of the
//! current frame and three floats per finished frame are kept.

use std::f64::consts::{FRAC_1_SQRT_2, TAU};
use std::io::Read;
use std::panic::AssertUnwindSafe;
use std::path::Path;
use std::time::{Duration, Instant};

use crate::scanner::audio_guard::{header_ok, CHANNELS, RATES};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{Decoder, DecoderOptions};
use symphonia::core::errors::Error;
use symphonia::core::formats::{FormatOptions, FormatReader};
use symphonia::core::io::{MediaSource, MediaSourceStream, ReadOnlySource};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

/// Frames per second.
pub const HZ: u64 = 25;

const BASS_TOP_HZ: f64 = 160.0;
const TREBLE_BOTTOM_HZ: f64 = 2500.0;
/// A band whose 98th percentile is below this is treated as silent.
const SILENCE: f32 = 1e-4;
/// No band is measured against less than this share of the loudest band, so a
/// band with next to nothing in it stays low instead of filling the scale.
const FLOOR: f32 = 0.02;

/// How much work one file may cost.
struct Limits {
    max_frames: usize,
    time: Duration,
}

const LIMITS: Limits = Limits {
    max_frames: HZ as usize * 60 * 60 * 12,
    time: Duration::from_secs(60),
};

/// `frames * 3` bytes, frame by frame `[bass, mid, treble]`; frame `i` covers
/// `i/25 .. (i+1)/25` seconds. None when the file cannot be read or decoded,
/// has an implausible rate or channel count, runs past 12 hours, or takes more
/// than 60 seconds.
pub fn extract_levels(path: &Path) -> Option<Vec<u8>> {
    // The parsers can panic on malformed headers (e.g. a sample rate of 0).
    std::panic::catch_unwind(|| extract_within(path, &LIMITS)).ok()?
}

fn extract_within(path: &Path, limits: &Limits) -> Option<Vec<u8>> {
    let file = std::fs::File::open(path).ok()?;
    let frames = measure(Box::new(file), path.extension().and_then(|e| e.to_str()), limits, |_| true)?;
    let mut levels = Growing::default();
    levels.grow(&frames);
    Some(levels.bytes)
}

/// The frames of a song whose sound may still be on its way: `sound` is read once from its beginning, and waits for
/// what is not there yet. `on` hears of all frames so far after every second of the song, and ends it with `false`.
/// None when it cannot be read, as with [`extract_levels`], but however long it takes.
pub fn follow(sound: impl Read + Send + Sync + 'static, on: impl FnMut(&[[f32; 3]]) -> bool) -> Option<Vec<[f32; 3]>> {
    let limits = Limits { time: Duration::MAX, ..LIMITS };
    let sound = Box::new(ReadOnlySource::new(sound));
    std::panic::catch_unwind(AssertUnwindSafe(|| measure(sound, None, &limits, on))).ok()?
}

fn measure(
    sound: Box<dyn MediaSource>,
    ending: Option<&str>,
    limits: &Limits,
    mut on: impl FnMut(&[[f32; 3]]) -> bool,
) -> Option<Vec<[f32; 3]>> {
    let start = Instant::now();
    let (mut format, mut decoder, track_id) = open(sound, ending)?;
    let mut told = 0;
    let mut meter: Option<Meter> = None;
    let mut buf: Option<SampleBuffer<f32>> = None;

    while let Ok(packet) = format.next_packet() {
        if start.elapsed() >= limits.time {
            return None;
        }
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(Error::DecodeError(_)) => continue,
            Err(_) => break,
        };
        let spec = *decoded.spec();
        // what the decoder reports can differ from the header
        if !RATES.contains(&spec.rate) || !CHANNELS.contains(&spec.channels.count()) {
            return None;
        }
        let needed = decoded.capacity() * spec.channels.count();
        if buf.as_ref().is_none_or(|b| b.capacity() < needed) {
            buf = Some(SampleBuffer::new(decoded.capacity() as u64, spec));
        }
        let samples = buf.as_mut()?;
        samples.copy_interleaved_ref(decoded);

        let channels = spec.channels.count();
        let m = meter.get_or_insert_with(|| Meter::new(spec.rate));
        for frame in samples.samples().chunks_exact(channels) {
            m.push(frame.iter().sum::<f32>() / channels as f32);
        }
        if m.frames.len() > limits.max_frames {
            return None;
        }
        if m.frames.len() >= told + HZ as usize {
            told = m.frames.len();
            if !on(&m.frames) && m.frames.len() > usize::MAX - 1 {
                return None;
            }
        }
    }

    let frames = meter?.finish();
    (!frames.is_empty() && frames.len() <= limits.max_frames).then_some(frames)
}

/// The container, the decoder for its default track, and that track's id.
type Opened = (Box<dyn FormatReader>, Box<dyn Decoder>, u32);

fn open(sound: Box<dyn MediaSource>, ending: Option<&str>) -> Option<Opened> {
    let stream = MediaSourceStream::new(sound, Default::default());
    let mut hint = Hint::new();
    if let Some(ending) = ending {
        hint.with_extension(ending);
    }
    let format = symphonia::default::get_probe()
        .format(&hint, stream, &FormatOptions::default(), &MetadataOptions::default())
        .ok()?
        .format;
    let track = format.default_track()?;
    let params = &track.codec_params;
    if !header_ok(params) {
        return None;
    }
    let decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .ok()?;
    let track_id = track.id;
    Some((format, decoder, track_id))
}

/// Second-order Butterworth section (bilinear transform, transposed direct form II).
struct Biquad {
    b: [f64; 3],
    a: [f64; 2],
    z: [f64; 2],
}

impl Biquad {
    fn low_pass(cutoff: f64, rate: u32) -> Self {
        let (cos, alpha) = Self::angles(cutoff, rate);
        let k = (1.0 - cos) / 2.0;
        Self::normalised([k, 2.0 * k, k], cos, alpha)
    }

    fn high_pass(cutoff: f64, rate: u32) -> Self {
        let (cos, alpha) = Self::angles(cutoff, rate);
        let k = (1.0 + cos) / 2.0;
        Self::normalised([k, -2.0 * k, k], cos, alpha)
    }

    fn angles(cutoff: f64, rate: u32) -> (f64, f64) {
        // Keep the cutoff below Nyquist for very low sample rates.
        let w = TAU * (cutoff / f64::from(rate.max(1))).min(0.49);
        (w.cos(), w.sin() / (2.0 * FRAC_1_SQRT_2))
    }

    fn normalised(b: [f64; 3], cos: f64, alpha: f64) -> Self {
        let a0 = 1.0 + alpha;
        Self {
            b: b.map(|v| v / a0),
            a: [-2.0 * cos / a0, (1.0 - alpha) / a0],
            z: [0.0; 2],
        }
    }

    fn run(&mut self, x: f64) -> f64 {
        let y = self.b[0] * x + self.z[0];
        self.z[0] = self.b[1] * x - self.a[0] * y + self.z[1];
        self.z[1] = self.b[2] * x - self.a[1] * y;
        y
    }
}

/// Splits mono samples into three bands and takes the RMS of each per frame.
struct Meter {
    rate: u64,
    bass: Biquad,
    mid_high_pass: Biquad,
    mid_low_pass: Biquad,
    treble: Biquad,
    seen: u64,
    sums: [f64; 3],
    count: u32,
    frames: Vec<[f32; 3]>,
}

impl Meter {
    fn new(rate: u32) -> Self {
        Self {
            rate: u64::from(rate.max(1)),
            bass: Biquad::low_pass(BASS_TOP_HZ, rate),
            mid_high_pass: Biquad::high_pass(BASS_TOP_HZ, rate),
            mid_low_pass: Biquad::low_pass(TREBLE_BOTTOM_HZ, rate),
            treble: Biquad::high_pass(TREBLE_BOTTOM_HZ, rate),
            seen: 0,
            sums: [0.0; 3],
            count: 0,
            frames: Vec::new(),
        }
    }

    fn push(&mut self, sample: f32) {
        // Integer frame boundaries: no drift when the rate is not a multiple of 25.
        if self.seen * HZ / self.rate > self.frames.len() as u64 {
            self.close_frame();
        }
        let x = if sample.is_finite() { f64::from(sample) } else { 0.0 };
        let mid = self.mid_low_pass.run(self.mid_high_pass.run(x));
        for (sum, v) in self.sums.iter_mut().zip([self.bass.run(x), mid, self.treble.run(x)]) {
            *sum += v * v;
        }
        self.count += 1;
        self.seen += 1;
    }

    fn close_frame(&mut self) {
        let n = f64::from(self.count.max(1));
        self.frames.push(self.sums.map(|s| (s / n).sqrt() as f32));
        self.sums = [0.0; 3];
        self.count = 0;
    }

    fn finish(mut self) -> Vec<[f32; 3]> {
        if self.count > 0 {
            self.close_frame();
        }
        self.frames
    }
}

/// Frames over which a scale turns into another.
const TURN: usize = HZ as usize * 2;

/// Frames as bytes: each band by its own 98th percentile (but see [`FLOOR`]), lifted with ^0.8. A song that is still
/// coming grows: what was given stays as it is, and what comes takes over the new scale little by little.
#[derive(Default)]
pub struct Growing {
    bytes: Vec<u8>,
    tops: Option<[f32; 3]>,
}

impl Growing {
    /// `frames * 3` bytes, as [`extract_levels`] gives them.
    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// `frames` are all of the song so far.
    pub fn grow(&mut self, frames: &[[f32; 3]]) {
        let more = frames.get(self.bytes.len() / 3..).unwrap_or_default();
        if more.is_empty() {
            return;
        }
        let goal: [f32; 3] = std::array::from_fn(|band| {
            let mut values: Vec<f32> = frames.iter().map(|f| f[band]).collect();
            let at = ((values.len() - 1) as f64 * 0.98).round() as usize;
            *values.select_nth_unstable_by(at, f32::total_cmp).1
        });
        let from = self.tops.unwrap_or(goal);
        let mut tops = goal;
        for (i, frame) in more.iter().enumerate() {
            let turned = ((i + 1) as f32 / TURN as f32).min(1.0);
            tops = std::array::from_fn(|band| from[band] + (goal[band] - from[band]) * turned);
            self.bytes.extend(scaled(frame, &tops));
        }
        self.tops = Some(tops);
    }
}

fn scaled(frame: &[f32; 3], tops: &[f32; 3]) -> [u8; 3] {
    let floor = tops.iter().fold(0.0, |a: f32, &b| a.max(b)) * FLOOR;
    std::array::from_fn(|band| {
        if tops[band] < SILENCE {
            return 0;
        }
        ((frame[band] / tops[band].max(floor)).min(1.0).powf(0.8) * 255.0).round() as u8
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{Duration, Instant};

    /// 16-bit mono WAV.
    fn wav(dir: &Path, rate: u32, samples: &[f32]) -> PathBuf {
        let data = samples.len() as u32 * 2;
        let mut out = Vec::with_capacity(44 + data as usize);
        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&(36 + data).to_le_bytes());
        out.extend_from_slice(b"WAVEfmt ");
        out.extend_from_slice(&16u32.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&rate.to_le_bytes());
        out.extend_from_slice(&rate.saturating_mul(2).to_le_bytes());
        out.extend_from_slice(&2u16.to_le_bytes());
        out.extend_from_slice(&16u16.to_le_bytes());
        out.extend_from_slice(b"data");
        out.extend_from_slice(&data.to_le_bytes());
        for s in samples {
            out.extend_from_slice(&((s * 32767.0) as i16).to_le_bytes());
        }
        let path = dir.join("t.wav");
        std::fs::write(&path, out).unwrap();
        path
    }

    fn tone(rate: u32, hz: f64, secs: f64) -> Vec<f32> {
        (0..(f64::from(rate) * secs) as usize)
            .map(|i| (0.5 * (TAU * hz * i as f64 / f64::from(rate)).sin()) as f32)
            .collect()
    }

    fn levels_of(rate: u32, samples: &[f32]) -> Vec<u8> {
        let dir = tempfile::tempdir().unwrap();
        extract_levels(&wav(dir.path(), rate, samples)).unwrap()
    }

    #[test]
    fn each_tone_lands_in_its_own_band() {
        // Bands are scaled by their own loudest frames, so the three tones
        // share one file: each band then has a real peak to be measured against.
        let samples = [tone(44100, 60.0, 2.0), tone(44100, 1000.0, 2.0), tone(44100, 8000.0, 2.0)]
            .concat();
        let levels = levels_of(44100, &samples);
        for (second, loud) in [(1, 0), (3, 1), (5, 2)] {
            let frame = &levels[second * 25 * 3..][..3];
            for (band, &v) in frame.iter().enumerate() {
                if band == loud {
                    assert!(v > 230, "second {second}: {frame:?}");
                } else {
                    assert!(v < 70, "second {second}: {frame:?}");
                }
            }
        }
    }

    #[test]
    fn a_band_with_almost_nothing_in_it_stays_low() {
        // Strong bass with a treble tone 60 dB below it: inaudible, so not a full bar.
        let mut samples = tone(44100, 60.0, 2.0);
        for (s, t) in samples.iter_mut().zip(tone(44100, 8000.0, 2.0)) {
            *s += t * 1e-3;
        }
        let levels = levels_of(44100, &samples);
        let frame = &levels[25 * 3..][..3];
        assert!(frame[0] > 230 && frame[2] < 60, "{frame:?}");
    }

    #[test]
    fn silence_is_all_zero() {
        let levels = levels_of(44100, &vec![0.0; 44100]);
        assert_eq!(levels, vec![0; 25 * 3]);
    }

    #[test]
    fn a_click_every_half_second_peaks_in_its_frame() {
        let mut samples = vec![0.0; 44100 * 3];
        // 10 ms into frames 0, 13, 26, …: each click sits well inside one frame.
        let clicked: Vec<usize> = (0..6).map(|i| i * 13).collect();
        for &f in &clicked {
            let start = f * 1764 + 441;
            samples[start..start + 40].fill(0.9);
        }
        let levels = levels_of(44100, &samples);
        for (i, frame) in levels.chunks(3).enumerate() {
            if clicked.contains(&i) {
                assert!(frame[2] > 200, "click frame {i}: {frame:?}");
            } else {
                assert!(frame[2] < 40, "quiet frame {i}: {frame:?}");
            }
        }
    }

    #[test]
    fn frame_count_follows_duration_without_drift() {
        for rate in [44100, 48000, 22050, 11025] {
            let levels = levels_of(rate, &tone(rate, 440.0, 10.3));
            let frames = (levels.len() / 3) as i64;
            assert_eq!(levels.len() % 3, 0);
            assert!((frames - 258).abs() <= 1, "{rate} Hz: {frames} frames");
        }
    }

    /// A quiet beginning, then loud.
    fn swelling() -> Vec<f32> {
        tone(8000, 60.0, 10.0).iter().map(|s| s * 0.1).chain(tone(8000, 60.0, 10.0)).collect()
    }

    #[test]
    fn a_song_that_is_still_coming_grows_and_what_was_given_stays() {
        let dir = tempfile::tempdir().unwrap();
        let path = wav(dir.path(), 8000, &swelling());
        let mut levels = Growing::default();
        let mut given: Vec<Vec<u8>> = vec![];
        let frames = follow(std::fs::File::open(&path).unwrap(), |frames| {
            levels.grow(frames);
            given.push(levels.bytes().to_vec());
            true
        });
        levels.grow(&frames.unwrap());
        assert!(given.len() >= 19, "{}", given.len());
        assert!(given.iter().all(|part| levels.bytes().starts_with(part)));
        let bass = |second: usize| levels.bytes()[second * 25 * 3];
        // loud for what was known then; at the end by the scale of the loud part
        assert!(bass(5) > 230 && bass(19) > 230, "{} {}", bass(5), bass(19));

        let mut at_once = Growing::default();
        at_once.grow(&follow(std::fs::File::open(&path).unwrap(), |_| true).unwrap());
        assert_eq!(at_once.bytes(), extract_levels(&path).unwrap());
        assert!(at_once.bytes()[5 * 25 * 3] < 60);
    }

    #[test]
    fn a_louder_part_that_comes_changes_the_scale_without_a_jump() {
        let quiet = vec![[0.1; 3]; 250];
        let mut levels = Growing::default();
        levels.grow(&quiet);
        let more: Vec<[f32; 3]> = quiet.iter().copied().chain([[0.1; 3]; 100]).chain([[1.0; 3]; 100]).collect();
        levels.grow(&more);
        let bass: Vec<i32> = levels.bytes().iter().step_by(3).map(|b| i32::from(*b)).collect();
        assert!(bass[..350].windows(2).all(|w| (w[0] - w[1]).abs() < 40), "{:?}", &bass[245..305]);
        assert!(bass[249] == 255 && bass[349] < 60, "{} {}", bass[249], bass[349]);
    }

    #[test]
    fn nobody_who_listens_ends_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = wav(dir.path(), 8000, &swelling());
        let mut told = 0;
        let left = follow(std::fs::File::open(&path).unwrap(), |_| {
            told += 1;
            told < 3
        });
        assert_eq!((left, told), (None, 3));
    }

    #[test]
    fn unreadable_input_is_none() {
        let dir = tempfile::tempdir().unwrap();
        let junk = dir.path().join("junk.mp3");
        std::fs::write(&junk, b"not audio at all").unwrap();
        assert_eq!(extract_levels(&junk), None);
        assert_eq!(extract_levels(&dir.path().join("missing.flac")), None);
    }

    fn limits(max_frames: usize, time: Duration) -> Limits {
        Limits { max_frames, time }
    }

    #[test]
    fn more_frames_than_the_limit_is_none() {
        let dir = tempfile::tempdir().unwrap();
        let path = wav(dir.path(), 8000, &tone(8000, 440.0, 2.0));
        let minute = Duration::from_secs(60);
        assert_eq!(extract_within(&path, &limits(49, minute)), None);
        assert_eq!(extract_within(&path, &limits(50, minute)).unwrap().len(), 150);
    }

    #[test]
    fn a_passed_deadline_is_none() {
        let dir = tempfile::tempdir().unwrap();
        let path = wav(dir.path(), 8000, &tone(8000, 440.0, 2.0));
        assert_eq!(extract_within(&path, &limits(1000, Duration::ZERO)), None);
    }

    #[test]
    fn absurd_header_values_are_none_quickly() {
        let dir = tempfile::tempdir().unwrap();
        let start = Instant::now();
        for rate in [0, 1, 3999, 768_001, u32::MAX] {
            let path = wav(dir.path(), rate, &[0.5; 4000]);
            assert_eq!(extract_levels(&path), None, "{rate} Hz");
        }
        for channels in [0u16, 33, u16::MAX] {
            let path = wav(dir.path(), 44100, &[0.5; 4000]);
            let mut bytes = std::fs::read(&path).unwrap();
            bytes[22..24].copy_from_slice(&channels.to_le_bytes());
            std::fs::write(&path, bytes).unwrap();
            assert_eq!(extract_levels(&path), None, "{channels} channels");
        }
        assert!(start.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn the_rate_limits_themselves_are_accepted() {
        for rate in [4000, 768_000] {
            assert!(!levels_of(rate, &vec![0.0; rate as usize / 5]).is_empty(), "{rate} Hz");
        }
    }

    /// Timing, run by hand:
    /// `LEVELS_BENCH=<file> cargo test --release -p aurora_core --lib time_one_file -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn time_one_file() {
        let path = PathBuf::from(std::env::var("LEVELS_BENCH").expect("set LEVELS_BENCH"));
        let start = std::time::Instant::now();
        let levels = extract_levels(&path).expect("decodable file");
        let ms = start.elapsed().as_secs_f64() * 1000.0;
        let minutes = (levels.len() / 3) as f64 / HZ as f64 / 60.0;
        println!("{ms:.1} ms for {minutes:.2} min = {:.1} ms per minute", ms / minutes);
    }
}
