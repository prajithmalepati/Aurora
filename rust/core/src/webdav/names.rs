//! What a file's path says, until its tags are read: `Artist/Album/01 - Title.flac`.

use std::sync::LazyLock;

use regex::Regex;

use super::listing::readable;
use crate::scanner::db::SUPPORTED_EXTENSIONS;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Named {
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub track_number: Option<i64>,
    /// The ending, lower case, without the dot.
    pub format: String,
}

/// A track number is followed by a mark, or starts with a zero: `99 Luftballons`
/// is a title.
static NUMBERED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:(\d{1,3})(?:\s*-\s+|[.)]\s+|_)|(0\d)(?:\s*[-._)]\s*|\s+))(\S.*)$")
        .expect("a fixed pattern")
});

/// `None` for anything but audio, told by the ending.
pub fn from_path(path: &str) -> Option<Named> {
    let mut parts = readable(path);
    let file = parts.pop()?;
    let (stem, ext) = file.rsplit_once('.')?;
    let format = ext.to_lowercase();
    if stem.is_empty() || !SUPPORTED_EXTENSIONS.iter().any(|e| e[1..] == format) {
        return None;
    }
    let (track_number, title) = match NUMBERED.captures(stem) {
        Some(c) => (c.get(1).or_else(|| c.get(2)).and_then(|n| n.as_str().parse().ok()), c[3].to_string()),
        None => (None, stem.to_string()),
    };
    let album = parts.pop();
    let artist = parts.pop().unwrap_or_else(|| "Unknown Artist".into());
    Some(Named { title, artist, album, track_number, format })
}

/// How much a picture's name says it is the folder's cover; smaller is more.
pub fn cover_rank(name: &str) -> Option<u8> {
    let name = name.to_lowercase();
    let (stem, ext) = name.rsplit_once('.')?;
    if !matches!(ext, "jpg" | "jpeg" | "png") {
        return None;
    }
    ["cover", "folder", "front"].iter().position(|s| *s == stem).map(|i| i as u8)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn named(path: &str) -> (String, String, Option<String>, Option<i64>) {
        let n = from_path(path).unwrap();
        (n.title, n.artist, n.album, n.track_number)
    }

    #[test]
    fn a_path_gives_title_album_and_artist() {
        let full = named("The%20Band/First%20Album/01%20-%20Opening.FLAC");
        assert_eq!(full, ("Opening".into(), "The Band".into(), Some("First Album".into()), Some(1)));
        for (file, title, track) in [
            ("7.%20Seven.mp3", "Seven", Some(7)),
            ("03%20Three.mp3", "Three", Some(3)),
            ("12_Twelve.ogg", "Twelve", Some(12)),
            ("99%20Luftballons.mp3", "99 Luftballons", None),
            ("1979.mp3", "1979", None),
            ("7%20Rings.m4a", "7 Rings", None),
        ] {
            assert_eq!(named(file), (title.into(), "Unknown Artist".into(), None, track), "{file}");
        }
        assert_eq!(named("Album/x.mp3").2.as_deref(), Some("Album"));
    }

    #[test]
    fn only_audio_and_only_covers_count() {
        for path in ["a.jpg", "a.nfo", "noending", ".mp3", "a.mp3.part"] {
            assert!(from_path(path).is_none(), "{path}");
        }
        assert_eq!(cover_rank("Cover.JPG"), Some(0));
        assert_eq!(cover_rank("folder.png"), Some(1));
        assert_eq!(cover_rank("front.jpeg"), Some(2));
        assert_eq!(cover_rank("back.jpg"), None);
        assert_eq!(cover_rank("cover.gif"), None);
    }
}
