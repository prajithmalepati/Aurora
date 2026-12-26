use crate::{AudioError, validate_audio_path};
use std::fs::File;
use std::path::Path;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::formats::FormatOptions;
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

/// Open `path` (validated first) and read its stream parameters. When the
/// container does not state a frame count the packets are walked and their
/// durations summed (no decoding).
pub fn probe_file(path: &Path) -> Result<TrackInfo, AudioError> {
    let path = validate_audio_path(path)?;
    let file = File::open(&path).map_err(|e| AudioError::Decode(e.to_string()))?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let mut format = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(map_err)?
        .format;
    let track = format
        .default_track()
        .ok_or_else(|| AudioError::Decode("no audio track".into()))?;
    let (id, params) = (track.id, track.codec_params.clone());
    if !crate::guard::header_ok(&params) {
        return Err(AudioError::Unsupported("implausible audio header".into()));
    }
    let codec = symphonia::default::get_codecs()
        .get_codec(params.codec)
        .ok_or_else(|| AudioError::Unsupported("no decoder for this codec".into()))?
        .short_name
        .to_string();
    // The header can be wrong (an MP4 sample entry holds no rate above 65 535 Hz), so rate
    // and channels are what the decoder gives for the first packet, as the player gets them.
    let mut decoder = symphonia::default::get_codecs()
        .make(&params, &DecoderOptions::default())
        .map_err(map_err)?;
    let mut heard = None;
    let mut frames = 0u64;
    while let Ok(packet) = format.next_packet() {
        if packet.track_id() != id {
            continue;
        }
        frames += packet.dur;
        if let Ok(buf) = decoder.decode(&packet) {
            heard = Some(*buf.spec());
            break;
        }
    }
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
