//! Opus songs are measured like the others. Needs ffmpeg.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use aurora_core::scanner::extract_metadata;
use aurora_core::scanner::levels::{extract_levels, measure};
use aurora_core::scanner::peaks::extract_peaks;
use aurora_opus::testing::silent_pages;

/// Three seconds that swell and fade, so that peaks and levels have a shape.
fn make(dir: &Path, name: &str, extra: &[&str]) -> PathBuf {
    let path = dir.join(name);
    let tone = "aevalsrc=(0.1+0.7*abs(sin(3*t)))*sin(2*PI*440*t):s=48000:d=3";
    let done = Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", tone])
        .args(extra)
        .arg(&path)
        .status()
        .unwrap();
    assert!(done.success());
    path
}

fn mean_difference(a: &[f32], b: &[f32]) -> f32 {
    assert_eq!(a.len(), b.len());
    a.iter().zip(b).map(|(a, b)| (a - b).abs()).sum::<f32>() / a.len() as f32
}

#[test]
fn peaks_and_levels_match_those_of_the_same_sound_in_flac() {
    let dir = tempfile::tempdir().unwrap();
    let flac = make(dir.path(), "a.flac", &[]);
    for name in ["a.opus", "a.ogg"] {
        let opus = make(dir.path(), name, &["-c:a", "libopus"]);
        let peaks = |p: &Path| extract_peaks(p.to_str().unwrap(), 1000).unwrap();
        let off = mean_difference(&peaks(&opus), &peaks(&flac));
        assert!(off < 0.02, "{name}: peaks off by {off}");

        let levels = |p: &Path| -> Vec<f32> {
            extract_levels(p).unwrap().iter().map(|&v| f32::from(v) / 255.0).collect()
        };
        let off = mean_difference(&levels(&opus), &levels(&flac));
        assert!(off < 0.05, "{name}: levels off by {off}");
    }
    assert!(measure(&flac).unwrap().peaks.is_none(), "only Opus is filled in later");
    let opus = dir.path().join("a.opus");
    assert_eq!(measure(&opus).unwrap().peaks, extract_peaks(opus.to_str().unwrap(), 1000));
}

#[test]
fn a_scan_gives_an_opus_song_its_length_peaks_and_gain() {
    let dir = tempfile::tempdir().unwrap();
    let tagged = make(
        dir.path(),
        "g.opus",
        &["-c:a", "libopus", "-metadata", "R128_TRACK_GAIN=-1280", "-metadata", "R128_ALBUM_GAIN=256"],
    );
    let song = extract_metadata(tagged.to_str().unwrap()).unwrap();
    assert_eq!(song.duration, Some(3));
    assert_eq!(song.waveform_peaks.unwrap().len(), 1000);
    // -5 dB and +1 dB against R128's aim, which is 5 dB under ReplayGain's
    assert_eq!(song.replaygain_track_gain, Some(0.0));
    assert_eq!(song.replaygain_album_gain, Some(6.0));

    let own = make(
        dir.path(),
        "r.opus",
        &["-c:a", "libopus", "-metadata", "REPLAYGAIN_TRACK_GAIN=-3 dB", "-metadata", "R128_TRACK_GAIN=0"],
    );
    let song = extract_metadata(own.to_str().unwrap()).unwrap();
    assert_eq!(song.replaygain_track_gain, Some(-3.0), "a stated ReplayGain wins");
}

/// The page positions say one second, and hours of packets follow.
#[test]
fn a_file_that_says_it_is_over_is_not_read_to_its_end() {
    let dir = tempfile::tempdir().unwrap();
    let header = std::fs::read(make(dir.path(), "h.opus", &["-c:a", "libopus"])).unwrap();
    let path = dir.path().join("over.opus");
    std::fs::write(&path, silent_pages(&header, 1500, |_| 48_312)).unwrap();
    let start = Instant::now();
    let measured = measure(&path).unwrap();
    assert_eq!(measured.levels.len(), 25 * 3);
    assert_eq!(measured.peaks.unwrap().len(), 1000);
    assert_eq!(extract_peaks(path.to_str().unwrap(), 1000).unwrap().len(), 1000);
    assert!(start.elapsed() < Duration::from_secs(20));
}

#[test]
fn a_damaged_opus_file_gives_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("junk.opus");
    let mut bytes = b"OggS\0\x02".to_vec();
    bytes.resize(26, 0);
    bytes.extend([1, 19]);
    bytes.extend(b"OpusHead");
    bytes.resize(4096, 7);
    std::fs::write(&path, bytes).unwrap();
    assert!(extract_levels(&path).is_none());
    assert!(extract_peaks(path.to_str().unwrap(), 1000).is_none());
}
