//! The files that lyrics are translated with, in `models/` in the data folder. Nothing is fetched before it is asked
//! for. A file gets its name when its size and hash are right; from then on its size says that it is here.

mod table;
mod unpack;

use std::collections::HashMap;
use std::future::Future;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, MutexGuard};

use serde::Serialize;
use tokio::sync::Mutex;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::own_folder::OwnFolder;
use crate::routes::addons::{AddonState, fetch_from};
pub use table::{ADDRESS, File, Language, TABLE, Table};
use unpack::Unpacker;

/// Why a language did not come.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    Offline,
    DiskFull,
    Damaged,
    Other,
}

impl Reason {
    fn of(e: &io::Error) -> Self {
        match e.kind() {
            ErrorKind::StorageFull | ErrorKind::QuotaExceeded => Reason::DiskFull,
            _ => Reason::Other,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    Absent,
    Loading,
    Ready,
    Failed,
}

#[derive(Debug, Serialize)]
pub struct Shown {
    id: &'static str,
    /// Of a language that is not whole, only what is still to come.
    download: u64,
    size: u64,
    /// What its files here take up, whole or not all there yet.
    here: u64,
    state: State,
    done: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<Reason>,
}

#[derive(Debug, Serialize)]
pub struct Status {
    languages: Vec<Shown>,
    engine_ready: bool,
}

/// A language that loads or waits for its turn.
struct Job {
    stop: CancellationToken,
    came: Arc<AtomicU64>,
    total: u64,
    task: JoinHandle<()>,
}

#[derive(Default)]
struct Live {
    jobs: HashMap<&'static str, Job>,
    failed: HashMap<&'static str, Reason>,
}

pub struct Translator {
    base: String,
    table: &'static Table,
    live: StdMutex<Live>,
    /// Held while a language is started or removed.
    change: Mutex<()>,
    /// Held by the language that loads.
    turn: Mutex<()>,
}

impl Default for Translator {
    fn default() -> Self {
        Self::new(ADDRESS, &TABLE)
    }
}

/// The end of a job that did not get to its own.
enum End {
    Stopped,
    Failed(Reason),
}

impl From<Reason> for End {
    fn from(reason: Reason) -> Self {
        End::Failed(reason)
    }
}

impl From<io::Error> for End {
    fn from(e: io::Error) -> Self {
        End::Failed(Reason::of(&e))
    }
}

async fn unless<T>(stop: &CancellationToken, work: impl Future<Output = T>) -> Result<T, End> {
    tokio::select! {
        () = stop.cancelled() => Err(End::Stopped),
        done = work => Ok(done),
    }
}

/// Never given up half way, so that no file is open any more when a job has ended.
async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, End> + Send + 'static) -> Result<T, End> {
    tokio::task::spawn_blocking(work).await.unwrap_or(Err(End::Failed(Reason::Other)))
}

fn is_here(folder: &OwnFolder, file: &File) -> bool {
    folder.find(file.name()).is_some_and(|(_, facts)| facts.len() == file.size)
}

fn all_here(folder: &OwnFolder, language: &Language) -> bool {
    language.files.iter().all(|f| is_here(folder, f))
}

impl Translator {
    /// `base` ends in a slash; the assets of `table` lie right under it.
    pub fn new(base: &str, table: &'static Table) -> Self {
        Self { base: base.into(), table, live: StdMutex::default(), change: Mutex::default(), turn: Mutex::default() }
    }

    pub fn language(&self, id: &str) -> Option<&'static Language> {
        self.table.language(id)
    }

    fn live(&self) -> MutexGuard<'_, Live> {
        self.live.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn folder(&self, data: &Path) -> OwnFolder {
        let table = self.table;
        OwnFolder::new(data.join("models"), move |name| table.files().any(|f| f.name() == name || f.part() == name))
    }

    pub fn status(&self, data: &Path) -> Status {
        // before the folder is looked at: what ends in between is seen there
        let (loading, failed) = {
            let live = self.live();
            let done = |job: &Job| (job.came.load(Ordering::Relaxed) as f64 / job.total as f64).min(1.0);
            let loading: HashMap<_, _> = live.jobs.iter().map(|(id, job)| (*id, done(job))).collect();
            (loading, live.failed.clone())
        };
        let folder = self.folder(data);
        let engine_ready = is_here(&folder, &self.table.engine);
        let missing = (!engine_ready).then_some(&self.table.engine);
        let languages = self.table.languages.iter().map(|language| {
            let (state, done, reason) = if let Some(done) = loading.get(language.id) {
                (State::Loading, *done, None)
            } else if (engine_ready || !language.needs_engine) && all_here(&folder, language) {
                (State::Ready, 1.0, None)
            } else if let Some(reason) = failed.get(language.id) {
                (State::Failed, 0.0, Some(*reason))
            } else {
                (State::Absent, 0.0, None)
            };
            let files = || language.files.iter().chain(missing.filter(|_| language.needs_engine));
            let to_come = |f: &&File| matches!(state, State::Ready) || !is_here(&folder, f);
            let download = files().filter(to_come).map(|f| f.download).sum();
            let here = language.files.iter().filter(|f| is_here(&folder, f)).map(|f| f.size).sum();
            Shown { id: language.id, download, size: files().map(|f| f.size).sum(), here, state, done, reason }
        });
        Status { languages: languages.collect(), engine_ready }
    }

    pub fn engine(&self, data: &Path) -> Option<PathBuf> {
        let folder = self.folder(data);
        is_here(&folder, &self.table.engine).then(|| folder.find(self.table.engine.name()))?.map(|(path, _)| path)
    }

    /// Where a file of a language is, when all of the language is here.
    pub fn file(&self, data: &Path, id: &str, kind: &str) -> Option<PathBuf> {
        let language = self.language(id)?;
        let file = language.files.iter().find(|f| f.kind == kind)?;
        if language.needs_engine {
            self.engine(data)?;
        }
        let folder = self.folder(data);
        all_here(&folder, language).then(|| folder.find(file.name()))?.map(|(path, _)| path)
    }
}

/// Loads a language, unless it is here or loading.
pub async fn start(addons: &Arc<AddonState>, data: &Path, language: &'static Language) {
    let translator = &addons.translator;
    let _change = translator.change.lock().await;
    let mut live = translator.live();
    let folder = translator.folder(data);
    let engine = &translator.table.engine;
    let engine = (language.needs_engine && !is_here(&folder, engine)).then_some(engine);
    if live.jobs.contains_key(language.id) || (engine.is_none() && all_here(&folder, language)) {
        return;
    }
    live.failed.remove(language.id);
    let files: Vec<&'static File> = engine.into_iter().chain(language.files).collect();
    let total = files.iter().map(|f| f.download).sum();
    let (stop, came) = (CancellationToken::new(), Arc::new(AtomicU64::new(0)));
    let load = Load { addons: addons.clone(), folder, files, stop: stop.clone(), came: came.clone() };
    // it cannot end before it is in the list: `live` is held
    let task = tokio::spawn(async move {
        let end = load.run().await;
        let mut live = load.addons.translator.live();
        live.jobs.remove(language.id);
        if let Err(End::Failed(reason)) = end {
            live.failed.insert(language.id, reason);
        }
    });
    live.jobs.insert(language.id, Job { stop, came, total, task });
}

/// Stops a language that loads and removes its files, and the engine when no other language that needs it is here or on
/// its way.
/// To be run to its end.
pub async fn remove(addons: &AddonState, data: &Path, language: &'static Language) -> io::Result<()> {
    let translator = &addons.translator;
    let _change = translator.change.lock().await;
    let job = translator.live().jobs.remove(language.id);
    if let Some(job) = job {
        job.stop.cancel();
        let _ = job.task.await;
    }
    let folder = translator.folder(data);
    let on_its_way = {
        let mut live = translator.live();
        live.failed.remove(language.id);
        live.jobs.keys().any(|id| translator.language(id).is_some_and(|l| l.needs_engine))
    };
    // looked at after the jobs: one that has just ended is here
    let mut others = translator.table.languages.iter().filter(|l| l.needs_engine && l.id != language.id);
    let engine = (!on_its_way && !others.any(|l| all_here(&folder, l))).then_some(&translator.table.engine);
    let files = language.files.iter().chain(engine);
    files.map(|f| folder.remove(&f.part()).and(folder.remove(f.name()))).fold(Ok(()), io::Result::and)
}

struct Load {
    addons: Arc<AddonState>,
    folder: OwnFolder,
    files: Vec<&'static File>,
    stop: CancellationToken,
    came: Arc<AtomicU64>,
}

impl Load {
    async fn run(&self) -> Result<(), End> {
        let translator = &self.addons.translator;
        let _turn = unless(&self.stop, translator.turn.lock()).await?;
        for file in translator.table.files() {
            self.folder.remove(&file.part())?;
        }
        let mut before = 0;
        for file in &self.files {
            // the language before this one may have brought the engine
            if !is_here(&self.folder, file) {
                let got = self.fetch(file, before).await;
                if got.is_err() {
                    let _ = self.folder.remove(&file.part());
                }
                got?;
            }
            before += file.download;
            self.came.store(before, Ordering::Relaxed);
        }
        Ok(())
    }

    async fn fetch(&self, file: &'static File, before: u64) -> Result<(), End> {
        let asked = fetch_from(&self.addons, &self.addons.translator.base, file.asset);
        let mut resp = unless(&self.stop, asked).await?.ok_or(Reason::Offline)?;
        if resp.status() != 200 {
            return Err(Reason::Other.into());
        }
        if resp.content_length().is_some_and(|said| said != file.download) {
            return Err(Reason::Damaged.into());
        }
        let mut unpacker = Unpacker::new(self.folder.fresh(&file.part())?, file.size);
        let mut got = 0;
        while let Some(chunk) = unless(&self.stop, resp.chunk()).await?.map_err(|_| Reason::Offline)? {
            got += chunk.len() as u64;
            if got > file.download {
                return Err(Reason::Damaged.into());
            }
            unpacker = blocking(move || {
                unpacker.push(&chunk)?;
                Ok(unpacker)
            })
            .await?;
            self.came.store(before + got, Ordering::Relaxed);
        }
        blocking(move || Ok(unpacker.finish(file.sha256)?.sync_all()?)).await?;
        // one of the wrong size may lie there
        self.folder.remove(file.name())?;
        Ok(self.folder.rename(&file.part(), file.name())?)
    }
}
