#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use aurora_audio::{AudioError, probe_file};
use std::path::PathBuf;

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

fn check(name: &str, rate: u32, depth: Option<u32>) {
    let info = probe_file(&fixture(name)).unwrap_or_else(|e| panic!("{name}: {e}"));
    assert!(
        (info.duration_secs - 1.0).abs() <= 0.05,
        "{name}: duration {}",
        info.duration_secs
    );
    assert_eq!(info.sample_rate, rate, "{name}");
    assert_eq!(info.channels, 2, "{name}");
    if depth.is_some() {
        assert_eq!(info.bit_depth, depth, "{name}");
    }
}

#[test]
fn flac_16_44() {
    check("tone_16_44.flac", 44100, Some(16));
}
#[test]
fn flac_24_96() {
    check("tone_24_96.flac", 96000, Some(24));
}
#[test]
fn flac_24_192() {
    check("tone_24_192.flac", 192000, Some(24));
}
#[test]
fn mp3() {
    check("tone.mp3", 44100, None);
}
#[test]
fn ogg_vorbis() {
    check("tone.ogg", 44100, None);
}
#[test]
fn m4a_aac() {
    check("tone.m4a", 44100, None);
}
#[test]
fn m4a_alac() {
    // symphonia 0.5 states no bit depth for ALAC
    check("tone_alac.m4a", 44100, None);
}
/// The fixture with the frame length in its ALAC header replaced, as a damaged file has it.
fn with_alac_frame_length(name: &str, frames: u32) -> (tempfile::TempDir, PathBuf) {
    let mut bytes = std::fs::read(fixture(name)).unwrap();
    // the second "alac" is the decoder's header: the name, four bytes of version, the frame length
    let header = bytes
        .windows(4)
        .enumerate()
        .filter(|(_, w)| w == b"alac")
        .nth(1)
        .unwrap()
        .0;
    bytes[header + 8..header + 12].copy_from_slice(&frames.to_be_bytes());
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("damaged.m4a");
    std::fs::write(&path, bytes).unwrap();
    (dir, path)
}
#[test]
fn alac_with_a_damaged_header_is_refused_not_an_abort() {
    let (_dir, path) = with_alac_frame_length("tone_alac.m4a", u32::MAX);
    assert!(probe_file(&path).is_err());
}
/// The player takes the first track whose codec it knows, here the second one: the guard
/// must not be satisfied by looking at the first.
#[test]
fn a_damaged_alac_track_behind_an_unknown_one_is_refused() {
    const TWO: &str = "two_tracks_unknown_then_alac.m4a";
    // the player does reach the second track of this file
    let file = std::fs::File::open(fixture(TWO)).unwrap();
    let player = rodio::Decoder::try_from(file).unwrap();
    assert!(player.count() > 0);
    let (_dir, path) = with_alac_frame_length(TWO, u32::MAX);
    assert!(probe_file(&path).is_err());
}
#[test]
fn wav() {
    check("tone.wav", 44100, Some(16));
}

#[test]
fn ogg_opus() {
    check("tone.opus", 48000, None);
}

#[test]
fn a_damaged_opus_header_is_an_error_not_a_panic() {
    let mut bytes = std::fs::read(fixture("tone.opus")).unwrap();
    let head = bytes.windows(8).position(|w| w == b"OpusHead").unwrap();
    // 200 channels, and the page's checksum no longer fits either
    bytes[head + 9] = 200;
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("damaged.opus");
    std::fs::write(&p, bytes).unwrap();
    assert!(matches!(probe_file(&p), Err(AudioError::Unsupported(_) | AudioError::Decode(_))));
}

#[test]
fn garbage_with_audio_extension_is_a_decode_error() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("junk.flac");
    std::fs::write(&p, vec![7u8; 4096]).unwrap();
    assert!(probe_file(&p).is_err());
}

#[test]
fn m4a_duration_uses_the_track_timescale_not_the_sample_rate() {
    // 8 kHz audio in a track whose timescale is 16000.
    let info = probe_file(&fixture("tone_8k_ts16k.m4a")).unwrap();
    assert_eq!(info.sample_rate, 8000);
    assert!(
        info.duration_secs > 0.95 && info.duration_secs < 1.2,
        "{}",
        info.duration_secs
    );
}
/// Above 65 535 Hz the MP4 sample entry cannot hold the rate; the decoder's own header does.
#[test]
fn m4a_alac_above_48_khz() {
    for (name, rate) in [("tone_alac_88k.m4a", 88_200), ("tone_alac_96k.m4a", 96_000)] {
        check(name, rate, None);
    }
}
/// The rate the decoder goes by is held to the same limits as the one in the container.
#[test]
fn alac_with_an_unbelievable_rate_in_its_own_header_is_refused() {
    let mut bytes = std::fs::read(fixture("tone_alac_88k.m4a")).unwrap();
    // the second "alac" is the decoder's header; the rate is its last field
    let header = bytes
        .windows(4)
        .enumerate()
        .filter(|(_, w)| w == b"alac")
        .nth(1)
        .unwrap()
        .0;
    let rate = header + 8 + 20;
    assert_eq!(bytes[rate..rate + 4], 88_200u32.to_be_bytes());
    bytes[rate..rate + 4].copy_from_slice(&1u32.to_be_bytes());
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("one_hertz.m4a");
    std::fs::write(&path, bytes).unwrap();
    assert!(probe_file(&path).is_err());
}

/// The AAC fixture with another AudioSpecificConfig of five bytes in its header.
fn with_aac_config(config: [u8; 5]) -> (tempfile::TempDir, PathBuf) {
    let mut bytes = std::fs::read(fixture("tone.m4a")).unwrap();
    // LC, 44 100 Hz, stereo, and "no SBR" behind it
    let old = [0x12, 0x10, 0x56, 0xe5, 0x00];
    let at = bytes.windows(5).position(|w| w == old).unwrap();
    bytes[at..at + 5].copy_from_slice(&config);
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.m4a");
    std::fs::write(&path, bytes).unwrap();
    (dir, path)
}

#[test]
fn he_aac_is_refused_and_plain_aac_is_not() {
    for he in [
        [0x2b, 0x92, 0x08, 0x00, 0x00], // SBR
        [0xeb, 0x8a, 0x08, 0x00, 0x00], // SBR and parametric stereo
        [0x13, 0x90, 0x56, 0xe5, 0xa0], // LC, with SBR announced behind it
    ] {
        let (_dir, path) = with_aac_config(he);
        let r = probe_file(&path);
        assert!(
            matches!(&r, Err(AudioError::Unsupported(m)) if m.contains("HE-AAC")),
            "{he:x?}: {r:?}"
        );
    }
    // LC at a low rate, which HE-AAC would have too
    let (_dir, path) = with_aac_config([0x13, 0x90, 0x56, 0xe5, 0x00]);
    assert_eq!(probe_file(&path).unwrap().sample_rate, 22_050);
}

/// symphonia decodes AAC up to two channels. Once it takes more, `mixdown` has to learn that AAC
/// has its center first.
#[test]
fn surround_aac_is_refused_so_that_the_other_engine_plays_it() {
    let r = probe_file(&fixture("tone_5_1.m4a"));
    assert!(matches!(r, Err(AudioError::Unsupported(_))), "{r:?}");
}
