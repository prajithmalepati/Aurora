//! Opus for symphonia, which has no decoder for it. One or two channels, as music has.

use opus_pure::{MAX_PACKET_SAMPLES, OpusDecoder as Pure};
use symphonia::core::audio::{AsAudioBufferRef, AudioBuffer, AudioBufferRef, Channels, Signal, SignalSpec};
use symphonia::core::codecs::{CODEC_TYPE_OPUS, CodecDescriptor, CodecParameters, Decoder, DecoderOptions, FinalizeResult};
use symphonia::core::errors::{Error, Result, unsupported_error};
use symphonia::core::formats::Packet;
use symphonia::core::support_codec;

/// Opus always decodes to this rate, whatever was recorded.
pub(super) const RATE: u32 = 48_000;

pub(super) struct OpusDecoder {
    params: CodecParameters,
    decoder: Pure,
    /// Samples at the beginning that are not part of the song.
    skip: usize,
    gain: f32,
    pcm: Vec<f32>,
    out: AudioBuffer<f32>,
}

impl Decoder for OpusDecoder {
    fn try_new(params: &CodecParameters, _: &DecoderOptions) -> Result<Self> {
        // "OpusHead", version, channels, samples to skip, rate, gain, how the channels are laid out
        let head = params.extra_data.as_deref().and_then(|head| head.first_chunk::<19>());
        let Some(head) = head.filter(|head| head.starts_with(b"OpusHead")) else {
            return unsupported_error("opus: no header");
        };
        let names = match (head[9], head[18]) {
            (1, 0 | 1) => Channels::FRONT_LEFT,
            (2, 0 | 1) => Channels::FRONT_LEFT | Channels::FRONT_RIGHT,
            _ => return unsupported_error("opus: more than two channels"),
        };
        let gain = f32::from(i16::from_le_bytes([head[16], head[17]])) / 256.0;
        Ok(Self {
            params: params.clone(),
            decoder: Pure::new(RATE as i32, names.count()).map_err(|_| Error::Unsupported("opus: no decoder"))?,
            skip: usize::from(u16::from_le_bytes([head[10], head[11]])),
            gain: 10f32.powf(gain / 20.0),
            pcm: vec![0.0; MAX_PACKET_SAMPLES * names.count()],
            out: AudioBuffer::new(MAX_PACKET_SAMPLES as u64, SignalSpec::new(RATE, names)),
        })
    }

    fn supported_codecs() -> &'static [CodecDescriptor] {
        &[support_codec!(CODEC_TYPE_OPUS, "opus", "Opus")]
    }

    fn reset(&mut self) {
        // it fails for no decoder that could be made
        let _ = self.decoder.reset_state();
    }

    fn codec_params(&self) -> &CodecParameters {
        &self.params
    }

    fn decode(&mut self, packet: &Packet) -> Result<AudioBufferRef<'_>> {
        self.out.clear();
        let samples = self.decoder.decode(packet.buf(), MAX_PACKET_SAMPLES, &mut self.pcm);
        let samples = samples.map_err(|_| Error::DecodeError("opus: damaged packet"))?;
        let from = self.skip.min(samples);
        self.skip -= from;
        self.out.render_reserved(Some(samples - from));
        let channels = self.out.spec().channels.count();
        for (channel, plane) in self.out.planes_mut().planes().iter_mut().enumerate() {
            for (sample, frame) in plane.iter_mut().zip(self.pcm.chunks_exact(channels).skip(from)) {
                *sample = frame[channel] * self.gain;
            }
        }
        Ok(self.out.as_audio_buffer_ref())
    }

    fn finalize(&mut self) -> FinalizeResult {
        FinalizeResult::default()
    }

    fn last_decoded(&self) -> AudioBufferRef<'_> {
        self.out.as_audio_buffer_ref()
    }
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;
    use std::path::Path;
    use std::process::Command;

    use symphonia::core::audio::SampleBuffer;
    use symphonia::core::io::ReadOnlySource;

    use crate::scanner::levels::{Growing, extract_levels, follow};
    use crate::scanner::open::open;
    use crate::scanner::waveforms;

    /// Two low beats a second with a hiss after each, over a tone that differs from side to side; quiet, then loud.
    const MUSIC: &str = "aevalsrc='(0.6*sin(377*t)*lt(mod(t,0.5),0.15)+0.2*(random(0)-0.5)*lt(mod(t+0.25,0.5),0.05)\
        +0.1*sin(5000*t))*if(lt(t,3),0.3,1)|(0.6*sin(377*t)*lt(mod(t,0.5),0.15)+0.1*sin(7000*t))*if(lt(t,3),0.3,1)':d=6:s=48000";

    fn ffmpeg(args: &[&str]) -> Vec<u8> {
        let made = Command::new("ffmpeg").args(["-v", "error"]).args(args).output().expect("these tests need ffmpeg");
        assert!(made.status.success(), "{args:?}: {}", String::from_utf8_lossy(&made.stderr));
        made.stdout
    }

    fn webm(options: &[&str]) -> Vec<u8> {
        ffmpeg(&[&["-f", "lavfi", "-i", MUSIC, "-c:a", "libopus"], options, &["-f", "webm", "-"]].concat())
    }

    /// Every sample, read as one that is still coming.
    fn decoded(file: &[u8]) -> Vec<f32> {
        let sound = Box::new(ReadOnlySource::new(Cursor::new(file.to_vec())));
        let Some((mut format, mut decoder, _)) = open(sound, None) else { return vec![] };
        let mut all = vec![];
        while let Ok(packet) = format.next_packet() {
            if let Ok(part) = decoder.decode(&packet) {
                let mut samples = SampleBuffer::<f32>::new(part.capacity() as u64, *part.spec());
                samples.copy_interleaved_ref(part);
                all.extend_from_slice(samples.samples());
            }
        }
        all
    }

    fn levels_of(file: &[u8]) -> Vec<u8> {
        let mut levels = Growing::default();
        levels.grow(&follow(Cursor::new(file.to_vec()), |_| true).unwrap());
        levels.bytes().to_vec()
    }

    /// The largest and the mean difference.
    fn apart(a: &[u8], b: &[u8]) -> (u8, f64) {
        assert!(a.len().abs_diff(b.len()) <= 6, "{} and {} bytes", a.len(), b.len());
        let apart: Vec<u8> = a.iter().zip(b).map(|(a, b)| a.abs_diff(*b)).collect();
        (apart.iter().copied().max().unwrap(), apart.iter().map(|d| f64::from(*d)).sum::<f64>() / apart.len() as f64)
    }

    #[test]
    fn it_sounds_as_libopus_decodes_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.webm");
        let mut louder = webm(&["-b:a", "128k"]);
        let head = louder.windows(8).position(|w| w == b"OpusHead").unwrap();
        louder[head + 16..head + 18].copy_from_slice(&(-6i16 * 256).to_le_bytes());
        for (name, file) in [
            ("as YouTube has it", webm(&["-b:a", "128k"])),
            ("one channel", webm(&["-ac", "1", "-b:a", "64k"])),
            ("as speech", webm(&["-ac", "1", "-b:a", "14k", "-application", "voip", "-frame_duration", "60"])),
            ("speech and music", webm(&["-b:a", "28k", "-application", "voip"])),
            ("short packets", webm(&["-frame_duration", "2.5", "-application", "lowdelay"])),
            ("with a gain", louder),
        ] {
            std::fs::write(&path, &file).unwrap();
            let theirs = ffmpeg(&["-c:a", "libopus", "-i", path.to_str().unwrap(), "-f", "f32le", "-"]);
            let theirs: Vec<f32> = theirs.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect();
            let ours = decoded(&file);
            // the last packet is filled up; how much of it is not the song's only the player has to know
            assert!((theirs.len()..=theirs.len() + 2 * 2880).contains(&ours.len()), "{name}: {} for {}", ours.len(), theirs.len());
            let power = |all: &mut dyn Iterator<Item = f32>| (all.map(|s| f64::from(s * s)).sum::<f64>() / theirs.len() as f64).sqrt();
            let wrong = power(&mut ours.iter().zip(&theirs).map(|(a, b)| a - b)) / power(&mut theirs.iter().copied());
            println!("{name}: {:.1} dB below the sound", -20.0 * wrong.log10());
            assert!(wrong < 0.01, "{name}: {wrong}");
        }
    }

    #[test]
    fn levels_and_bars_are_those_of_the_same_music_as_wav() {
        let dir = tempfile::tempdir().unwrap();
        let wav = dir.path().join("a.wav");
        for channels in ["2", "1"] {
            ffmpeg(&["-y", "-f", "lavfi", "-i", MUSIC, "-ac", channels, wav.to_str().unwrap()]);
            let theirs = extract_levels(&wav).unwrap();
            let opus = ffmpeg(&["-i", wav.to_str().unwrap(), "-c:a", "libopus", "-b:a", "128k", "-f", "webm", "-"]);
            let (most, mean) = apart(&levels_of(&opus), &theirs);
            println!("{channels} channels: levels {most} of 255 apart at most, {mean:.2} in the mean");
            assert!(mean < 3.0, "{channels} channels: {mean}");
            let bars = [waveforms::of_bytes(opus).unwrap(), waveforms::of_bytes(std::fs::read(&wav).unwrap()).unwrap()];
            let mean = bars[0].iter().zip(&bars[1]).map(|(a, b)| (a - b).abs()).sum::<f32>() / 1000.0;
            println!("{channels} channels: bars {mean:.4} apart in the mean");
            assert!(mean < 0.02, "{channels} channels: {mean}");
        }
    }

    #[test]
    fn a_file_of_the_library_has_levels_too() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../audio/tests/fixtures/tone.opus");
        assert!(extract_levels(&path).unwrap().len() >= 20 * 3);
    }

    #[test]
    fn its_own_loudness_tags_count_as_replaygain_unless_it_has_that() {
        let dir = tempfile::tempdir().unwrap();
        let gains = |tags: &[&str]| {
            let path = dir.path().join("a.opus");
            let tags: Vec<&str> = tags.iter().flat_map(|tag| ["-metadata", *tag]).collect();
            let make = ["-y", "-f", "lavfi", "-i", "sine=d=1", "-c:a", "libopus"];
            ffmpeg(&[&make, &tags[..], &[path.to_str().unwrap()]].concat());
            let song = crate::scanner::extract_metadata(path.to_str().unwrap()).unwrap();
            assert_eq!(song.duration, Some(1));
            (song.replaygain_track_gain, song.replaygain_album_gain)
        };
        // -5 dB and +1 dB against R128's aim, which is 5 dB under ReplayGain's
        assert_eq!(gains(&["R128_TRACK_GAIN=-1280", "R128_ALBUM_GAIN=256"]), (Some(0.0), Some(6.0)));
        assert_eq!(gains(&["REPLAYGAIN_TRACK_GAIN=-3 dB", "R128_TRACK_GAIN=0"]), (Some(-3.0), None));
        assert_eq!(gains(&["R128_TRACK_GAIN=loud", "R128_ALBUM_GAIN=99999"]), (None, None));
    }

    #[test]
    fn one_that_breaks_off_anywhere_has_what_came() {
        let file = webm(&["-b:a", "128k"]);
        let whole = decoded(&file);
        let mut had = 0;
        for end in (0..file.len()).step_by(file.len() / 60) {
            let part = decoded(&file[..end]);
            assert!(part.len() >= had && whole.starts_with(&part), "{end}");
            had = part.len();
        }
        assert!(had > whole.len() * 9 / 10);
    }

    #[test]
    fn a_damaged_one_ends_and_nothing_else_does() {
        let file = webm(&["-b:a", "128k", "-t", "1"]);
        let mut seed = 1_u64;
        let mut random = |below: usize| {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            (seed >> 33) as usize % below
        };
        for round in 0..200 {
            let mut damaged = file.clone();
            // now and then only the headers
            let within = if round % 4 == 0 { 400 } else { damaged.len() };
            for _ in 0..=random(20) {
                damaged[random(within)] = random(256) as u8;
            }
            decoded(&damaged);
        }
        // blocks that say they are larger than any memory
        let mut huge = file.clone();
        let at = (file.len() / 2..).find(|&i| file[i] == 0xA3 && file[i + 1] & 0xC0 == 0x40 && file[i + 3] == 0x81).unwrap();
        huge[at + 1..at + 9].copy_from_slice(&[1, 0, 0x20, 0, 0, 0, 0, 0]);
        let had = decoded(&huge).len();
        assert!((1..decoded(&file).len()).contains(&had), "{had}");
    }
}
