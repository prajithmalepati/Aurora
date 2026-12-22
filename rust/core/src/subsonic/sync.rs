//! Walk every song of a server: `search3` with an empty query, or album by
//! album where that gives nothing or cannot be paged.

use std::collections::{HashSet, VecDeque};

use super::{Client, Error, RemoteSong};

const SONG_PAGE: usize = 500;
const ALBUM_PAGE: usize = 500;
/// Songs gathered from albums before they are handed over.
const ALBUM_BATCH: usize = 200;
/// Far above any real library; stops a server that never ends.
const MAX_SONGS: usize = 1_000_000;

enum State {
    Search { offset: usize },
    Albums { offset: usize, queue: VecDeque<String> },
    Done,
}

/// Pages through a server's songs, giving each one once.
pub struct Pager<'a> {
    client: &'a Client,
    state: State,
    seen: HashSet<String>,
    seen_albums: HashSet<String>,
    complete: bool,
}

fn albums() -> State {
    State::Albums { offset: 0, queue: VecDeque::new() }
}

impl<'a> Pager<'a> {
    pub fn new(client: &'a Client) -> Self {
        Self {
            client,
            state: State::Search { offset: 0 },
            seen: HashSet::new(),
            seen_albums: HashSet::new(),
            complete: true,
        }
    }

    /// The next songs not given before; `None` when the walk is over.
    pub async fn next(&mut self) -> Result<Option<Vec<RemoteSong>>, Error> {
        loop {
            if self.seen.len() > MAX_SONGS {
                return Err(Error::NotSubsonic("its song list does not end"));
            }
            let batch = match self.state {
                State::Search { offset } => self.search_page(offset).await?,
                State::Albums { .. } => self.album_batch().await?,
                State::Done => return Ok(None),
            };
            if !batch.is_empty() {
                return Ok(Some(batch));
            }
        }
    }

    /// False when something listed could not be read, so that a song not seen
    /// may still exist.
    pub fn complete(&self) -> bool {
        self.complete
    }

    /// Ids of every song given so far.
    pub fn seen(&self) -> &HashSet<String> {
        &self.seen
    }

    fn unseen(&mut self, songs: Vec<RemoteSong>) -> Vec<RemoteSong> {
        songs.into_iter().filter(|s| self.seen.insert(s.id.clone())).collect()
    }

    async fn search_page(&mut self, offset: usize) -> Result<Vec<RemoteSong>, Error> {
        let page = match self.client.search_songs(offset, SONG_PAGE).await {
            Ok(page) => page,
            // Some servers refuse an empty query.
            Err(Error::Server(_) | Error::NotFound) if offset == 0 => Vec::new(),
            Err(e) => return Err(e),
        };
        let len = page.len();
        let fresh = self.unseen(page);
        // Nothing at all, or the same page again (the offset is ignored).
        self.state = match () {
            _ if len == 0 && offset > 0 => State::Done,
            _ if fresh.is_empty() => albums(),
            _ => State::Search { offset: offset + len },
        };
        Ok(fresh)
    }

    async fn album_batch(&mut self) -> Result<Vec<RemoteSong>, Error> {
        let State::Albums { mut offset, mut queue } = std::mem::replace(&mut self.state, State::Done) else {
            return Ok(Vec::new());
        };
        if queue.is_empty() {
            let page = self.client.album_ids(offset, ALBUM_PAGE).await?;
            if page.is_empty() {
                return Ok(Vec::new());
            }
            offset += page.len();
            queue.extend(page.into_iter().filter(|id| self.seen_albums.insert(id.clone())));
            if queue.is_empty() {
                // The list repeats, so the rest of it cannot be reached.
                self.complete = false;
                return Ok(Vec::new());
            }
        }
        let mut batch = Vec::new();
        while batch.len() < ALBUM_BATCH {
            let Some(id) = queue.pop_front() else { break };
            match self.client.album_songs(&id).await {
                Ok(songs) => batch.extend(self.unseen(songs)),
                Err(Error::NotFound) => self.complete = false,
                Err(e) => return Err(e),
            }
        }
        self.state = State::Albums { offset, queue };
        Ok(batch)
    }
}
