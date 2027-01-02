//! Ogg Opus for the engine: rodio decodes through symphonia, which has no decoder for it.
//!
//! Gives what RFC 7845 says is audible: the pre-skip and the end that the last page cuts off are
//! gone, and the header's output gain is applied. Damaged pages and packets are passed over.

use crate::AudioError;
use crate::probe::TrackInfo;
use opus_pure::{ChannelLayout, MAX_PACKET_SAMPLES, OggOpusReader, OggPacket, OpusDecoder, OpusHead, OpusMSDecoder};
use rodio::source::SeekError;
use rodio::{ChannelCount, SampleRate, Source};
use std::io::{self, Read, Seek, SeekFrom};
use std::num::NonZero;
use std::sync::Arc;
use std::time::Duration;

/// Opus always decodes at this rate, whatever rate the source was recorded at.
const RATE: SampleRate = NonZero::new(48_000).unwrap();

/// Decoded and thrown away before a seek target, so that the decoder has settled.
const PRE_ROLL: u64 = 3_840;

/// Opus packs silence into almost nothing, so a small file can claim days of it.
const MAX_FRAMES: u64 = RATE.get() as u64 * 60 * 60 * 12;

/// For each channel count, the Vorbis channel (Opus's order) at each place of the WAV order that
/// the other formats decode to and [`crate::mixdown`] expects.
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

fn damaged(e: impl std::fmt::Display) -> AudioError {
    AudioError::Decode(format!("damaged Opus file: {e}"))
}

fn unsupported(what: &str) -> AudioError {
    AudioError::Unsupported(format!("Opus with {what}"))
}

/// Whether it is Ogg with Opus inside, whatever the file's name says. It is at its start again
/// afterwards.
pub(crate) fn is_opus(file: &mut (impl Read + Seek)) -> io::Result<bool> {
    // A page header, its longest table of segments, and the name in the first packet.
    let mut start = Vec::with_capacity(27 + 255 + 8);
    file.by_ref().take(start.capacity() as u64).read_to_end(&mut start)?;
    file.seek(SeekFrom::Start(0))?;
    let packet = start.get(26).and_then(|&segments| start.get(27 + usize::from(segments)..));
    Ok(start.starts_with(b"OggS") && packet.is_some_and(|packet| packet.starts_with(b"OpusHead")))
}

/// What there is to know about the file. It is read to its end, and not decoded.
pub(crate) fn probe(file: impl Read + Seek) -> Result<TrackInfo, AudioError> {
    let song = OpusSource::open(file)?;
    let channels = song.channels.get();
    Ok(TrackInfo {
        codec: "opus".into(),
        sample_rate: RATE.get(),
        bit_depth: None,
        channels,
        duration_secs: song.count_frames()? as f64 / f64::from(RATE.get()),
    })
}

enum Decoder {
    Single(Box<OpusDecoder>),
    Surround(Box<OpusMSDecoder>),
}

impl Decoder {
    fn new(head: &OpusHead) -> opus_pure::Result<Self> {
        let (rate, channels) = (RATE.get() as i32, usize::from(head.channel_count));
        let gain = i32::from(head.output_gain_q8);
        if head.mapping_family == 0 {
            let mut decoder = OpusDecoder::new(rate, channels)?;
            decoder.gain_q8 = gain;
            return Ok(Self::Single(Box::new(decoder)));
        }
        let mut decoder = OpusMSDecoder::new(rate, channels, 1)?;
        decoder.streams_mut().iter_mut().for_each(|d| d.gain_q8 = gain);
        Ok(Self::Surround(Box::new(decoder)))
    }

    fn decode(&mut self, packet: &[u8], pcm: &mut [f32]) -> opus_pure::Result<usize> {
        match self {
            Self::Single(d) => d.decode(packet, MAX_PACKET_SAMPLES, pcm),
            Self::Surround(d) => d.decode(packet, MAX_PACKET_SAMPLES, pcm),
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
fn channel_sources(head: &OpusHead) -> Result<Vec<Option<usize>>, AudioError> {
    let channels = usize::from(head.channel_count);
    let order = channels.checked_sub(1).and_then(|i| WAV_ORDER.get(i));
    let order = order.ok_or_else(|| unsupported("more than eight channels"))?;
    match head.mapping_family {
        0 => Ok((0..channels).map(Some).collect()),
        1 => {
            // The decoder lays channels out the usual way; a header may list them differently.
            let usual = ChannelLayout::surround(channels, 1).map_err(damaged)?;
            if usize::from(head.stream_count) != usual.nb_streams
                || usize::from(head.coupled_count) != usual.nb_coupled_streams
            {
                return Err(unsupported("an unusual set of streams"));
            }
            let source = |&i: &usize| {
                let wanted = *head.channel_mapping.get(i)?;
                usual.mapping.iter().position(|&m| m == wanted && m != 255)
            };
            Ok(order.iter().map(source).collect())
        }
        _ => Err(unsupported("channels without a stated layout")),
    }
}

/// One open song, read from the front.
pub(crate) struct OpusSource<R: Read> {
    reader: OggOpusReader<R>,
    decoder: Decoder,
    channels: ChannelCount,
    sources: Vec<Option<usize>>,
    packet: OggPacket,
    pcm: Vec<f32>,
    /// What the last packet added, interleaved, and how much of it was handed out.
    block: Vec<f32>,
    out: usize,
    pre_skip: u64,
    /// Granule position of the first decoded sample.
    origin: u64,
    /// Samples passed since the start of the stream, pre-skip included.
    at: u64,
    /// Samples before this one are not given out.
    from: u64,
}

impl<R: Read + Seek> OpusSource<R> {
    pub(crate) fn open(file: R) -> Result<Self, AudioError> {
        let reader = OggOpusReader::new(file).map_err(damaged)?;
        let head = reader.head();
        let sources = channel_sources(head)?;
        let pre_skip = u64::from(head.pre_skip);
        let mut song = Self {
            channels: NonZero::new(sources.len() as u16).ok_or_else(|| unsupported("no channels"))?,
            decoder: Decoder::new(head).map_err(damaged)?,
            pcm: vec![0.0; MAX_PACKET_SAMPLES * sources.len()],
            block: Vec::new(),
            out: 0,
            packet: OggPacket::default(),
            reader,
            sources,
            pre_skip,
            origin: 0,
            at: 0,
            from: pre_skip,
        };
        song.origin = song.first_granule().map_err(damaged)?;
        Ok(song)
    }

    /// A stream cut out of a longer one does not start counting at zero.
    fn first_granule(&mut self) -> opus_pure::Result<u64> {
        let (mut granule, mut samples) = (None, 0);
        // one page ends no more than 255 packets
        for _ in 0..256 {
            if !self.read() || *granule.get_or_insert(self.packet.page_granule) != self.packet.page_granule {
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

    /// The next packet's place in the stream: its first sample, and the one after its last that is
    /// to be heard. None at the end of the file, and as soon as the page positions say the audio
    /// is over, whatever follows.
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
            let limit = u64::try_from(self.packet.page_granule).map_or(u64::MAX, |g| g.saturating_sub(self.origin));
            return (limit > start).then(|| (start, self.at.min(limit)));
        }
    }

    /// Frames of audio from start to end, found by reading the file without decoding it: no
    /// further than its end, its size, or twelve hours.
    fn count_frames(mut self) -> Result<u64, AudioError> {
        let mut end = 0;
        while let Some((_, last)) = self.next_span() {
            end = end.max(last);
        }
        if self.at >= MAX_FRAMES {
            return Err(unsupported("more than twelve hours"));
        }
        match end.saturating_sub(self.pre_skip) {
            0 => Err(AudioError::Decode("file contains no audio".into())),
            frames => Ok(frames),
        }
    }

    /// Fills the block with what the next packet adds, which may be nothing. None at the end.
    fn next_block(&mut self) -> Option<()> {
        self.block.clear();
        self.out = 0;
        let (start, end) = loop {
            let span = self.next_span()?;
            // still before the pre-roll of a seek: only passed over
            if self.at + PRE_ROLL > self.from {
                break span;
            }
        };
        let Ok(decoded) = self.decoder.decode(&self.packet.data, &mut self.pcm) else {
            return Some(());
        };
        let first = self.from.max(start);
        let end = end.min(start + decoded as u64);
        if first < end {
            let channels = self.sources.len();
            let heard = (first - start) as usize * channels..(end - start) as usize * channels;
            for frame in self.pcm[heard].chunks_exact(channels) {
                self.block.extend(self.sources.iter().map(|s| s.map_or(0.0, |i| frame[i])));
            }
        }
        Some(())
    }

    /// Makes the next block start at `frame`.
    fn go_to(&mut self, frame: u64) -> opus_pure::Result<()> {
        let from = self.pre_skip.saturating_add(frame);
        if self.at + PRE_ROLL > from {
            self.reader.rewind()?;
            self.at = 0;
        }
        self.decoder.reset()?;
        self.from = from;
        self.block.clear();
        self.out = 0;
        Ok(())
    }
}

impl<R: Read + Seek> Iterator for OpusSource<R> {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        while self.out == self.block.len() {
            self.next_block()?;
        }
        self.out += 1;
        self.block.get(self.out - 1).copied()
    }
}

impl<R: Read + Seek> Source for OpusSource<R> {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> ChannelCount {
        self.channels
    }
    fn sample_rate(&self) -> SampleRate {
        RATE
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
    /// Rounds down, as the other decoders do.
    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
        let frame = (pos.as_secs_f64() * f64::from(RATE.get())) as u64;
        self.go_to(frame).map_err(|e| SeekError::Other(Arc::new(e)))
    }
}
