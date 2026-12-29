//! Sources Aurora brings along. One answers the calls an add-on answers, in the same shapes
//! (`docs/addon-protocol.md`), from inside the server: it has no address of its own to add, and it can be switched off
//! but not removed. Its row among the add-ons is written at every start.

use std::future::Future;
use std::pin::Pin;

use aurora_core::rusqlite::Connection;
use axum::http::StatusCode;
use serde_json::Value;

use super::addons::AddonState;

mod audius;

pub use audius::Audius;

/// What stands before a source's id where an add-on has its address. No add-on can be added with it: it is no web address.
const PLACE: &str = "builtin:";

/// What Aurora asks a source or an add-on for.
pub enum Call<'a> {
    Search { q: &'a str, limit: u32 },
    /// What is heard most now, in one genre or in all. Add-ons are not asked for this.
    Popular { genre: Option<&'a str>, limit: u32 },
    Stream(&'a str),
    Lyrics { artist: &'a str, title: &'a str },
}

/// The status and the words for a call that failed.
pub type Refusal = (StatusCode, String);
pub type Answer<'a> = Pin<Box<dyn Future<Output = Result<Value, Refusal>> + Send + 'a>>;

pub trait Source: Send + Sync {
    /// As an add-on's manifest; its `id` is what songs of this source are saved under.
    fn manifest(&self) -> Value;
    /// The genres `Call::Popular` knows.
    fn genres(&self) -> &'static [&'static str];
    /// What the service wants its listeners to be shown: a name and an address each.
    fn links(&self) -> &'static [(&'static str, &'static str)];
    /// The address all requests of this source begin with.
    fn base(&self) -> &str;
    fn answer<'a>(&'a self, call: Call<'a>, addons: &'a AddonState) -> Answer<'a>;
}

pub struct Sources(Vec<Box<dyn Source>>);

impl Default for Sources {
    fn default() -> Self {
        Self::new(vec![Box::new(Audius::default())])
    }
}

impl Sources {
    pub fn new(all: Vec<Box<dyn Source>>) -> Self {
        Self(all)
    }

    /// The source whose row has this in place of an address; `None` for an add-on.
    pub(super) fn at(&self, base_url: &str) -> Option<&dyn Source> {
        let id = base_url.strip_prefix(PLACE)?;
        self.0.iter().find(|s| s.manifest()["id"] == id).map(|s| &**s)
    }

    /// Lists every source among the add-ons. One that was switched off stays off.
    pub fn settle(&self, conn: &Connection) -> anyhow::Result<()> {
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
