//! Local lyrics sources: a `.lrc` file beside the audio file and embedded tags.

use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use lofty::config::{ParseOptions, ParsingMode};
use lofty::id3::v2::{Frame, FrameFlags, SyncTextContentType, SynchronizedTextFrame, TimestampFormat};
use lofty::mpeg::MpegFile;
use lofty::prelude::*;
use lofty::probe::Probe;
use lofty::tag::{ItemKey, Tag, TagType};
use regex::Regex;

use super::lrc::{parse_lrc, ParsedLrc, SyncedLine};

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
/// (c)lyr atom. SYLT frames are read by `read_sylt`.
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

fn page_head_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\d+ Contributors?.*?Lyrics(?:.*Read More)?[\s\u{200b}]*").expect("a fixed pattern"))
}

fn page_end_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?:You might also like)?\d*Embed$").expect("a fixed pattern"))
}

fn page_between_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?m)^(?:See .+ LiveGet tickets as low as \$\d+)?You might also like").expect("a fixed pattern"))
}

/// Many files carry words copied from a page of genius.com, together with what stood around them there: "13
/// ContributorsTranslations… Lyrics" before the first line, "You might also like" before a verse, "7Embed" after the
/// last word. Only what is shown goes without it: the file stays as it is.
fn without_page(text: &str) -> Cow<'_, str> {
    let text = text.trim();
    let words = page_head_re().replace(text, "");
    if words.len() == text.len() {
        return text.into();
    }
    let words = page_end_re().replace(&words, "");
    page_between_re().replace_all(&words, "\n").into_owned().into()
}

fn non_empty(p: ParsedLrc) -> Option<ParsedLrc> {
    if p.synced.is_empty() && p.plain.is_none() {
        None
    } else {
        Some(p)
    }
}

/// The timed words of an MP3's SYLT frame. Times counted in MPEG frames are not read.
fn read_sylt(audio: &Path) -> Vec<SyncedLine> {
    if !audio.extension().is_some_and(|x| x.eq_ignore_ascii_case("mp3")) {
        return Vec::new();
    }
    let Some(file) = std::fs::File::open(audio)
        .ok()
        .and_then(|mut f| MpegFile::read_from(&mut f, ParseOptions::new().read_properties(false)).ok())
    else {
        return Vec::new();
    };
    file.id3v2()
        .into_iter()
        .flat_map(|tag| tag.into_iter())
        .filter_map(|frame| match frame {
            Frame::Binary(b) if b.id().as_str() == "SYLT" => {
                SynchronizedTextFrame::parse(&b.data, ParsingMode::Relaxed, FrameFlags::default()).ok()
            }
            _ => None,
        })
        .filter(|f| f.timestamp_format == TimestampFormat::MS)
        .filter(|f| matches!(f.content_type, SyncTextContentType::Lyrics | SyncTextContentType::Other))
        .map(|f| sylt_lines(&f.content))
        .find(|lines| lines.iter().any(|l| !l.line.is_empty()))
        .unwrap_or_default()
}

/// A SYLT entry is a line, unless the entries mark new lines with a line break:
/// then they are words or syllables, to be joined up to the next break.
fn sylt_lines(content: &[(u32, String)]) -> Vec<SyncedLine> {
    let breaks = |t: &str| t.starts_with(['\n', '\r']);
    let in_pieces = content.iter().any(|(_, t)| breaks(t));
    let mut lines: Vec<SyncedLine> = Vec::new();
    for (t, text) in content {
        match lines.last_mut() {
            Some(last) if in_pieces && !breaks(text) => last.line.push_str(text),
            _ => lines.push(SyncedLine { t_ms: i64::from(*t), line: text.clone() }),
        }
    }
    for l in &mut lines {
        l.line = l.line.trim().to_string();
    }
    lines.sort_by_key(|l| l.t_ms);
    lines
}

/// Resolve local lyrics for an audio file. Words with times come first (a `.lrc`
/// beside it, then its tags), then words without, in the same order.
pub fn resolve_local(audio: &Path) -> Option<(LocalSource, ParsedLrc)> {
    let beside = find_lrc(audio)
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|bytes| non_empty(parse_lrc(&without_page(&String::from_utf8_lossy(&bytes)))));
    let timed = |p: &ParsedLrc| !p.synced.is_empty();
    if beside.as_ref().is_some_and(timed) {
        return beside.map(|p| (LocalSource::LrcFile, p));
    }
    let synced = read_sylt(audio);
    if !synced.is_empty() {
        return Some((LocalSource::Embedded, ParsedLrc { synced, plain: None }));
    }
    let own = read_embedded(audio).and_then(|text| non_empty(parse_lrc(&without_page(&text))));
    match (own, beside) {
        (Some(o), _) if timed(&o) => Some((LocalSource::Embedded, o)),
        (_, Some(b)) => Some((LocalSource::LrcFile, b)),
        (own, None) => own.map(|p| (LocalSource::Embedded, p)),
    }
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

    #[test]
    fn what_stood_around_the_words_on_a_page_is_left_out() {
        let page = "13 ContributorsTranslationsEnglishRomanizationPaper Boats Lyrics\u{200b}[Verse 1]\nOne boat\n\
                    You might also like[Chorus]\nTwo boats7Embed";
        assert_eq!(without_page(page), "[Verse 1]\nOne boat\n\n[Chorus]\nTwo boats");
        let told = "1 ContributorPaper Boats Lyrics\u{201c}Paper Boats\u{201d} is about a river\u{2026} Read More\u{a0}\nOne boat\n\
                    See The Boats LiveGet tickets as low as $45You might also likeTwo boats\nYou might also likeEmbed";
        assert_eq!(without_page(told), "One boat\n\nTwo boats\n");
        assert_eq!(without_page("1 ContributorPaper Boats Lyrics1Embed"), "");
        for own in ["Lyrics\nYou might also like\nthe sea 7Embed", "13 boats\nLyrics", "Contributors Lyrics", ""] {
            assert_eq!(without_page(own), own);
        }
    }

    #[test]
    fn times_in_the_file_beat_an_lrc_without_times() {
        let d = tempfile::tempdir().unwrap();
        let audio = d.path().join("t.flac");
        assert!(ffmpeg_tone(&audio, Some("[00:01.00]timed in the file")));
        std::fs::write(d.path().join("t.lrc"), "beside, no times\n").unwrap();
        let (src, p) = resolve_local(&audio).unwrap();
        assert_eq!(src, LocalSource::Embedded);
        assert_eq!(p.synced[0].line, "timed in the file");
    }

    #[test]
    fn untimed_lrc_beats_untimed_tag() {
        let d = tempfile::tempdir().unwrap();
        let audio = d.path().join("t.flac");
        assert!(ffmpeg_tone(&audio, Some("in the file")));
        std::fs::write(d.path().join("t.lrc"), "beside\n").unwrap();
        let (src, p) = resolve_local(&audio).unwrap();
        assert_eq!(src, LocalSource::LrcFile);
        assert_eq!(p.plain.as_deref(), Some("beside"));
    }

    #[test]
    fn id3_synchronised_text_is_read() {
        use lofty::config::WriteOptions;
        use lofty::id3::v2::{BinaryFrame, FrameId, Id3v2Tag};
        use lofty::TextEncoding;
        let d = tempfile::tempdir().unwrap();
        let audio = d.path().join("t.mp3");
        assert!(ffmpeg_tone(&audio, None));
        let frame = SynchronizedTextFrame::new(
            TextEncoding::UTF8,
            *b"eng",
            TimestampFormat::MS,
            SyncTextContentType::Lyrics,
            None,
            vec![(500, "first made up line".into()), (1500, "second made up line".into())],
        );
        let mut tag = Id3v2Tag::default();
        tag.insert(Frame::Binary(BinaryFrame::new(
            FrameId::new("SYLT").unwrap(),
            frame.as_bytes(WriteOptions::default()).unwrap(),
        )));
        tag.save_to_path(&audio, WriteOptions::default()).unwrap();
        let (src, p) = resolve_local(&audio).unwrap();
        assert_eq!(src, LocalSource::Embedded);
        assert_eq!(p.synced.len(), 2);
        assert_eq!((p.synced[1].t_ms, p.synced[1].line.as_str()), (1500, "second made up line"));
    }

    #[test]
    fn synchronised_words_are_joined_up_to_the_line_break() {
        let pieces = [(100, "Pa"), (200, "per "), (300, "boats"), (900, "\ngo "), (1000, "by")]
            .map(|(t, s)| (t, s.to_string()));
        let lines = sylt_lines(&pieces);
        assert_eq!(
            lines,
            vec![
                SyncedLine { t_ms: 100, line: "Paper boats".into() },
                SyncedLine { t_ms: 900, line: "go by".into() },
            ]
        );
    }
}
