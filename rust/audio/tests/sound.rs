//! What comes out of the engine, measured sample by sample.

use aurora_audio::{AudioError, BANDS, Engine, ErrorSink, Event, Gains, OpenOutput, Output};
use crossbeam_channel::Receiver;
use rodio::mixer::{MixerSource, mixer};
use std::f64::consts::TAU;
use std::io::Write;
use std::num::NonZero;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// An output the test pulls by hand: its sample rate and its channels.
struct Hand(crossbeam_channel::Sender<MixerSource>, u32, u16);

impl Output for Hand {
    fn default_device(&self) -> Option<String> {
        Some("hand".into())
    }

    fn open(&self, _: ErrorSink) -> Result<OpenOutput, AudioError> {
        let (channels, rate) = (NonZero::new(self.2).unwrap(), NonZero::new(self.1).unwrap());
        let (mixer, source) = mixer(channels, rate);
        mixer.add(rodio::source::Zero::new(channels, rate));
        self.0.send(source).unwrap();
        Ok(OpenOutput::new(mixer, channels, rate, "hand", "hand".into(), Box::new(())))
    }
}

/// What the hand holds. It pulls faster than any sound card, so it lets the decoder go ahead.
struct Out {
    source: MixerSource,
    engine: Arc<Engine>,
    events: Receiver<Event>,
    rate: u32,
}

impl Out {
    fn wait(&self) {
        let deadline = Instant::now() + Duration::from_secs(60);
        for id in ["a", "b"] {
            loop {
                let voice = self.engine.state(id);
                if voice.ready || !voice.loaded {
                    break;
                }
                assert!(Instant::now() < deadline, "no sound comes");
                std::thread::sleep(Duration::from_micros(200));
            }
        }
    }
}

fn hand(rate: u32) -> (Arc<Engine>, Out) {
    hand_with(rate, 2)
}

fn hand_with(rate: u32, channels: u16) -> (Arc<Engine>, Out) {
    let (tx, out) = crossbeam_channel::bounded(1);
    let (engine, events) = Engine::with_patience(Box::new(Hand(tx, rate, channels)), Duration::MAX).unwrap();
    let engine = Arc::new(engine);
    (engine.clone(), Out { source: out.recv().unwrap(), engine, events, rate })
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

fn pull(out: &mut Out, frames: usize) -> Vec<[f32; 2]> {
    let moment = out.rate as usize / 10;
    let mut heard = Vec::with_capacity(frames);
    while heard.len() < frames {
        out.wait();
        let next = (frames - heard.len()).min(moment);
        heard.extend((0..next).map(|_| [out.source.next().unwrap(), out.source.next().unwrap()]));
    }
    heard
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

// ----------------------------------------------------------- channels

/// Left, right, center, bass, surround left and right: the order in a WAV file.
const FIVE_ONE: u32 = 0x3f;

/// Writes a 48 kHz file of 32-bit floats, one array per frame; `mask` names the channels.
fn write_channels<const N: usize>(path: &Path, mask: Option<u32>, frames: &[[f32; N]]) {
    let (block, bytes) = (N as u32 * 4, (frames.len() * N * 4) as u32);
    let format: u16 = if mask.is_some() { 0xfffe } else { 3 };
    let mut fmt = Vec::new();
    fmt.extend_from_slice(&format.to_le_bytes());
    fmt.extend_from_slice(&(N as u16).to_le_bytes());
    fmt.extend_from_slice(&48_000u32.to_le_bytes());
    fmt.extend_from_slice(&(48_000 * block).to_le_bytes());
    fmt.extend_from_slice(&(block as u16).to_le_bytes());
    fmt.extend_from_slice(&32u16.to_le_bytes());
    if let Some(mask) = mask {
        fmt.extend_from_slice(&22u16.to_le_bytes());
        fmt.extend_from_slice(&32u16.to_le_bytes());
        fmt.extend_from_slice(&mask.to_le_bytes());
        // the id of "32-bit float"
        fmt.extend_from_slice(&[3, 0, 0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71]);
    }
    let mut out = Vec::new();
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(20 + fmt.len() as u32 + bytes).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&(fmt.len() as u32).to_le_bytes());
    out.extend_from_slice(&fmt);
    out.extend_from_slice(b"data");
    out.extend_from_slice(&bytes.to_le_bytes());
    out.extend(frames.iter().flatten().flat_map(|s| s.to_le_bytes()));
    std::fs::write(path, out).unwrap();
}

/// Plays the frames on an output of that many channels.
fn start_channels<const N: usize>(
    channels: u16,
    mask: Option<u32>,
    frames: &[[f32; N]],
) -> (Arc<Engine>, Out, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("t.wav");
    write_channels(&file, mask, frames);
    let (engine, out) = hand_with(48_000, channels);
    engine.load("a", &file).unwrap();
    engine.play("a");
    assert!(engine.is_playing("a"));
    (engine, out, dir)
}

#[test]
fn a_tone_only_in_the_center_is_heard_on_both_sides() {
    let tone = sine(1_000.0, 48_000, 0.5);
    let frames: Vec<[f32; 6]> = (0..4_800).map(|i| [0.0, 0.0, tone(i), 0.0, 0.0, 0.0]).collect();
    for mask in [Some(FIVE_ONE), Some(0x60f), None] {
        let (_engine, mut out, _dir) = start_channels(2, mask, &frames);
        let heard = pull(&mut out, 4_800);
        assert!(heard.iter().all(|y| y[0] == y[1]), "{mask:?}: the same on both sides");
        // -3 dB, and what makes room for all channels at once: 1 / (1 + 2 / sqrt(2))
        let (amplitude, rest) = fit(&heard, 1_000.0, 48_000);
        let want = 0.5 * 0.5f64.sqrt() / (1.0 + 2f64.sqrt());
        assert!((amplitude - want).abs() < 1e-5, "{mask:?}: {amplitude}, not {want}");
        assert!(rest < -90.0, "{mask:?}: {rest}");
    }
}

/// How loud a note is on one side.
fn heard_at(heard: &[[f32; 2]], side: usize, hz: f64) -> f64 {
    let (mut sin, mut cos) = (0.0, 0.0);
    for (i, y) in heard.iter().enumerate() {
        let angle = TAU * hz * i as f64 / 48_000.0;
        sin += f64::from(y[side]) * angle.sin();
        cos += f64::from(y[side]) * angle.cos();
    }
    sin.hypot(cos) * 2.0 / heard.len() as f64
}

/// The file holds one note per channel. AAC stores the center first, a WAV file the left side.
#[test]
fn each_channel_of_a_surround_aac_song_is_heard_on_its_side() {
    let file = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/tone_5_1.m4a");
    let (engine, mut out) = hand(48_000);
    engine.load("a", &file).unwrap();
    engine.play("a");
    pull(&mut out, 4_800);
    let heard = pull(&mut out, 9_600);
    let full = 0.4 / (1.0 + 2f64.sqrt());
    let down = full * 0.5f64.sqrt();
    for (note, hz, want) in [
        ("left", 400.0, [full, 0.0]),
        ("right", 600.0, [0.0, full]),
        ("center", 1_000.0, [down, down]),
        ("bass", 60.0, [0.0, 0.0]),
        ("surround left", 1_500.0, [down, 0.0]),
        ("surround right", 2_100.0, [0.0, down]),
    ] {
        for (side, want) in want.into_iter().enumerate() {
            let is = heard_at(&heard, side, hz);
            assert!((is - want).abs() < 0.01, "{note} on side {side}: {is}, not {want}");
        }
    }
}

#[test]
fn surround_at_full_level_does_not_clip() {
    let frames: Vec<[f32; 6]> = (0..4_800).map(|i| [if i / 48 % 2 == 0 { 1.0 } else { -1.0 }; 6]).collect();
    let (_engine, mut out, _dir) = start_channels(2, Some(FIVE_ONE), &frames);
    let loudest = peak(&pull(&mut out, 4_800));
    assert!(loudest <= 1.0 && loudest > 0.999, "{loudest}");
}

#[test]
fn a_surround_song_keeps_its_time() {
    let (engine, mut out, _dir) = start_channels(2, Some(FIVE_ONE), &vec![[0.1f32; 6]; 9_600]);
    pull(&mut out, 4_800);
    let at = engine.position("a");
    assert!((at - 0.1).abs() < 0.001, "{at}");
    let rest = pull(&mut out, 9_600);
    let sounding = rest.iter().filter(|y| y[0] != 0.0).count();
    assert_eq!(sounding, 4_800);
}

#[test]
fn an_output_with_one_channel_gets_the_mean_of_both_sides() {
    let frames: Vec<[f32; 2]> = (0..4_800).map(|i| [noise(i), noise(i + 9_999)]).collect();
    let (engine, mut out, _dir) = start_channels(1, None, &frames);
    out.wait();
    for (i, [left, right]) in frames.iter().enumerate() {
        assert_eq!(out.source.next(), Some((left + right) * 0.5), "frame {i}");
    }
    let at = engine.position("a");
    assert!((at - 0.1).abs() < 0.001, "{at}");
}

#[test]
fn a_song_with_one_channel_is_untouched() {
    let frames: Vec<[f32; 1]> = (0..4_800).map(|i| [noise(i)]).collect();
    let (_engine, mut out, _dir) = start_channels(1, None, &frames);
    let (_engine2, mut two, _dir2) = start_channels(2, None, &frames);
    out.wait();
    for (i, [want]) in frames.iter().enumerate() {
        assert_eq!(out.source.next().unwrap().to_bits(), want.to_bits(), "frame {i}");
        let y = pull(&mut two, 1)[0];
        assert_eq!(y.map(f32::to_bits), [want.to_bits(); 2], "frame {i}");
    }
}

// ----------------------------------------------------------- equalizer

const CENTRES: [f64; BANDS] = [
    31.25, 62.5, 125.0, 250.0, 500.0, 1_000.0, 2_000.0, 4_000.0, 8_000.0, 16_000.0,
];

/// Loads and starts a 48 kHz file on a 48 kHz output, with the equalizer set before.
fn start(gains: Option<Gains>, frames: u32, sample: impl Fn(u32) -> f32) -> (Arc<Engine>, Out, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("t.wav");
    write_wav(&file, 48_000, frames, sample);
    let (engine, out) = hand(48_000);
    engine.set_equalizer(gains);
    engine.load("a", &file).unwrap();
    engine.play("a");
    assert!(engine.is_playing("a"));
    (engine, out, dir)
}

/// Sets the equalizer and waits until the engine has done it.
fn set(engine: &Engine, gains: Option<Gains>) {
    engine.set_equalizer(gains);
    engine.position("a");
}

/// The ready-made shapes of the window (`frontend/src/lib/equalizer.ts`).
const PRESETS: [(&str, Gains); 3] = [
    ("More bass", [6.0, 5.0, 4.0, 2.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
    ("Clearer voices", [-3.0, -2.0, -1.0, 0.0, 1.0, 3.0, 4.0, 3.0, 1.0, 0.0]),
    ("Softer highs", [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, -1.0, -3.0, -5.0, -6.0]),
];

fn only(band: usize, db: f32) -> Gains {
    let mut gains = [0.0; BANDS];
    gains[band] = db;
    gains
}

fn peak(heard: &[[f32; 2]]) -> f32 {
    heard.iter().flatten().fold(0f32, |m, y| m.max(y.abs()))
}

#[test]
fn an_equalizer_that_is_off_or_flat_changes_no_bit() {
    let same = |heard: &[[f32; 2]], first: u32, what: &str| {
        for (y, i) in heard.iter().zip(first..) {
            assert_eq!(y[0].to_bits(), noise(i).to_bits(), "{what}: frame {i}");
        }
    };
    let (engine, mut out, _dir) = start(Some([0.0; BANDS]), 48_000, noise);
    same(&pull(&mut out, 4_800), 0, "flat");
    set(&engine, Some([6.0; BANDS]));
    let on = pull(&mut out, 9_600);
    assert!(on.iter().zip(4_800..).any(|(y, i)| y[0] != noise(i)), "it does something");
    set(&engine, None);
    pull(&mut out, 9_600);
    same(&pull(&mut out, 9_600), 24_000, "switched off");
}

#[test]
fn each_band_does_what_it_says() {
    for (band, hz) in CENTRES.into_iter().enumerate() {
        // far from the band, so that it shows only what is done to the whole
        let far = if band < 5 { 18_000.0 } else { 40.0 };
        let level = |hz: f64, db_: f32| {
            let (_engine, mut out, _dir) = start(Some(only(band, db_)), 48_000, sine(hz, 48_000, 0.2));
            db(fit(&pull(&mut out, 48_000)[24_000..], hz, 48_000).0 / 0.2)
        };
        let (up, down) = (level(hz, 12.0) - level(far, 12.0), level(hz, -12.0) - level(far, -12.0));
        note(&format!(
            "band {hz} Hz: {up:+.2} and {down:+.2} dB, the whole {:.2} dB when lifted",
            level(far, 12.0)
        ));
        assert!((up - 12.0).abs() < 0.3, "{hz} Hz: {up}");
        assert!((down + 12.0).abs() < 0.3, "{hz} Hz: {down}");
    }
}

#[test]
fn a_lift_never_clips() {
    let mut settings = vec![
        ("all up", [12.0; BANDS]),
        ("every other", std::array::from_fn(|i| if i.is_multiple_of(2) { 12.0 } else { 0.0 })),
    ];
    settings.extend(PRESETS);
    settings.extend((0..BANDS).map(|b| ("one band", only(b, 12.0))));
    for (name, gains) in settings {
        let mut loudest = 0f32;
        // full scale all the time: noise, and squares at three pitches
        for half in [0u32, 12, 96, 384] {
            let sample = |i: u32| {
                let up = i.checked_div(half).map_or(noise(i) > 0.0, |n: u32| n.is_multiple_of(2));
                if up { 1.0 } else { -1.0 }
            };
            let (engine, mut out, _dir) = start(None, 48_000, sample);
            pull(&mut out, 4_800);
            // also on the way there and back
            for next in [Some(gains), None, Some(gains)] {
                set(&engine, next);
                loudest = loudest.max(peak(&pull(&mut out, 12_000)));
            }
        }
        note(&format!("{name}: loudest {loudest:.3}"));
        assert!(loudest <= 1.001, "{name}: {loudest}");
    }
}

#[test]
fn a_change_while_playing_does_not_click() {
    // A click is a corner in the wave: the second difference of a sine has a known size.
    // At 300 Hz the limiter's wait is one and a half waves: the worst case for going in and out.
    for hz in [200.0, 300.0] {
        change_while_playing(hz);
    }
}

fn change_while_playing(hz: f64) {
    let smooth = 0.5 * (TAU * hz / 48_000.0).powi(2);
    let (engine, mut out, _dir) = start(None, 96_000, sine(hz, 48_000, 0.5));
    let mut heard = pull(&mut out, 4_801);
    for next in [Some([12.0; BANDS]), Some(only(3, -12.0)), None, Some(only(0, 12.0)), Some(only(9, 12.0)), None] {
        set(&engine, next);
        // shorter than the way to the setting, now and then
        heard.extend(pull(&mut out, 1_013));
        set(&engine, next.map(|g| g.map(|db| db / 2.0)));
        heard.extend(pull(&mut out, 7_001));
    }
    let corner = heard
        .windows(3)
        .skip(4)
        .map(|w| f64::from(w[0][0]) - 2.0 * f64::from(w[1][0]) + f64::from(w[2][0]))
        .fold(0.0, |m: f64, d| m.max(d.abs()));
    note(&format!("{hz} Hz, sharpest corner while changing: {:.1} dB, of the sine itself {:.1} dB", db(corner), db(smooth)));
    assert!(corner < 0.002, "{corner}");
}

#[test]
fn a_song_that_starts_later_gets_the_same_sound() {
    let gains = only(5, 9.0);
    let tone = || sine(1_000.0, 48_000, 0.2);
    let (_a, mut before, _dir) = start(Some(gains), 48_000, tone());
    let (engine, mut after, _dir2) = start(None, 48_000, tone());
    set(&engine, Some(gains));
    let level = |out: &mut Out| db(fit(&pull(out, 48_000)[24_000..], 1_000.0, 48_000).0);
    let (before, after) = (level(&mut before), level(&mut after));
    assert!((before - after).abs() < 0.01, "{before} and {after} dB");
}

// ----------------------------------------------------------- loudness and the limiter

const CEILING: f32 = 0.966_051;

fn filter(x: &[f64], b: [f64; 3], a: [f64; 2]) -> Vec<f64> {
    let (mut x1, mut x2, mut y1, mut y2) = (0.0, 0.0, 0.0, 0.0);
    x.iter()
        .map(|&x0| {
            let y = b[0] * x0 + b[1] * x1 + b[2] * x2 - a[0] * y1 - a[1] * y2;
            (x2, x1, y2, y1) = (x1, x0, y1, y);
            y
        })
        .collect()
}

/// LUFS after ITU-R BS.1770 at 48 kHz, without its gate, of a sound that is the same on both sides.
fn loudness(x: &[f64]) -> f64 {
    let shelf = filter(
        x,
        [1.535_124_859_586_97, -2.691_696_189_406_38, 1.198_392_810_852_85],
        [-1.690_659_293_182_41, 0.732_480_774_215_85],
    );
    let heard = filter(&shelf, [1.0, -2.0, 1.0], [-1.990_047_454_833_98, 0.990_072_250_366_21]);
    -0.691 + 20.0 * (rms(heard.into_iter()) * 2f64.sqrt()).log10()
}

/// Pink noise at -14 LUFS with a peak of full scale every half second.
fn music(frames: usize) -> Vec<f64> {
    const POLES: [(f64, f64); 6] = [
        (0.99886, 0.0555179),
        (0.99332, 0.0750759),
        (0.969, 0.153852),
        (0.8665, 0.3104856),
        (0.55, 0.5329522),
        (-0.7616, -0.016898),
    ];
    let (mut past, mut last) = ([0.0; 6], 0.0);
    let pink: Vec<f64> = (0..frames as u32)
        .map(|i| {
            let white = f64::from(noise(i));
            for (y, (pole, share)) in past.iter_mut().zip(POLES) {
                *y = pole * *y + share * white;
            }
            let sum = past.iter().sum::<f64>() + last + white * 0.5362;
            last = white * 0.115926;
            sum
        })
        .collect();
    let mut gain = 1.0;
    let mut made = Vec::new();
    for _ in 0..5 {
        made = pink.iter().map(|y| (y * gain).clamp(-1.0, 1.0)).collect::<Vec<f64>>();
        for part in made.as_chunks_mut::<24_000>().0 {
            let top = (500..23_500).max_by(|a, b| part[*a].abs().total_cmp(&part[*b].abs())).unwrap();
            let lift = 1.0 / part[top].abs() - 1.0;
            for (i, y) in part.iter_mut().enumerate().take(top + 241).skip(top - 240) {
                let near = (1.0 + (TAU * (i as f64 - top as f64) / 480.0).cos()) / 2.0;
                *y = (*y * (1.0 + lift * near)).clamp(-1.0, 1.0);
            }
        }
        gain *= 10f64.powf((-14.0 - loudness(&made)) / 20.0);
    }
    made
}

#[test]
fn a_preset_is_as_loud_as_off() {
    let song = music(240_000);
    let own = loudness(&song);
    assert!((own + 14.0).abs() < 0.1, "the song itself: {own}");
    let heard = |gains: Option<Gains>, volume: f32| -> Vec<f64> {
        let (engine, mut out, _dir) = start(gains, 240_000, |i| song[i as usize] as f32);
        engine.set_volume("a", volume);
        engine.position("a");
        pull(&mut out, 240_000).iter().map(|y| f64::from(y[0])).collect()
    };
    let mut wrong = Vec::new();
    note("| Preset | Volume | Loudness against off | Limiter, on average | Limiter, at most |");
    note("|---|---|---|---|---|");
    for (name, gains) in PRESETS {
        // so quiet that the limiter has nothing to do
        let free = heard(Some(gains), 0.05);
        for volume in [1.0f32, 0.8, 0.5] {
            let scale = f64::from(volume) / 0.05;
            let (off, on) = (heard(None, volume), heard(Some(gains), volume));
            let against = loudness(&on) - loudness(&off);
            let average = loudness(&free) + db(scale) - loudness(&on);
            let most = free
                .iter()
                .zip(&on)
                .filter(|(free, _)| (*free * scale).abs() > 0.1)
                .map(|(free, on)| db(free * scale / on))
                .fold(0.0, f64::max);
            let line = format!(
                "| {name} | {:.0} % | {against:+.2} dB | {average:.2} dB | {most:.2} dB |",
                volume * 100.0
            );
            note(&line);
            if against.abs() > 0.5 {
                wrong.push(line);
            }
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn nothing_is_above_the_ceiling() {
    type Song = Box<dyn Fn(u32) -> f32>;
    let mut songs: Vec<(String, Song)> = [31.25, 60.0, 250.0, 1_000.0, 8_000.0, 16_000.0]
        .into_iter()
        .map(|hz| (format!("sine of {hz} Hz"), Box::new(sine(hz, 48_000, 1.0)) as Song))
        .collect();
    songs.push(("white noise".into(), Box::new(noise)));
    songs.push((
        "kicks".into(),
        Box::new(|i| {
            let t = f64::from(i % 12_000) / 48_000.0;
            ((TAU * (50.0 * t + 4.0 * (1.0 - (-t * 40.0).exp()))).cos() * (-t * 12.0).exp()) as f32
        }),
    ));
    for (name, song) in &songs {
        // from the first frame, and switched on while it plays
        let (_engine, mut out, _dir) = start(Some([12.0; BANDS]), 48_000, song);
        let first = peak(&pull(&mut out, 48_000));
        let (engine, mut out, _dir) = start(None, 48_000, song);
        pull(&mut out, 12_000);
        set(&engine, Some([12.0; BANDS]));
        pull(&mut out, 1_700);
        let later = peak(&pull(&mut out, 30_000));
        note(&format!("{name}, all bands at +12: highest {first:.4}, switched on while playing {later:.4}"));
        assert!(first <= CEILING && later <= CEILING, "{name}: {first} and {later}");
    }
}

#[test]
fn two_songs_at_once_stay_below_the_ceiling() {
    let (engine, mut out, dir) = start(Some(PRESETS[0].1), 48_000, sine(60.0, 48_000, 0.9));
    engine.load("b", &dir.path().join("t.wav")).unwrap();
    engine.play("b");
    assert!(engine.is_playing("b"));
    let highest = peak(&pull(&mut out, 24_000));
    assert!((0.9..=CEILING).contains(&highest), "{highest}");
}

#[test]
fn low_notes_stay_clean_with_more_bass() {
    // the second one is well above the ceiling, so that the limiter works all the time
    for amplitude in [0.5, 1.0] {
        let (_engine, mut out, _dir) = start(Some(PRESETS[0].1), 96_000, sine(60.0, 48_000, amplitude));
        let (heard, rest) = fit(&pull(&mut out, 96_000)[48_000..], 60.0, 48_000);
        note(&format!(
            "60 Hz at {:.0} dBFS with More bass: {:+.2} dBFS, the rest {rest:.1} dB",
            db(amplitude),
            db(heard)
        ));
        assert!(rest < -60.0, "{amplitude}: {rest}");
    }
}

#[test]
fn the_limiter_loses_nothing_of_a_song() {
    // One click at the start and one at the end, with bands that hardly change them.
    let click = |i: u32| if i == 0 || i == 4_799 { 0.5 } else { 0.0 };
    let (engine, mut out, _dir) = start(Some(only(9, 0.1)), 4_800, click);
    let heard = pull(&mut out, 24_000);
    let at: Vec<usize> = (0..heard.len()).filter(|i| heard[*i][0] > 0.4).collect();
    assert_eq!(at, [240, 240 + 4_799], "5 ms late, and all of it there");
    assert!(heard[16_000..].iter().all(|y| *y == [0.0; 2]), "silent after the end");
    assert_eq!(engine.position("a"), engine.duration("a"));
}

// ----------------------------------------------------------- quiet edges

/// The largest step from one frame to the next.
fn step(heard: &[[f32; 2]]) -> f32 {
    heard.windows(2).fold(0f32, |m, w| m.max((w[1][0] - w[0][0]).abs()))
}

#[test]
fn pause_seek_and_a_volume_jump_do_not_click() {
    // A sine of 200 Hz at half level moves by 0.0131 a frame at most; cut off at its top it would jump by 0.5.
    let (engine, mut out, _dir) = start(None, 144_000, sine(200.0, 48_000, 0.5));
    let top = 4_800 + 60;
    let mut heard = pull(&mut out, top);
    assert!(heard[top - 1][0] > 0.49, "at the top of the wave");
    let mut wrong = Vec::new();
    let mut check = |what: &str, heard: &mut Vec<[f32; 2]>, more: Vec<[f32; 2]>| {
        let last = heard[heard.len() - 1];
        let largest = step(&[&[last][..], &more[..]].concat());
        note(&format!("{what}: largest step {largest:.4}"));
        if largest > 0.016 {
            wrong.push(format!("{what}: {largest}"));
        }
        *heard = more;
    };

    engine.pause("a");
    assert!(!engine.is_playing("a"));
    let more = pull(&mut out, 4_800);
    assert!(more[384..].iter().all(|y| *y == [0.0; 2]), "silent after 8 ms");
    let place = engine.position("a");
    assert!((place - (top + 384) as f64 / 48_000.0).abs() < 0.001, "{place}");
    check("pause", &mut heard, more);

    engine.play("a");
    assert!(engine.is_playing("a"));
    check("resume", &mut heard, pull(&mut out, 4_860));
    for volume in [0.1, 1.0] {
        engine.set_volume("a", volume);
        engine.position("a");
        check("volume", &mut heard, pull(&mut out, 4_861));
    }
    for place in [1.00125, 0.50125, 2.0] {
        engine.seek("a", place);
        let more = pull(&mut out, 4_861);
        assert!((engine.position("a") - place - 4_861.0 / 48_000.0).abs() < 0.001);
        check("seek", &mut heard, more);
    }
    engine.unload("a");
    engine.position("a");
    check("unload", &mut heard, pull(&mut out, 4_800));
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn a_song_and_the_next_one_keep_every_sample() {
    let (engine, mut out, dir) = start(None, 100_000, noise);
    let next = dir.path().join("next.wav");
    write_wav(&next, 48_000, 90_000, |i| noise(i + 500_000));
    engine.load("b", &next).unwrap();
    let same = |heard: &[[f32; 2]], first: u32| {
        for (y, i) in heard.iter().zip(first..) {
            assert_eq!(y[0].to_bits(), noise(i).to_bits(), "frame {i}");
        }
    };
    same(&pull(&mut out, 100_000), 0);
    assert!(!out.events.try_iter().any(|e| matches!(e, Event::End { .. })), "not over yet");
    // one frame more, and the engine hears of the end
    pull(&mut out, 1);
    let ends = |e: Event| matches!(e, Event::End { voice } if voice == "a");
    while !ends(out.events.recv_timeout(Duration::from_secs(10)).unwrap()) {}
    engine.play("b");
    assert!(engine.is_playing("b"));
    same(&pull(&mut out, 90_000), 500_000);
    assert!(!out.events.try_iter().any(ends), "reported once");
}
