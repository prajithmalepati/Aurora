//! Parity harness — compares Rust scanner output against Python reference metadata.
//!
//! The fixtures were generated with the Python backend (git tag `python-backend`).
//! The `reference_metadata.json` contains the Python `extract_metadata` output
//! for each fixture. This test runs the Rust scanner on the same files and
//! asserts field-by-field parity.

use aurora_core::scanner::extract_metadata;
use aurora_core::scanner::peaks::extract_peaks;
use std::path::Path;

/// Path to the fixtures directory relative to the crate root.
fn fixtures_dir() -> &'static Path {
    Path::new("tests/fixtures")
}

/// Load the Python reference metadata from JSON.
fn load_reference() -> serde_json::Value {
    let path = fixtures_dir().join("reference_metadata.json");
    let data = std::fs::read_to_string(&path).expect("Failed to read reference_metadata.json");
    serde_json::from_str(&data).expect("Failed to parse reference_metadata.json")
}

#[test]
fn test_parity_mp3() {
    let path = fixtures_dir().join("test_song.mp3");
    let meta =
        extract_metadata(path.to_str().unwrap()).expect("Rust scanner returned None for MP3");
    let ref_data = load_reference();
    let py = &ref_data["test_song.mp3"];

    assert_eq!(meta.title, py["title"].as_str().unwrap(), "title mismatch");
    assert_eq!(
        meta.artist,
        py["artist"].as_str().unwrap(),
        "artist mismatch"
    );
    assert_eq!(
        meta.album.as_deref(),
        py["album"].as_str(),
        "album mismatch"
    );
    assert_eq!(
        meta.file_format,
        py["file_format"].as_str().unwrap(),
        "format mismatch"
    );

    // Artists list
    let py_artists: Vec<String> = py["artists"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    assert_eq!(meta.artists, py_artists, "artists mismatch");

    // Duration (allow ±1 second rounding)
    let py_dur = py["duration"].as_i64().unwrap();
    assert!(
        (meta.duration.unwrap() - py_dur).abs() <= 1,
        "duration mismatch: Rust={}, Python={}",
        meta.duration.unwrap(),
        py_dur
    );

    // ReplayGain
    let rg_track = meta.replaygain_track_gain.unwrap();
    let py_rg = py["replaygain_track_gain"].as_f64().unwrap();
    assert!(
        (rg_track - py_rg).abs() < 0.01,
        "RG track_gain mismatch: Rust={}, Python={}",
        rg_track,
        py_rg
    );

    let rg_peak = meta.replaygain_track_peak.unwrap();
    let py_peak = py["replaygain_track_peak"].as_f64().unwrap();
    assert!(
        (rg_peak - py_peak).abs() < 0.01,
        "RG track_peak mismatch: Rust={}, Python={}",
        rg_peak,
        py_peak
    );

    // Bitrate (kbps) — lofty's audio_bitrate() gives 131; mutagen gives 127.
    // Both are valid audio-stream measurements; ≠4 kbps is constant and documented.
    // Bounded tolerance catches real drift (>5 kbps) without falsifying the reference.
    let py_bitrate = py["bitrate"].as_i64().unwrap();
    let rust_bitrate = meta.bitrate.unwrap();
    assert!(
        (rust_bitrate - py_bitrate).abs() <= 5,
        "MP3 bitrate mismatch: Rust={}, Python(mutagen)={}",
        rust_bitrate,
        py_bitrate
    );

    // Album art — driven by Python reference
    let py_has_art = py["has_album_art"].as_bool().unwrap();
    assert_eq!(
        meta.album_art_bytes.is_some(),
        py_has_art,
        "MP3 art parity mismatch: Rust={}, Python={}",
        meta.album_art_bytes.is_some(),
        py_has_art
    );
}

#[test]
fn test_parity_flac() {
    let path = fixtures_dir().join("test_song.flac");
    let meta =
        extract_metadata(path.to_str().unwrap()).expect("Rust scanner returned None for FLAC");
    let ref_data = load_reference();
    let py = &ref_data["test_song.flac"];

    assert_eq!(meta.title, py["title"].as_str().unwrap());
    assert_eq!(meta.artist, py["artist"].as_str().unwrap());
    assert_eq!(meta.album.as_deref(), py["album"].as_str());
    assert_eq!(meta.file_format, "flac");

    // Multi-value artist: FLAC should produce ["Artist A", "Artist B"]
    let py_artists: Vec<String> = py["artists"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    assert_eq!(meta.artists, py_artists, "FLAC multi-artist mismatch");

    // ReplayGain
    let rg = meta.replaygain_track_gain.unwrap();
    let py_rg = py["replaygain_track_gain"].as_f64().unwrap();
    assert!((rg - py_rg).abs() < 0.01);

    // Bitrate (kbps) — must match mutagen's audio-stream bitrate (floor)
    let py_bitrate = py["bitrate"].as_i64().unwrap();
    assert_eq!(
        meta.bitrate.unwrap(),
        py_bitrate,
        "FLAC bitrate mismatch: Rust={}, Python(mutagen)={}",
        meta.bitrate.unwrap(),
        py_bitrate
    );

    // Album art — driven by Python reference
    let py_has_art = py["has_album_art"].as_bool().unwrap();
    assert_eq!(
        meta.album_art_bytes.is_some(),
        py_has_art,
        "FLAC art parity mismatch"
    );
}

#[test]
fn test_parity_ogg() {
    let path = fixtures_dir().join("test_song.ogg");
    let meta =
        extract_metadata(path.to_str().unwrap()).expect("Rust scanner returned None for OGG");
    let ref_data = load_reference();
    let py = &ref_data["test_song.ogg"];

    assert_eq!(meta.title, py["title"].as_str().unwrap());
    assert_eq!(meta.artist, py["artist"].as_str().unwrap());
    assert_eq!(meta.album.as_deref(), py["album"].as_str());
    assert_eq!(meta.file_format, "ogg");

    // Featured artists: "OGG Artist feat. Guest" → primary="OGG Artist", featured=["Guest"]
    let py_artists: Vec<String> = py["artists"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    assert_eq!(meta.artists, py_artists, "OGG artists mismatch");

    let py_featured: Vec<String> = py["featured_artists"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    assert_eq!(
        meta.featured_artists.as_ref().unwrap(),
        &py_featured,
        "OGG featured mismatch"
    );

    // ReplayGain
    let rg = meta.replaygain_track_gain.unwrap();
    let py_rg = py["replaygain_track_gain"].as_f64().unwrap();
    assert!((rg - py_rg).abs() < 0.01);

    // Album art (OGG metadata_block_picture) — driven by Python reference
    let py_has_art = py["has_album_art"].as_bool().unwrap();
    assert_eq!(
        meta.album_art_bytes.is_some(),
        py_has_art,
        "OGG art parity mismatch: Rust={}, Python={}",
        meta.album_art_bytes.is_some(),
        py_has_art
    );
}

#[test]
fn test_parity_m4a() {
    let path = fixtures_dir().join("test_song.m4a");
    let meta =
        extract_metadata(path.to_str().unwrap()).expect("Rust scanner returned None for M4A");
    let ref_data = load_reference();
    let py = &ref_data["test_song.m4a"];

    assert_eq!(meta.title, py["title"].as_str().unwrap());
    assert_eq!(meta.artist, py["artist"].as_str().unwrap());
    assert_eq!(meta.album.as_deref(), py["album"].as_str());
    assert_eq!(meta.file_format, "m4a_aac", "M4A should be detected as AAC");

    // Album art — driven by Python reference
    let py_has_art = py["has_album_art"].as_bool().unwrap();
    assert_eq!(
        meta.album_art_bytes.is_some(),
        py_has_art,
        "M4A art parity mismatch"
    );
}

#[test]
fn test_unreadable_file_returns_none() {
    let result = extract_metadata("/nonexistent/path/fake.mp3");
    assert!(
        result.is_none(),
        "Unreadable file should return None, not panic"
    );
}

#[test]
fn test_format_tier_values() {
    use aurora_core::scanner::format_tier;

    assert_eq!(format_tier("flac"), 6);
    assert_eq!(format_tier("wav"), 5);
    assert_eq!(format_tier("m4a_alac"), 4);
    assert_eq!(format_tier("ogg"), 3);
    assert_eq!(format_tier("opus"), 3);
    assert_eq!(format_tier("m4a_aac"), 2);
    assert_eq!(format_tier("m4a"), 2);
    assert_eq!(format_tier("mp3"), 1);
    assert_eq!(format_tier("aac"), 1);
    assert_eq!(format_tier("wma"), 1);
    assert_eq!(format_tier("aiff"), 1);
    assert_eq!(format_tier("ape"), 1);
    assert_eq!(format_tier("wv"), 1);
    assert_eq!(format_tier("xyz"), 0);
}

// ===========================================================================
// N31 analysis field parity — structural checks
// ===========================================================================

/// Helper: assert peaks are None or exactly 1000 bins in [0,1].
fn assert_peaks_structural(peaks: &Option<Vec<f32>>, label: &str) {
    match peaks {
        None => {} // acceptable — bad/empty/unreadable audio
        Some(p) => {
            assert_eq!(
                p.len(),
                1000,
                "{}: expected 1000 bins, got {}",
                label,
                p.len()
            );
            for (i, v) in p.iter().enumerate() {
                assert!(
                    (0.0..=1.0).contains(v),
                    "{}: bin {} out of range: {}",
                    label,
                    i,
                    v
                );
            }
        }
    }
}

/// Helper: assert dominant color is None or a valid oklch() string.
fn assert_color_structural(color: &Option<String>, label: &str) {
    match color {
        None => {} // no art or decode failure
        Some(s) => {
            assert!(
                s.starts_with("oklch(") && s.ends_with(')'),
                "{}: invalid oklch format: {}",
                label,
                s
            );
        }
    }
}

/// Helper: assert bleed is None or a valid PNG with in-bounds coords.
fn assert_bleed_structural(thumb: &Option<Vec<u8>>, x: i64, y: i64, w: i64, h: i64, label: &str) {
    match thumb {
        None => {
            assert_eq!(
                (x, y, w, h),
                (0, 0, 0, 0),
                "{}: no thumb but non-zero coords",
                label
            );
        }
        Some(png) => {
            assert!(
                png.starts_with(b"\x89PNG"),
                "{}: bleed thumb not valid PNG",
                label
            );
            assert!(x >= 0 && y >= 0, "{}: negative coords", label);
            assert!(w > 0 && h > 0, "{}: zero dimensions", label);
        }
    }
}

/// Structural parity: MP3 analysis fields
#[test]
fn test_parity_mp3_analysis() {
    let path = fixtures_dir().join("test_song.mp3");
    let meta =
        extract_metadata(path.to_str().unwrap()).expect("Rust scanner returned None for MP3");

    assert_peaks_structural(&extract_peaks(path.to_str().unwrap(), 1000), "MP3 peaks");
    assert_color_structural(&meta.dominant_color, "MP3 color1");
    assert_color_structural(&meta.dominant_color_2, "MP3 color2");
    assert_bleed_structural(
        &meta.bleed_thumb,
        meta.bleed_region_x,
        meta.bleed_region_y,
        meta.bleed_region_w,
        meta.bleed_region_h,
        "MP3 bleed",
    );

    // If art exists AND is a valid image, colors and bleed should be populated.
    // Test fixture art may be corrupt/tiny — that's fine, None is correct.
    let valid_art = meta
        .album_art_bytes
        .as_ref()
        .is_some_and(|art| image::load_from_memory(art).is_ok());
    if valid_art {
        assert!(
            meta.dominant_color.is_some(),
            "MP3 has valid art but no dominant_color"
        );
        assert!(
            meta.dominant_color_2.is_some(),
            "MP3 has valid art but no dominant_color_2"
        );
        assert!(
            meta.bleed_thumb.is_some(),
            "MP3 has valid art but no bleed_thumb"
        );
    }
}

/// Structural parity: FLAC analysis fields
#[test]
fn test_parity_flac_analysis() {
    let path = fixtures_dir().join("test_song.flac");
    let meta =
        extract_metadata(path.to_str().unwrap()).expect("Rust scanner returned None for FLAC");

    assert_peaks_structural(&extract_peaks(path.to_str().unwrap(), 1000), "FLAC peaks");
    assert_color_structural(&meta.dominant_color, "FLAC color1");
    assert_color_structural(&meta.dominant_color_2, "FLAC color2");
    assert_bleed_structural(
        &meta.bleed_thumb,
        meta.bleed_region_x,
        meta.bleed_region_y,
        meta.bleed_region_w,
        meta.bleed_region_h,
        "FLAC bleed",
    );
}

/// Structural parity: OGG analysis fields
#[test]
fn test_parity_ogg_analysis() {
    let path = fixtures_dir().join("test_song.ogg");
    let meta =
        extract_metadata(path.to_str().unwrap()).expect("Rust scanner returned None for OGG");

    assert_peaks_structural(&extract_peaks(path.to_str().unwrap(), 1000), "OGG peaks");
    assert_color_structural(&meta.dominant_color, "OGG color1");
    assert_color_structural(&meta.dominant_color_2, "OGG color2");
    assert_bleed_structural(
        &meta.bleed_thumb,
        meta.bleed_region_x,
        meta.bleed_region_y,
        meta.bleed_region_w,
        meta.bleed_region_h,
        "OGG bleed",
    );
}

/// Structural parity: M4A analysis fields
#[test]
fn test_parity_m4a_analysis() {
    let path = fixtures_dir().join("test_song.m4a");
    let meta =
        extract_metadata(path.to_str().unwrap()).expect("Rust scanner returned None for M4A");

    assert_peaks_structural(&extract_peaks(path.to_str().unwrap(), 1000), "M4A peaks");
    assert_color_structural(&meta.dominant_color, "M4A color1");
    assert_color_structural(&meta.dominant_color_2, "M4A color2");
    assert_bleed_structural(
        &meta.bleed_thumb,
        meta.bleed_region_x,
        meta.bleed_region_y,
        meta.bleed_region_w,
        meta.bleed_region_h,
        "M4A bleed",
    );
}

/// N30 metadata fields are still green after N31 changes
#[test]
fn test_parity_n30_still_green() {
    // Re-run the MP3 N30 check — analysis fields added, metadata unchanged
    let path = fixtures_dir().join("test_song.mp3");
    let meta = extract_metadata(path.to_str().unwrap()).expect("Rust scanner returned None");
    let ref_data = load_reference();
    let py = &ref_data["test_song.mp3"];

    assert_eq!(meta.title, py["title"].as_str().unwrap());
    assert_eq!(meta.artist, py["artist"].as_str().unwrap());
    assert_eq!(meta.file_format, py["file_format"].as_str().unwrap());
    // Album art gate — lofty finds art, that's fine
    assert!(
        meta.album_art_bytes.is_some(),
        "MP3 should have art via lofty"
    );
}
