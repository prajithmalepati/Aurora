//! Files made by ffmpeg from tones, checked against what ffmpeg's libopus reads
//! from them. Needs ffmpeg.

use aurora_opus::{Error, OpusFile, RATE, is_opus};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

const MONO: &str = "0.5*sin(2*PI*440*t)";
const STEREO: &str = "0.5*sin(2*PI*300*t)|0.3*sin(2*PI*700*t)";
/// A tone of its own for every channel, so that two that change places show.
const SURROUND: &str = "0.4*sin(2*PI*300*t)|0.35*sin(2*PI*500*t)|0.3*sin(2*PI*700*t)|\
                        0.4*sin(2*PI*60*t)|0.25*sin(2*PI*900*t)|0.2*sin(2*PI*1100*t)";

fn ffmpeg(args: &[&str]) -> Vec<u8> {
    let out = Command::new("ffmpeg")
        .args(["-v", "error", "-y"])
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    out.stdout
}

fn encode(dir: &Path, name: &str, tones: &str, layout: &str, rate: u32, secs: f64) -> PathBuf {
    let path = dir.join(name);
    let source = format!("aevalsrc={tones}:c={layout}:s={rate}:d={secs}");
    ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        &source,
        "-c:a",
        "libopus",
        "-f",
        "ogg",
        path.to_str().unwrap(),
    ]);
    path
}

fn reference(path: &Path) -> Vec<f32> {
    ffmpeg(&[
        "-c:a",
        "libopus",
        "-i",
        path.to_str().unwrap(),
        "-f",
        "f32le",
        "-c:a",
        "pcm_f32le",
        "-",
    ])
    .chunks_exact(4)
    .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
    .collect()
}

fn rest(file: &mut OpusFile) -> Vec<f32> {
    let mut samples = Vec::new();
    while let Some(block) = file.next_block() {
        samples.extend_from_slice(block);
    }
    samples
}

fn decode(path: &Path) -> Vec<f32> {
    rest(&mut OpusFile::open(path).unwrap())
}

fn frames(path: &Path) -> u64 {
    OpusFile::open(path).unwrap().count_frames().unwrap()
}

/// Signal to difference, in decibels, of the worst channel.
fn closeness(got: &[f32], want: &[f32], channels: usize) -> f64 {
    assert_eq!(got.len(), want.len());
    (0..channels)
        .map(|c| {
            let pairs = got.iter().zip(want).skip(c).step_by(channels);
            let (mut signal, mut noise) = (0.0, 1e-12);
            for (&g, &w) in pairs {
                signal += f64::from(w * w);
                noise += f64::from((g - w) * (g - w));
            }
            10.0 * (signal / noise).log10()
        })
        .fold(f64::INFINITY, f64::min)
}

fn like_the_reference(path: &Path, channels: u16, frames_wanted: u64) {
    assert!(is_opus(path));
    let got = decode(path);
    let want = reference(path);
    assert_eq!(OpusFile::open(path).unwrap().channels(), channels);
    assert_eq!(got.len() as u64, frames_wanted * u64::from(channels));
    assert_eq!(frames(path), frames_wanted);
    let db = closeness(&got, &want, channels.into());
    assert!(db > 40.0, "{db} dB from what libopus reads");
}

#[test]
fn mono_stereo_and_surround_are_read_as_libopus_reads_them() {
    let dir = tempfile::tempdir().unwrap();
    like_the_reference(
        &encode(dir.path(), "m.opus", MONO, "mono", 48000, 1.0),
        1,
        48_000,
    );
    like_the_reference(
        &encode(dir.path(), "s.opus", STEREO, "stereo", 48000, 1.5),
        2,
        72_000,
    );
    like_the_reference(
        &encode(dir.path(), "f.opus", SURROUND, "5.1", 48000, 1.0),
        6,
        48_000,
    );
}

#[test]
fn a_source_at_another_rate_comes_out_at_48k_with_its_own_length() {
    let dir = tempfile::tempdir().unwrap();
    let path = encode(dir.path(), "r.opus", STEREO, "stereo", 24000, 1.25);
    like_the_reference(&path, 2, u64::from(RATE) * 5 / 4);
}

#[test]
fn opus_inside_a_file_named_ogg_is_seen() {
    let dir = tempfile::tempdir().unwrap();
    like_the_reference(
        &encode(dir.path(), "a.ogg", STEREO, "stereo", 48000, 1.0),
        2,
        48_000,
    );
    let vorbis = dir.path().join("v.ogg");
    ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        "sine=d=0.2",
        "-c:a",
        "libvorbis",
        vorbis.to_str().unwrap(),
    ]);
    assert!(!is_opus(&vorbis));
    assert!(!is_opus(&dir.path().join("missing.opus")));
}

#[test]
fn a_seek_gives_what_reading_through_gives_there() {
    let dir = tempfile::tempdir().unwrap();
    let path = encode(dir.path(), "s.opus", STEREO, "stereo", 48000, 3.0);
    let whole = decode(&path);
    let mut file = OpusFile::open(&path).unwrap();
    // forward, back, to the start, forward again
    for frame in [100_000u64, 12_345, 0, 130_001] {
        file.seek(frame).unwrap();
        let got = rest(&mut file);
        let db = closeness(&got, &whole[frame as usize * 2..], 2);
        assert!(db > 30.0, "at {frame}: {db} dB");
    }
    file.seek(10_000_000).unwrap();
    assert!(file.next_block().is_none());
}

/// Ogg's page checksum.
fn crc(page: &[u8]) -> u32 {
    page.iter().fold(0u32, |mut c, &b| {
        c ^= u32::from(b) << 24;
        for _ in 0..8 {
            c = if c & 0x8000_0000 != 0 {
                (c << 1) ^ 0x04c1_1db7
            } else {
                c << 1
            };
        }
        c
    })
}

fn page_len(bytes: &[u8]) -> usize {
    let segments = usize::from(bytes[26]);
    27 + segments
        + bytes[27..27 + segments]
            .iter()
            .map(|&s| usize::from(s))
            .sum::<usize>()
}

fn sign(page: &mut [u8]) {
    page[22..26].fill(0);
    let sum = crc(page).to_le_bytes();
    page[22..26].copy_from_slice(&sum);
}

/// The file with its OpusHead changed and the first page's checksum made to fit.
fn with_head(path: &Path, change: impl FnOnce(&mut [u8])) -> PathBuf {
    let mut bytes = std::fs::read(path).unwrap();
    let len = page_len(&bytes);
    let packet = 27 + usize::from(bytes[26]);
    change(&mut bytes[packet..len]);
    sign(&mut bytes[..len]);
    let changed = path.with_file_name("changed.opus");
    std::fs::write(&changed, bytes).unwrap();
    changed
}

#[test]
fn the_header_gain_is_applied() {
    let dir = tempfile::tempdir().unwrap();
    let path = encode(dir.path(), "s.opus", STEREO, "stereo", 48000, 1.0);
    let plain = decode(&path);
    // -6 dB in 256ths
    let quiet = with_head(&path, |head| {
        head[16..18].copy_from_slice(&(-1536i16).to_le_bytes())
    });
    like_the_reference(&quiet, 2, 48_000);
    let peak = |s: &[f32]| s.iter().fold(0.0f32, |m, v| m.max(v.abs()));
    let ratio = peak(&decode(&quiet)) / peak(&plain);
    assert!((ratio - 0.501).abs() < 0.01, "{ratio}");
}

#[test]
fn a_header_with_nonsense_in_it_is_an_error() {
    let dir = tempfile::tempdir().unwrap();
    let path = encode(dir.path(), "f.opus", SURROUND, "5.1", 48000, 0.5);
    // where in the header, and what is written there
    let nonsense: [(usize, &[u8]); 9] = [
        (8, &[0xff]), // version
        (9, &[0]),    // no channels
        (9, &[9]),    // more than eight
        (9, &[255]),  // more than the header lists
        (18, &[255]), // no stated layout
        (19, &[0]),   // no streams
        (19, &[255]), // more streams than channels
        (20, &[200]), // more pairs than streams
        (21, &[250]), // a channel from nowhere
    ];
    for (at, value) in nonsense {
        let bad = with_head(&path, |head| {
            head[at..at + value.len()].copy_from_slice(value)
        });
        assert!(OpusFile::open(&bad).is_err(), "byte {at} = {value:?}");
    }
    // a pre-skip longer than the file leaves nothing to hear
    let path = encode(dir.path(), "s.opus", STEREO, "stereo", 48000, 0.5);
    let skipped = with_head(&path, |head| head[10..12].fill(0xff));
    assert!(OpusFile::open(&skipped).unwrap().count_frames().is_err());
    assert!(decode(&skipped).is_empty());
}

#[test]
fn a_cut_file_plays_what_is_there() {
    let dir = tempfile::tempdir().unwrap();
    let path = encode(dir.path(), "s.opus", STEREO, "stereo", 48000, 5.0);
    let bytes = std::fs::read(&path).unwrap();
    let cut = dir.path().join("cut.opus");
    std::fs::write(&cut, &bytes[..bytes.len() * 3 / 5]).unwrap();
    let got = decode(&cut).len() as u64 / 2;
    assert!(got > 48_000 && got < 4 * 48_000, "{got}");
    assert_eq!(frames(&cut), got);
    for len in [0, 3, 27, 60, 100, bytes.len() / 20] {
        std::fs::write(&cut, &bytes[..len]).unwrap();
        if let Ok(mut file) = OpusFile::open(&cut) {
            rest(&mut file);
        }
    }
}

/// Damage that gets past the page checksums, so that it reaches the decoder.
/// A panic is an error of that file (the callers catch it); a crash or a loop
/// that does not end fails the test.
#[test]
fn garbled_packets_end_and_do_not_grow() {
    let dir = tempfile::tempdir().unwrap();
    let start = Instant::now();
    for (tones, layout, channels) in [(STEREO, "stereo", 2), (SURROUND, "5.1", 6)] {
        let path = encode(dir.path(), "a.opus", tones, layout, 48000, 1.0);
        let clean = std::fs::read(&path).unwrap();
        let headers = page_len(&clean) + page_len(&clean[page_len(&clean)..]);
        let mut seed = 0x9E37_79B9_7F4A_7C15u64;
        for round in 0..150 {
            let mut bytes = clean.clone();
            let mut at = headers;
            while at < bytes.len() {
                let len = page_len(&bytes[at..]);
                let body = at + 27 + usize::from(bytes[at + 26]);
                for _ in 0..1 + round % 40 {
                    seed ^= seed << 13;
                    seed ^= seed >> 7;
                    seed ^= seed << 17;
                    let spot = body + (seed >> 8) as usize % (at + len - body);
                    bytes[spot] = seed as u8;
                }
                sign(&mut bytes[at..at + len]);
                at += len;
            }
            let bad = dir.path().join("bad.opus");
            std::fs::write(&bad, bytes).unwrap();
            let heard = catch_unwind(AssertUnwindSafe(|| {
                let mut file = OpusFile::open(&bad).ok()?;
                let samples = rest(&mut file).len();
                file.seek(20_000).ok()?;
                rest(&mut file);
                Some(samples)
            }));
            if let Ok(Some(samples)) = heard {
                assert!(samples <= 48_000 * channels * 8, "round {round}: {samples}");
            }
        }
    }
    assert!(start.elapsed() < Duration::from_secs(120));
}

/// Silence packs so small that a little file can claim days of audio.
#[test]
fn a_file_claiming_more_than_twelve_hours_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let path = encode(dir.path(), "s.opus", STEREO, "stereo", 48000, 0.2);
    let mut bytes = std::fs::read(path).unwrap();
    let headers = page_len(&bytes) + page_len(&bytes[page_len(&bytes)..]);
    let serial: [u8; 4] = bytes[14..18].try_into().unwrap();
    bytes.truncate(headers);
    // 120 ms in two bytes: six empty frames of 20 ms
    let packet = [0xfbu8, 0x06];
    for page in 0..1500u32 {
        let mut out = b"OggS\0\0".to_vec();
        out.extend((u64::from(page + 1) * 255 * 5760).to_le_bytes());
        out.extend(serial);
        out.extend((page + 2).to_le_bytes());
        out.extend([0; 4]);
        out.push(255);
        out.extend([packet.len() as u8; 255]);
        out.extend(packet.repeat(255));
        sign(&mut out);
        bytes.extend(out);
    }
    let long = dir.path().join("long.opus");
    std::fs::write(&long, bytes).unwrap();
    let refused = OpusFile::open(&long).unwrap().count_frames();
    assert!(matches!(refused, Err(Error::Unsupported(_))), "{refused:?}");
}
