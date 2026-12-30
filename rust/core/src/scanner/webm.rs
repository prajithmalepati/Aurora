//! The Opus track of a WebM file, read once from its beginning, so that it can be one that is still on its way.
//!
//! symphonia has a reader too, but that one reserves whatever memory a damaged file asks for, which ends the program.

use symphonia::core::codecs::{CODEC_TYPE_OPUS, CodecParameters};
use symphonia::core::errors::{Result, SeekErrorKind, decode_error, seek_error, unsupported_error};
use symphonia::core::formats::{Cue, FormatOptions, FormatReader, Packet, SeekMode, SeekTo, SeekedTo, Track};
use symphonia::core::io::{BufReader, MediaSourceStream, ReadBytes};
use symphonia::core::meta::{Metadata, MetadataLog};
use symphonia::core::probe::{Descriptor, Instantiate, QueryDescriptor};
use symphonia::core::support_format;

const SEGMENT: u32 = 0x1853_8067;
const TRACKS: u32 = 0x1654_AE6B;
const TRACK: u32 = 0xAE;
const TRACK_NUMBER: u32 = 0xD7;
const CODEC: u32 = 0x86;
const CODEC_HEAD: u32 = 0x63A2;
const CLUSTER: u32 = 0x1F43_B675;
const GROUP: u32 = 0xA0;
const BLOCK: u32 = 0xA1;
const SIMPLE_BLOCK: u32 = 0xA3;

/// The largest Opus packet has some 61 KB.
const LARGEST: u64 = 64 * 1024;

pub(super) struct WebmReader {
    source: MediaSourceStream,
    track: Track,
    metadata: MetadataLog,
}

/// A number as WebM writes it: the zeros it begins with say how many bytes follow.
fn number(source: &mut impl ReadBytes) -> Result<u64> {
    let first = source.read_byte()?;
    let more = first.leading_zeros();
    if more > 7 {
        return decode_error("webm: not a number");
    }
    (0..more).try_fold(u64::from(first) & (0x7F >> more), |all, _| Ok(all << 8 | u64::from(source.read_byte()?)))
}

/// What comes next, and how many bytes of it. Of what holds others only this is read: those inside come next then.
fn element(source: &mut impl ReadBytes) -> Result<(u32, u64)> {
    let first = source.read_byte()?;
    let more = first.leading_zeros();
    if more > 3 {
        return decode_error("webm: not an element");
    }
    let id = (0..more).try_fold(u32::from(first), |id, _| Ok::<_, std::io::Error>(id << 8 | u32::from(source.read_byte()?)))?;
    Ok((id, number(source)?))
}

fn content(source: &mut impl ReadBytes, size: u64) -> Result<Box<[u8]>> {
    if size > LARGEST {
        return decode_error("webm: too large");
    }
    Ok(source.read_boxed_slice_exact(size as usize)?)
}

impl FormatReader for WebmReader {
    fn try_new(mut source: MediaSourceStream, _: &FormatOptions) -> Result<Self> {
        let (mut id, mut opus, mut head) = (None, false, None);
        loop {
            match element(&mut source)? {
                (SEGMENT | TRACKS, _) => {}
                (TRACK, _) => (id, opus, head) = (None, false, None),
                (TRACK_NUMBER, size) => id = Some(content(&mut source, size)?.iter().fold(0, |id, b| id << 8 | u32::from(*b))),
                (CODEC, size) => opus = *content(&mut source, size)? == *b"A_OPUS",
                (CODEC_HEAD, size) => head = Some(content(&mut source, size)?),
                (CLUSTER, _) => return unsupported_error("webm: no Opus in it"),
                (_, size) => source.ignore_bytes(size)?,
            }
            if let (Some(id), true, Some(head)) = (id, opus, &head) {
                let mut params = CodecParameters::new();
                params.for_codec(CODEC_TYPE_OPUS).with_sample_rate(super::opus::RATE).with_extra_data(head.clone());
                return Ok(Self { source, track: Track::new(id, params), metadata: MetadataLog::default() });
            }
        }
    }

    fn next_packet(&mut self) -> Result<Packet> {
        loop {
            match element(&mut self.source)? {
                (SEGMENT | CLUSTER | GROUP, _) => {}
                (BLOCK | SIMPLE_BLOCK, size) => {
                    // the track, two bytes of time, a byte that says whether it is one packet
                    let block = content(&mut self.source, size)?;
                    let mut reader = BufReader::new(&block);
                    let track = number(&mut reader)?;
                    reader.ignore_bytes(2)?;
                    let one = reader.read_byte()? & 0b110 == 0;
                    if track == u64::from(self.track.id) && one {
                        return Ok(Packet::new_from_slice(self.track.id, 0, 0, &block[reader.pos() as usize..]));
                    }
                }
                (_, size) => self.source.ignore_bytes(size)?,
            }
        }
    }

    fn tracks(&self) -> &[Track] {
        std::slice::from_ref(&self.track)
    }

    fn cues(&self) -> &[Cue] {
        &[]
    }

    fn metadata(&mut self) -> Metadata<'_> {
        self.metadata.metadata()
    }

    fn seek(&mut self, _: SeekMode, _: SeekTo) -> Result<SeekedTo> {
        seek_error(SeekErrorKind::Unseekable)
    }

    fn into_inner(self: Box<Self>) -> MediaSourceStream {
        self.source
    }
}

impl QueryDescriptor for WebmReader {
    fn query() -> &'static [Descriptor] {
        &[support_format!("webm", "WebM", &["webm"], &["audio/webm"], &[b"\x1A\x45\xDF\xA3"])]
    }

    fn score(_: &[u8]) -> u8 {
        255
    }
}
