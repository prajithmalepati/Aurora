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
fn wav() {
    check("tone.wav", 44100, Some(16));
}

#[test]
fn seek_fixture_is_three_seconds() {
    let info = probe_file(&fixture("seek_3s.flac")).unwrap();
    assert!((info.duration_secs - 3.0).abs() <= 0.05);
}

#[test]
fn opus_is_a_clean_error_not_a_panic() {
    let r = probe_file(&fixture("tone.opus"));
    assert!(
        matches!(
            r,
            Err(AudioError::Unsupported(_)) | Err(AudioError::Decode(_))
        ),
        "{r:?}"
    );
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
