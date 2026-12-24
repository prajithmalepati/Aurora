//! Waveform peak extraction — ported from Python `extract_peaks`.
//!
//! Decodes via symphonia, mixes to mono at 22050 Hz and keeps the max amplitude
//! per bin, all as the file is read, so memory does not grow with its length.
//! Returns 1000 bins of f32 in [0, 1], or None on failure.

use std::path::Path;
use std::time::{Duration, Instant};

const PEAK_RATE: u32 = 22050;

/// Blocks kept per output bin. The length is not known up front, so a bin's
/// edge may be off by one block: under 2% of the bin, and exact for short files.
const BLOCKS_PER_BIN: usize = 128;

/// The loudest sample of each run of `block` samples. When the list is full,
/// neighbours are merged and `block` doubles.
struct Envelope {
    blocks: Vec<f32>,
    capacity: usize,
    block: usize,
    filled: usize,
    peak: f32,
    samples: usize,
}

impl Envelope {
    fn new(num_bins: usize) -> Self {
        let capacity = num_bins.max(1) * BLOCKS_PER_BIN;
        Self {
            blocks: Vec::with_capacity(capacity),
            capacity,
            block: 1,
            filled: 0,
            peak: 0.0,
            samples: 0,
        }
    }

    fn push(&mut self, sample: f32) {
        self.peak = self.peak.max(sample.abs());
        self.filled += 1;
        self.samples += 1;
        if self.filled < self.block {
            return;
        }
        self.blocks.push(self.peak);
        (self.filled, self.peak) = (0, 0.0);
        if self.blocks.len() == self.capacity {
            for i in 0..self.capacity / 2 {
                self.blocks[i] = self.blocks[2 * i].max(self.blocks[2 * i + 1]);
            }
            self.blocks.truncate(self.capacity / 2);
            self.block *= 2;
        }
    }

    /// `num_bins` bins of equal width; a remainder shorter than a bin is left
    /// out, and bins past the end are zero.
    fn bins(mut self, num_bins: usize) -> Option<Vec<f32>> {
        if self.samples == 0 {
            return None;
        }
        if self.filled > 0 {
            self.blocks.push(self.peak);
        }
        let size = (self.samples / num_bins).max(1);
        let bin = |i: usize| {
            let start = i * size;
            if start >= self.samples {
                return 0.0;
            }
            let end = (start + size).min(self.samples);
            self.blocks[start / self.block..=(end - 1) / self.block]
                .iter()
                .fold(0.0f32, |max, &p| max.max(p))
                .min(1.0)
        };
        Some((0..num_bins).map(bin).collect())
    }
}

/// Linear interpolation to the peak rate, one source sample at a time.
struct Resampler {
    ratio: f64,
    seen: usize,
    sent: usize,
    last: f32,
}

impl Resampler {
    fn new(source_rate: u32) -> Self {
        let ratio = f64::from(PEAK_RATE) / f64::from(source_rate);
        Self { ratio, seen: 0, sent: 0, last: 0.0 }
    }

    fn push(&mut self, sample: f32, out: &mut Envelope) {
        // Every output that falls between the previous sample and this one.
        while ((self.sent as f64 / self.ratio) as usize) < self.seen {
            let position = self.sent as f64 / self.ratio;
            let fraction = (position - position.floor()) as f32;
            out.push(if fraction == 0.0 {
                self.last
            } else {
                self.last + (sample - self.last) * fraction
            });
            self.sent += 1;
        }
        self.last = sample;
        self.seen += 1;
    }

    fn finish(&mut self, out: &mut Envelope) {
        while self.sent < (self.seen as f64 * self.ratio) as usize {
            out.push(self.last);
            self.sent += 1;
        }
    }
}

/// Decode a file packet by packet, mix each frame to mono and feed `out`.
/// Returns None when the file cannot be opened or decoded at all.
fn decode_into(path: &Path, out: &mut Envelope) -> Option<()> {
    use symphonia::core::audio::SampleBuffer;
    use symphonia::core::codecs::DecoderOptions;
    use symphonia::core::formats::FormatOptions;
    use symphonia::core::io::MediaSourceStream;
    use symphonia::core::meta::MetadataOptions;
    use symphonia::core::probe::Hint;

    let file = std::fs::File::open(path).ok()?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());

    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }

    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .ok()?;

    let mut format = probed.format;
    let track = format.default_track()?;
    let track_id = track.id;
    let codec_params = &track.codec_params;
    if !crate::scanner::audio_guard::header_ok(codec_params) {
        return None;
    }

    let mut decoder = symphonia::default::get_codecs()
        .make(codec_params, &DecoderOptions::default())
        .ok()?;

    let mut resampler = Resampler::new(codec_params.sample_rate.unwrap_or(44100));
    let mut interleaved: Option<SampleBuffer<f32>> = None;

    // The end of the stream and a damaged packet both end the read.
    while let Ok(packet) = format.next_packet() {
        if packet.track_id() != track_id {
            continue;
        }

        match decoder.decode(&packet) {
            Ok(decoded) => {
                let channels = decoded.spec().channels.count().max(1);
                let needed = decoded.capacity() * channels;
                if interleaved.as_ref().is_none_or(|b| b.capacity() < needed) {
                    let frames = decoded.capacity() as u64;
                    interleaved = Some(SampleBuffer::new(frames, *decoded.spec()));
                }
                let buffer = interleaved.as_mut()?;
                buffer.copy_interleaved_ref(decoded);
                for frame in buffer.samples().chunks_exact(channels) {
                    resampler.push(frame.iter().sum::<f32>() / channels as f32, out);
                }
            }
            Err(symphonia::core::errors::Error::IoError(_)) => break,
            Err(_) => continue,
        }
    }

    resampler.finish(out);
    Some(())
}

/// Peaks collected from a decode that is made for something else as well.
pub(crate) struct Collector {
    resampler: Resampler,
    envelope: Envelope,
}

impl Collector {
    pub(crate) fn new(rate: u32, num_bins: usize) -> Self {
        Self { resampler: Resampler::new(rate), envelope: Envelope::new(num_bins) }
    }

    pub(crate) fn push(&mut self, mono: f32) {
        self.resampler.push(mono, &mut self.envelope);
    }

    pub(crate) fn finish(mut self, num_bins: usize) -> Option<Vec<f32>> {
        self.resampler.finish(&mut self.envelope);
        self.envelope.bins(num_bins)
    }
}

/// The same for Opus, which symphonia cannot decode.
fn opus_peaks(path: &Path, num_bins: usize, limit: Duration) -> Option<Vec<f32>> {
    let start = Instant::now();
    let mut file = aurora_opus::OpusFile::open(path).ok()?;
    let channels = usize::from(file.channels());
    let mut peaks = Collector::new(aurora_opus::RATE, num_bins);
    while let Some(block) = file.next_block() {
        if start.elapsed() >= limit {
            return None;
        }
        for frame in block.chunks_exact(channels) {
            peaks.push(frame.iter().sum::<f32>() / channels as f32);
        }
    }
    peaks.finish(num_bins)
}

/// Extract waveform peaks from an audio file.
///
/// Mixes to mono ~22050 Hz, computes `num_bins` bins of max-amplitude.
/// Returns `None` on failure / empty / unreadable.
///
/// Parity: structural — exactly 1000 bins, all in [0,1], None on bad input.
/// Per-bin values will differ from Python (symphonia ≠ miniaudio resampler).
pub fn extract_peaks(file_path: &str, num_bins: usize) -> Option<Vec<f32>> {
    let path = Path::new(file_path);

    // Pre-validate: can we read the file at all?
    if !path.exists() {
        return None;
    }

    if aurora_opus::is_opus(path) {
        // the decoder's faults end here, not in the scan
        return std::panic::catch_unwind(|| opus_peaks(path, num_bins, crate::scanner::levels::LIMITS.time))
            .ok()?;
    }

    let mut envelope = Envelope::new(num_bins);
    decode_into(path, &mut envelope)?;
    envelope.bins(num_bins)
}

// ===========================================================================
// Tests — T2 structural (ported from Python test_scanner_peaks.py)
// ===========================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_opus_file_past_its_time_gives_no_peaks() {
        if !crate::scanner::tests::ffmpeg_available() {
            eprintln!("skipping: ffmpeg not on PATH");
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.opus");
        let done = std::process::Command::new("ffmpeg")
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=duration=1", "-c:a", "libopus"])
            .arg(&path)
            .status()
            .unwrap();
        assert!(done.success());
        assert_eq!(opus_peaks(&path, 1000, Duration::ZERO), None);
        assert!(opus_peaks(&path, 1000, Duration::from_secs(60)).is_some());
    }

    #[test]
    fn test_extract_peaks_bad_path() {
        let result = extract_peaks("/nonexistent/file.mp3", 1000);
        assert!(result.is_none(), "bad path should return None");
    }

    #[test]
    fn test_extract_peaks_empty_path() {
        let result = extract_peaks("", 1000);
        assert!(result.is_none(), "empty path should return None");
    }

    /// Generate a minimal WAV file (1 second silence, 16-bit mono 22050Hz).
    fn make_silence_wav() -> Vec<u8> {
        let data_size: u32 = 22050 * 2; // 1 second, 16-bit mono
        let mut wav = Vec::with_capacity(44 + data_size as usize);
        // RIFF header
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36u32 + data_size).to_le_bytes());
        wav.extend_from_slice(b"WAVE");
        // fmt chunk
        wav.extend_from_slice(b"fmt ");
        wav.extend_from_slice(&16u32.to_le_bytes()); // chunk size
        wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
        wav.extend_from_slice(&1u16.to_le_bytes()); // mono
        wav.extend_from_slice(&22050u32.to_le_bytes()); // sample rate
        wav.extend_from_slice(&44100u32.to_le_bytes()); // byte rate
        wav.extend_from_slice(&2u16.to_le_bytes()); // block align
        wav.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
        // data chunk
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&data_size.to_le_bytes());
        wav.resize(44 + data_size as usize, 0); // silence = zeros
        wav
    }

    #[test]
    fn test_extract_peaks_silence_wav() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("silence.wav");
        let wav = make_silence_wav();
        std::fs::File::create(&path)
            .unwrap()
            .write_all(&wav)
            .unwrap();

        let result = extract_peaks(path.to_str().unwrap(), 1000);
        // Python test: result is None or (len==1000 and all 0≤v≤1)
        match result {
            None => {} // acceptable
            Some(peaks) => {
                assert_eq!(peaks.len(), 1000, "should have exactly 1000 bins");
                for (i, v) in peaks.iter().enumerate() {
                    assert!(*v >= 0.0 && *v <= 1.0, "bin {} out of range: {}", i, v);
                }
            }
        }
    }

    fn wav(rate: u32, channels: u16, samples: &[i16]) -> Vec<u8> {
        let data = samples.len() as u32 * 2;
        let block = channels * 2;
        let mut wav = b"RIFF".to_vec();
        wav.extend((36 + data).to_le_bytes());
        wav.extend(b"WAVEfmt ");
        wav.extend(16u32.to_le_bytes());
        wav.extend(1u16.to_le_bytes());
        wav.extend(channels.to_le_bytes());
        wav.extend(rate.to_le_bytes());
        wav.extend((rate * u32::from(block)).to_le_bytes());
        wav.extend(block.to_le_bytes());
        wav.extend(16u16.to_le_bytes());
        wav.extend(b"data");
        wav.extend(data.to_le_bytes());
        wav.extend(samples.iter().flat_map(|s| s.to_le_bytes()));
        wav
    }

    fn peaks_of(rate: u32, channels: u16, samples: &[i16]) -> Vec<f32> {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.wav");
        std::fs::write(&path, wav(rate, channels, samples)).unwrap();
        extract_peaks(path.to_str().unwrap(), 1000).unwrap()
    }

    /// A sine whose loudness swells and fades, so bins differ from each other.
    fn swell(len: usize, hz: f64, rate: f64) -> Vec<i16> {
        (0..len)
            .map(|i| {
                let t = i as f64 / rate;
                let envelope = 0.1 + 0.8 * (t * 7.0).sin().abs();
                (32767.0 * envelope * (t * hz * std::f64::consts::TAU).sin()) as i16
            })
            .collect()
    }

    /// The bins worked out the long way, from the whole signal at 22 050 Hz.
    fn expected(mono: &[f32]) -> Vec<f32> {
        let size = (mono.len() / 1000).max(1);
        (0..1000)
            .map(|i| {
                mono.iter()
                    .skip(i * size)
                    .take(size)
                    .fold(0.0f32, |max, s| max.max(s.abs()))
            })
            .collect()
    }

    fn assert_close(got: &[f32], want: &[f32], tolerance: f32) {
        assert_eq!(got.len(), want.len());
        for (i, (g, w)) in got.iter().zip(want).enumerate() {
            assert!((g - w).abs() <= tolerance, "bin {i}: {g} vs {w}");
        }
    }

    fn scaled(samples: &[i16]) -> Vec<f32> {
        samples.iter().map(|&s| f32::from(s) / 32768.0).collect()
    }

    #[test]
    fn tones_match_values_computed_from_the_signal() {
        // Short enough to be exact, at the peaks rate and below it.
        let tone = swell(44_100, 440.0, 22_050.0);
        assert_close(&peaks_of(22_050, 1, &tone), &expected(&scaled(&tone)), 1e-6);
        // Twice the rate: every other sample is what gets measured.
        let tone = swell(88_200, 997.0, 44_100.0);
        let halved: Vec<i16> = tone.iter().step_by(2).copied().collect();
        assert_close(&peaks_of(44_100, 1, &tone), &expected(&scaled(&halved)), 1e-6);
    }

    #[test]
    fn a_tone_too_long_for_exact_bins_stays_close() {
        let tone = swell(1_000_003, 440.0, 22_050.0);
        assert_close(&peaks_of(22_050, 1, &tone), &expected(&scaled(&tone)), 0.02);
    }

    #[test]
    fn a_silent_side_halves_the_other_in_every_packet() {
        let left = swell(100_000, 440.0, 22_050.0);
        let stereo: Vec<i16> = left.iter().flat_map(|&s| [s, 0]).collect();
        let mono: Vec<f32> = scaled(&left).iter().map(|s| s / 2.0).collect();
        assert_close(&peaks_of(22_050, 2, &stereo), &expected(&mono), 1e-6);
    }

    #[test]
    fn fewer_samples_than_bins_are_padded_with_silence() {
        let got = peaks_of(22_050, 1, &[16_384; 10]);
        assert_eq!((got[9], got[10], got.len()), (0.5, 0.0, 1000));
    }

    #[test]
    fn test_extract_peaks_nonexistent_wav() {
        let result = extract_peaks("/tmp/definitely_not_a_real_file_xyz.wav", 1000);
        assert!(result.is_none());
    }
}
