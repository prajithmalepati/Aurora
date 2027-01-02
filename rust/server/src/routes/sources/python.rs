//! yt-dlp where no program can be installed, as on a phone: the listener hands over the file, which is written in Python,
//! and it runs in the Python that Aurora's own package holds. A package without one offers no YouTube.

use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use axum::http::StatusCode;
use tokio::process::Command;

use super::Refusal;
use super::yt_dlp::no;
use crate::unzip::{Fault, unzipped};

/// Both files unpacked are a fraction of it.
const MOST_BYTES: usize = 128 * 1024 * 1024;
/// Where Android keeps the certificates it trusts, the newer place first.
const TRUSTED: [&str; 2] = ["/apex/com.android.conscrypt/cacerts", "/system/etc/security/cacerts"];

pub(super) struct Python {
    /// Runs Python: its first argument is Python's home, then what to run and its options.
    starter: PathBuf,
    folder: PathBuf,
    /// Since Aurora started.
    prepared: Mutex<bool>,
}

impl Python {
    /// The packed library of Python lies beside its `starter`. What is unpacked goes into `folder`.
    pub(super) fn new(starter: PathBuf, folder: PathBuf) -> Self {
        Self { starter, folder, prepared: Mutex::new(false) }
    }

    fn home(&self) -> PathBuf {
        self.folder.join("home")
    }

    fn certificates(&self) -> PathBuf {
        self.folder.join("certificates.pem")
    }

    /// What was handed over.
    pub(super) fn program(&self) -> Option<PathBuf> {
        Some(self.folder.join("yt-dlp")).filter(|program| program.join("__main__.py").is_file())
    }

    /// Of the file that was handed over, as it states it itself.
    pub(super) fn version(&self) -> Option<String> {
        let said = std::fs::read_to_string(self.program()?.join("yt_dlp/version.py")).ok()?;
        let line = said.lines().find_map(|line| line.strip_prefix("__version__ = "))?;
        Some(line.trim_matches(['\'', '"']).to_string())
    }

    /// Unpacked once: Python then does not have to read and translate all of it at every start.
    pub(super) fn take(&self, file: &[u8]) -> Result<(), Refusal> {
        let other = || no(StatusCode::BAD_REQUEST, "This is not the file Aurora needs. It is called “yt-dlp”, without an ending.");
        let files = unpack(file).map_err(|_| other())?;
        for needed in ["__main__.py", "yt_dlp/version.py"] {
            if !files.iter().any(|(name, _)| name == Path::new(needed)) {
                return Err(other());
            }
        }
        write(&files, &self.folder.join("yt-dlp")).map_err(|_| no(StatusCode::INSUFFICIENT_STORAGE, "The file could not be saved. Is there room left?"))
    }

    /// Python's library, unpacked anew after every update of Aurora, and the certificates to trust. Takes a second or two
    /// the first time.
    pub(super) fn prepare(&self) -> io::Result<()> {
        let mut prepared = self.prepared.lock().unwrap_or_else(PoisonError::into_inner);
        if *prepared {
            return Ok(());
        }
        // Android puts every update of an app into a folder with another name
        let mark = self.folder.join("home-of");
        let starter = self.starter.to_string_lossy();
        if !std::fs::read_to_string(&mark).is_ok_and(|of| of == starter) {
            let library = std::fs::read(self.starter.with_file_name("libaurora_python_library.so"))?;
            write(&unpack(&library).map_err(|_| io::Error::other("Python's library is damaged"))?, &self.home())?;
            std::fs::write(&mark, starter.as_bytes())?;
        }
        if let Some(trusted) = trusted() {
            std::fs::write(self.certificates(), trusted)?;
        }
        *prepared = true;
        Ok(())
    }

    pub(super) fn command(&self, program: &Path) -> Command {
        let mut command = Command::new(&self.starter);
        command.arg(self.home()).arg(program);
        if let Some(beside) = self.starter.parent() {
            command.env("LD_LIBRARY_PATH", beside);
        }
        if self.certificates().is_file() {
            command.env("SSL_CERT_FILE", self.certificates());
        }
        command
    }
}

type Files = Vec<(PathBuf, Vec<u8>)>;

/// All files of a ZIP. One that would be written elsewhere spoils all of it.
fn unpack(zip: &[u8]) -> Result<Files, Fault> {
    let mut left = MOST_BYTES;
    let mut astray = false;
    let files = unzipped(zip, &mut left, |name| {
        let path = PathBuf::from(name);
        astray |= name.contains(['\\', ':', '\0']) || !path.components().all(|part| matches!(part, Component::Normal(_)));
        (!astray && !name.ends_with('/')).then_some(path)
    })?;
    if astray || files.is_empty() { Err(Fault::Damaged) } else { Ok(files) }
}

/// Into a folder beside `to`, which then takes its place: what is there is always whole.
fn write(files: &Files, to: &Path) -> io::Result<()> {
    let new = to.with_extension("new");
    let gone = |folder: &Path| match std::fs::remove_dir_all(folder) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    };
    gone(&new)?;
    for (name, bytes) in files {
        let file = new.join(name);
        if let Some(folder) = file.parent() {
            std::fs::create_dir_all(folder)?;
        }
        std::fs::write(file, bytes)?;
    }
    gone(to)?;
    std::fs::rename(new, to)
}

/// Android's certificates in one file, as Python wants them.
fn trusted() -> Option<String> {
    TRUSTED.iter().find_map(|folder| {
        let mut all = String::new();
        for file in std::fs::read_dir(folder).ok()?.flatten() {
            let text = std::fs::read(file.path()).map(|bytes| String::from_utf8_lossy(&bytes).into_owned()).unwrap_or_default();
            // what stands around it describes it in words
            let (begin, end) = ("-----BEGIN CERTIFICATE-----", "-----END CERTIFICATE-----");
            if let Some(from) = text.find(begin) && let Some(length) = text[from..].find(end) {
                all.push_str(&text[from..from + length + end.len()]);
                all.push('\n');
            }
        }
        (!all.is_empty()).then_some(all)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::unzip::tests::zip;

    fn yt_dlp(version: &str) -> Vec<u8> {
        let version = format!("# made by a machine\n\n__version__ = '{version}'\n");
        [b"#!/usr/bin/env python3\n".as_slice(), &zip(&[("__main__.py", b"import yt_dlp"), ("yt_dlp/version.py", version.as_bytes())])].concat()
    }

    #[test]
    fn a_newer_file_takes_the_place_of_the_one_before() {
        let place = tempfile::tempdir().unwrap();
        let python = Python::new(place.path().join("starter"), place.path().join("python"));
        assert_eq!((python.program(), python.version()), (None, None));
        python.take(&yt_dlp("2026.12.12")).unwrap();
        std::fs::write(python.program().unwrap().join("old.py"), "").unwrap();
        python.take(&yt_dlp("2027.01.02")).unwrap();
        assert_eq!(python.version().as_deref(), Some("2027.01.02"));
        assert!(!python.program().unwrap().join("old.py").exists());
    }

    #[test]
    fn another_file_is_refused_and_the_one_before_stays() {
        let place = tempfile::tempdir().unwrap();
        let python = Python::new(place.path().join("starter"), place.path().join("python"));
        python.take(&yt_dlp("2026.12.12")).unwrap();
        let whole = yt_dlp("2027.01.02");
        let astray = zip(&[("__main__.py", b""), ("yt_dlp/version.py", b""), ("../../out.py", b"")]);
        for other in [b"MZ and more".as_slice(), b"", &whole[..whole.len() - 30], &zip(&[("songs.txt", b"a")]), &astray] {
            assert_eq!(python.take(other).unwrap_err().0, StatusCode::BAD_REQUEST);
        }
        assert_eq!(python.version().as_deref(), Some("2026.12.12"));
        assert_eq!(std::fs::read_dir(place.path()).unwrap().count(), 1);
    }

    #[test]
    fn its_library_is_unpacked_once_and_again_after_an_update() {
        let place = tempfile::tempdir().unwrap();
        let install = |name: &str, what: &[u8]| {
            let folder = place.path().join(name);
            std::fs::create_dir(&folder).unwrap();
            std::fs::write(folder.join("libaurora_python_library.so"), zip(&[("lib/python3/os.py", what)])).unwrap();
            Python::new(folder.join("starter"), place.path().join("python"))
        };
        let library = place.path().join("python/home/lib/python3/os.py");
        install("one", b"1").prepare().unwrap();
        std::fs::write(&library, "touched").unwrap();
        Python::new(place.path().join("one").join("starter"), place.path().join("python")).prepare().unwrap();
        assert_eq!(std::fs::read(&library).unwrap(), b"touched");
        install("two", b"2").prepare().unwrap();
        assert_eq!(std::fs::read(&library).unwrap(), b"2");
    }
}
