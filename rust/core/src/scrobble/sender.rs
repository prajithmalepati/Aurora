//! The background sender: submits due `pending` rows, applies the outcome,
//! sleeps until the next retry or a wake-up. State lives in the DB, so a row
//! in flight when the process dies is simply sent again (ListenBrainz and
//! Last.fm dedup on listened_at + track).

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use rusqlite::Connection;

use super::{LASTFM, LISTENBRAINZ, Outcome, Reply, Runtime, lastfm, listenbrainz, secrets, unix_now};
use crate::db::scrobble as q;
use crate::db::scrobble::{Listen, Snapshot};

const IDLE_WAIT_S: i64 = 60;

/// Send one batch to a provider. No database or secrets writes.
pub fn send_batch(rt: &Runtime, provider: &str, credential: &str, batch: &[Listen]) -> Reply {
    match provider {
        LISTENBRAINZ => Reply::Whole(listenbrainz::submit(&rt.config.listenbrainz_url, credential, batch)),
        LASTFM => match (&rt.config.lastfm_key, &rt.config.lastfm_secret) {
            (Some(k), Some(s)) => lastfm::scrobble(&rt.config.lastfm_url, k, s, credential, batch),
            _ => Reply::Whole(Outcome::Permanent("Last.fm is not available in this build".into())),
        },
        _ => Reply::Whole(Outcome::Permanent("unknown provider".into())),
    }
}

fn batch_limit(provider: &str) -> usize {
    if provider == LASTFM { lastfm::MAX_BATCH } else { 100 }
}

/// Mark the provider valid/invalid, but only while `credential` is still the stored one.
fn set_valid(rt: &Runtime, provider: &str, credential: &str, valid: bool, success_at: Option<i64>) {
    let _ = secrets::update(&rt.secrets_path, |s| {
        if let Some(c) = s.connections.get_mut(provider).filter(|c| c.credential == credential) {
            c.valid = valid;
            if success_at.is_some() {
                c.last_success_at = success_at;
            }
        }
    });
}

/// Per-worker bookkeeping that outlives a pass.
#[derive(Default)]
pub struct PassState {
    /// Acknowledged by a provider but not yet recorded in the DB: never POSTed again.
    acked: HashSet<i64>,
    /// Providers paused after a bookkeeping error, until this Unix time.
    hold_until: HashMap<&'static str, i64>,
    /// Set by the handle on drop; checked between batches.
    pub stop: Arc<AtomicBool>,
}

const HOLD_S: i64 = 60;

fn in_tx(conn: &Connection, f: impl FnOnce() -> rusqlite::Result<()>) -> rusqlite::Result<()> {
    conn.execute_batch("BEGIN IMMEDIATE")?;
    match f() {
        Ok(()) => conn.execute_batch("COMMIT").inspect_err(|_| {
            let _ = conn.execute_batch("ROLLBACK");
        }),
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}

/// Record one listen's verdict (no HTTP, no transaction of its own).
fn record_one(conn: &Connection, l: &Listen, o: &Outcome, now: i64) -> rusqlite::Result<()> {
    let ids = [l.queue_id];
    match o {
        Outcome::Ok => q::mark_sent(conn, &ids),
        Outcome::RateLimited(s) => q::schedule_at(conn, &ids, now + *s as i64, "rate limited"),
        Outcome::Transient(e) => q::schedule_backoff(conn, &ids, now, e),
        Outcome::Permanent(e) => q::mark_failed(conn, &ids, e),
        Outcome::Unauthorized => Ok(()),
    }
}

#[allow(clippy::too_many_arguments)]
/// Apply a reply to the rows, one transaction per batch. Ok(true) = the pass may
/// continue with this provider. Err = bookkeeping failed; the caller must pause the provider.
fn apply_reply(
    conn: &Connection,
    rt: &Runtime,
    st: &mut PassState,
    provider: &'static str,
    cred: &str,
    batch: &[Listen],
    reply: &Reply,
    now: i64,
) -> rusqlite::Result<bool> {
    let outs: Vec<Outcome> = match reply {
        Reply::Items(v) => v.clone(),
        Reply::Whole(o) => vec![o.clone(); batch.len()],
    };
    // remember provider acknowledgements before touching the DB
    for (l, o) in batch.iter().zip(&outs) {
        if *o == Outcome::Ok {
            st.acked.insert(l.queue_id);
        }
    }
    let first = outs.first().cloned().unwrap_or(Outcome::Ok);
    match (&first, reply) {
        (Outcome::Unauthorized, _) => {
            eprintln!("scrobble: {provider} rejected the credential; marked invalid");
            set_valid(rt, provider, cred, false, None);
            Ok(false)
        }
        (Outcome::Permanent(_), Reply::Whole(_)) if batch.len() > 1 => {
            // one bad listen must not poison the batch: settle each alone
            for l in batch {
                if st.stop.load(Ordering::SeqCst) {
                    return Ok(false);
                }
                let one = std::slice::from_ref(l);
                let r = send_batch(rt, provider, cred, one);
                if !apply_reply(conn, rt, st, provider, cred, one, &r, now)? {
                    return Ok(false);
                }
            }
            Ok(true)
        }
        _ => {
            in_tx(conn, || {
                for (l, o) in batch.iter().zip(&outs) {
                    record_one(conn, l, o, now)?;
                }
                Ok(())
            })?;
            for (l, o) in batch.iter().zip(&outs) {
                if *o == Outcome::Ok {
                    st.acked.remove(&l.queue_id);
                }
            }
            if outs.contains(&Outcome::Ok) {
                set_valid(rt, provider, cred, true, Some(now));
            }
            for o in &outs {
                if let Outcome::Permanent(e) = o {
                    eprintln!("scrobble: {provider} rejected a listen permanently: {e}");
                }
            }
            Ok(outs.iter().all(|o| matches!(o, Outcome::Ok | Outcome::Permanent(_))))
        }
    }
}

fn credential(rt: &Runtime, provider: &str) -> Option<String> {
    let s = secrets::load(&rt.secrets_path);
    s.connections.get(provider).filter(|c| c.valid).map(|c| c.credential.clone())
}

const FAILED_KEEP_S: i64 = 30 * 86_400;

/// One sweep over the providers. Returns the earliest time more work is due.
pub fn run_pass(conn: &Connection, rt: &Runtime, now: i64, st: &mut PassState) -> Option<i64> {
    let _ = q::prune_failed(conn, now - FAILED_KEEP_S);
    for provider in rt.active_providers() {
        if st.hold_until.get(provider).is_some_and(|t| *t > now) {
            continue;
        }
        // first record anything the provider already acknowledged
        if !st.acked.is_empty() {
            let ids: Vec<i64> = st.acked.iter().copied().collect();
            match in_tx(conn, || q::mark_sent(conn, &ids)) {
                Ok(()) => st.acked.clear(),
                Err(e) => {
                    eprintln!("scrobble: cannot record sent listens: {e}");
                    st.hold_until.insert(provider, now + HOLD_S);
                    continue;
                }
            }
        }
        while !st.stop.load(Ordering::SeqCst) {
            // before the plays: when another account signs in between the two, its sign-in never meets the old plays
            let Some(cred) = credential(rt, provider) else { break };
            let Ok(mut batch) = q::due_batch(conn, provider, now, batch_limit(provider)) else { break };
            batch.retain(|l| !st.acked.contains(&l.queue_id));
            if batch.is_empty() {
                break;
            }
            let reply = send_batch(rt, provider, &cred, &batch);
            match apply_reply(conn, rt, st, provider, &cred, &batch, &reply, now) {
                Ok(true) => {}
                Ok(false) => break,
                Err(e) => {
                    eprintln!("scrobble: cannot record the result for {provider}: {e}");
                    let wait = match &reply {
                        Reply::Whole(Outcome::RateLimited(s)) => (*s as i64).max(HOLD_S),
                        _ => HOLD_S,
                    };
                    st.hold_until.insert(provider, now + wait);
                    break;
                }
            }
        }
    }
    rt.active_providers()
        .into_iter()
        .filter_map(|p| {
            let due = q::next_due(conn, p).ok().flatten();
            let hold = st.hold_until.get(p).copied().filter(|t| *t > now);
            match (due, hold) {
                (Some(d), Some(h)) => Some(d.max(h)),
                (Some(d), None) => Some(d),
                (None, _) => None,
            }
        })
        .min()
}

pub struct SenderHandle {
    stop: Arc<AtomicBool>,
    rt: Arc<Runtime>,
    join: Option<std::thread::JoinHandle<()>>,
}

impl Drop for SenderHandle {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        self.rt.wake();
        if let Some(j) = self.join.take() {
            let _ = j.join();
        }
    }
}

/// Start the worker thread with its own database connection.
pub fn start_sender(rt: Arc<Runtime>, db_path: &Path) -> SenderHandle {
    let stop = Arc::new(AtomicBool::new(false));
    let (stop2, rt2, path) = (stop.clone(), rt.clone(), db_path.to_path_buf());
    let join = std::thread::spawn(move || {
        let conn = match crate::db::open_and_migrate(&path) {
            Ok(c) => c,
            Err(e) => {
                eprintln!("scrobble: sender could not open the database: {e}");
                return;
            }
        };
        let _ = conn.busy_timeout(Duration::from_secs(5));
        let mut st = PassState { stop: stop2.clone(), ..Default::default() };
        while !stop2.load(Ordering::SeqCst) {
            let now = unix_now();
            let next = run_pass(&conn, &rt2, now, &mut st);
            let wait = next.map(|t| (t - now).clamp(1, IDLE_WAIT_S)).unwrap_or(IDLE_WAIT_S);
            let (m, cv) = &rt2.wake;
            let mut woken = m.lock().unwrap_or_else(|e| e.into_inner());
            if !*woken {
                woken = cv.wait_timeout(woken, Duration::from_secs(wait as u64)).unwrap_or_else(|e| e.into_inner()).0;
            }
            *woken = false;
        }
    });
    SenderHandle { stop, rt, join: Some(join) }
}

/// Fire-and-forget now-playing to every active provider; never queued, never retried.
pub fn now_playing(rt: &Arc<Runtime>, snap: Snapshot) {
    let providers = rt.active_providers();
    if providers.is_empty() || !snap.is_scrobblable() {
        return;
    }
    let rt = rt.clone();
    std::thread::spawn(move || {
        for p in providers {
            let Some(cred) = credential(&rt, p) else { continue };
            let _ = match p {
                LISTENBRAINZ => listenbrainz::now_playing(&rt.config.listenbrainz_url, &cred, &snap),
                _ => match (&rt.config.lastfm_key, &rt.config.lastfm_secret) {
                    (Some(k), Some(s)) => lastfm::update_now_playing(&rt.config.lastfm_url, k, s, &cred, &snap),
                    _ => continue,
                },
            };
        }
    });
}
