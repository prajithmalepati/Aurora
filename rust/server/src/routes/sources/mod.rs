//! Sources Aurora brings along. One answers the calls an add-on answers, in the same shapes
//! (`docs/addon-protocol.md`), from inside the server: it has no address of its own to add, and it can be switched off
//! but not removed. Its row among the add-ons is written at every start.

use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;

use aurora_core::db::queries::ImportSong;
use aurora_core::db::sought::Outside;
use aurora_core::rusqlite::Connection;
use axum::http::StatusCode;
use serde_json::Value;

use super::addons::AddonState;

mod python;
mod winget;
pub(crate) mod youtube;
mod yt_dlp;

pub use youtube::YouTube;

/// What stands before a source's id where an add-on has its address. No add-on can be added with it: it is no web address.
const PLACE: &str = "builtin:";

/// Where a song of YouTube in the library says that it is from.
pub(super) const YOUTUBE_SONG: &str = "addon:aurora.youtube";

/// What Aurora asks a source or an add-on for.
pub enum Call<'a> {
    Search { q: &'a str, limit: u32 },
    /// Songs that go well after this one.
    Similar { id: &'a str },
    /// The address of a song's sound. `ended`: one that was given before and does not work any more. `ahead`: for a song
    /// that comes later. `opus`: whoever plays it can play Opus.
    Stream { id: &'a str, ended: Option<&'a str>, ahead: bool, opus: bool },
    Lyrics { artist: &'a str, title: &'a str },
}

/// How soon an answer is needed.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum When {
    Now,
    /// For a song that comes later.
    Ahead,
    /// One of many that nobody waits for: with a pause between them, and whatever plays goes first.
    Sometime,
}

/// The status and the words for a call that failed.
pub type Refusal = (StatusCode, String);
pub type Answer<'a, T = Value> = Pin<Box<dyn Future<Output = Result<T, Refusal>> + Send + 'a>>;

#[derive(Clone)]
pub struct Singers {
    pub channel: String,
    pub names: Vec<String>,
}

pub trait Source: Send + Sync {
    /// As an add-on's manifest; its `id` is what songs of this source are saved under.
    fn manifest(&self) -> Value;
    /// A place on this computer its songs and covers may be at. There is none outside of tests.
    fn files(&self) -> Option<&str>;
    /// Whether an id could be one of its songs.
    fn has_song(&self, id: &str) -> bool;
    /// Whether what it needs is on this computer.
    fn is_ready(&self) -> bool;
    /// Where the listener hands over the program it needs, as a file: the version of the one that is there.
    fn handed_over(&self) -> Option<Option<String>> {
        None
    }
    /// Such a file, in place of the one before.
    fn take(&self, _file: Vec<u8>) -> Answer<'_, ()> {
        Box::pin(async { Err((StatusCode::CONFLICT, "This source takes no file.".to_string())) })
    }
    /// Whether Deno is here, which that program works better with; `None` where it has no use for it.
    fn has_deno(&self) -> Option<bool> {
        None
    }
    /// Whether the system can install the program it needs, at the listener's word.
    fn can_install(&self) -> bool {
        false
    }
    fn install(&self) -> Answer<'_, ()> {
        Box::pin(async { Err((StatusCode::CONFLICT, "This source installs nothing.".to_string())) })
    }
    /// What to say when an address it has just given does not work.
    fn refused(&self) -> Refusal;
    /// Who sings a song, where its sound was asked for and the channel it is on is not the artist.
    fn singers(&self, _id: &str) -> Option<Singers> {
        None
    }
    fn answer<'a>(&'a self, call: Call<'a>, addons: &'a AddonState) -> Answer<'a>;
    /// The song that surely is the one a playlist waits for.
    fn find<'a>(&'a self, wanted: &'a ImportSong, when: When) -> Answer<'a, Outside>;
}

pub struct Sources(Vec<Box<dyn Source>>);

/// What starts the Python of Aurora's own package, if it holds one.
fn python_here() -> Option<PathBuf> {
    std::env::var_os("AURORA_PYTHON").map(PathBuf::from)
}

impl Default for Sources {
    fn default() -> Self {
        // no app may start another one's program on Android: there Aurora's package has to hold a Python
        let can = !cfg!(target_os = "android") || python_here().is_some();
        Self::new(if can { vec![Box::new(YouTube::default())] } else { vec![] })
    }
}

impl Sources {
    pub fn new(all: Vec<Box<dyn Source>>) -> Self {
        Self(all)
    }

    /// The source whose row has this in place of an address; `None` for an add-on.
    pub(super) fn at(&self, base_url: &str) -> Option<&dyn Source> {
        self.of(base_url.strip_prefix(PLACE)?)
    }

    /// The source with this id.
    pub(super) fn of(&self, id: &str) -> Option<&dyn Source> {
        self.0.iter().find(|s| s.manifest()["id"] == id).map(|s| &**s)
    }

    pub(super) fn ids(&self) -> Vec<String> {
        self.0.iter().filter_map(|s| s.manifest()["id"].as_str().map(str::to_string)).collect()
    }

    /// Lists every source among the add-ons, and none that Aurora does not bring along. A new one is off until
    /// it is switched on.
    pub fn settle(&self, conn: &Connection) -> anyhow::Result<()> {
        let places: Vec<String> = self.0.iter().map(|s| format!("{PLACE}{}", s.manifest()["id"].as_str().unwrap_or_default())).collect();
        aurora_core::db::queries::keep_sources(conn, PLACE, &places)?;
        for source in &self.0 {
            let manifest = source.manifest();
            let text = |key: &str| manifest[key].as_str().unwrap_or_default();
            aurora_core::db::queries::settle_source(
                conn,
                text("id"),
                &format!("{PLACE}{}", text("id")),
                text("name"),
                text("version"),
                &manifest.to_string(),
            )?;
        }
        Ok(())
    }
}
