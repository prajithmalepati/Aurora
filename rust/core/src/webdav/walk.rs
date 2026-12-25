//! Every file below the typed address, folder by folder.

use std::collections::{HashSet, VecDeque};
use std::sync::Arc;

use tokio::task::JoinSet;

use super::{Client, Entry, of_the_whole};
use crate::subsonic::Error;

/// Far above any real storage; a link that leads back to itself ends here.
const MAX_FOLDERS: usize = 100_000;
const MAX_DEPTH: usize = 32;
const MAX_FILES: usize = 1_000_000;
/// Folders in a row that cannot be read.
const MAX_FAILURES: usize = 5;
const ENDLESS: Error = Error::NotWebdav("its folders do not end");

type Listed = (String, usize, Result<Vec<Entry>, Error>);

pub struct Walk {
    client: Arc<Client>,
    queue: VecDeque<(String, usize)>,
    running: JoinSet<Listed>,
    seen: HashSet<String>,
    files: usize,
    failed: usize,
    complete: bool,
}

impl Walk {
    pub fn new(client: Arc<Client>) -> Self {
        Self {
            client,
            queue: VecDeque::from([(String::new(), 0)]),
            running: JoinSet::new(),
            seen: HashSet::from([String::new()]),
            files: 0,
            failed: 0,
            complete: true,
        }
    }

    /// False when a folder could not be read, so that a file not seen may still exist.
    pub fn complete(&self) -> bool {
        self.complete
    }

    /// The files of the next folder read; `None` when all are.
    pub async fn next(&mut self) -> Result<Option<Vec<Entry>>, Error> {
        loop {
            while self.running.len() < self.client.limits().at_once {
                let Some((folder, depth)) = self.queue.pop_front() else { break };
                let client = self.client.clone();
                self.running.spawn(async move {
                    let listed = client.list(&folder).await;
                    (folder, depth, listed)
                });
            }
            let Some(done) = self.running.join_next().await else { return Ok(None) };
            let (folder, depth, listed) = done.map_err(|_| Error::NotWebdav("its answer cannot be read"))?;
            let entries = match listed {
                Ok(entries) => {
                    self.failed = 0;
                    entries
                }
                // one folder that is closed or gone does not end the pass
                Err(Error::NotFound | Error::Server(403)) if !folder.is_empty() => {
                    self.complete = false;
                    continue;
                }
                // nor does one that cannot be read today; when none can, the storage is gone
                Err(e) if !folder.is_empty() && !of_the_whole(&e) && self.failed < MAX_FAILURES => {
                    self.failed += 1;
                    self.complete = false;
                    continue;
                }
                Err(e) => return Err(e),
            };
            let (folders, files): (Vec<Entry>, Vec<Entry>) = entries.into_iter().partition(|e| e.dir);
            for f in folders {
                if depth >= MAX_DEPTH {
                    self.complete = false;
                } else if self.seen.insert(f.path.clone()) {
                    self.queue.push_back((f.path, depth + 1));
                }
            }
            self.files += files.len();
            if self.seen.len() > MAX_FOLDERS || self.files > MAX_FILES {
                return Err(ENDLESS);
            }
            if !files.is_empty() {
                return Ok(Some(files));
            }
        }
    }
}
