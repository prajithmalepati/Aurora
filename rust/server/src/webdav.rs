//! The user's cloud storage: its files, wherever the storage passes them on to,
//! and a pass that brings them into the library.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex as StdMutex};
use std::time::{Duration, Instant};

use aurora_core::db::servers::{self, Cover, FileSong, Gone, Unread};
use aurora_core::rusqlite::Connection;
use aurora_core::scanner::remote::{Art, FileTags, keep_art};
use aurora_core::subsonic::Error;
use aurora_core::webdav::names::{cover_rank, from_path};
use aurora_core::webdav::reader::{Pieces, large_picture, look};
use aurora_core::webdav::walk::Walk;
use aurora_core::webdav::{Client, Got, of_the_whole, refusal};
use tokio::sync::Mutex;
use tokio::task::JoinSet;

use crate::routes::addons::{AddonState, fetch_public};
use crate::server_sync::{Failure, Outcome, recorded};

/// Largest cover picture taken from beside the files.
const COVER_BYTES: u64 = 10 * 1024 * 1024;
const TAGS_AT_ONCE: usize = 2;
/// Files in a row the storage may fail on before the pass gives up.
const MAX_FAILURES: usize = 10;
/// In one folder: the rest of it is left for the next pass.
const FOLDER_FAILURES: usize = 3;
/// A song counts as loading this long after its last bytes.
const QUIET: Duration = Duration::from_secs(1);

/// The file or its range: 200, 206, 416, or a 429 or 503 to wait for.
pub async fn file(
    addons: &AddonState,
    client: &Client,
    path: &str,
    range: Option<&str>,
) -> Result<reqwest::Response, Error> {
    file_if(addons, client, path, range, None).await
}

/// Like [`file`]; the range is only given out while the file still has the ETag `if_range`.
pub async fn file_if(
    addons: &AddonState,
    client: &Client,
    path: &str,
    range: Option<&str>,
    if_range: Option<&str>,
) -> Result<reqwest::Response, Error> {
    let asked = async {
        match client.get_if(path, range, if_range).await? {
            Got::Answer(resp) => Ok(resp),
            Got::Elsewhere(url) => fetch_public(addons, url.as_str(), range, if_range)
                .await
                .ok_or(Error::Unreachable("the address it sends the file on to cannot be used")),
        }
    };
    let resp = tokio::time::timeout(client.limits().first_byte, asked)
        .await
        .map_err(|_| Error::Unreachable("it did not answer in time"))??;
    match resp.status().as_u16() {
        200 | 206 | 416 | 429 | 503 => Ok(resp),
        403 => Err(Error::Server(403)),
        other => Err(refusal(other)),
    }
}

// ── Songs that are loading ───────────────────────────────────────────

type Key = (PathBuf, i64);

/// Requests for a song still waiting, and when the last bytes of one went by.
static LOADING: LazyLock<StdMutex<HashMap<Key, (usize, Instant)>>> = LazyLock::new(Default::default);

fn loading() -> std::sync::MutexGuard<'static, HashMap<Key, (usize, Instant)>> {
    LOADING.lock().unwrap_or_else(|e| e.into_inner())
}

/// Held by a song's request until it is answered, then told of its bytes. Tags
/// are not read meanwhile.
pub struct Loading {
    key: Key,
    waiting: bool,
}

impl Loading {
    pub fn begin(key: Key) -> Self {
        loading().entry(key.clone()).or_insert((0, Instant::now())).0 += 1;
        Self { key, waiting: true }
    }

    pub fn bytes(&mut self) {
        if let Some(entry) = loading().get_mut(&self.key) {
            if std::mem::take(&mut self.waiting) {
                entry.0 = entry.0.saturating_sub(1);
            }
            entry.1 = Instant::now();
        }
    }

    pub fn busy(key: &Key) -> bool {
        loading().get(key).is_some_and(|(waiting, last)| *waiting > 0 || last.elapsed() < QUIET)
    }
}

impl Drop for Loading {
    fn drop(&mut self) {
        if self.waiting {
            self.bytes();
        }
    }
}

// ── The pass ─────────────────────────────────────────────────────────

/// One server's cloud storage.
#[derive(Clone)]
pub struct Storage {
    pub client: Arc<Client>,
    pub addons: Arc<AddonState>,
    /// The database file and the server's id.
    pub key: (PathBuf, i64),
}

/// How far a pass has come.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// Files listed so far.
    Found(usize),
    /// The listing is over: every file is in the library.
    Listed { found: usize },
    /// Tags read so far, of those to read.
    Tags { found: usize, read: usize, of: usize },
}

/// Like [`crate::server_sync::run`]: files appear under their paths as they are
/// listed, then their tags and covers are read.
pub async fn run(
    db: &Mutex<Connection>,
    from: &Storage,
    gone: Gone,
    progress: impl FnMut(Step) + Send,
    cancel: impl Future<Output = ()> + Send,
) -> Result<Outcome, Failure> {
    recorded(db, from.key.1, pass(db, from, gone, progress), cancel).await
}

fn stored<T>(result: anyhow::Result<T>) -> Result<T, Failure> {
    result.map_err(|_| Failure::Storage)
}

fn folder_of(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(folder, _)| folder)
}

/// Stops the reading threads of a pass that is dropped.
struct StopOnDrop(Arc<AtomicBool>);

impl Drop for StopOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

async fn pass(
    db: &Mutex<Connection>,
    from: &Storage,
    gone: Gone,
    mut progress: impl FnMut(Step) + Send,
) -> Result<Outcome, Failure> {
    let server_id = from.key.1;
    let newest = stored(servers::newest(&*db.lock().await))?;
    let mut out = Outcome::default();
    let mut seen = HashSet::new();
    // by folder, the picture whose name says most that it is the cover
    let mut covers: HashMap<String, (u8, String)> = HashMap::new();
    let mut walk = Walk::new(from.client.clone());
    while let Some(entries) = walk.next().await? {
        let mut files = Vec::new();
        for e in entries {
            if let Some(named) = from_path(&e.path) {
                let size = e.size.and_then(|n| i64::try_from(n).ok());
                files.push(FileSong { named, size, stamp: servers::stamp_of(&e.stamp), path: e.path });
            } else if let Some(rank) = cover_rank(&e.name) {
                let folder = folder_of(&e.path).to_string();
                if covers.get(&folder).is_none_or(|(best, _)| rank < *best) {
                    covers.insert(folder, (rank, e.path));
                }
            }
        }
        if files.is_empty() {
            continue;
        }
        let n = stored(servers::upsert_files(&*db.lock().await, server_id, &files))?;
        out.counts.added += n.added;
        out.counts.updated += n.updated;
        out.counts.unchanged += n.unchanged;
        out.counts.restored += n.restored;
        seen.extend(files.into_iter().map(|f| f.path));
        progress(Step::Found(seen.len()));
    }
    // An unmounted drive answers with nothing; that says nothing about the songs here.
    let emptied = seen.is_empty()
        && stored(servers::get(&*db.lock().await, server_id))?.is_some_and(|s| s.song_count > 0);
    out.complete = walk.complete() && !emptied;
    if out.complete {
        let conn = db.lock().await;
        let marked = stored(servers::mark_missing(&conn, server_id, &seen, gone))?;
        // without the rows of files that only moved
        out.counts.added = stored(servers::added_since(&conn, server_id, newest))?;
        (out.missing, out.held_back) = (marked.missing, marked.held_back);
    }
    let found = seen.len();
    progress(Step::Listed { found });
    folder_covers(db, from, &covers).await?;
    tags(db, from, |read, of| progress(Step::Tags { found, read, of })).await?;
    Ok(out)
}

/// Give the songs without a cover the picture beside them.
async fn folder_covers(
    db: &Mutex<Connection>,
    from: &Storage,
    covers: &HashMap<String, (u8, String)>,
) -> Result<(), Failure> {
    let bare = stored(servers::without_art(&*db.lock().await, from.key.1))?;
    let mut by_folder: HashMap<&str, Vec<i64>> = HashMap::new();
    for song in &bare {
        by_folder.entry(folder_of(&song.path)).or_default().push(song.id);
    }
    let mut failures = 0;
    for (folder, songs) in by_folder {
        let Some((_, path)) = covers.get(folder) else { continue };
        let art = match picture(from, path).await {
            Ok(art) => {
                failures = 0;
                art
            }
            Err(e) => {
                failures += 1;
                if of_the_whole(&e) || failures >= MAX_FAILURES {
                    return Err(e.into());
                }
                None
            }
        };
        let Some(art) = art else { continue };
        let conn = db.lock().await;
        // each on its own would wait for the disk
        let tx = stored(aurora_core::db::write_tx(&conn).map_err(Into::into))?;
        for id in songs {
            stored(servers::set_art(&tx, id, &art))?;
        }
        stored(tx.commit().map_err(Into::into))?;
    }
    Ok(())
}

/// The picture at `path`, kept; `None` when this one cannot be had.
async fn picture(from: &Storage, path: &str) -> Result<Option<Art>, Error> {
    wait_for_songs(&from.key).await;
    let bytes = match from.client.paced(|| file(&from.addons, &from.client, path, None)).await {
        Ok(resp) if resp.status() == reqwest::StatusCode::OK => {
            match first_bytes(resp, COVER_BYTES + 1).await {
                Ok(bytes) if bytes.len() as u64 <= COVER_BYTES => bytes,
                Ok(_) => return Ok(None),
                Err(e) => return Err(e),
            }
        }
        Ok(_) => return Ok(None),
        Err(e @ (Error::Unreachable(_) | Error::Auth(_))) => return Err(e),
        Err(_) => return Ok(None),
    };
    Ok(tokio::task::spawn_blocking(move || keep_art(&bytes)).await.unwrap_or(None))
}

pub(crate) async fn wait_for_songs(key: &Key) {
    while Loading::busy(key) {
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

/// The body up to `max` bytes; the rest is not waited for.
async fn first_bytes(mut resp: reqwest::Response, max: u64) -> Result<Vec<u8>, Error> {
    const BROKE: Error = Error::Unreachable("the connection broke");
    let mut body = Vec::new();
    while (body.len() as u64) < max {
        let Some(chunk) = resp.chunk().await.map_err(|_| BROKE)? else { break };
        let left = usize::try_from(max - body.len() as u64).unwrap_or(usize::MAX);
        body.extend_from_slice(&chunk[..chunk.len().min(left)]);
    }
    Ok(body)
}

/// The bytes `first..=last` of a file.
async fn piece(from: &Storage, path: &str, first: u64, last: u64) -> Result<Vec<u8>, Error> {
    wait_for_songs(&from.key).await;
    let range = format!("bytes={first}-{last}");
    let resp = from.client.paced(|| file(&from.addons, &from.client, path, Some(&range))).await?;
    match resp.status().as_u16() {
        206 => first_bytes(resp, last - first + 1).await,
        // the whole file from the start: take what was asked for and hang up
        200 if first == 0 => first_bytes(resp, last + 1).await,
        _ => Err(Error::NotWebdav("it does not give parts of a file")),
    }
}

#[derive(Default)]
struct Read {
    tags: Option<FileTags>,
    art: Option<Art>,
    /// A large picture was fetched and could not be kept.
    lost: bool,
}

/// The folders and albums that have a cover, or are being given one.
type Claimed = Arc<StdMutex<HashSet<(String, Option<String>)>>>;

/// What one file says about itself; nothing when it cannot be read as audio.
async fn file_tags(from: Storage, song: Unread, claimed: Claimed, stop: Arc<AtomicBool>) -> (i64, Result<Read, Error>) {
    let id = song.id;
    let size = song.size.and_then(|n| u64::try_from(n).ok()).filter(|n| *n > 0);
    let (Some(size), Some(named)) = (size, from_path(&song.path)) else {
        return (id, Ok(Read::default()));
    };
    let handle = tokio::runtime::Handle::current();
    let read = tokio::task::spawn_blocking(move || {
        let mut pieces = Pieces::new(size, |first, last| {
            if stop.load(Ordering::Relaxed) {
                return Err(Error::Unreachable("the reading was stopped"));
            }
            handle.block_on(piece(&from, &song.path, first, last))
        });
        let mut looked = look(&mut pieces, &named.format);
        if let Some(e) = pieces.failed.take() {
            return Err(e);
        }
        let small = looked.tags.as_mut().and_then(|t| t.art.take());
        let mut art = small.and_then(|bytes| keep_art(&bytes));
        let album = looked.tags.as_ref().and_then(|t| t.album.clone()).or(named.album);
        let cover_of = (folder_of(&song.path).to_string(), album);
        // a picture that did not fit is fetched once for its folder and album
        let first = (art.is_some() || looked.picture_left)
            && claimed.lock().unwrap_or_else(|e| e.into_inner()).insert(cover_of);
        let mut lost = false;
        if looked.picture_left && first {
            art = large_picture(&mut pieces, &named.format).and_then(|bytes| keep_art(&bytes));
            if let Some(e) = pieces.failed.take() {
                return Err(e);
            }
            lost = art.is_none();
        }
        Ok(Read { tags: looked.tags, art, lost })
    })
    .await;
    // a file the reader trips over is read as one without tags
    (id, read.unwrap_or_else(|_| Ok(Read::default())))
}

/// Give the songs without a cover the one a song of their folder and album has.
async fn share_covers(db: &Mutex<Connection>, server_id: i64) -> Result<(), Failure> {
    let conn = db.lock().await;
    let all = stored(servers::covers(&conn, server_id))?;
    let key = |c: &Cover| (folder_of(&c.path).to_string(), c.album.clone());
    let with: HashMap<_, i64> = all.iter().filter(|c| c.has_art).map(|c| (key(c), c.id)).collect();
    // thousands of songs, each on its own, would each wait for the disk, and Aurora with them
    let tx = stored(aurora_core::db::write_tx(&conn).map_err(Into::into))?;
    for bare in all.iter().filter(|c| !c.has_art) {
        if let Some(from) = with.get(&key(bare)) {
            stored(servers::copy_art(&tx, *from, bare.id))?;
        }
    }
    stored(tx.commit().map_err(Into::into))
}

/// Read the tags still to be read, two files at a time.
async fn tags(
    db: &Mutex<Connection>,
    from: &Storage,
    mut progress: impl FnMut(usize, usize) + Send,
) -> Result<(), Failure> {
    let todo = stored(servers::unread(&*db.lock().await, from.key.1))?;
    let have = stored(servers::covers(&*db.lock().await, from.key.1))?;
    let have = have.into_iter().filter(|c| c.has_art || c.lost);
    let claimed: Claimed = Arc::new(StdMutex::new(
        have.map(|c| (folder_of(&c.path).to_string(), c.album)).collect(),
    ));
    let (of, mut read, mut failures) = (todo.len(), 0, 0);
    let stop = StopOnDrop(Arc::new(AtomicBool::new(false)));
    let mut todo = todo.into_iter();
    let mut running = JoinSet::new();
    let mut failed: HashMap<String, usize> = HashMap::new();
    loop {
        while running.len() < TAGS_AT_ONCE {
            let open = |song: &Unread| failed.get(folder_of(&song.path)).is_none_or(|n| *n < FOLDER_FAILURES);
            let Some(song) = todo.find(open) else { break };
            let folder = folder_of(&song.path).to_string();
            let tags = file_tags(from.clone(), song, claimed.clone(), stop.0.clone());
            running.spawn(async move { (folder, tags.await) });
        }
        let Some(done) = running.join_next().await else { break };
        let (folder, (id, result)) = done.map_err(|_| Failure::Storage)?;
        match result {
            Ok(got) => {
                failures = 0;
                let conn = db.lock().await;
                stored(servers::set_tags(&conn, id, got.tags.as_ref()))?;
                if let Some(art) = got.art {
                    stored(servers::set_art(&conn, id, &art))?;
                }
                if got.lost {
                    stored(servers::lose_cover(&conn, id))?;
                }
            }
            // the storage as a whole: go on from here next time
            Err(e) if of_the_whole(&e) => return Err(e.into()),
            // this file, for now
            Err(e) => {
                *failed.entry(folder).or_default() += 1;
                failures += 1;
                if failures >= MAX_FAILURES {
                    return Err(e.into());
                }
            }
        }
        read += 1;
        progress(read, of);
    }
    share_covers(db, from.key.1).await
}

#[cfg(test)]
mod tests {
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;

    const AUTH: &str = "Basic ZGVtbzpyaWdodCBob3JzZQ==";

    async fn redirecting(to: &str) -> MockServer {
        let server = MockServer::start().await;
        Mock::given(method("GET")).and(path("/a.mp3")).and(header("Authorization", AUTH))
            .respond_with(ResponseTemplate::new(302).insert_header("Location", to))
            .mount(&server).await;
        server
    }

    #[tokio::test]
    async fn the_typed_host_on_another_port_gets_the_range_and_no_login() {
        let cdn = MockServer::start().await;
        Mock::given(method("GET")).and(path("/signed")).and(header("Range", "bytes=1-2"))
            .respond_with(ResponseTemplate::new(206).set_body_string("bc"))
            .mount(&cdn).await;
        let server = redirecting(&format!("{}/signed?sig=x", cdn.uri())).await;
        let client = Client::new(&server.uri(), "demo", "right horse").unwrap();
        let resp = file(&AddonState::new(), &client, "a.mp3", Some("bytes=1-2")).await.unwrap();
        assert_eq!(resp.text().await.unwrap(), "bc");
        let seen = cdn.received_requests().await.unwrap();
        assert!(seen.iter().all(|r| !r.headers.contains_key("authorization")), "the login stayed behind");
    }

    #[tokio::test]
    async fn another_host_passes_the_add_on_rules_or_is_not_asked() {
        let cdn = MockServer::start().await;
        // the same mock, named as another host: plain http and loopback
        let elsewhere = format!("http://localhost:{}/signed?sig=x", cdn.address().port());
        let server = redirecting(&elsewhere).await;
        let client = Client::new(&server.uri(), "demo", "right horse").unwrap();
        let e = file(&AddonState::new(), &client, "a.mp3", None).await.unwrap_err();
        let said = format!("{e} {e:?}");
        assert!(matches!(e, Error::Unreachable(_)) && !said.contains("sig=x"), "{said}");
        assert!(cdn.received_requests().await.unwrap().is_empty());

        let private = redirecting("https://192.168.0.1/signed").await;
        let client = Client::new(&private.uri(), "demo", "right horse").unwrap();
        assert!(file(&AddonState::new(), &client, "a.mp3", None).await.is_err());
    }
}
