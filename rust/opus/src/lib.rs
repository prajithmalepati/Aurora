//! Ogg Opus files, for everything in Aurora that reads sound.
//!
//! Gives what RFC 7845 says is audible: the pre-skip and the end that the last
//! page cuts off are gone, and the header's output gain is applied. Damaged
//! pages and packets are passed over.

#[cfg(feature = "test-utils")]
pub mod testing;

use opus_pure::{ChannelLayout, OggOpusReader, OggPacket, OpusDecoder, OpusHead, OpusMSDecoder};
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;

/// Opus always decodes at this rate, whatever rate the source was recorded at.
pub const RATE: u32 = 48_000;

/// Decoded and thrown away before a seek target, so that the decoder has settled.
const PRE_ROLL: u64 = 3_840;

/// Opus packs silence into almost nothing, so a small file can claim days of it.
const MAX_FRAMES: u64 = RATE as u64 * 60 * 60 * 12;

/// For each channel count, the Vorbis channel (Opus's order) at each place of
/// the WAV order that the other formats decode to.
const WAV_ORDER: [&[usize]; 8] = [
    &[0],
    &[0, 1],
    &[0, 2, 1],
    &[0, 1, 2, 3],
    &[0, 2, 1, 3, 4],
    &[0, 2, 1, 5, 3, 4],
    &[0, 2, 1, 6, 5, 3, 4],
    &[0, 2, 1, 7, 5, 6, 3, 4],
];

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("unsupported Opus stream: {0}")]
    Unsupported(&'static str),
    #[error("damaged Opus file: {0}")]
    Damaged(#[from] opus_pure::Error),
}

/// Whether the file is Ogg with Opus inside, whatever its name says.
pub fn is_opus(path: &Path) -> bool {
    // A page header, its longest table of segments, and the name in the first packet.
    let mut start = Vec::with_capacity(27 + 255 + 8);
    let read =
        File::open(path).and_then(|f| f.take(start.capacity() as u64).read_to_end(&mut start));
    read.is_ok()
        && start.starts_with(b"OggS")
        && start
            .get(26)
            .and_then(|&n| start.get(27 + usize::from(n)..))
            .is_some_and(|packet| packet.starts_with(b"OpusHead"))
}

enum Decoder {
    Single(Box<OpusDecoder>),
    Surround(Box<OpusMSDecoder>),
}

impl Decoder {
    fn new(head: &OpusHead) -> Result<Self, Error> {
        let channels = usize::from(head.channel_count);
        let gain = i32::from(head.output_gain_q8);
        if head.mapping_family == 0 {
            let mut decoder = OpusDecoder::new(RATE as i32, channels)?;
            decoder.gain_q8 = gain;
            return Ok(Self::Single(Box::new(decoder)));
        }
        let mut decoder = OpusMSDecoder::new(RATE as i32, channels, 1)?;
        decoder
            .streams_mut()
            .iter_mut()
            .for_each(|d| d.gain_q8 = gain);
        Ok(Self::Surround(Box::new(decoder)))
    }

    fn decode(&mut self, packet: &[u8], pcm: &mut [f32]) -> opus_pure::Result<usize> {
        let most = opus_pure::MAX_PACKET_SAMPLES;
        match self {
            Self::Single(d) => d.decode(packet, most, pcm),
            Self::Surround(d) => d.decode(packet, most, pcm),
        }
    }

    fn reset(&mut self) -> opus_pure::Result<()> {
        match self {
            Self::Single(d) => d.reset_state(),
            Self::Surround(d) => d.reset_state(),
        }
    }
}

/// For each channel given out, the decoder's channel that feeds it (None: silence).
fn channel_sources(head: &OpusHead) -> Result<Vec<Option<usize>>, Error> {
    let channels = usize::from(head.channel_count);
    let order = channels
        .checked_sub(1)
        .and_then(|i| WAV_ORDER.get(i))
        .ok_or(Error::Unsupported("more than eight channels"))?;
    match head.mapping_family {
        0 => Ok((0..channels).map(Some).collect()),
        1 => {
            // The decoder lays channels out the usual way; a header may list them differently.
            let usual = ChannelLayout::surround(channels, 1)?;
            if usize::from(head.stream_count) != usual.nb_streams
                || usize::from(head.coupled_count) != usual.nb_coupled_streams
            {
                return Err(Error::Unsupported("an unusual set of streams"));
            }
            Ok(order
                .iter()
                .map(|&i| {
                    let wanted = *head.channel_mapping.get(i)?;
                    usual.mapping.iter().position(|&m| m == wanted && m != 255)
                })
                .collect())
        }
        _ => Err(Error::Unsupported("channels without a stated layout")),
    }
}

/// One open file, read from the front.
pub struct OpusFile {
    reader: OggOpusReader<BufReader<File>>,
    decoder: Decoder,
    sources: Vec<Option<usize>>,
    packet: OggPacket,
    pcm: Vec<f32>,
    block: Vec<f32>,
    pre_skip: u64,
    /// Granule position of the first decoded sample.
    origin: u64,
    /// Samples passed since the start of the stream, pre-skip included.
    at: u64,
    /// Samples before this one are not given out.
    from: u64,
}

impl OpusFile {
    pub fn open(path: &Path) -> Result<Self, Error> {
        let reader = OggOpusReader::new(BufReader::new(File::open(path)?))?;
        let head = reader.head();
        let sources = channel_sources(head)?;
        let decoder = Decoder::new(head)?;
        let pre_skip = u64::from(head.pre_skip);
        let mut file = Self {
            pcm: vec![0.0; opus_pure::MAX_PACKET_SAMPLES * sources.len()],
            block: Vec::new(),
            packet: OggPacket::default(),
            reader,
            decoder,
            sources,
            pre_skip,
            origin: 0,
            at: 0,
            from: pre_skip,
        };
        file.origin = file.first_granule()?;
        Ok(file)
    }

    /// A stream cut out of a longer one does not start counting at zero.
    fn first_granule(&mut self) -> Result<u64, Error> {
        let (mut granule, mut samples) = (None, 0);
        // one page ends no more than 255 packets
        for _ in 0..256 {
            if !self.read() {
                break;
            }
            if *granule.get_or_insert(self.packet.page_granule) != self.packet.page_granule {
                break;
            }
            samples += opus_pure::packet::samples_48k(&self.packet.data).unwrap_or(0) as u64;
            if self.packet.end_of_stream {
                // In a stream of one page a low count cuts off the end instead.
                granule = None;
                break;
            }
        }
        self.reader.rewind()?;
        Ok(granule.map_or(0, |g| u64::try_from(g).unwrap_or(0).saturating_sub(samples)))
    }

    pub fn channels(&self) -> u16 {
        self.sources.len() as u16
    }

    /// The value of a comment tag, the name in any case.
    pub fn tag(&self, name: &str) -> Option<&str> {
        self.reader.tags().get(name)
    }

    /// The next packet, passing over damaged pages. False at the end.
    fn read(&mut self) -> bool {
        loop {
            match self.reader.read_packet_into(&mut self.packet) {
                Ok(more) => return more,
                Err(opus_pure::Error::Io(_)) => return false,
                // every such error has used up some of the file, so this ends
                Err(_) => {}
            }
        }
    }

    /// The next packet's place in the stream: its first sample, and the one
    /// after its last that is to be heard. None at the end of the file, and as
    /// soon as the page positions say the audio is over, whatever follows.
    fn next_span(&mut self) -> Option<(u64, u64)> {
        loop {
            if self.at >= MAX_FRAMES || !self.read() {
                return None;
            }
            let Ok(samples) = opus_pure::packet::samples_48k(&self.packet.data) else {
                continue;
            };
            let start = self.at;
            self.at += samples as u64;
            let limit = u64::try_from(self.packet.page_granule)
                .map_or(u64::MAX, |g| g.saturating_sub(self.origin));
            if limit <= start {
                return None;
            }
            return Some((start, self.at.min(limit)));
        }
    }

    /// Frames of audio from start to end, found by reading the file without
    /// decoding it: no further than its end, its size, or twelve hours.
    pub fn count_frames(mut self) -> Result<u64, Error> {
        let mut end = 0;
        while let Some((_, last)) = self.next_span() {
            end = end.max(last);
        }
        if self.at >= MAX_FRAMES {
            return Err(Error::Unsupported("longer than twelve hours"));
        }
        match end.saturating_sub(self.pre_skip) {
            0 => Err(Error::Unsupported("no audio")),
            frames => Ok(frames),
        }
    }

    /// What the next packet adds, interleaved: empty when none of it is to be
    /// heard. None at the end. One packet is decoded a call at most, so that a
    /// caller can stop at any time.
    pub fn next_block(&mut self) -> Option<&[f32]> {
        let (start, end) = loop {
            let span = self.next_span()?;
            // still before the pre-roll of a seek: only passed over
            if self.at + PRE_ROLL > self.from {
                break span;
            }
        };
        self.block.clear();
        let Ok(decoded) = self.decoder.decode(&self.packet.data, &mut self.pcm) else {
            return Some(&self.block);
        };
        let first = self.from.max(start);
        let end = end.min(start + decoded as u64);
        if first < end {
            let channels = self.sources.len();
            let frames = (first - start) as usize..(end - start) as usize;
            for frame in
                self.pcm[frames.start * channels..frames.end * channels].chunks_exact(channels)
            {
                self.block
                    .extend(self.sources.iter().map(|s| s.map_or(0.0, |i| frame[i])));
            }
        }
        Some(&self.block)
    }

    /// Make the next block start at `frame`.
    pub fn seek(&mut self, frame: u64) -> Result<(), Error> {
        let from = self.pre_skip.saturating_add(frame);
        if self.at + PRE_ROLL > from {
            self.reader.rewind()?;
            self.at = 0;
        }
        self.decoder.reset()?;
        self.from = from;
        Ok(())
    }
}
