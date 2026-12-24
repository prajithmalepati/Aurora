//! Client for a music server the user runs (Subsonic API with OpenSubsonic
//! extensions).
//!
//! The password or API key, the salt, the token and therefore every full
//! request address are secrets. Nothing here logs them, and [`Error`] carries
//! only fixed text, so no server answer or transport error can leak one.

pub mod address;
pub mod client;
pub mod sync;
#[cfg(test)]
mod sync_tests;
#[cfg(test)]
mod tests;
pub(crate) mod wire;

pub use address::Address;
pub use client::Client;
pub use wire::Limits;

/// How to sign in. `Debug` never prints the value.
#[derive(Clone)]
pub enum Credential {
    Password { username: String, password: String },
    ApiKey(String),
}

impl Credential {
    /// Empty for API-key login, which sends no user name.
    pub fn username(&self) -> &str {
        match self {
            Credential::Password { username, .. } => username,
            Credential::ApiKey(_) => "",
        }
    }
}

impl std::fmt::Debug for Credential {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Credential(hidden)")
    }
}

/// Why a call failed. Every text is fixed: nothing from the request, the
/// transport or the server's answer is ever copied in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    BadAddress(&'static str),
    #[error("Cannot reach the server: {0}")]
    Unreachable(&'static str),
    #[error("This is not a Subsonic or Jellyfin server: {0}")]
    NotSubsonic(&'static str),
    #[error("This is not WebDAV storage: {0}")]
    NotWebdav(&'static str),
    #[error("{0}")]
    Auth(&'static str),
    #[error("The server does not have that item")]
    NotFound,
    #[error("The server reported an error (code {0})")]
    Server(i64),
}

/// Every [`Error::Auth`] text, so that one kept as text is still told apart.
const AUTH: [&str; 8] = [
    "Wrong user name or password",
    "The server does not accept token sign-in for this user; use an API key",
    "The server does not accept this way of signing in",
    "Wrong API key",
    "This user is not allowed to do that on the server",
    "The server refused the sign-in",
    "This server does not offer API key sign-in",
    crate::jellyfin::NO_KEYS,
];

impl Error {
    /// Whether a failed sync's recorded text calls for signing in again.
    pub fn is_sign_in_text(text: &str) -> bool {
        AUTH.contains(&text)
    }

    /// Stable name for the window.
    pub fn kind(&self) -> &'static str {
        match self {
            Error::BadAddress(_) => "bad_address",
            Error::Unreachable(_) => "unreachable",
            Error::NotSubsonic(_) => "not_subsonic",
            Error::NotWebdav(_) => "not_webdav",
            Error::Auth(_) => "wrong_credentials",
            Error::NotFound => "not_found",
            Error::Server(_) => "server_error",
        }
    }
}

/// What a server says about itself.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ServerInfo {
    /// Product name ("navidrome", "gonic"), `subsonic` when not given.
    pub kind: String,
    pub server_version: Option<String>,
    pub open_subsonic: bool,
}

/// One song as the server describes it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RemoteSong {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub artists: Vec<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    /// Seconds.
    pub duration: Option<i64>,
    pub year: Option<i64>,
    pub genre: Option<String>,
    pub track_number: Option<i64>,
    pub disc_number: Option<i64>,
    pub format: Option<String>,
    pub bitrate: Option<i64>,
    pub sample_rate: Option<i64>,
    pub bit_depth: Option<i64>,
    pub size: Option<i64>,
    pub cover_id: Option<String>,
    pub replaygain_track_gain: Option<f64>,
    pub replaygain_track_peak: Option<f64>,
    pub replaygain_album_gain: Option<f64>,
    pub replaygain_album_peak: Option<f64>,
    pub isrc: Option<String>,
    /// MusicBrainz' id of the recording.
    pub mbid: Option<String>,
}
