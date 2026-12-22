//! Local lyrics sources: a `.lrc` file beside the audio file, then embedded tags.

use std::path::{Path, PathBuf};

use lofty::prelude::*;
use lofty::probe::Probe;
use lofty::tag::{ItemKey, Tag, TagType};

use super::lrc::{parse_lrc, ParsedLrc};

/// Where a local result came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LocalSource {
    LrcFile,
    Embedded,
}

impl LocalSource {
    pub fn as_str(self) -> &'static str {
        match self {
            LocalSource::LrcFile => "lrc_file",
            LocalSource::Embedded => "embedded",
        }
    }
}

/// A `.lrc` file with the same stem as `audio` (extension matched
/// case-insensitively), in the same directory.
pub fn find_lrc(audio: &Path) -> Option<PathBuf> {
    let dir = audio.parent()?;
    let stem = audio.file_stem()?;
    let mut hits: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| {
            p.file_stem() == Some(stem)
                && p.extension().is_some_and(|x| x.eq_ignore_ascii_case("lrc"))
        })
        .collect();
    hits.sort();
    hits.into_iter().next()
}

/// Lyrics text from embedded tags: ID3v2 USLT, Vorbis LYRICS and the MP4
/// (c)lyr atom. SYLT frames are not read.
pub fn read_embedded(audio: &Path) -> Option<String> {
    let tagged = Probe::open(audio).ok()?.read().ok()?;
    let tags = tagged.tags();
    tags.iter()
        .filter_map(embedded_text)
        .map(|s| s.trim())
        .find(|s| !s.is_empty())
        .map(|s| s.to_string())
}

/// USLT is the only frame ID3v2 calls unsynchronized lyrics; in the other
/// formats that name means a second field, which is not read.
fn embedded_text(tag: &Tag) -> Option<&str> {
    let key = match tag.tag_type() {
        TagType::Id3v2 => ItemKey::UnsyncLyrics,
        _ => ItemKey::Lyrics,
    };
    tag.get_string(key)
}

fn non_empty(p: ParsedLrc) -> Option<ParsedLrc> {
    if p.synced.is_empty() && p.plain.is_none() {
        None
    } else {
        Some(p)
    }
}

/// Resolve local lyrics for an audio file: `.lrc` beside it first, then tags.
pub fn resolve_local(audio: &Path) -> Option<(LocalSource, ParsedLrc)> {
    if let Some(p) = find_lrc(audio)
        && let Ok(bytes) = std::fs::read(&p)
        && let Some(parsed) = non_empty(parse_lrc(&String::from_utf8_lossy(&bytes)))
    {
        return Some((LocalSource::LrcFile, parsed));
    }
    let text = read_embedded(audio)?;
    non_empty(parse_lrc(&text)).map(|p| (LocalSource::Embedded, p))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn ffmpeg_tone(path: &Path, lyrics: Option<&str>) -> bool {
        let mut c = Command::new("ffmpeg");
        c.args(["-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1"]);
        if let Some(l) = lyrics {
            c.arg("-metadata").arg(format!("lyrics={l}"));
        }
        c.arg(path);
        c.status().map(|s| s.success()).unwrap_or(false)
    }

    #[test]
    fn lrc_beside_file_case_insensitive_wins() {
        let d = tempfile::tempdir().unwrap();
        let audio = d.path().join("Song.mp3");
        std::fs::write(&audio, b"x").unwrap();
        std::fs::write(d.path().join("Song.LRC"), "[00:01.00]hi\n").unwrap();
        std::fs::write(d.path().join("Other.lrc"), "[00:09.00]no\n").unwrap();
        let (src, p) = resolve_local(&audio).unwrap();
        assert_eq!(src, LocalSource::LrcFile);
        assert_eq!(p.synced.len(), 1);
        assert_eq!(p.synced[0].line, "hi");
    }

    #[test]
    fn nothing_local_is_none() {
        let d = tempfile::tempdir().unwrap();
        let audio = d.path().join("a.mp3");
        std::fs::write(&audio, b"x").unwrap();
        assert!(resolve_local(&audio).is_none());
    }

    #[test]
    fn embedded_mp3_uslt_written_with_lofty() {
        use lofty::config::WriteOptions;
        let d = tempfile::tempdir().unwrap();
        let audio = d.path().join("t.mp3");
        assert!(ffmpeg_tone(&audio, None));
        let mut tag = Tag::new(TagType::Id3v2);
        tag.insert_text(ItemKey::UnsyncLyrics, "[00:01.00]embedded line".into());
        tag.save_to_path(&audio, WriteOptions::default()).unwrap();
        let (src, p) = resolve_local(&audio).unwrap();
        assert_eq!(src, LocalSource::Embedded);
        assert_eq!(p.synced[0].line, "embedded line");
    }

    #[test]
    fn embedded_flac_and_m4a_via_ffmpeg() {
        for ext in ["flac", "m4a"] {
            let d = tempfile::tempdir().unwrap();
            let audio = d.path().join(format!("t.{ext}"));
            assert!(ffmpeg_tone(&audio, Some("[00:01.00]embedded line")), "ffmpeg");
            let (src, p) = resolve_local(&audio).unwrap_or_else(|| panic!("{ext}: none"));
            assert_eq!(src, LocalSource::Embedded, "{ext}");
            assert_eq!(p.synced[0].line, "embedded line", "{ext}");
        }
    }

    #[test]
    fn embedded_plain_text() {
        let d = tempfile::tempdir().unwrap();
        let audio = d.path().join("t.flac");
        assert!(ffmpeg_tone(&audio, Some("just words")));
        let (_, p) = resolve_local(&audio).unwrap();
        assert_eq!(p.plain.as_deref(), Some("just words"));
    }
}
