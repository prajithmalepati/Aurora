use serde::Serialize;
use thiserror::Error;

/// Every failure the engine reports. Messages are safe to show to the user.
#[derive(Debug, Error)]
pub enum AudioError {
    #[error("invalid audio path: {0}")]
    InvalidPath(String),
    #[error("unsupported format: {0}")]
    Unsupported(String),
    #[error("decode error: {0}")]
    Decode(String),
    #[error("seek failed: {0}")]
    Seek(String),
    #[error("audio output error: {0}")]
    Output(String),
    #[error("there is no sound device")]
    NoDevice,
    #[error("no song is loaded here")]
    NotLoaded,
    #[error("audio engine has shut down")]
    Closed,
}

/// What a failure is about, for a message in plain words.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Reason {
    File,
    Format,
    Device,
    Engine,
}

impl AudioError {
    pub fn reason(&self) -> Reason {
        match self {
            Self::InvalidPath(_) | Self::Decode(_) | Self::Seek(_) => Reason::File,
            Self::Unsupported(_) => Reason::Format,
            Self::Output(_) | Self::NoDevice => Reason::Device,
            Self::NotLoaded | Self::Closed => Reason::Engine,
        }
    }
}
