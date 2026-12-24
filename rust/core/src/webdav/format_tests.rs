//! Tags of real files read in pieces, against what the scanner reads from disk.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;

use lofty::config::WriteOptions;
use lofty::file::TaggedFileExt;
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::probe::Probe;
use lofty::tag::TagExt;

use super::*;
use crate::scanner::read_metadata;

/// Twenty seconds of noise, tagged by ffmpeg; `None` where there is no ffmpeg.
fn made(dir: &Path, name: &str, codec: &[&str]) -> Option<PathBuf> {
    let out = dir.join(name);
    let status = Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=duration=20:sample_rate=48000:amplitude=0.3"])
        .args(codec)
        .args(["-metadata", "title=A Title", "-metadata", "artist=An Artist"])
        .args(["-metadata", "album=An Album", "-metadata", "track=3"])
        .arg(&out)
        .status()
        .ok()?;
    assert!(status.success(), "{name}");
    Some(out)
}

/// The 128 bytes of an ID3v1.1 tag at the end, which ffmpeg does not write alone.
fn add_id3v1(path: &Path) {
    let mut tag = b"TAG".to_vec();
    for text in ["A Title", "An Artist", "An Album"] {
        let mut field = text.as_bytes().to_vec();
        field.resize(30, 0);
        tag.extend(field);
    }
    tag.resize(tag.len() + 4 + 28 + 1, 0);
    tag.extend([3, 255]);
    let mut file = std::fs::OpenOptions::new().append(true).open(path).unwrap();
    file.write_all(&tag).unwrap();
}

/// A "JPEG" of `len` bytes: the tag formats do not look inside.
fn add_cover(path: &Path, len: usize) {
    let mut bytes = vec![0x11; len];
    bytes[..3].copy_from_slice(&[0xFF, 0xD8, 0xFF]);
    let tagged = Probe::open(path).unwrap().read().unwrap();
    let mut tag = tagged.primary_tag().or_else(|| tagged.first_tag()).unwrap().clone();
    let picture = Picture::unchecked(bytes).pic_type(PictureType::CoverFront).mime_type(MimeType::Jpeg);
    tag.push_picture(picture.build());
    tag.save_to_path(path, WriteOptions::default()).unwrap();
}

/// Reads `path` as the pass does and compares; the line for the table.
fn check(path: &Path, label: &str) {
    let file = std::fs::read(path).unwrap();
    let ext = path.extension().unwrap().to_str().unwrap();
    let disk = read_metadata(path.to_str().unwrap(), false).unwrap();
    let mut pieces = Pieces::new(file.len() as u64, |from, to| Ok(file[from as usize..=to as usize].to_vec()));
    let looked = look(&mut pieces, ext);
    let first = pieces.fetched();
    let tags = looked.tags.unwrap_or_else(|| panic!("{label}: no tags"));
    let art = match looked.picture_left {
        true => large_picture(&mut pieces, ext),
        false => tags.art.clone(),
    };
    // past the capture of the test runner, so that the table is in every log
    let mut out = std::io::stdout();
    writeln!(
        out,
        "TAG-BYTES | {label} | size {} | words {first} | with the large cover {}",
        file.len(),
        pieces.fetched()
    )
    .unwrap();
    assert_eq!(tags.title.as_deref(), Some(disk.title.as_str()), "{label}");
    assert_eq!(tags.artist.as_deref(), Some(disk.artist.as_str()), "{label}");
    assert_eq!(tags.album, disk.album, "{label}");
    assert_eq!(tags.track_number, disk.track_number, "{label}");
    assert_eq!(tags.duration, disk.duration, "{label}");
    assert_eq!(art, disk.album_art_bytes, "{label}: cover");
    assert_eq!(disk.title, "A Title", "{label}");
    assert!(first <= BUDGET + WORDS, "{label}: {first}");
}

#[test]
fn every_format_reads_in_pieces_as_it_does_from_disk() {
    let dir = tempfile::tempdir().unwrap();
    let cases: [(&str, &str, &[&str], usize); 8] = [
        ("MP3, ID3v2 in front", "v2.mp3", &["-c:a", "libmp3lame", "-id3v2_version", "3"], 40_000),
        ("MP3, ID3v1 at the end only", "v1.mp3", &["-c:a", "libmp3lame", "-id3v2_version", "0"], 0),
        ("FLAC", "a.flac", &["-c:a", "flac"], 40_000),
        ("M4A, moov at the end", "a.m4a", &["-c:a", "aac"], 40_000),
        ("Ogg Vorbis", "a.ogg", &["-c:a", "libvorbis"], 40_000),
        ("Opus", "a.opus", &["-c:a", "libopus"], 40_000),
        ("FLAC, 4 MB picture", "big.flac", &["-c:a", "flac"], 4 << 20),
        ("MP3, 4 MB picture", "big.mp3", &["-c:a", "libmp3lame", "-id3v2_version", "3"], 4 << 20),
    ];
    for (label, name, codec, cover) in cases {
        let Some(path) = made(dir.path(), name, codec) else {
            return eprintln!("skipped: no ffmpeg");
        };
        if name == "v1.mp3" {
            add_id3v1(&path);
        }
        if cover > 0 {
            add_cover(&path, cover);
        }
        check(&path, label);
    }
}
