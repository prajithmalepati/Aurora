//! Files made by ffmpeg from tones, checked against what ffmpeg's libopus reads from them.

use crate::AudioError;
use crate::opus::{OpusSource, is_opus, probe};
use rodio::Source;
use std::io::Cursor;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::process::Command;
use std::time::Duration;

const MONO: (&str, &str) = ("mono", "0.5*sin(2*PI*440*t)");
const STEREO: (&str, &str) = ("stereo", "0.5*sin(2*PI*300*t)|0.3*sin(2*PI*700*t)");
/// A tone of its own for every channel, so that two that change places show.
const SURROUND: (&str, &str) = (
    "5.1",
    "0.4*sin(2*PI*300*t)|0.35*sin(2*PI*500*t)|0.3*sin(2*PI*700*t)|\
     0.4*sin(2*PI*60*t)|0.25*sin(2*PI*900*t)|0.2*sin(2*PI*1100*t)",
);

fn ffmpeg(args: &[&str]) -> Vec<u8> {
    let made = Command::new("ffmpeg").args(["-v", "error", "-y"]).args(args).output().expect("these tests need ffmpeg");
    assert!(made.status.success(), "{args:?}: {}", String::from_utf8_lossy(&made.stderr));
    made.stdout
}

fn encode((layout, tones): (&str, &str), rate: u32, secs: f64) -> Vec<u8> {
    let source = format!("aevalsrc={tones}:c={layout}:s={rate}:d={secs}");
    ffmpeg(&["-f", "lavfi", "-i", &source, "-c:a", "libopus", "-f", "ogg", "-"])
}

fn reference(file: &[u8]) -> Vec<f32> {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.opus");
    std::fs::write(&path, file).unwrap();
    let pcm = ffmpeg(&["-c:a", "libopus", "-i", path.to_str().unwrap(), "-f", "f32le", "-c:a", "pcm_f32le", "-"]);
    pcm.as_chunks::<4>().0.iter().map(|&b| f32::from_le_bytes(b)).collect()
}

fn open(file: &[u8]) -> Result<OpusSource<Cursor<&[u8]>>, AudioError> {
    OpusSource::open(Cursor::new(file))
}

fn decode(file: &[u8]) -> Vec<f32> {
    open(file).unwrap().collect()
}

fn frames(file: &[u8]) -> u64 {
    (probe(Cursor::new(file)).unwrap().duration_secs * 48_000.0).round() as u64
}

/// Signal to difference, in decibels, of the worst channel.
fn closeness(got: &[f32], want: &[f32], channels: usize) -> f64 {
    assert_eq!(got.len(), want.len());
    let of_channel = |c| {
        let (mut signal, mut noise) = (0.0, 1e-12);
        for (&g, &w) in got.iter().zip(want).skip(c).step_by(channels) {
            signal += f64::from(w * w);
            noise += f64::from((g - w) * (g - w));
        }
        10.0 * (signal / noise).log10()
    };
    (0..channels).map(of_channel).fold(f64::INFINITY, f64::min)
}

fn like_the_reference(file: &[u8], channels: u16, frames_wanted: u64) {
    assert!(is_opus(&mut Cursor::new(file)).unwrap());
    let got = decode(file);
    assert_eq!(open(file).unwrap().channels().get(), channels);
    assert_eq!(got.len() as u64, frames_wanted * u64::from(channels));
    assert_eq!(frames(file), frames_wanted);
    let db = closeness(&got, &reference(file), channels.into());
    assert!(db > 40.0, "{db} dB from what libopus reads");
}

#[test]
fn mono_stereo_and_surround_are_read_as_libopus_reads_them() {
    like_the_reference(&encode(MONO, 48_000, 1.0), 1, 48_000);
    like_the_reference(&encode(STEREO, 48_000, 1.5), 2, 72_000);
    like_the_reference(&encode(SURROUND, 48_000, 1.0), 6, 48_000);
}

#[test]
fn a_source_at_another_rate_comes_out_at_48k_with_its_own_length() {
    like_the_reference(&encode(STEREO, 24_000, 1.25), 2, 60_000);
}

#[test]
fn only_opus_is_taken_for_opus() {
    let vorbis = ffmpeg(&["-f", "lavfi", "-i", "sine=d=0.2", "-c:a", "libvorbis", "-f", "ogg", "-"]);
    for file in [&vorbis[..], b"", b"OggS", b"OggS and then something else that is no page at all"] {
        assert!(!is_opus(&mut Cursor::new(file)).unwrap());
    }
}

#[test]
fn a_seek_gives_what_reading_through_gives_there() {
    let file = encode(STEREO, 48_000, 3.0);
    let whole = decode(&file);
    let mut song = open(&file).unwrap();
    // forward, back, to the start, forward again, and each time from the middle of a packet
    for frame in [100_000_usize, 12_345, 0, 130_001] {
        song.by_ref().take(101).for_each(drop);
        song.try_seek(Duration::from_secs_f64((frame as f64 + 0.5) / 48_000.0)).unwrap();
        let got: Vec<f32> = song.by_ref().collect();
        let db = closeness(&got, &whole[frame * 2..], 2);
        // a decoder started in the middle only comes near (RFC 7845, 4.6); a place wrong by a
        // single sample would give about 21 dB
        assert!(db > 24.0, "at {frame}: {db} dB");
    }
    song.try_seek(Duration::from_secs(200)).unwrap();
    assert!(song.next().is_none());
}

/// The file with its OpusHead changed and the first page's checksum made to fit.
fn with_head(file: &[u8], change: impl FnOnce(&mut [u8])) -> Vec<u8> {
    let mut bytes = file.to_vec();
    let len = page_len(&bytes);
    let packet = 27 + usize::from(bytes[26]);
    change(&mut bytes[packet..len]);
    sign(&mut bytes[..len]);
    bytes
}

#[test]
fn the_header_gain_is_applied() {
    let file = encode(STEREO, 48_000, 1.0);
    // -6 dB in 256ths
    let quiet = with_head(&file, |head| head[16..18].copy_from_slice(&(-1536_i16).to_le_bytes()));
    like_the_reference(&quiet, 2, 48_000);
    let peak = |s: &[f32]| s.iter().fold(0.0_f32, |m, v| m.max(v.abs()));
    let ratio = peak(&decode(&quiet)) / peak(&decode(&file));
    assert!((ratio - 0.501).abs() < 0.01, "{ratio}");
}

#[test]
fn a_header_with_nonsense_in_it_is_an_error() {
    let file = encode(SURROUND, 48_000, 0.5);
    // where in the header, and what is written there
    for (at, value) in [
        (8, 0xff), // version
        (9, 0),    // no channels
        (9, 9),    // more than eight
        (9, 255),  // more than the header lists
        (18, 255), // no stated layout
        (19, 0),   // no streams
        (19, 255), // more streams than channels
        (20, 200), // more pairs than streams
        (21, 250), // a channel from nowhere
    ] {
        assert!(open(&with_head(&file, |head| head[at] = value)).is_err(), "byte {at} = {value}");
    }
    // a pre-skip longer than the file leaves nothing to hear
    let skipped = with_head(&encode(STEREO, 48_000, 0.5), |head| head[10..12].fill(0xff));
    assert!(probe(Cursor::new(&skipped)).is_err());
    assert!(decode(&skipped).is_empty());
}

#[test]
fn a_cut_file_plays_what_is_there() {
    let file = encode(STEREO, 48_000, 5.0);
    let cut = &file[..file.len() * 3 / 5];
    let got = decode(cut).len() as u64 / 2;
    assert!(got > 48_000 && got < 4 * 48_000, "{got}");
    assert_eq!(frames(cut), got);
    for len in [0, 3, 27, 60, 100, file.len() / 20] {
        if let Ok(song) = open(&file[..len]) {
            song.for_each(drop);
        }
    }
}

/// Damage that gets past the page checksums, so that it reaches the decoder. A panic is an error
/// of that file (the engine catches it); a crash or a loop that does not end fails the test.
#[test]
fn garbled_packets_end_and_do_not_grow() {
    let mut seed = 0x9E37_79B9_7F4A_7C15_u64;
    let mut random = || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    for (tones, channels) in [(STEREO, 2), (SURROUND, 6)] {
        let clean = encode(tones, 48_000, 1.0);
        let headers = page_len(&clean) + page_len(&clean[page_len(&clean)..]);
        for round in 0..150 {
            let mut bytes = clean.clone();
            let mut at = headers;
            while at < bytes.len() {
                let len = page_len(&bytes[at..]);
                let body = at + 27 + usize::from(bytes[at + 26]);
                for _ in 0..=round % 40 {
                    let value = random();
                    bytes[body + (value >> 8) as usize % (at + len - body)] = value as u8;
                }
                sign(&mut bytes[at..at + len]);
                at += len;
            }
            let heard = catch_unwind(AssertUnwindSafe(|| {
                let mut song = open(&bytes).ok()?;
                let samples = song.by_ref().count();
                song.try_seek(Duration::from_millis(400)).ok()?;
                song.for_each(drop);
                Some(samples)
            }));
            if let Ok(Some(samples)) = heard {
                assert!(samples <= 48_000 * channels * 8, "round {round}: {samples}");
            }
        }
    }
}

/// Silence packs so small that a little file can claim days of audio.
#[test]
fn a_file_claiming_more_than_twelve_hours_is_refused() {
    let long = silent_pages(&encode(STEREO, 48_000, 0.2), 1500, |p| u64::from(p + 1) * 255 * 5760);
    let refused = probe(Cursor::new(&long));
    assert!(matches!(refused, Err(AudioError::Unsupported(_))), "{refused:?}");
}

/// The page positions say one second, and hours of packets follow.
#[test]
fn audio_ends_where_the_page_positions_say_whatever_follows() {
    let header = encode(STEREO, 48_000, 0.2);
    let over = silent_pages(&header, 1500, |_| 48_312);
    let want = 48_312 - u64::from(u16::from_le_bytes(header[38..40].try_into().unwrap()));
    assert_eq!(frames(&over), want);
    let mut song = open(&over).unwrap();
    assert_eq!(song.by_ref().count() as u64, want * 2);
}

// ---------------------------------------------------------------- Ogg pages put together by hand

/// Ogg's page checksum.
fn crc(page: &[u8]) -> u32 {
    page.iter().fold(0, |sum, &byte| {
        (0..8).fold(sum ^ (u32::from(byte) << 24), |c, _| if c >> 31 == 1 { (c << 1) ^ 0x04c1_1db7 } else { c << 1 })
    })
}

/// Bytes of the page that `bytes` begins with.
fn page_len(bytes: &[u8]) -> usize {
    let segments = usize::from(bytes[26]);
    27 + segments + bytes[27..27 + segments].iter().map(|&s| usize::from(s)).sum::<usize>()
}

/// Makes the page's checksum fit what is in it.
fn sign(page: &mut [u8]) {
    page[22..26].fill(0);
    let sum = crc(page).to_le_bytes();
    page[22..26].copy_from_slice(&sum);
}

/// The two header pages of `file`, followed by `pages` pages of 255 packets of 120 ms of silence
/// each, two bytes apiece. `granule` states each page's place.
fn silent_pages(file: &[u8], pages: u32, granule: impl Fn(u32) -> u64) -> Vec<u8> {
    let headers = page_len(file) + page_len(&file[page_len(file)..]);
    let mut bytes = file[..headers].to_vec();
    // six empty frames of 20 ms
    let packet = [0xfb_u8, 0x06];
    for page in 0..pages {
        let mut out = b"OggS\0\0".to_vec();
        out.extend(granule(page).to_le_bytes());
        out.extend(&file[14..18]);
        out.extend((page + 2).to_le_bytes());
        out.extend([0; 4]);
        out.push(255);
        out.extend([packet.len() as u8; 255]);
        out.extend(packet.repeat(255));
        sign(&mut out);
        bytes.extend(out);
    }
    bytes
}
