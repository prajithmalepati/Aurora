//! Device-independent playback engine: a control thread owning a set of
//! voices mixed into an [`Output`].

mod aac;
mod ahead;
#[cfg(test)]
mod ahead_tests;
mod engine;
mod equalizer;
mod error;
mod guard;
mod limiter;
mod mixdown;
mod opus;
#[cfg(test)]
mod opus_tests;
mod output;
mod path;
mod probe;
mod resample;
mod source;
mod watch;

pub use engine::{Engine, Event, VoiceId, VoiceState};
pub use equalizer::{BANDS, Gains, MAX_GAIN};
pub use error::{AudioError, Reason};
#[cfg(feature = "device")]
pub use output::CpalOutput;
pub use output::{Devices, ErrorSink, Meter, NullOutput, OpenOutput, Output, from_env};
pub use path::{ALLOWED_EXTENSIONS, validate_audio_path};
pub use probe::{TrackInfo, probe_file};
pub use watch::DeviceWatch;
