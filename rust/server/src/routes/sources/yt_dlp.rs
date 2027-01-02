//! The listener's own yt-dlp: found, started and read. Aurora never contains it, fetches it or updates it, and on a
//! computer nothing that comes with a request says which program is started. For a phone see [`super::python`].

use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use aurora_core::proxy::{self, Way};
use axum::http::StatusCode;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, Command};
use tokio::sync::Semaphore;

use super::python::Python;
use super::winget::{self, Winget};
use super::{Refusal, When};

/// The answer to a search is a few dozen kilobytes.
const MOST_READ: u64 = 4 * 1024 * 1024;
const MOST_SAID: u64 = 64 * 1024;
const PATIENCE: Duration = Duration::from_secs(30);
/// For its first start, where Python translates it for all others.
const FIRST_PATIENCE: Duration = Duration::from_secs(120);
/// Between two questions nobody waits for.
const PAUSE: Duration = Duration::from_secs(2);

const NAME: &str = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };
/// What yt-dlp plays YouTube with.
const DENO: &str = if cfg!(windows) { "deno.exe" } else { "deno" };

/// Where yt-dlp comes from.
pub(super) enum Origin {
    /// It is looked for where programs are installed.
    Installed,
    Given(PathBuf),
    HandedOver(Arc<Python>),
}

impl Origin {
    fn program(&self) -> Option<PathBuf> {
        match self {
            Self::Given(given) => is_program(given).then(|| given.clone()),
            Self::Installed => found(NAME),
            Self::HandedOver(python) => python.program(),
        }
    }

    /// Whether Deno is here as well; a given yt-dlp has it beside it.
    fn has_deno(&self) -> bool {
        match self {
            Self::Given(given) => is_program(&given.with_file_name(DENO)),
            Self::Installed => found(DENO).is_some(),
            Self::HandedOver(_) => false,
        }
    }
}

pub(super) struct YtDlp {
    from: Arc<Origin>,
    /// What installs it, where the system can.
    winget: Option<Winget>,
    patience: Duration,
    running: Arc<Semaphore>,
    /// Of those running, one at most is for later: what the listener waits for always finds a place.
    ahead: Arc<Semaphore>,
    pub(super) pause: Duration,
    /// When the last question nobody waits for was answered.
    rested: tokio::sync::Mutex<Option<Instant>>,
}

impl YtDlp {
    pub(super) fn new(from: Origin, patience: Option<Duration>) -> Self {
        Self {
            winget: matches!(from, Origin::Installed).then(Winget::default),
            from: Arc::new(from),
            patience: patience.unwrap_or(PATIENCE),
            running: Arc::new(Semaphore::new(2)),
            ahead: Arc::new(Semaphore::new(1)),
            pause: PAUSE,
            rested: tokio::sync::Mutex::default(),
        }
    }

    /// Looked for anew each time: it may just have been installed.
    pub(super) fn program(&self) -> Option<PathBuf> {
        self.from.program()
    }

    /// `None` where it could not be used.
    pub(super) fn has_deno(&self) -> Option<bool> {
        self.handed_over().is_none().then(|| self.from.has_deno())
    }

    pub(super) fn can_install(&self) -> bool {
        self.winget.as_ref().is_some_and(|winget| winget.program().is_some())
    }

    pub(super) fn installed_by(&mut self, winget: PathBuf) {
        self.winget = Some(Winget::given(winget));
    }

    pub(super) async fn install(&self) -> Result<(), Refusal> {
        let Some(winget) = &self.winget else { return Err(no(StatusCode::NOT_IMPLEMENTED, "Aurora cannot have it installed here.")) };
        let from = self.from.clone();
        winget.install(move || (from.program().is_some(), from.has_deno())).await
    }

    pub(super) fn handed_over(&self) -> Option<&Arc<Python>> {
        match &*self.from {
            Origin::HandedOver(python) => Some(python),
            _ => None,
        }
    }

    async fn start(&self) -> Result<Command, Refusal> {
        let program = self.program().ok_or_else(|| {
            no(StatusCode::NOT_IMPLEMENTED, if self.handed_over().is_some() {
                "The yt-dlp file is not chosen yet."
            } else {
                "yt-dlp was not found on this computer."
            })
        })?;
        let Some(python) = self.handed_over().cloned() else {
            let mut command = Command::new(program);
            // it looks for Deno in its PATH, and both may have been installed since Aurora was started
            if let Ok(path) = std::env::join_paths(places()) {
                command.env("PATH", path);
            }
            return Ok(command);
        };
        tokio::task::spawn_blocking(move || python.prepare().map(|()| python.command(&program)))
            .await
            .map_err(io::Error::other)
            .flatten()
            .map_err(|e| {
                eprintln!("  Python: {e}");
                not_started()
            })
    }

    /// The file the listener chose, in place of the one before, and started once: so it is known to work here.
    pub(super) async fn take(&self, file: Vec<u8>) -> Result<(), Refusal> {
        let python = self.handed_over().cloned().ok_or_else(|| no(StatusCode::CONFLICT, "On this computer yt-dlp is installed."))?;
        tokio::task::spawn_blocking(move || python.take(&file)).await.map_err(|_| not_started())??;
        let mut command = arranged(self.start().await?, &["--version"], None, false);
        run(&mut command, None, FIRST_PATIENCE).await.map(|_| ()).map_err(|_| not_started())
    }

    /// What yt-dlp answers to these options and `what`, which may come from outside.
    pub(super) async fn ask(&self, options: &[&str], what: &str, when: When) -> Result<Vec<u8>, Refusal> {
        let proxy = match proxy::way() {
            Way::Direct => None,
            Way::Through(proxy) => Some(proxy.for_program().to_string()),
            Way::Nowhere => return Err(no(StatusCode::BAD_GATEWAY, "Aurora cannot read its proxy setting, so it does not go online.")),
        };
        let command = self.start().await?;
        let closed = |_| no(StatusCode::SERVICE_UNAVAILABLE, "Aurora is closing.");
        let mut rested = None;
        if when == When::Sometime {
            let last = rested.insert(self.rested.lock().await);
            if let Some(last) = **last {
                tokio::time::sleep_until((last + self.pause).into()).await;
            }
        }
        let later = if when != When::Now { Some(self.ahead.clone().acquire_owned().await.map_err(closed)?) } else { None };
        let place = self.running.clone().acquire_owned().await.map_err(closed)?;
        let mut command = arranged(command, options, Some(what), proxy.is_some());
        let patience = self.patience;
        // it holds its place until it has ended, also when nobody waits for the answer any more
        let run = tokio::spawn(async move {
            let _places = (later, place);
            run(&mut command, proxy, patience).await
        });
        let answer = run.await.unwrap_or_else(|_| Err(not_started()));
        if let Some(mut last) = rested {
            *last = Some(Instant::now());
        }
        answer
    }
}

pub(super) fn no(status: StatusCode, words: &str) -> Refusal {
    (status, words.to_string())
}

fn not_started() -> Refusal {
    no(StatusCode::FAILED_DEPENDENCY, "yt-dlp could not be started.")
}

pub(super) fn out_of_date() -> Refusal {
    no(StatusCode::FAILED_DEPENDENCY, "YouTube refused yt-dlp, which probably has to be updated.")
}

fn is_program(file: &Path) -> bool {
    let Ok(facts) = std::fs::metadata(file) else { return false };
    #[cfg(unix)]
    if std::os::unix::fs::PermissionsExt::mode(&facts.permissions()) & 0o111 == 0 {
        return false;
    }
    facts.is_file()
}

fn found(name: &str) -> Option<PathBuf> {
    places().into_iter().map(|folder| folder.join(name)).find(|file| is_program(file))
}

/// The folders of the PATH, then those programs are usually installed to: an app started from the desktop often has a
/// shorter PATH than the shell.
fn places() -> Vec<PathBuf> {
    let from = |name: &str, rest: &str| std::env::var_os(name).map(|folder| PathBuf::from(folder).join(rest));
    let path = std::env::var_os("PATH").unwrap_or_default();
    let usual = if cfg!(windows) {
        vec![
            from("USERPROFILE", ".local\\bin"),
            from("LOCALAPPDATA", "Microsoft\\WinGet\\Links"),
            from("SCOOP", "shims"),
            from("USERPROFILE", "scoop\\shims"),
            from("ProgramData", "scoop\\shims"),
            from("ProgramData", "chocolatey\\bin"),
        ]
    } else {
        let whole = |folder: &str| Some(PathBuf::from(folder));
        vec![
            from("HOME", ".local/bin"),
            from("HOME", "bin"),
            whole("/opt/homebrew/bin"),
            whole("/home/linuxbrew/.linuxbrew/bin"),
            whole("/usr/local/bin"),
            whole("/usr/bin"),
        ]
    };
    let by_winget = if cfg!(windows) { winget::folders() } else { vec![] };
    // "." and the like would be the folder Aurora happens to run in
    std::env::split_paths(&path).chain(usual.into_iter().flatten()).chain(by_winget).filter(|folder| folder.is_absolute()).collect()
}

fn arranged(mut command: Command, options: &[&str], what: Option<&str>, reads_config: bool) -> Command {
    command.args(["--ignore-config", "--no-exec", "--socket-timeout", "10"]);
    if reads_config {
        command.args(["--config-locations", "-"]);
    }
    command.args(options);
    if let Some(what) = what {
        command.arg("--").arg(what);
    }
    command.stdin(if reads_config { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::piped()).stderr(Stdio::piped());
    command.kill_on_drop(true);
    // Aurora's token and paths are not its business
    for (name, _) in std::env::vars_os().filter(|(name, _)| name.to_string_lossy().starts_with("AURORA_")) {
        command.env_remove(name);
    }
    // an AppImage points these at its own libraries, which yt-dlp cannot use
    if std::env::var_os("APPIMAGE").is_some() {
        for name in ["LD_LIBRARY_PATH", "LD_PRELOAD", "PYTHONHOME", "PYTHONPATH"] {
            command.env_remove(name);
        }
    }
    #[cfg(windows)]
    command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    #[cfg(unix)]
    command.process_group(0);
    command
}

async fn run(command: &mut Command, proxy: Option<String>, patience: Duration) -> Result<Vec<u8>, Refusal> {
    let mut child = command.spawn().map_err(|_| not_started())?;
    let family = Family::of(&child).map_err(|_| not_started())?;
    let answer = tokio::time::timeout(patience, talk(&mut child, proxy)).await;
    if !matches!(answer, Ok(Ok(_))) {
        family.end();
    }
    match answer {
        Err(_) => Err(no(StatusCode::GATEWAY_TIMEOUT, "YouTube took too long to answer.")),
        Ok(Err(_)) => Err(out_of_date()),
        Ok(Ok((true, answer, _))) => Ok(answer),
        Ok(Ok((false, _, said))) => Err(fault(&String::from_utf8_lossy(&said))),
    }
}

/// Whether it ended well, what it answered and what it said besides.
async fn talk(child: &mut Child, proxy: Option<String>) -> io::Result<(bool, Vec<u8>, Vec<u8>)> {
    if let (Some(mut stdin), Some(proxy)) = (child.stdin.take(), proxy) {
        // not among the arguments, which every user of the computer can read: it may hold a password
        stdin.write_all(format!("--proxy \"{proxy}\"\n").as_bytes()).await?;
    }
    let (Some(stdout), Some(mut stderr)) = (child.stdout.take(), child.stderr.take()) else {
        return Err(io::Error::other("no pipes"));
    };
    let said = async {
        let mut said = Vec::new();
        (&mut stderr).take(MOST_SAID).read_to_end(&mut said).await?;
        tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await?;
        Ok(said)
    };
    let (answer, said) = tokio::try_join!(capped(stdout), said)?;
    Ok((child.wait().await?.success(), answer, said))
}

async fn capped(from: impl AsyncRead + Unpin) -> io::Result<Vec<u8>> {
    let mut answer = Vec::new();
    from.take(MOST_READ + 1).read_to_end(&mut answer).await?;
    if answer.len() as u64 > MOST_READ {
        return Err(io::Error::other("too long"));
    }
    Ok(answer)
}

/// What went wrong, by what yt-dlp says. Its own words may hold addresses and are not passed on.
fn fault(said: &str) -> Refusal {
    let errors: String = said.lines().filter(|line| line.starts_with("ERROR")).collect::<Vec<_>>().join("\n").to_lowercase();
    let says = |words: &[&str]| words.iter().any(|w| errors.contains(w));
    if says(&["http error 429", "too many requests", "not a bot"]) {
        return no(StatusCode::TOO_MANY_REQUESTS, "YouTube refuses more requests from here for now.");
    }
    if says(&["format is not available"]) {
        return out_of_date();
    }
    if says(&[
        "getaddrinfo", "failed to resolve", "name resolution", "timed out", "connection refused", "connection reset",
        "connection aborted", "network is unreachable", "no route to host", "failed to establish", "unable to connect", "proxy",
    ]) {
        return no(StatusCode::BAD_GATEWAY, "YouTube cannot be reached.");
    }
    if says(&[
        "video unavailable", "private video", "not available", "been removed", "terminated", "available in your country",
        "members", "confirm your age", "premieres in", "live event", "copyright",
    ]) {
        return no(StatusCode::NOT_FOUND, "YouTube does not have this song any more, or not here.");
    }
    out_of_date()
}

/// yt-dlp and whatever it starts: often the program found is a small one that starts the real one.
#[cfg(windows)]
struct Family(std::os::windows::io::OwnedHandle);

#[cfg(windows)]
impl Family {
    fn of(child: &Child) -> io::Result<Self> {
        use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JobObjectExtendedLimitInformation, SetInformationJobObject,
        };
        let process = child.raw_handle().ok_or_else(|| io::Error::other("it has ended"))?;
        // SAFETY: both arguments may be null; the handle is checked before it is owned.
        let job = unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return Err(io::Error::last_os_error());
            }
            OwnedHandle::from_raw_handle(job)
        };
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: `limits` is what this class of information takes, its size is given, and both handles are open.
        let done = unsafe {
            SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of_val(&limits) as u32,
            ) != 0
                && AssignProcessToJobObject(job.as_raw_handle(), process) != 0
        };
        if done { Ok(Self(job)) } else { Err(io::Error::last_os_error()) }
    }

    /// Closing the last handle ends them all, also when Aurora itself is ended.
    fn end(self) {
        drop(self.0);
    }
}

#[cfg(unix)]
struct Family(libc::pid_t);

#[cfg(unix)]
impl Family {
    fn of(child: &Child) -> io::Result<Self> {
        child.id().and_then(|id| id.try_into().ok()).map(Self).ok_or_else(|| io::Error::other("it has ended"))
    }

    fn end(self) {
        // SAFETY: takes no memory. The group is the child's own, and its number is not given anew before it is waited for.
        unsafe { libc::killpg(self.0, libc::SIGKILL) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_yt_dlp_says_becomes_one_sentence() {
        for (said, status) in [
            ("ERROR: [youtube] aaaaaaaaaaa: Video unavailable", 404),
            ("ERROR: [youtube] aaaaaaaaaaa: Private video. Sign in if you've been granted access to this video", 404),
            ("ERROR: [youtube] aaaaaaaaaaa: Sign in to confirm your age. This video may be inappropriate for some users.", 404),
            ("ERROR: [youtube] aaaaaaaaaaa: The uploader has not made this video available in your country", 404),
            ("ERROR: [youtube] aaaaaaaaaaa: Sign in to confirm you're not a bot.", 429),
            ("ERROR: Unable to download API page: HTTP Error 429: Too Many Requests (caused by <HTTPError 429>)", 429),
            ("ERROR: [youtube] aaaaaaaaaaa: Requested format is not available. Use --list-formats for a list", 424),
            ("ERROR: unable to download video data: HTTP Error 403: Forbidden", 424),
            ("WARNING: Your yt-dlp version is older than 90 days!\nERROR: [youtube] aaaaaaaaaaa: Unable to extract something", 424),
            ("Usage: yt-dlp [OPTIONS] URL\n\nyt-dlp: error: no such option: --flat-playlist", 424),
            ("ERROR: Unable to download API page: [Errno 11001] getaddrinfo failed (caused by TransportError)", 502),
            ("ERROR: Unable to download API page: Failed to resolve 'www.youtube.com'", 502),
        ] {
            let (answer, words) = fault(said);
            assert_eq!(answer.as_u16(), status, "{said}");
            assert_eq!(answer == 424, words.contains("yt-dlp") && words.contains("updated"), "{words}");
        }
    }

    #[test]
    fn only_whole_places_are_looked_in() {
        assert!(places().iter().all(|p| p.is_absolute()));
        let last = places().pop().unwrap();
        assert!(last.ends_with(if cfg!(windows) { "DenoLand.Deno_Microsoft.Winget.Source_8wekyb3d8bbwe" } else { "bin" }), "{}", last.display());
    }
}
