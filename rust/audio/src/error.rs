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
    #[error("audio engine has shut down")]
    Closed,
}
