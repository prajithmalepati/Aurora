use crate::{AudioError, validate_audio_path};
use std::fs::File;
use std::io::BufReader;
use std::path::Path;
use symphonia::core::audio::{Channels, SignalSpec};
use symphonia::core::codecs::{CodecParameters, DecoderOptions};
use symphonia::core::formats::{FormatOptions, FormatReader};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

/// What the container says about the default audio track.
#[derive(Debug, Clone, PartialEq)]
pub struct TrackInfo {
    pub codec: String,
    pub sample_rate: u32,
    pub bit_depth: Option<u32>,
    pub channels: u16,
    /// Always > 0 for a successfully probed file.
    pub duration_secs: f64,
}

fn open(path: &Path, file: File) -> Result<Box<dyn FormatReader>, AudioError> {
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    Ok(symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(map_err)?
        .format)
}

/// Decodes up to the first packet of the track that can be: what it holds, and the length of the
/// packets read.
fn first_sound(
    format: &mut dyn FormatReader,
    id: u32,
    params: &CodecParameters,
) -> Result<(Option<SignalSpec>, u64), AudioError> {
    let mut decoder = symphonia::default::get_codecs()
        .make(params, &DecoderOptions::default())
        .map_err(map_err)?;
    let mut frames = 0u64;
    while let Ok(packet) = format.next_packet() {
        if packet.track_id() != id {
            continue;
        }
        frames += packet.dur;
        if let Ok(buf) = decoder.decode(&packet) {
            return Ok((Some(*buf.spec()), frames));
        }
    }
    Ok((None, frames))
}

/// Which channels a file that passed [`probe_file`] holds, in the order they are decoded in.
pub(crate) fn layout(path: &Path) -> Option<Channels> {
    let mut format = open(path, File::open(path).ok()?).ok()?;
    let track = format.default_track()?;
    let (id, params) = (track.id, track.codec_params.clone());
    if !crate::guard::header_ok(&params) {
        return None;
    }
    let (heard, _) = first_sound(&mut *format, id, &params).ok()?;
    heard.map(|spec| spec.channels)
}

/// Open `path` (validated first) and read its stream parameters. When the
/// container does not state a frame count the packets are walked and their
/// durations summed (no decoding).
pub fn probe_file(path: &Path) -> Result<TrackInfo, AudioError> {
    let path = validate_audio_path(path)?;
    let mut file = File::open(&path).map_err(|e| AudioError::Decode(e.to_string()))?;
    if crate::opus::is_opus(&mut file).map_err(|e| AudioError::Decode(e.to_string()))? {
        return crate::opus::probe(BufReader::new(file));
    }
    let mut format = open(&path, file)?;
    let track = format
        .default_track()
        .ok_or_else(|| AudioError::Decode("no audio track".into()))?;
    let (id, params) = (track.id, track.codec_params.clone());
    if !crate::guard::header_ok(&params) {
        return Err(AudioError::Unsupported("implausible audio header".into()));
    }
    if crate::aac::is_he(&params) {
        return Err(AudioError::Unsupported("HE-AAC, of which only a part can be played".into()));
    }
    let codec = symphonia::default::get_codecs()
        .get_codec(params.codec)
        .ok_or_else(|| AudioError::Unsupported("no decoder for this codec".into()))?
        .short_name
        .to_string();
    // The header can be wrong (an MP4 sample entry holds no rate above 65 535 Hz), so rate
    // and channels are what the decoder gives for the first packet, as the player gets them.
    let (heard, mut frames) = first_sound(&mut *format, id, &params)?;
    let sample_rate = heard
        .map(|spec| spec.rate)
        .or(params.sample_rate)
        .filter(|r| *r > 0)
        .ok_or_else(|| AudioError::Decode("unknown sample rate".into()))?;
    if !crate::guard::RATES.contains(&sample_rate) {
        return Err(AudioError::Unsupported("implausible audio header".into()));
    }
    let channels = heard
        .map(|spec| spec.channels)
        .or(params.channels)
        .map(|c| c.count() as u16)
        .filter(|c| *c > 0)
        .ok_or_else(|| AudioError::Decode("unknown channel layout".into()))?;

    if let Some(n) = params.n_frames.filter(|n| *n > 0) {
        frames = n;
    } else {
        while let Ok(packet) = format.next_packet() {
            if packet.track_id() == id {
                frames += packet.dur;
            }
        }
    }
    // Frame counts and packet durations are in the track's time base, which is
    // not always 1/sample_rate (e.g. an mp4 track whose timescale differs).
    let duration_secs = match params.time_base {
        Some(tb) => {
            let t = tb.calc_time(frames);
            t.seconds as f64 + t.frac
        }
        None => frames as f64 / f64::from(sample_rate),
    };
    if duration_secs <= 0.0 {
        return Err(AudioError::Decode("file contains no audio".into()));
    }
    Ok(TrackInfo {
        codec,
        sample_rate,
        bit_depth: params.bits_per_sample,
        channels,
        duration_secs,
    })
}

fn map_err(e: symphonia::core::errors::Error) -> AudioError {
    use symphonia::core::errors::Error;
    match e {
        Error::Unsupported(m) => AudioError::Unsupported(m.to_string()),
        other => AudioError::Decode(other.to_string()),
    }
}
