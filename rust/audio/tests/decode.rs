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
    assert!(matches!(
        probe_file(&p),
        Err(AudioError::Unsupported(_)) | Err(AudioError::Decode(_))
    ));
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
