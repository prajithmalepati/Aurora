use crate::{AudioError, validate_audio_path};
use aurora_opus::{OpusFile, RATE};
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
    if aurora_opus::is_opus(&path) {
        return probe_opus(&path);
    }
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
    let sample_rate = params
        .sample_rate
        .filter(|r| *r > 0)
        .ok_or_else(|| AudioError::Decode("unknown sample rate".into()))?;
    let mut channels = params.channels.map(|c| c.count() as u16).unwrap_or(0);
    let mut frames = 0u64;
    if channels == 0 {
        // Some containers (mp4/aac) only reveal the layout once decoding starts.
        let mut decoder = symphonia::default::get_codecs()
            .make(&params, &DecoderOptions::default())
            .map_err(map_err)?;
        while let Ok(packet) = format.next_packet() {
            if packet.track_id() != id {
                continue;
            }
            frames += packet.dur;
            if let Ok(buf) = decoder.decode(&packet) {
                channels = buf.spec().channels.count() as u16;
                break;
            }
        }
    }
    if channels == 0 {
        return Err(AudioError::Decode("unknown channel layout".into()));
    }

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

/// symphonia reads these containers but cannot decode them.
fn probe_opus(path: &Path) -> Result<TrackInfo, AudioError> {
    let file = OpusFile::open(path).map_err(map_opus_err)?;
    let channels = file.channels();
    let frames = file.count_frames().map_err(map_opus_err)?;
    Ok(TrackInfo {
        codec: "opus".into(),
        sample_rate: RATE,
        bit_depth: None,
        channels,
        duration_secs: frames as f64 / f64::from(RATE),
    })
}

fn map_opus_err(e: aurora_opus::Error) -> AudioError {
    match e {
        aurora_opus::Error::Unsupported(m) => AudioError::Unsupported(m.into()),
        other => AudioError::Decode(other.to_string()),
    }
}

fn map_err(e: symphonia::core::errors::Error) -> AudioError {
    use symphonia::core::errors::Error;
    match e {
        Error::Unsupported(m) => AudioError::Unsupported(m.to_string()),
        other => AudioError::Decode(other.to_string()),
    }
}
