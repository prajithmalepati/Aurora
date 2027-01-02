//! Songs kept on this computer. A list says what is wanted (`aurora_core::db::kept`); the task started by [`start`]
//! fetches what is missing, two songs at a time, and removes what no list needs any more. A copy counts once its row
//! is in `kept_files`: the row is written after the file is whole, and goes before the file does.

mod fetch;
mod folder;
pub mod played;

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs::Metadata;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex as StdMutex, MutexGuard};
use std::time::Duration;

use aurora_core::db::kept::{self, Copy, List, Song};
use aurora_core::subsonic::Error;
use axum::extract::{Request, State};
use axum::http::Method;
use axum::middleware::Next;
use axum::response::Response;
use serde::{Deserialize, Serialize};
use tokio::sync::Notify;
use tokio::task::{AbortHandle, JoinSet};
use tokio::time::Instant;

use crate::AppState;
use crate::routes::servers::{Remote, client_for};
use fetch::{Fault, fetch, largest};
use folder::{Folder, note_of, part_of};

const AT_ONCE: usize = 2;
/// Several changes in a row are looked at once.
const SETTLE: Duration = Duration::from_millis(300);
/// Changes nobody told of are seen this long after.
const LOOK_AGAIN: Duration = Duration::from_secs(60);
/// The first pause after a server failed; each further one is twice as long.
const FIRST_PAUSE: Duration = Duration::from_secs(2);
const LONGEST_PAUSE: Duration = Duration::from_secs(300);
/// For a file the server does not have, has another one of, or that is too large.
const FILE_PAUSE: Duration = Duration::from_secs(6 * 3600);
const DISK_PAUSE: Duration = Duration::from_secs(600);

const GB: u64 = 1024 * 1024 * 1024;
/// The limits to choose from, in GB.
pub const LIMITS: [u64; 5] = [5, 10, 25, 50, 100];
const USUAL_LIMIT: u64 = 10;

/// Why nothing more is fetched.
#[derive(Debug, Clone, core::marker::Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Stop {
    Limit,
    DiskFull,
    /// The folder cannot be written.
    Folder,
    SignIn,
    Unreachable,
}

#[derive(Default)]
struct Live {
    /// The kept lists and their songs, as last looked at.
    lists: Vec<(List, Vec<i64>)>,
    looked: bool,
    /// Songs being fetched or waiting for it.
    left: usize,
    stopped: Option<Stop>,
}

/// The kept songs of one library.
pub struct Keeper {
    db_path: PathBuf,
    folder: Folder,
    wake: Notify,
    /// Whoever failed is asked again without waiting.
    forgive: AtomicBool,
    live: StdMutex<Live>,
}

static KEEPERS: LazyLock<StdMutex<HashMap<PathBuf, Arc<Keeper>>>> = LazyLock::new(Default::default);

/// The keeper of the library at `db_path`.
fn keeper(db_path: &Path) -> Arc<Keeper> {
    let mut all = KEEPERS.lock().unwrap_or_else(|e| e.into_inner());
    all.entry(db_path.to_path_buf())
        .or_insert_with(|| {
            let data = db_path.parent().unwrap_or_else(|| Path::new("."));
            Arc::new(Keeper {
                db_path: db_path.to_path_buf(),
                folder: Folder::new(data),
                wake: Notify::new(),
                forgive: AtomicBool::new(false),
                live: StdMutex::default(),
            })
        })
        .clone()
}

/// Something has changed that kept lists may follow. With `forgive`, failed servers are asked again at once.
pub fn wake(state: &AppState, forgive: bool) {
    let Some(db_path) = &state.db_path else { return };
    let keeper = keeper(db_path);
    if forgive {
        keeper.forgive.store(true, Ordering::Relaxed);
    }
    keeper.wake.notify_one();
}

/// Wakes the keeper after every request that may have changed a list, a song or a server.
pub async fn follow_changes(State(state): State<Arc<AppState>>, request: Request, next: Next) -> Response {
    let path = request.uri().path();
    let writes = !matches!(*request.method(), Method::GET | Method::HEAD | Method::OPTIONS)
        && ["/api/playlists", "/api/songs", "/api/servers", "/api/kept"].iter().any(|p| path.starts_with(p))
        && !path.ends_with("/played")
        && !path.ends_with("/by-ids");
    let asks_again = path.starts_with("/api/servers") || path.starts_with("/api/kept");
    let answer = next.run(request).await;
    if writes && answer.status().is_success() {
        wake(&state, asks_again);
    }
    answer
}

// ── The limit ────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
struct Settings {
    /// `None` is no limit.
    limit_gb: Option<u64>,
    /// Songs of a source Aurora brings along are kept once they have played.
    #[serde(default)]
    played: bool,
    /// Where the folder for these is; `None` is the data folder.
    #[serde(default)]
    place: Option<PathBuf>,
}

fn settings_file(db_path: &Path) -> PathBuf {
    db_path.with_file_name("kept.json")
}

fn read_settings(db_path: &Path) -> Settings {
    let read = std::fs::read(settings_file(db_path)).ok().and_then(|b| serde_json::from_slice(&b).ok());
    read.unwrap_or(Settings { limit_gb: Some(USUAL_LIMIT), played: false, place: None })
}

fn write_settings(db_path: &Path, settings: &Settings) -> std::io::Result<()> {
    let file = settings_file(db_path);
    let new = file.with_extension("json.new");
    std::fs::write(&new, serde_json::to_vec(settings)?)?;
    std::fs::rename(new, file)
}

/// In bytes; `None` is no limit.
fn limit(db_path: &Path) -> Option<u64> {
    read_settings(db_path).limit_gb.map(|gb| gb.saturating_mul(GB))
}

pub fn set_limit(db_path: &Path, limit_gb: Option<u64>) -> std::io::Result<()> {
    write_settings(db_path, &Settings { limit_gb, ..read_settings(db_path) })
}

// ── What there is ────────────────────────────────────────────────────

/// A kept list and how far it has come.
#[derive(Debug, Clone, Serialize)]
pub struct Shown {
    #[serde(flatten)]
    pub list: List,
    pub songs: usize,
    pub kept: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct Status {
    pub lists: Vec<Shown>,
    /// The songs of these lists that have a whole copy here, of the file the server has now.
    pub here: BTreeSet<i64>,
    /// Without the copies no list needs any more, even while one of them still plays.
    pub bytes: u64,
    /// In bytes; `None` is no limit.
    pub limit: Option<u64>,
    /// Songs still to come.
    pub left: usize,
    pub stopped: Option<Stop>,
}

pub async fn status(state: &AppState, db_path: &Path) -> anyhow::Result<Status> {
    let keeper = keeper(db_path);
    if !keeper.live().looked {
        keeper.look().await?;
    }
    let ((whole, gone), copies) = {
        let conn = state.conn.lock().await;
        (kept::state(&conn)?, kept::copies(&conn)?)
    };
    let live = keeper.live();
    let needed: HashSet<i64> = live.lists.iter().flat_map(|(_, songs)| songs).copied().collect();
    let named: Vec<String> = copies.into_iter().filter(|c| needed.contains(&c.song_id)).map(|c| c.name).collect();
    // a folder that cannot be read is told of by `stopped`
    let bytes = keeper.folder.leaving(&named).and_then(|leaving| keeper.folder.bytes(&leaving)).unwrap_or(0);
    let here = needed.intersection(&whole).copied().collect();
    let lists = live.lists.iter().map(|(list, songs)| {
        let kept = songs.iter().filter(|id| whole.contains(id)).count();
        // a song the server has lost will not come any more
        let lost = songs.iter().filter(|id| gone.contains(id) && !whole.contains(id)).count();
        Shown { list: list.clone(), songs: songs.len() - lost, kept }
    });
    Ok(Status {
        lists: lists.collect(),
        here,
        bytes,
        limit: limit(db_path),
        left: live.left,
        stopped: live.stopped,
    })
}

/// Reads the lists anew after one was added or taken away.
pub async fn look_now(db_path: &Path) -> anyhow::Result<()> {
    keeper(db_path).look().await
}

/// The copy of a song and its file's facts, when it is whole: that of the file the server has now or, with `older`,
/// of any before it. One that cannot be read is forgotten, and fetched again.
pub async fn copy_of(state: &AppState, song_id: i64, older: bool) -> Option<(PathBuf, Metadata)> {
    let keeper = keeper(state.db_path.as_deref()?);
    let (copy, current) = kept::copy(&*state.conn.lock().await, song_id).ok()??;
    if !current && !older {
        return None;
    }
    let found = keeper.folder.find(&copy.name).filter(|(path, facts)| {
        facts.len() == copy.size && std::fs::File::open(path).is_ok()
    });
    if found.is_none() {
        let _ = kept::forget_copy(&*state.conn.lock().await, &copy.name);
        wake(state, false);
    }
    found
}

impl Keeper {
    fn live(&self) -> MutexGuard<'_, Live> {
        self.live.lock().unwrap_or_else(|e| e.into_inner())
    }

    async fn look(&self) -> anyhow::Result<()> {
        let db_path = self.db_path.clone();
        let wanted = tokio::task::spawn_blocking(move || {
            kept::wanted(&aurora_core::db::open_and_migrate(&db_path)?)
        })
        .await??;
        let mut live = self.live();
        live.lists = wanted.lists;
        live.looked = true;
        Ok(())
    }
}

// ── Keeping ──────────────────────────────────────────────────────────

/// Fetches and removes from now on, for as long as the program runs.
pub fn start(state: Arc<AppState>) -> Option<tokio::task::JoinHandle<()>> {
    let keeper = keeper(state.db_path.as_deref()?);
    let work = Work {
        state,
        keeper,
        running: JoinSet::new(),
        going: HashMap::new(),
        remotes: HashMap::new(),
        servers: HashMap::new(),
        files: HashMap::new(),
        failures: HashMap::new(),
        disk: None,
        no_room: false,
    };
    Some(tokio::spawn(work.run()))
}

/// A song to fetch, and the size of the older copy it takes the place of.
struct Job {
    song: Song,
    old: u64,
}

struct Going {
    task: AbortHandle,
    stamp: String,
    /// Its share of the limit, less what the older copy gives back. Not known before the server has said it.
    takes: Option<u64>,
}

/// A server that failed.
struct Pause {
    /// `None` until something about the server changes: its sign-in was refused.
    until: Option<Instant>,
    times: u32,
}

impl Pause {
    fn is_on(&self) -> bool {
        self.until.is_none_or(|until| until > Instant::now())
    }
}

struct Work {
    state: Arc<AppState>,
    keeper: Arc<Keeper>,
    running: JoinSet<(Song, Result<u64, Fault>)>,
    going: HashMap<i64, Going>,
    remotes: HashMap<i64, Arc<Remote>>,
    servers: HashMap<i64, Pause>,
    /// Files not to be asked for before then, by song and stamp.
    files: HashMap<(i64, String), Instant>,
    /// Who has failed often comes last.
    failures: HashMap<i64, u32>,
    disk: Option<(Stop, Instant)>,
    no_room: bool,
}

/// What a look at the lists, the rows and the folder gave.
#[derive(Default)]
struct Plan {
    lists: Vec<(List, Vec<i64>)>,
    jobs: Vec<Job>,
    needed: HashSet<i64>,
}

/// Brings rows and folder in line with the lists, and says what is missing.
fn plan(db_path: &Path, folder: &Folder) -> anyhow::Result<Plan> {
    let conn = aurora_core::db::open_and_migrate(db_path)?;
    // before the lists are read: a missing song goes for a copy that is whole, not for its row
    for copy in kept::copies(&conn)? {
        if folder.find(&copy.name).is_none_or(|(_, facts)| facts.len() != copy.size) {
            kept::forget_copy(&conn, &copy.name)?;
        }
    }
    let wanted = kept::wanted(&conn)?;
    let needed: HashSet<i64> = wanted.songs.iter().map(|s| s.id).collect();
    let mut copies = HashMap::new();
    for copy in kept::copies(&conn)? {
        if needed.contains(&copy.song_id) {
            copies.insert(copy.song_id, copy);
        } else {
            kept::forget_copy(&conn, &copy.name)?;
        }
    }
    let mut jobs = Vec::new();
    for song in wanted.songs {
        let copy = copies.get(&song.id);
        if !song.gone && copy.is_none_or(|c| c.stamp != song.stamp) {
            jobs.push(Job { old: copy.map_or(0, |c| c.size), song });
        }
    }
    let mut stays: HashSet<String> = copies.into_values().map(|c| c.name).collect();
    stays.extend(jobs.iter().flat_map(|j| [part_of(j.song.id), note_of(j.song.id)]));
    for name in folder.names()?.iter().filter(|name| !stays.contains(*name)) {
        // one that the own engine has loaded, or that is still being read, stays; the next look tries again
        let _ = folder.remove(name);
    }
    Ok(Plan { lists: wanted.lists, jobs, needed })
}

impl Work {
    async fn run(mut self) {
        loop {
            let mut jobs = self.look().await;
            loop {
                self.fill(&mut jobs).await;
                self.tell(&jobs);
                let wait = self.wait(&jobs);
                tokio::select! {
                    Some(done) = self.running.join_next(), if !self.running.is_empty() => self.ended(done, &mut jobs).await,
                    () = self.keeper.wake.notified() => {
                        tokio::time::sleep(SETTLE).await;
                        break;
                    }
                    () = tokio::time::sleep(wait) => break,
                }
            }
        }
    }

    /// What is to be fetched now. Stops what no list needs any more.
    async fn look(&mut self) -> Vec<Job> {
        if self.keeper.forgive.swap(false, Ordering::Relaxed) {
            self.remotes.clear();
            self.servers.clear();
            self.files.clear();
            self.disk = None;
        }
        self.no_room = false;
        let files = !matches!(self.keeper.folder.names().as_deref(), Ok([]));
        let nothing = !files && !kept::any(&*self.state.conn.lock().await).unwrap_or(true);
        let made = if nothing {
            Ok(Plan::default())
        } else {
            let keeper = self.keeper.clone();
            let made = tokio::task::spawn_blocking(move || plan(&keeper.db_path, &keeper.folder));
            made.await.unwrap_or_else(|e| Err(e.into()))
        };
        let made = match made {
            Ok(made) => made,
            Err(e) => {
                // nothing is known, so nothing is stopped or started
                let code = e.downcast_ref().and_then(rusqlite::Error::sqlite_error_code);
                if code != Some(rusqlite::ErrorCode::DatabaseBusy) {
                    self.disk = Some((Stop::Folder, Instant::now() + LOOK_AGAIN));
                }
                return Vec::new();
            }
        };
        let stamps: HashMap<i64, &str> = made.jobs.iter().map(|j| (j.song.id, j.song.stamp.as_str())).collect();
        self.going.retain(|id, going| {
            let stays = made.needed.contains(id) && stamps.get(id) == Some(&going.stamp.as_str());
            if !stays {
                going.task.abort();
            }
            stays
        });
        let mut live = self.keeper.live();
        live.lists = made.lists;
        live.looked = true;
        drop(live);
        let mut jobs = made.jobs;
        jobs.sort_by_key(|j| self.failures.get(&j.song.id).copied().unwrap_or(0));
        jobs
    }

    fn may_start(&self, job: &Job) -> bool {
        !self.going.contains_key(&job.song.id)
            && !self.servers.get(&job.song.server_id).is_some_and(Pause::is_on)
            && self.files.get(&(job.song.id, job.song.stamp.clone())).is_none_or(|until| *until <= Instant::now())
    }

    /// Starts as many as may run at once.
    async fn fill(&mut self, jobs: &mut Vec<Job>) {
        while self.going.len() < AT_ONCE && !self.no_room && self.disk.is_none_or(|(_, until)| until <= Instant::now()) {
            self.disk = None;
            let Some((at, room)) = self.next(jobs) else { return };
            let server_id = jobs[at].song.server_id;
            let remote = match self.remotes.get(&server_id) {
                Some(remote) => remote.clone(),
                None => match client_for(&self.state, server_id).await {
                    Ok(remote) => self.remotes.entry(server_id).or_insert(Arc::new(remote)).clone(),
                    Err(_) => {
                        self.servers.insert(server_id, Pause { until: None, times: 0 });
                        continue;
                    }
                },
            };
            if jobs[at].song.size.is_some_and(|size| size > largest(&remote)) {
                self.leave_for_now(&jobs[at].song);
                continue;
            }
            let Job { song, old } = jobs.remove(at);
            let takes = song.size.map(|size| size.saturating_sub(old));
            let (id, stamp) = (song.id, song.stamp.clone());
            let keeper = self.keeper.clone();
            let task = self.running.spawn(async move {
                let key = (keeper.db_path.clone(), server_id);
                let got = fetch(&keeper.folder, &remote, &song, room, &key).await;
                (song, got)
            });
            self.going.insert(id, Going { task, stamp, takes });
        }
    }

    /// The next song that may start, and how large it may be. When there is no room for it, one of which a part is
    /// there already may still fit, as that part takes up room as it is.
    fn next(&mut self, jobs: &[Job]) -> Option<(usize, Option<u64>)> {
        let Some(limit) = limit(&self.keeper.db_path) else {
            return jobs.iter().position(|j| self.may_start(j)).map(|at| (at, None));
        };
        // how much it will take is not known, so nothing can be promised to another
        if self.going.values().any(|g| g.takes.is_none()) {
            return None;
        }
        let mut full = false;
        for (at, job) in jobs.iter().enumerate().filter(|(_, j)| self.may_start(j)) {
            if full && self.keeper.folder.find(&part_of(job.song.id)).is_none() {
                continue;
            }
            let room = match self.room(limit, job) {
                Ok(room) => room,
                Err(_) => {
                    self.disk = Some((Stop::Folder, Instant::now() + DISK_PAUSE));
                    return None;
                }
            };
            if job.song.size.unwrap_or(1) <= room {
                return Some((at, Some(room)));
            }
            full = true;
        }
        self.no_room = full;
        None
    }

    /// What the limit leaves for `job`: everything in the folder counts but its own part and older copy. A song on its
    /// way counts whole, or with what is there of it when that is more.
    fn room(&self, limit: u64, job: &Job) -> std::io::Result<u64> {
        let mut but = vec![part_of(job.song.id), note_of(job.song.id)];
        but.extend(self.going.keys().map(|id| part_of(*id)));
        let folder = &self.keeper.folder;
        let lies = folder.bytes(&but)?.saturating_sub(job.old);
        let there = |id: &i64| folder.find(&part_of(*id)).map_or(0, |(_, facts)| facts.len());
        let coming: u64 = self.going.iter().map(|(id, g)| g.takes.unwrap_or(0).max(there(id))).sum();
        Ok(limit.saturating_sub(lies).saturating_sub(coming))
    }

    /// Asks for this version of a file no more for some hours.
    fn leave_for_now(&mut self, song: &Song) {
        self.files.insert((song.id, song.stamp.clone()), Instant::now() + FILE_PAUSE);
    }

    async fn ended(
        &mut self,
        done: Result<(Song, Result<u64, Fault>), tokio::task::JoinError>,
        jobs: &mut Vec<Job>,
    ) {
        let (song, got) = match done {
            Ok(done) => done,
            Err(e) => {
                self.going.retain(|_, g| g.task.id() != e.id());
                return;
            }
        };
        // stopped at the last moment, or started again since
        if self.going.get(&song.id).is_none_or(|g| g.stamp != song.stamp) {
            return;
        }
        self.going.remove(&song.id);
        // what it took, or did not take after all, may leave room for another
        self.no_room = false;
        jobs.retain(|j| j.song.id != song.id);
        let fault = match got {
            Ok(size) => match self.take_in(&song, size).await {
                Ok(()) => {
                    self.servers.remove(&song.server_id);
                    self.failures.remove(&song.id);
                    return;
                }
                Err(e) => Fault::Disk(e),
            },
            Err(fault) => fault,
        };
        *self.failures.entry(song.id).or_default() += 1;
        match fault {
            Fault::NoRoom => self.no_room = true,
            Fault::Disk(e) => {
                let full = matches!(e.kind(), ErrorKind::StorageFull | ErrorKind::QuotaExceeded);
                let stop = if full { Stop::DiskFull } else { Stop::Folder };
                self.disk = Some((stop, Instant::now() + DISK_PAUSE));
            }
            Fault::Changed | Fault::TooLarge | Fault::Remote(Error::NotFound) => self.leave_for_now(&song),
            Fault::Remote(Error::Auth(_)) => {
                self.servers.insert(song.server_id, Pause { until: None, times: 0 });
            }
            Fault::Remote(_) => {
                let pause = self.servers.entry(song.server_id).or_insert(Pause { until: Some(Instant::now()), times: 0 });
                // two that failed together are one failure, and a refused sign-in stays one
                if !pause.is_on() {
                    let wait = FIRST_PAUSE.saturating_mul(1 << pause.times.min(16)).min(LONGEST_PAUSE);
                    *pause = Pause { until: Some(Instant::now() + wait), times: pause.times + 1 };
                }
            }
        }
        // it is still missing
        jobs.push(Job { old: 0, song });
    }

    /// Makes a whole part the copy of its song.
    async fn take_in(&self, song: &Song, size: u64) -> std::io::Result<()> {
        let folder = &self.keeper.folder;
        let name = folder.finish(song.id, &song.format)?;
        let _ = folder.remove(&note_of(song.id));
        let copy = Copy { song_id: song.id, name, stamp: song.stamp.clone(), size };
        let old = {
            let conn = self.state.conn.lock().await;
            let old = kept::copy(&conn, song.id).ok().flatten().map(|(old, _)| old.name);
            // the song may have left the library meanwhile
            if kept::set_copy(&conn, &copy).is_err() { Some(copy.name) } else { old }
        };
        if let Some(old) = old {
            let _ = folder.remove(&old);
        }
        Ok(())
    }

    fn tell(&self, jobs: &[Job]) {
        let missing: Vec<&Job> = jobs.iter().filter(|j| !self.going.contains_key(&j.song.id)).collect();
        let pauses = || missing.iter().filter_map(|j| self.servers.get(&j.song.server_id)).filter(|p| p.is_on());
        let stopped = if missing.is_empty() {
            None
        } else if let Some((stop, _)) = self.disk {
            Some(stop)
        } else if self.no_room {
            Some(Stop::Limit)
        } else if pauses().any(|p| p.until.is_none()) {
            Some(Stop::SignIn)
        } else {
            pauses().next().map(|_| Stop::Unreachable)
        };
        let mut live = self.keeper.live();
        live.left = missing.len() + self.going.len();
        live.stopped = stopped;
    }

    /// Until something is to be tried again, or looked at again.
    fn wait(&self, jobs: &[Job]) -> Duration {
        let now = Instant::now();
        let servers = self.servers.values().filter_map(|p| p.until).filter(|until| *until > now);
        let soonest = if jobs.is_empty() { None } else { servers.min() };
        soonest.map_or(LOOK_AGAIN, |until| (until - now).min(LOOK_AGAIN))
    }
}
