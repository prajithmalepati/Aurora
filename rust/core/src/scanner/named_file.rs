//! A song's file as other players know it: with its title, artist, album and cover in it. The sound stays as it is.

use std::io::{Cursor, Seek, Write};

use lofty::config::WriteOptions;
use lofty::file::TaggedFileExt;
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::probe::Probe;
use lofty::tag::{ItemKey, Tag, TagExt};
use symphonia::core::errors::Error;
use symphonia::core::formats::{FormatOptions, FormatReader};
use symphonia::core::io::MediaSourceStream;

use super::webm::WebmReader;

/// What is written into the file. Only the title is always known.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Words {
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub year: Option<i64>,
    pub track: Option<i64>,
    pub disc: Option<i64>,
    pub isrc: Option<String>,
}

impl Words {
    /// "Artist - Title", as every disk takes it, without an ending.
    pub fn file_name(&self) -> String {
        let whole = match &self.artist {
            Some(artist) => format!("{artist} - {}", self.title),
            None => self.title.clone(),
        };
        let mut name = String::new();
        for c in whole.chars() {
            let c = if c.is_control() || r#"<>:"/\|?*"#.contains(c) { '_' } else { c };
            // the longest name a disk takes has 255 bytes; an ending and a number go behind this one
            if name.len() + c.len_utf8() > 200 {
                break;
            }
            name.push(c);
        }
        // a dot at the beginning hides a file, and Windows takes none at the end
        let name = name.trim().trim_matches('.').trim();
        let device = name.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
        let numbered = device.strip_prefix("COM").or_else(|| device.strip_prefix("LPT"));
        if name.is_empty() || ["CON", "PRN", "AUX", "NUL"].contains(&device.as_str()) || numbered.is_some_and(|n| n.chars().count() == 1) {
            return format!("_{name}");
        }
        name.to_string()
    }
}

/// The ending and the bytes of the file. WebM, which hardly a player of music opens, becomes Ogg around the same Opus.
/// None where the sound is in no format Aurora can write words into.
pub fn named_file(sound: &[u8], words: &Words, cover: Option<Vec<u8>>) -> Option<(&'static str, Vec<u8>)> {
    let webm = sound.starts_with(b"\x1A\x45\xDF\xA3");
    let sound = if webm { ogg_of(sound)? } else { sound.to_vec() };
    let mut file = Cursor::new(sound);
    let ending = match file.get_ref().as_slice() {
        [b'O', b'g', b'g', b'S', ..] => if webm { "opus" } else { "ogg" },
        [_, _, _, _, b'f', b't', b'y', b'p', ..] => "m4a",
        [b'I', b'D', b'3', ..] | [0xFF, ..] => "mp3",
        _ => return None,
    };
    write_words(&mut file, words, cover)?;
    Some((ending, file.into_inner()))
}

fn write_words(file: &mut Cursor<Vec<u8>>, words: &Words, cover: Option<Vec<u8>>) -> Option<()> {
    let kind = Probe::new(&mut *file).guess_file_type().ok()?.read().ok()?.primary_tag_type();
    let mut tag = Tag::new(kind);
    let number = |n: Option<i64>| n.filter(|n| *n > 0).map(|n| n.to_string());
    for (key, text) in [
        (ItemKey::TrackTitle, Some(words.title.clone())),
        (ItemKey::TrackArtist, words.artist.clone()),
        (ItemKey::AlbumTitle, words.album.clone()),
        (ItemKey::AlbumArtist, words.album_artist.clone()),
        (ItemKey::RecordingDate, number(words.year)),
        (ItemKey::TrackNumber, number(words.track)),
        (ItemKey::DiscNumber, number(words.disc)),
        (ItemKey::Isrc, words.isrc.clone()),
    ] {
        if let Some(text) = text.filter(|text| !text.trim().is_empty()) {
            tag.insert_text(key, text);
        }
    }
    if let Some(cover) = cover {
        tag.push_picture(Picture::unchecked(cover).pic_type(PictureType::CoverFront).mime_type(MimeType::Jpeg).build());
    }
    file.rewind().ok()?;
    tag.save_to(file, WriteOptions::default()).ok()
}

// ── Opus from WebM to Ogg (RFC 7845) ─────────────────────────────────

/// Packets of 20 ms in a page: a second, as most writers have it.
const IN_A_PAGE: usize = 50;
const FIRST: u8 = 2;
const LAST: u8 = 4;

fn ogg_of(webm: &[u8]) -> Option<Vec<u8>> {
    let source = MediaSourceStream::new(Box::new(Cursor::new(webm.to_vec())), Default::default());
    let mut reader = WebmReader::try_new(source, &FormatOptions::default()).ok()?;
    let head = reader.tracks().first()?.codec_params.extra_data.clone()?;
    let mut ogg = Ogg { out: Vec::with_capacity(webm.len() + webm.len() / 50), pages: 0 };
    ogg.page(FIRST, 0, &[&head])?;
    // no words yet, only who wrote it
    ogg.page(0, 0, &[b"OpusTags\x06\0\0\0Aurora\0\0\0\0"])?;
    let mut packets = Vec::new();
    loop {
        match reader.next_packet() {
            Ok(packet) => packets.push(packet.data),
            Err(Error::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(_) => return None,
        }
    }
    let (mut from, mut played) = (0, 0);
    while from < packets.len() {
        let mut room: usize = 255;
        let fitting = packets[from..].iter().take(IN_A_PAGE).take_while(|packet| {
            let left = room.checked_sub(packet.len() / 255 + 1);
            room = left.unwrap_or_default();
            left.is_some()
        });
        let page: Vec<&[u8]> = fitting.map(|packet| &**packet).collect();
        from += page.len().max(1);
        played += page.iter().map(|packet| samples(packet)).sum::<Option<u64>>()?;
        ogg.page(if from == packets.len() { LAST } else { 0 }, played, &page)?;
    }
    (!packets.is_empty()).then_some(ogg.out)
}

/// How many samples a packet holds at 48 kHz, from its first byte or two (RFC 6716, 3.1).
fn samples(packet: &[u8]) -> Option<u64> {
    let first = *packet.first()?;
    let kind = usize::from(first >> 3);
    let one = match kind {
        0..12 => [480, 960, 1920, 2880][kind % 4],
        12..16 => [480, 960][kind % 2],
        _ => [120, 240, 480, 960][kind % 4],
    };
    let frames = match first & 3 {
        0 => 1,
        1 | 2 => 2,
        _ => u64::from(packet.get(1)? & 0x3F),
    };
    Some(one * frames)
}

struct Ogg {
    out: Vec<u8>,
    pages: u32,
}

impl Ogg {
    /// None where a packet is larger than a page.
    fn page(&mut self, flags: u8, played: u64, packets: &[&[u8]]) -> Option<()> {
        let mut lengths = Vec::new();
        for packet in packets {
            lengths.extend(std::iter::repeat_n(255, packet.len() / 255));
            lengths.push((packet.len() % 255) as u8);
        }
        let count = u8::try_from(lengths.len()).ok().filter(|n| *n > 0)?;
        let start = self.out.len();
        self.out.extend(b"OggS\0");
        self.out.push(flags);
        self.out.extend(played.to_le_bytes());
        // one stream in the file, of any number
        self.out.extend(1_u32.to_le_bytes());
        self.out.extend(self.pages.to_le_bytes());
        self.out.extend([0; 4]);
        self.out.push(count);
        self.out.extend(lengths);
        for packet in packets {
            self.out.extend(*packet);
        }
        let sum = checksum(&self.out[start..]).to_le_bytes();
        (&mut self.out[start + 22..start + 26]).write_all(&sum).ok()?;
        self.pages += 1;
        Some(())
    }
}

fn checksum(page: &[u8]) -> u32 {
    page.iter().fold(0, |sum, byte| {
        (0..8).fold(sum ^ u32::from(*byte) << 24, |sum, _| if sum >> 31 == 1 { sum << 1 ^ 0x04C1_1DB7 } else { sum << 1 })
    })
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::process::Command;

    use super::*;

    fn ffmpeg(args: &[&str]) -> Vec<u8> {
        let out = Command::new("ffmpeg").args(["-v", "error", "-y"]).args(args).output().unwrap();
        assert!(out.status.success() && out.stderr.is_empty(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
        out.stdout
    }

    fn words() -> Words {
        Words {
            title: "Paper Boats".into(),
            artist: Some("Mira Vale".into()),
            album: Some("Harbor".into()),
            album_artist: Some("Mira Vale & Friends".into()),
            year: Some(1994),
            track: Some(3),
            disc: Some(1),
            isrc: Some("USABC9400003".into()),
        }
    }

    fn cover() -> Vec<u8> {
        let mut jpeg = Cursor::new(Vec::new());
        image::RgbImage::from_pixel(64, 64, image::Rgb([200, 80, 40])).write_to(&mut jpeg, image::ImageFormat::Jpeg).unwrap();
        jpeg.into_inner()
    }

    /// The samples of a file as ffmpeg plays it.
    fn heard(file: &Path) -> Vec<u8> {
        ffmpeg(&["-i", file.to_str().unwrap(), "-map", "0:a", "-f", "s16le", "-ac", "2", "-ar", "48000", "-"])
    }

    #[test]
    fn the_sound_stays_and_the_words_are_in_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let song = "sine=frequency=440:duration=12:sample_rate=48000";
        let (webm, dash) = (["-c:a", "libopus", "-b:a", "128k", "-f", "webm"], ["-c:a", "aac", "-b:a", "128k", "-movflags", "+dash+frag_keyframe+empty_moov"]);
        let speech = ["-c:a", "libopus", "-b:a", "20k", "-application", "voip", "-frame_duration", "60", "-f", "webm"];
        let cases: [(&str, &[&str], &str); 5] = [
            ("as YouTube has it.webm", &webm, "opus"),
            ("speech.webm", &speech, "opus"),
            ("as YouTube has it.m4a", &dash, "m4a"),
            ("plain.m4a", &["-c:a", "aac"], "m4a"),
            ("a.mp3", &["-c:a", "libmp3lame"], "mp3"),
        ];
        for (name, how, ending) in cases {
            let path = dir.path().join(name);
            ffmpeg(&[&["-f", "lavfi", "-i", song], how, &[path.to_str().unwrap()]].concat());
            let (is, file) = named_file(&std::fs::read(&path).unwrap(), &words(), Some(cover())).unwrap_or_else(|| panic!("{name}"));
            assert_eq!(is, ending, "{name}");
            let made = dir.path().join(format!("made.{ending}"));
            std::fs::write(&made, &file).unwrap();
            let (was, now) = (heard(&path), heard(&made));
            // a container may say that the last packet is not played to its end
            let same = was.len().min(now.len());
            assert!(same > 11 * 48_000 * 4 && was.len().abs_diff(now.len()) < 4 * 2880, "{name}: {} and {}", was.len(), now.len());
            let samples = |sound: &[u8]| sound[..same].chunks_exact(2).map(|s| i32::from(i16::from_le_bytes([s[0], s[1]]))).collect::<Vec<_>>();
            let (was, now) = (samples(&was), samples(&now));
            let most = was.iter().zip(&now).map(|(a, b)| (a - b).abs()).max().unwrap_or_default();
            let first = was.iter().zip(&now).position(|(a, b)| a != b);
            let apart = (-4000i32..4000).step_by(2).min_by_key(|by| (20_000..30_000).map(|i| i64::from((was[i as usize] - now[(i + by) as usize]).abs())).sum::<i64>());
            assert!(most == 0, "{name}: it sounds different, by up to {most} from sample {first:?} on, best alike when {apart:?} apart");

            let read = lofty::read_from_path(&made).unwrap();
            let tag = read.primary_tag().unwrap();
            let all = [ItemKey::TrackTitle, ItemKey::TrackArtist, ItemKey::AlbumTitle, ItemKey::AlbumArtist, ItemKey::RecordingDate, ItemKey::Isrc];
            let text = all.map(|key| tag.get_string(key).unwrap_or_default().to_string());
            assert_eq!(text, ["Paper Boats", "Mira Vale", "Harbor", "Mira Vale & Friends", "1994", "USABC9400003"], "{name}");
            assert_eq!(tag.pictures()[0].data(), cover(), "{name}");
        }
    }

    #[test]
    fn what_is_no_sound_gets_no_words() {
        for junk in [&b"nothing"[..], b"", b"\x1A\x45\xDF\xA3nothing", b"\0\0\0\x08ftyp"] {
            assert_eq!(named_file(junk, &words(), None), None);
        }
    }

    #[test]
    fn every_disk_takes_the_name() {
        let name = |artist: &str, title: &str| {
            Words { title: title.into(), artist: (!artist.is_empty()).then(|| artist.into()), ..Words::default() }.file_name()
        };
        assert_eq!(name("Mira Vale", "Paper Boats"), "Mira Vale - Paper Boats");
        assert_eq!(name("AC/DC", "What? \"Who\": a\\b"), "AC_DC - What_ _Who__ a_b");
        assert_eq!(name("", "../../evil"), "_.._evil");
        assert_eq!(name("", "..."), "_");
        assert_eq!(name("", "con"), "_con");
        assert_eq!(name("", "Com1.live"), "_Com1.live");
        assert_eq!(name("", "Comet"), "Comet");
        assert_eq!(name("Ilaiyaraaja", "మనసు"), "Ilaiyaraaja - మనసు");
        assert!(name("క".repeat(200).as_str(), "x").len() <= 200);
    }
}
