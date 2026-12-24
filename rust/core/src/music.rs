//! A music server of the user's, whatever kind it is and at whichever of its
//! two addresses it answers.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use crate::db::servers::KnownSong;
use crate::jellyfin;
use crate::lyrics::lrc::ParsedLrc;
use crate::subsonic::{self, Error, Limits, RemoteSong};

#[cfg(test)]
mod tests;

/// How long the second address goes first after the first gave no answer.
const HOLD: Duration = Duration::from_secs(5 * 60);

/// Until when the second address goes first, by both addresses.
static SECOND_FIRST: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Default::default);

fn second_first() -> MutexGuard<'static, HashMap<String, Instant>> {
    SECOND_FIRST.lock().unwrap_or_else(|e| e.into_inner())
}

/// A server at one address, with the sign-in for it.
#[derive(Debug)]
pub enum One {
    Subsonic(subsonic::Client),
    Jellyfin(jellyfin::Client),
}

/// `call` on the client, whichever kind it is.
macro_rules! of_either_kind {
    ($one:expr, $client:ident => $call:expr) => {
        match $one {
            One::Subsonic($client) => $call,
            One::Jellyfin($client) => $call,
        }
    };
}

impl One {
    pub fn base_url(&self) -> &str {
        of_either_kind!(self, c => c.base_url())
    }

    /// Whether this address leads to the server known by `server_id` (Jellyfin)
    /// or by its `songs`, and the sign-in works there.
    pub async fn is_the_same(&self, server_id: Option<&str>, songs: &[KnownSong]) -> Result<bool, Error> {
        match self {
            One::Jellyfin(client) => {
                // the token is sent only once the id is right
                if client.find().await?.is_none_or(|found| Some(found.id.as_str()) != server_id) {
                    return Ok(false);
                }
                client.check().await?;
                Ok(true)
            }
            One::Subsonic(client) => {
                client.connect().await?;
                let mut fit = 0;
                for known in songs {
                    match client.song(&known.id).await {
                        Ok(s) if s.title == known.title && s.duration == known.duration => fit += 1,
                        Ok(_) | Err(Error::NotFound | Error::Server(_)) => {}
                        Err(e) => return Err(e),
                    }
                }
                // one or two may have changed since the last look
                Ok(fit * 2 > songs.len())
            }
        }
    }
}

#[derive(Debug)]
pub struct Music {
    first: Box<One>,
    second: Option<Box<One>>,
}

impl From<subsonic::Client> for Music {
    fn from(client: subsonic::Client) -> Self {
        Music::new(One::Subsonic(client), None)
    }
}

/// The same call to the server, at the address that answers.
macro_rules! ask {
    ($music:expr, $client:ident => $call:expr) => {
        $music.at_either(|one| async move { of_either_kind!(one, $client => $call.await) }).await
    };
}

impl Music {
    pub fn new(first: One, second: Option<One>) -> Self {
        Self { first: Box::new(first), second: second.map(Box::new) }
    }

    /// `ask` at the address that goes first, and at the other only when nobody
    /// answers there. A refusal or an error is an answer.
    async fn at_either<'a, T, F>(&'a self, ask: impl Fn(&'a One) -> F) -> Result<T, Error>
    where
        F: Future<Output = Result<T, Error>>,
    {
        let first: &One = &self.first;
        let Some(second) = self.second.as_deref() else { return ask(first).await };
        let key = format!("{} {}", first.base_url(), second.base_url());
        let turned = second_first().get(&key).is_some_and(|until| *until > Instant::now());
        let (now, other) = if turned { (second, first) } else { (first, second) };
        let answer = ask(now).await;
        if !answer.as_ref().is_err_and(Error::is_silence) {
            return answer;
        }
        let answer = ask(other).await;
        if !answer.as_ref().is_err_and(Error::is_silence) {
            if turned {
                second_first().remove(&key);
            } else {
                second_first().insert(key, Instant::now() + HOLD);
            }
        }
        answer
    }

    pub fn limits(&self) -> Limits {
        of_either_kind!(&*self.first, c => c.limits())
    }

    pub async fn search_songs(&self, offset: usize, size: usize) -> Result<Vec<RemoteSong>, Error> {
        ask!(self, c => c.search_songs(offset, size))
    }

    pub async fn album_ids(&self, offset: usize, size: usize) -> Result<Vec<String>, Error> {
        ask!(self, c => c.album_ids(offset, size))
    }

    pub async fn album_songs(&self, album_id: &str) -> Result<Vec<RemoteSong>, Error> {
        ask!(self, c => c.album_songs(album_id))
    }

    pub async fn lyrics(&self, song_id: &str) -> Result<Option<ParsedLrc>, Error> {
        ask!(self, c => c.lyrics(song_id))
    }

    pub async fn cover_art(&self, cover_id: &str, size: Option<u32>) -> Result<(String, Vec<u8>), Error> {
        ask!(self, c => c.cover_art(cover_id, size))
    }

    /// See [`subsonic::Client::stream`].
    pub async fn stream(&self, song_id: &str, range: Option<&str>) -> Result<reqwest::Response, Error> {
        ask!(self, c => c.stream(song_id, range))
    }

    /// See [`subsonic::Client::file`].
    pub async fn file(&self, song_id: &str, range: Option<&str>, if_range: Option<&str>) -> Result<reqwest::Response, Error> {
        ask!(self, c => c.file(song_id, range, if_range))
    }

    /// End the sign-in, where the server knows of one.
    pub async fn sign_out(&self) -> Result<(), Error> {
        self.at_either(|one| async move {
            match one {
                One::Jellyfin(client) => client.sign_out().await,
                One::Subsonic(_) => Ok(()),
            }
        })
        .await
    }
}
