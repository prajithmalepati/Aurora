//! What a song's sound is made of: how loud each pitch is over its length, and how far up it goes. A lossy encoder
//! leaves the highest pitches out, and they stay out when its file is saved as FLAC.

use std::f32::consts::TAU;
use std::path::Path;

use serde::Serialize;
use symphonia::core::audio::{AudioBufferRef, SampleBuffer};
use symphonia::core::codecs::{CODEC_TYPE_ALAC, CODEC_TYPE_FLAC, CodecType};
use symphonia::core::errors::Error;

use super::open::open;

/// Pitches of the picture, from nothing up to the highest the file can hold.
pub const ROWS: usize = 256;
/// Moments of the picture at most; a long song has more than half of them.
const COLUMNS: usize = 1024;
/// Hz between two measured pitches, about: a file of a higher rate is measured in longer pieces.
const STEP: u32 = 24;

/// One fast Fourier transform after another of the same length, a power of two.
struct Fourier {
    window: Vec<f32>,
    turns: Vec<(f32, f32)>,
    order: Vec<usize>,
    at: Vec<(f32, f32)>,
}

impl Fourier {
    fn new(len: usize) -> Self {
        let bits = len.trailing_zeros();
        Self {
            // Hann; with it a full tone on both sides measures 1 dB under nothing
            window: (0..len).map(|i| (1.0 - (TAU * i as f32 / len as f32).cos()) / len as f32).collect(),
            turns: (0..len / 2).map(|i| (-TAU * i as f32 / len as f32).sin_cos()).map(|(sin, cos)| (cos, sin)).collect(),
            order: (0..len).map(|i| i.reverse_bits() >> (usize::BITS - bits)).collect(),
            at: vec![(0.0, 0.0); len],
        }
    }

    /// The power of each pitch of both sides together. `sides` are the left and the right one as one complex number, so
    /// that one transform does for both.
    fn power(&mut self, sides: &[(f32, f32)], out: &mut [f32]) {
        let len = self.at.len();
        for (i, &(l, r)) in sides.iter().enumerate() {
            self.at[self.order[i]] = (l * self.window[i], r * self.window[i]);
        }
        let mut half = 1;
        while half < len {
            for block in self.at.chunks_exact_mut(half * 2) {
                let (low, high) = block.split_at_mut(half);
                for (i, (a, b)) in low.iter_mut().zip(high).enumerate() {
                    let (cos, sin) = self.turns[i * (len / 2 / half)];
                    let turned = (b.0 * cos - b.1 * sin, b.0 * sin + b.1 * cos);
                    (*a, *b) = ((a.0 + turned.0, a.1 + turned.1), (a.0 - turned.0, a.1 - turned.1));
                }
            }
            half *= 2;
        }
        for (k, out) in out.iter_mut().enumerate() {
            let (a, b) = (self.at[k], self.at[(len - k) % len]);
            *out = (a.0 * a.0 + a.1 * a.1 + b.0 * b.0 + b.1 * b.1) / 2.0;
        }
    }
}

/// The song as it is read: a column for every few pieces of it, twice as many pieces once there are too many columns.
struct Measured {
    fourier: Fourier,
    sides: Vec<(f32, f32)>,
    power: Vec<f32>,
    columns: Vec<[f32; ROWS]>,
    column: [f32; ROWS],
    pieces: usize,
    per_column: usize,
    /// every pitch over the song, in the pieces that have high ones
    bright: Vec<f64>,
    bright_pieces: usize,
}

impl Measured {
    fn new(len: usize) -> Self {
        Self {
            fourier: Fourier::new(len),
            sides: Vec::with_capacity(len),
            power: vec![0.0; len / 2],
            columns: Vec::with_capacity(COLUMNS),
            column: [0.0; ROWS],
            pieces: 0,
            per_column: 1,
            bright: vec![0.0; len / 2],
            bright_pieces: 0,
        }
    }

    fn add(&mut self, side: (f32, f32)) {
        self.sides.push(side);
        if self.sides.len() < self.sides.capacity() {
            return;
        }
        self.fourier.power(&self.sides, &mut self.power);
        self.sides.clear();
        let per_row = self.power.len() / ROWS;
        for (row, pitches) in self.column.iter_mut().zip(self.power.chunks_exact(per_row)) {
            *row += pitches.iter().sum::<f32>() / self.per_column as f32;
        }
        // between 8 and 12 kHz: where there is something, an encoder had to decide what to leave out above
        let (from, to) = (8_000 / STEP as usize, 12_000 / STEP as usize);
        if self.power.len() > to && self.power[from..to].iter().sum::<f32>() > 1e-7 {
            self.bright.iter_mut().zip(&self.power).for_each(|(all, p)| *all += f64::from(*p));
            self.bright_pieces += 1;
        }
        self.pieces += 1;
        if self.pieces == self.per_column {
            self.columns.push(std::mem::replace(&mut self.column, [0.0; ROWS]));
            self.pieces = 0;
        }
        if self.columns.len() == COLUMNS {
            for i in 0..COLUMNS / 2 {
                let [a, b] = [self.columns[2 * i], self.columns[2 * i + 1]];
                self.columns[i] = std::array::from_fn(|row| (a[row] + b[row]) / 2.0);
            }
            self.columns.truncate(COLUMNS / 2);
            self.per_column *= 2;
        }
    }
}

/// What the highest pitches say of where a file comes from.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    /// The file is of a lossy kind itself.
    Lossy,
    /// A lossless file whose sound ends as that of a lossy one does.
    Cut,
    /// Room for higher pitches than a CD has, and none of them.
    Raised,
    /// Nothing is cut off. The best lossy files cut nothing either.
    Whole,
    /// Too quiet up there to say.
    Unclear,
}

/// What was measured, for the numbers and the picture.
pub struct Spectrum {
    pub rate: u32,
    /// Every sample is there as it was before the file was made, as far as the file's kind goes.
    pub lossless: bool,
    /// Bits that are used, for a lossless file; fewer than it has room for where it was made from one with fewer.
    pub used_bits: Option<u32>,
    /// dB of each pitch in the song's bright moments, `hz_per_pitch` apart; none where it has no bright ones.
    pub pitches: Option<Vec<f64>>,
    pub hz_per_pitch: f64,
    pub columns: Vec<[f32; ROWS]>,
}

/// How much quieter it is above a pitch than below it, in dB, where that is most; none where nothing falls off so steeply.
/// Music fades towards the top: in songs from CDs by 7 dB at most within 1,000 Hz below 20,600, and by 19 to 60 where an
/// MP3 of up to 320 kbps or Opus had cut them (measured 2027-01-01 with LAME, libopus and FFmpeg's AAC). Near the end of
/// what a CD holds its own filter cuts too, so there it says nothing.
const STEEP: f64 = 15.0;
const CD_ENDS: f64 = 20_600.0;

impl Spectrum {
    /// The pitch above which there is next to nothing, in Hz.
    pub fn edge(&self) -> Option<f64> {
        let pitches = self.pitches.as_ref()?;
        let at = |hz: f64| ((hz / self.hz_per_pitch) as usize).min(pitches.len());
        let mean = |from: f64, to: f64| {
            let part = &pitches[at(from)..at(to)];
            part.iter().sum::<f64>() / part.len().max(1) as f64
        };
        let top = f64::from(self.rate) / 2.0;
        let steps = (0..).map(|i| 10_000.0 + 50.0 * f64::from(i)).take_while(|hz| hz + 500.0 < top);
        let (hz, fall) = steps.map(|hz| (hz, mean(hz - 600.0, hz - 100.0) - mean(hz + 100.0, hz + 600.0))).max_by(|a, b| a.1.total_cmp(&b.1))?;
        (fall >= STEEP).then_some(hz)
    }

    pub fn verdict(&self) -> Verdict {
        match self.edge() {
            _ if !self.lossless => Verdict::Lossy,
            _ if self.pitches.is_none() => Verdict::Unclear,
            Some(hz) if hz < CD_ENDS => Verdict::Cut,
            Some(hz) if self.rate >= 88_200 && hz < 26_000.0 => Verdict::Raised,
            _ => Verdict::Whole,
        }
    }

    /// The picture: a column of [`ROWS`] bytes for each moment, low pitches first; 0 is silence, 255 a full tone.
    pub fn picture(&self) -> Vec<u8> {
        self.columns.iter().flatten().map(|power| ((10.0 * power.max(1e-12).log10() + 120.0) / 120.0 * 255.0).clamp(0.0, 255.0) as u8).collect()
    }
}

fn is_lossless(codec: CodecType) -> bool {
    codec == CODEC_TYPE_FLAC || codec == CODEC_TYPE_ALAC || symphonia::default::get_codecs().get_codec(codec).is_some_and(|c| c.short_name.starts_with("pcm_"))
}

/// Measure the whole song; none when it cannot be read or is shorter than a moment.
pub fn measure(path: &Path) -> Option<Spectrum> {
    let file = std::fs::File::open(path).ok()?;
    let (mut format, mut decoder, track_id) = open(Box::new(file), path.extension().and_then(|e| e.to_str()))?;
    let lossless = is_lossless(decoder.codec_params().codec);
    let mut measured: Option<(u32, Measured)> = None;
    let mut samples: Option<SampleBuffer<f32>> = None;
    let mut used = 0_u32;
    while let Ok(packet) = format.next_packet() {
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            Err(Error::IoError(_)) => break,
            Err(_) => continue,
        };
        used |= match &decoded {
            AudioBufferRef::S32(whole) => whole.planes().planes().iter().flat_map(|plane| plane.iter()).fold(0, |bits, s| bits | *s as u32),
            AudioBufferRef::S24(whole) => whole.planes().planes().iter().flat_map(|plane| plane.iter()).fold(0, |bits, s| bits | (s.inner() as u32) << 8),
            _ => 0,
        };
        let (rate, channels) = (decoded.spec().rate, decoded.spec().channels.count().max(1));
        let (_, measured) = measured.get_or_insert_with(|| (rate, Measured::new(((rate / STEP).next_power_of_two() as usize).max(2 * ROWS))));
        if samples.as_ref().is_none_or(|b| b.capacity() < decoded.capacity() * channels) {
            samples = Some(SampleBuffer::new(decoded.capacity() as u64, *decoded.spec()));
        }
        let samples = samples.as_mut()?;
        samples.copy_interleaved_ref(decoded);
        for frame in samples.samples().chunks_exact(channels) {
            measured.add((frame[0], frame[channels.min(2) - 1]));
        }
    }
    let (rate, measured) = measured.filter(|(_, m)| !m.columns.is_empty())?;
    let pieces = measured.bright_pieces as f64;
    Some(Spectrum {
        rate,
        lossless,
        used_bits: (lossless && used != 0).then(|| 32 - used.trailing_zeros()),
        // an eighth of a minute of it, or a few cymbals would speak for a whole song
        pitches: (pieces * (measured.power.len() * 2) as f64 > f64::from(rate) * 7.5).then(|| measured.bright.iter().map(|p| 10.0 * (p / pieces).max(1e-20).log10()).collect()),
        hz_per_pitch: f64::from(rate) / (measured.power.len() * 2) as f64,
        columns: measured.columns,
    })
}

#[cfg(test)]
mod tests {
    use std::process::Command;

    use super::*;

    /// A hiss as music has it, quieter towards the top, made into `steps` one after another; the last one is measured.
    fn made(steps: &[(&str, &[&str])]) -> Spectrum {
        let dir = tempfile::tempdir().unwrap();
        let mut from = String::from("anoisesrc=c=pink:d=12:r=44100:a=0.3:seed=1");
        for (i, (ending, options)) in steps.iter().enumerate() {
            let to = dir.path().join(format!("{i}.{ending}"));
            let mut ffmpeg = Command::new("ffmpeg");
            ffmpeg.args(["-v", "error"]);
            if i == 0 {
                ffmpeg.args(["-f", "lavfi"]);
            }
            let done = ffmpeg.args(["-i", &from]).args(*options).arg(&to).status().expect("these tests need ffmpeg");
            assert!(done.success());
            from = to.to_str().unwrap().into();
        }
        measure(Path::new(&from)).unwrap()
    }

    const CD: (&str, &[&str]) = ("flac", &["-sample_fmt", "s16", "-ac", "2"]);
    const FLAC: (&str, &[&str]) = ("flac", &[]);

    #[test]
    fn a_real_one_is_whole() {
        for song in [made(&[CD]), made(&[CD, ("wav", &[])]), made(&[CD, ("m4a", &["-c:a", "alac"])])] {
            assert_eq!((song.verdict(), song.edge(), song.rate), (Verdict::Whole, None, 44_100));
        }
    }

    #[test]
    fn what_was_lossy_before_is_found_by_where_it_ends() {
        let was = |ending, options| made(&[CD, (ending, options), FLAC]);
        for (song, from, to) in [
            (was("mp3", &["-b:a", "128k"]), 16_000.0, 17_200.0),
            (was("mp3", &["-b:a", "192k"]), 18_000.0, 19_100.0),
            (was("mp3", &["-b:a", "320k"]), 19_800.0, 20_500.0),
            (was("opus", &["-b:a", "128k"]), 19_800.0, 20_500.0),
        ] {
            let edge = song.edge().unwrap();
            assert!(song.verdict() == Verdict::Cut && (from..to).contains(&edge), "{edge} is not from {from} to {to}");
        }
        let itself = made(&[CD, ("mp3", &["-b:a", "128k"])]);
        assert!(itself.verdict() == Verdict::Lossy && itself.edge().is_some() && itself.used_bits.is_none());
    }

    #[test]
    fn a_cd_in_a_larger_file_is_found() {
        let raised = made(&[CD, ("flac", &["-ar", "96000", "-sample_fmt", "s32"])]);
        assert_eq!((raised.verdict(), raised.rate), (Verdict::Raised, 96_000));
        let bits = made(&[CD, ("flac", &["-sample_fmt", "s32", "-bits_per_raw_sample", "24"])]);
        assert_eq!((bits.verdict(), bits.used_bits), (Verdict::Whole, Some(16)));
    }

    #[test]
    fn a_dark_one_is_not_judged() {
        let dark = made(&[("flac", &["-af", "lowpass=f=1000:p=2,lowpass=f=1000:p=2,lowpass=f=1000:p=2,lowpass=f=1000:p=2"])]);
        assert_eq!(dark.verdict(), Verdict::Unclear);
    }

    #[test]
    fn a_tone_stands_in_its_row_at_its_loudness() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.wav");
        let tone = ["-v", "error", "-f", "lavfi", "-i", "aevalsrc='0.5*sin(2*PI*5000*t)|0':d=200:s=48000"];
        assert!(Command::new("ffmpeg").args(tone).arg(&path).status().unwrap().success());
        let song = measure(&path).unwrap();
        assert!((COLUMNS / 2..COLUMNS).contains(&song.columns.len()), "{}", song.columns.len());
        for column in song.picture().as_chunks::<ROWS>().0 {
            let loudest = (0..ROWS).max_by_key(|&row| column[row]).unwrap();
            // half as high, which is 6 dB less, and on one of two sides, which is 3 more
            let db = f64::from(column[loudest]) / 255.0 * 120.0 - 120.0;
            assert!(loudest == 53 && (-11.0..-9.5).contains(&db), "row {loudest} at {db}");
            assert_eq!(column[200], 0);
        }
    }

    #[test]
    fn what_is_no_sound_is_not_measured() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.flac");
        std::fs::write(&path, b"fLaC and nothing after it").unwrap();
        assert!(measure(&path).is_none());
    }
}
