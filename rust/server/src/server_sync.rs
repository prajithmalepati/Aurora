//! One pass over a user's server into the library.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex as StdMutex};

use aurora_core::db::servers::{self, Counts, Gone};
use aurora_core::music::Music;
use aurora_core::rusqlite::Connection;
use aurora_core::subsonic::Error;
use aurora_core::subsonic::sync::Pager;
use tokio::sync::Mutex;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct Outcome {
    #[serde(flatten)]
    pub counts: Counts,
    pub missing: usize,
    /// Not found either, but too many to mark without the user's yes.
    pub held_back: usize,
    /// False when part of the server could not be read, or it gave no songs at
    /// all while the library has some of its; nothing is then marked missing.
    pub complete: bool,
}

/// Why a pass ended early. The texts are fixed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum Failure {
    #[error("{0}")]
    Remote(#[from] Error),
    #[error("The library could not be written")]
    Storage,
    #[error("The sync was cancelled")]
    Cancelled,
}

impl Failure {
    pub fn kind(&self) -> &'static str {
        match self {
            Failure::Remote(e) => e.kind(),
            Failure::Storage => "storage",
            Failure::Cancelled => "cancelled",
        }
    }
}

/// The right to work on one server; released on drop.
pub struct Claim((PathBuf, i64));

static CLAIMED: LazyLock<StdMutex<HashSet<(PathBuf, i64)>>> = LazyLock::new(Default::default);

impl Claim {
    pub fn take(db_path: &Path, server_id: i64) -> Option<Claim> {
        let key = (db_path.to_path_buf(), server_id);
        claimed().insert(key.clone()).then(|| Claim(key))
    }

    pub fn held(db_path: &Path, server_id: i64) -> bool {
        claimed().contains(&(db_path.to_path_buf(), server_id))
    }
}

impl Drop for Claim {
    fn drop(&mut self) {
        claimed().remove(&self.0);
    }
}

fn claimed() -> std::sync::MutexGuard<'static, HashSet<(PathBuf, i64)>> {
    CLAIMED.lock().unwrap_or_else(|e| e.into_inner())
}

/// Copy the server's songs into the library, until done or `cancel` resolves.
/// Each batch is its own short write, and the outcome is recorded on the server.
pub async fn run(
    db: &Mutex<Connection>,
    client: &Music,
    server_id: i64,
    gone: Gone,
    progress: impl FnMut(usize) + Send,
    cancel: impl Future<Output = ()> + Send,
) -> Result<Outcome, Failure> {
    recorded(db, server_id, pass(db, client, server_id, gone, progress), cancel).await
}

/// A pass, until done or `cancel` resolves, with its outcome kept on the server.
pub(crate) async fn recorded(
    db: &Mutex<Connection>,
    server_id: i64,
    pass: impl Future<Output = Result<Outcome, Failure>> + Send,
    cancel: impl Future<Output = ()> + Send,
) -> Result<Outcome, Failure> {
    let result = tokio::select! {
        r = pass => r,
        () = cancel => Err(Failure::Cancelled),
    };
    let recorded = {
        let conn = db.lock().await;
        // also after a pass that broke off: what came in stays
        aurora_core::db::waiting::settle_after_change(&conn);
        match &result {
            Ok(out) if !out.complete => servers::finish_incomplete(&conn, server_id),
            Ok(_) => servers::finish_sync(&conn, server_id, None),
            Err(why) => servers::finish_sync(&conn, server_id, Some(&why.to_string())),
        }
    };
    match recorded {
        Ok(()) => result,
        Err(_) => result.and(Err(Failure::Storage)),
    }
}

async fn pass(
    db: &Mutex<Connection>,
    client: &Music,
    server_id: i64,
    gone: Gone,
    mut progress: impl FnMut(usize) + Send,
) -> Result<Outcome, Failure> {
    let newest = servers::newest(&*db.lock().await).map_err(|_| Failure::Storage)?;
    let mut pager = Pager::new(client);
    let mut out = Outcome::default();
    while let Some(batch) = pager.next().await? {
        let n = servers::upsert_songs(&*db.lock().await, server_id, &batch).map_err(|_| Failure::Storage)?;
        out.counts.added += n.added;
        out.counts.updated += n.updated;
        out.counts.unchanged += n.unchanged;
        out.counts.restored += n.restored;
        progress(pager.seen().len());
    }
    // A server with an unmounted drive or a database being rebuilt answers with
    // nothing; that says nothing about the songs already here.
    let emptied = pager.seen().is_empty()
        && servers::get(&*db.lock().await, server_id)
            .map_err(|_| Failure::Storage)?
            .is_some_and(|s| s.song_count > 0);
    out.complete = pager.complete() && !emptied;
    if out.complete {
        let conn = db.lock().await;
        let marked = servers::mark_missing(&conn, server_id, pager.seen(), gone).map_err(|_| Failure::Storage)?;
        // without the rows of songs that only moved
        out.counts.added = servers::added_since(&conn, server_id, newest).map_err(|_| Failure::Storage)?;
        (out.missing, out.held_back) = (marked.missing, marked.held_back);
    }
    Ok(out)
}
