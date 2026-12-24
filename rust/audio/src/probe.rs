use crate::{AudioError, validate_audio_path};
use std::fs::File;
use std::path::Path;
use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::TrackType;
use symphonia::core::io::MediaSourceStream;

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
        .probe(&hint, mss, Default::default(), Default::default())
        .map_err(map_err)?;
    // the track rodio plays: the first whose codec is known
    let track = format
        .first_track_known_codec(TrackType::Audio)
        .ok_or_else(|| AudioError::Decode("no audio track".into()))?;
    let (id, time_base, stated, num_frames) =
        (track.id, track.time_base, track.duration, track.num_frames);
    let params = track
        .codec_params
        .as_ref()
        .and_then(|p| p.audio())
        .ok_or_else(|| AudioError::Decode("no audio track".into()))?
        .clone();
    if !crate::guard::header_ok(&params) {
        return Err(AudioError::Unsupported("implausible audio header".into()));
    }
    let codec = symphonia::default::get_codecs()
        .get_audio_decoder(params.codec)
        .ok_or_else(|| AudioError::Unsupported("no decoder for this codec".into()))?
        .codec
        .info
        .short_name
        .to_string();
    let sample_rate = params
        .sample_rate
        .filter(|r| *r > 0)
        .ok_or_else(|| AudioError::Decode("unknown sample rate".into()))?;
    let mut channels = params.channels.as_ref().map(|c| c.count() as u16).unwrap_or(0);
    // packet durations read so far, in the track's time base
    let mut walked = 0u64;
    if channels == 0 {
        // Some containers (mp4/aac) only reveal the layout once decoding starts.
        let mut decoder = symphonia::default::get_codecs()
            .make_audio_decoder(&params, &AudioDecoderOptions::default())
            .map_err(map_err)?;
        while let Ok(Some(packet)) = format.next_packet() {
            if packet.track_id != id {
                continue;
            }
            walked += packet.dur.get();
            if let Ok(buf) = decoder.decode(&packet) {
                channels = buf.spec().channels().count() as u16;
                break;
            }
        }
    }
    if channels == 0 {
        return Err(AudioError::Decode("unknown channel layout".into()));
    }

    let stated = stated
        .map(|d| d.get())
        .or(num_frames)
        .filter(|n| *n > 0);
    let ticks = stated.unwrap_or_else(|| {
        while let Ok(Some(packet)) = format.next_packet() {
            if packet.track_id == id {
                walked += packet.dur.get();
            }
        }
        walked
    });
    // Durations are in the track's time base, which is not always 1/sample_rate
    // (e.g. an mp4 track whose timescale differs).
    let duration_secs = match time_base {
        Some(tb) => tb
            .calc_duration(ticks.into())
            .ok_or_else(|| AudioError::Decode("file states an impossible length".into()))?
            .as_secs_f64(),
        None => ticks as f64 / f64::from(sample_rate),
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
