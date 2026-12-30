//! A folder in which Aurora writes and removes files, and only its own ones.

use std::fs::{self, File, Metadata, OpenOptions, TryLockError};
use std::io::{Error, ErrorKind, Result};
use std::path::{Path, PathBuf};

pub(crate) struct OwnFolder {
    path: PathBuf,
    /// Whether Aurora gives out names like this one. It must hold for no name with a path in it.
    is_ours: Box<dyn Fn(&str) -> bool + Send + Sync>,
}

fn refused(why: &'static str) -> Error {
    Error::new(ErrorKind::InvalidInput, why)
}

impl OwnFolder {
    pub(crate) fn new(path: PathBuf, is_ours: impl Fn(&str) -> bool + Send + Sync + 'static) -> Self {
        Self { path, is_ours: Box::new(is_ours) }
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    fn is_ours(&self, name: &str) -> bool {
        (self.is_ours)(name)
    }

    /// Whether the folder is there, as a folder and not as a link to one.
    fn is_there(&self) -> Result<bool> {
        match fs::symlink_metadata(&self.path) {
            Ok(m) if m.is_dir() => Ok(true),
            Ok(_) => Err(refused("something else is in the place of Aurora's folder")),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
            Err(e) => Err(e),
        }
    }

    pub(crate) fn make(&self) -> Result<()> {
        if self.is_there()? {
            return Ok(());
        }
        match fs::create_dir(&self.path) {
            // a file fetched beside this one was quicker
            Err(e) if e.kind() == ErrorKind::AlreadyExists => self.is_there().map(drop),
            made => made,
        }
    }

    /// Removes one file. The only place that does, and it refuses
    /// - every name that is not one of Aurora's own, so also every path that leads out of the folder;
    /// - everything when the folder itself is a link;
    /// - a link, a folder or anything else that is not a plain file;
    /// - a kept song that the own engine has loaded (`WouldBlock`): the shell holds a shared lock on it for as long.
    ///
    /// A file that is not there counts as removed.
    pub(crate) fn remove(&self, name: &str) -> Result<()> {
        if !self.is_ours(name) {
            return Err(refused("not a name Aurora gives in this folder"));
        }
        if !self.is_there()? {
            return Ok(());
        }
        let path = self.path.join(name);
        match fs::symlink_metadata(&path) {
            Ok(m) if m.is_file() => {
                // held until the file is gone, so that the shell cannot take it in between
                let file = File::open(&path).ok();
                if let Some(Err(TryLockError::WouldBlock)) = file.as_ref().map(File::try_lock) {
                    return Err(ErrorKind::WouldBlock.into());
                }
                fs::remove_file(&path)
            }
            Ok(_) => Err(refused("not a plain file")),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e),
        }
    }

    /// The names in the folder that are Aurora's.
    pub(crate) fn names(&self) -> Result<Vec<String>> {
        if !self.is_there()? {
            return Ok(Vec::new());
        }
        let mut names = Vec::new();
        for entry in fs::read_dir(&self.path)? {
            names.extend(entry?.file_name().into_string().ok().filter(|name| self.is_ours(name)));
        }
        Ok(names)
    }

    /// Where a file of the folder is, when it is there as a plain file.
    pub(crate) fn find(&self, name: &str) -> Option<(PathBuf, Metadata)> {
        if !self.is_ours(name) || !self.is_there().unwrap_or(false) {
            return None;
        }
        let path = self.path.join(name);
        let facts = fs::symlink_metadata(&path).ok().filter(Metadata::is_file)?;
        Some((path, facts))
    }

    /// An empty file in place of what was there before.
    pub(crate) fn fresh(&self, name: &str) -> Result<File> {
        self.make()?;
        self.remove(name)?;
        OpenOptions::new().write(true).create_new(true).open(self.path.join(name))
    }

    /// Goes on at the end of a file.
    pub(crate) fn go_on(&self, name: &str) -> Result<File> {
        let (path, _) = self.find(name).ok_or_else(|| Error::from(ErrorKind::NotFound))?;
        OpenOptions::new().append(true).open(path)
    }

    /// Gives a file another name, one that is not taken.
    pub(crate) fn rename(&self, from: &str, to: &str) -> Result<()> {
        if !self.is_ours(to) {
            return Err(refused("not a name Aurora gives in this folder"));
        }
        let (from, _) = self.find(from).ok_or_else(|| Error::from(ErrorKind::NotFound))?;
        let to = self.path.join(to);
        if fs::symlink_metadata(&to).is_ok() {
            return Err(Error::from(ErrorKind::AlreadyExists));
        }
        fs::rename(from, to)
    }
}
