//! Opens a song's sound for whoever measures it: what symphonia reads, and Opus.

use std::sync::LazyLock;

use symphonia::core::codecs::{CodecRegistry, Decoder, DecoderOptions};
use symphonia::core::formats::{FormatOptions, FormatReader};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::{Hint, Probe};
use symphonia::default::{register_enabled_codecs, register_enabled_formats};

use super::audio_guard::header_ok;
use super::opus::OpusDecoder;
use super::webm::WebmReader;

static FORMATS: LazyLock<Probe> = LazyLock::new(|| {
    let mut formats = Probe::default();
    // before symphonia's own reader of WebM: the first that knows a file is given it
    formats.register_all::<WebmReader>();
    register_enabled_formats(&mut formats);
    formats
});

static CODECS: LazyLock<CodecRegistry> = LazyLock::new(|| {
    let mut codecs = CodecRegistry::new();
    register_enabled_codecs(&mut codecs);
    codecs.register_all::<OpusDecoder>();
    codecs
});

/// The container, the decoder for its default track, and that track's id.
pub(super) type Opened = (Box<dyn FormatReader>, Box<dyn Decoder>, u32);

pub(super) fn open(sound: Box<dyn MediaSource>, ending: Option<&str>) -> Option<Opened> {
    let stream = MediaSourceStream::new(sound, Default::default());
    let mut hint = Hint::new();
    if let Some(ending) = ending {
        hint.with_extension(ending);
    }
    let format = FORMATS.format(&hint, stream, &FormatOptions::default(), &MetadataOptions::default()).ok()?.format;
    let track = format.default_track()?;
    if !header_ok(&track.codec_params) {
        return None;
    }
    let decoder = CODECS.make(&track.codec_params, &DecoderOptions::default()).ok()?;
    let track_id = track.id;
    Some((format, decoder, track_id))
}
