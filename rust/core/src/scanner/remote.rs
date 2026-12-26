//! The tags of a file that is not on this computer, read with the reader the
//! scanner uses, and its cover kept like a scanned one.

use std::io::{BufReader, Read, Seek, SeekFrom};

use lofty::config::ParseOptions;
use lofty::file::{AudioFile, FileType, TaggedFile, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::Accessor;

use super::{analysis, parse_artists, raw_artist, replaygain_of, tag_fields_from_tag};

/// What a file says about itself; `None` where it says nothing.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct FileTags {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub artists: Vec<String>,
    pub featured_artists: Option<Vec<String>>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub duration: Option<i64>,
    pub year: Option<i64>,
    pub genre: Option<String>,
    pub track_number: Option<i64>,
    pub disc_number: Option<i64>,
    pub isrc: Option<String>,
    pub mbid: Option<String>,
    pub bitrate: Option<i64>,
    pub sample_rate: Option<i64>,
    pub bit_depth: Option<i64>,
    /// `m4a_alac` or `m4a_aac` where the ending alone does not say.
    pub format: Option<String>,
    pub replaygain: (Option<f64>, Option<f64>, Option<f64>, Option<f64>),
    pub art: Option<Vec<u8>>,
}

fn probe<R: Read + Seek>(reader: &mut R, ext: &str, cover: bool) -> Option<TaggedFile> {
    reader.seek(SeekFrom::Start(0)).ok()?;
    let mut probe = Probe::new(BufReader::new(reader)).options(ParseOptions::new().read_cover_art(cover));
    if let Some(kind) = FileType::from_ext(ext) {
        probe = probe.set_file_type(kind);
    }
    // the content outweighs the ending
    probe.guess_file_type().ok()?.read().ok()
}

fn m4a_format<R: Read + Seek>(reader: &mut R) -> Option<String> {
    use lofty::mp4::{Mp4Codec, Mp4File};
    reader.seek(SeekFrom::Start(0)).ok()?;
    let options = ParseOptions::new().read_cover_art(false);
    let file = Mp4File::read_from(&mut BufReader::new(reader), options).ok()?;
    let alac = matches!(file.properties().codec(), Some(Mp4Codec::ALAC));
    Some(if alac { "m4a_alac" } else { "m4a_aac" }.to_string())
}

/// `ext` is the file's ending, lower case; `cover` asks for the picture inside.
/// `None` when it cannot be read as audio.
pub fn read_tags<R: Read + Seek>(reader: &mut R, ext: &str, cover: bool) -> Option<FileTags> {
    let tagged = probe(reader, ext, cover)?;
    let properties = tagged.properties();
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag());
    let some = |s: std::borrow::Cow<'_, str>| {
        let s = s.trim();
        (!s.is_empty()).then(|| s.to_string())
    };
    let (artist, artists, featured_artists) = parse_artists(&raw_artist(tag));
    let fields = tag_fields_from_tag(tag);
    let positive = |n: i64| (n > 0).then_some(n);
    Some(FileTags {
        title: tag.and_then(|t| t.title()).and_then(some),
        artist: Some(artist.trim().to_string()).filter(|a| !a.is_empty()),
        artists,
        featured_artists,
        album: tag.and_then(|t| t.album()).and_then(some),
        album_artist: fields.album_artist,
        duration: positive(properties.duration().as_secs() as i64),
        year: fields.year,
        genre: fields.genre,
        track_number: fields.track_number,
        disc_number: fields.disc_number,
        isrc: fields.isrc,
        mbid: fields.mbid,
        bitrate: properties.audio_bitrate().or_else(|| properties.overall_bitrate()).map(i64::from),
        sample_rate: properties.sample_rate().map(i64::from),
        bit_depth: properties.bit_depth().map(i64::from),
        replaygain: replaygain_of(tag),
        art: tag.and_then(|t| t.pictures().first().map(|p| p.data().to_vec())),
        format: if ext == "m4a" { m4a_format(reader) } else { None },
    })
}

/// A cover saved among the album art, with what the scanner takes from it.
#[derive(Debug, Clone)]
pub struct Art {
    pub file: String,
    pub color: Option<String>,
    pub color_2: Option<String>,
    pub thumb: Option<Vec<u8>>,
    pub region: (i64, i64, i64, i64),
}

/// Keeps a PNG or JPEG; anything else is no cover.
pub fn keep_art(bytes: &[u8]) -> Option<Art> {
    if !bytes.starts_with(&[0x89, b'P', b'N', b'G']) && !bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return None;
    }
    let file = super::db::save_art(Some(bytes))?;
    let (color, color_2) = analysis::extract_dominant_colors(bytes);
    let (thumb, x, y, w, h) = analysis::extract_bright_region(bytes);
    Some(Art { file, color, color_2, thumb, region: (x, y, w, h) })
}
