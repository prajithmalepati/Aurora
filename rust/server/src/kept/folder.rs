//! The folder of the copies, `kept/` in the data folder. Nothing in this module or outside it removes a file there but
//! [`Folder::remove`].

use std::fs::{self, File, Metadata, OpenOptions, TryLockError};
use std::io::{Error, ErrorKind, Result};
use std::path::{Path, PathBuf};

/// The endings a copy may have. Any other format gets the last one.
const ENDINGS: [&str; 14] = [
    "mp3", "flac", "ogg", "oga", "opus", "wav", "m4a", "mp4", "aac", "aiff", "aif", "wma", "ape", "audio",
];

/// Names are `song-<id>-<16 hex digits>.<ending>` for a copy, and `song-<id>.part` and `song-<id>.etag` for one that is
/// not whole yet. Nothing a server says goes into them but one of [`ENDINGS`].
pub struct Folder(PathBuf);

fn is_id(text: &str) -> bool {
    (1..=19).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit()) && !text.starts_with('0')
}

/// Whether Aurora gives out names like this one.
fn is_ours(name: &str) -> bool {
    let Some((stem, ending)) = name.strip_prefix("song-").and_then(|rest| rest.split_once('.')) else { return false };
    match stem.split_once('-') {
        None => is_id(stem) && matches!(ending, "part" | "etag"),
        Some((id, random)) => {
            let hex = |b: u8| b.is_ascii_digit() || (b'a'..=b'f').contains(&b);
            is_id(id) && random.len() == 16 && random.bytes().all(hex) && ENDINGS.contains(&ending)
        }
    }
}

/// Whether the name is that of a whole copy.
pub fn is_copy(name: &str) -> bool {
    is_ours(name) && name.matches('-').count() == 2
}

pub fn part_of(song_id: i64) -> String {
    format!("song-{song_id}.part")
}

/// Holds which version of the server's file the part is of.
pub fn note_of(song_id: i64) -> String {
    format!("song-{song_id}.etag")
}

fn refused(why: &'static str) -> Error {
    Error::new(ErrorKind::InvalidInput, why)
}

impl Folder {
    pub fn new(data: &Path) -> Self {
        Self(data.join("kept"))
    }

    /// Whether the folder is there, as a folder and not as a link to one.
    fn is_there(&self) -> Result<bool> {
        match fs::symlink_metadata(&self.0) {
            Ok(m) if m.is_dir() => Ok(true),
            Ok(_) => Err(refused("the folder of kept songs is not a folder")),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
            Err(e) => Err(e),
        }
    }

    pub fn make(&self) -> Result<()> {
        if self.is_there()? {
            return Ok(());
        }
        match fs::create_dir(&self.0) {
            // the song fetched beside this one was quicker
            Err(e) if e.kind() == ErrorKind::AlreadyExists => self.is_there().map(drop),
            made => made,
        }
    }

    /// Removes one file. The only place that does, and it refuses
    /// - every name that is not of Aurora's own pattern, so also every path that leads out of the folder;
    /// - everything when the folder itself is a link;
    /// - a link, a folder or anything else that is not a plain file;
    /// - a copy that the own engine has loaded (`WouldBlock`): the shell holds a shared lock on it for as long.
    ///
    /// A file that is not there counts as removed.
    pub fn remove(&self, name: &str) -> Result<()> {
        if !is_ours(name) {
            return Err(refused("not a name of a kept song"));
        }
        if !self.is_there()? {
            return Ok(());
        }
        let path = self.0.join(name);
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

    /// The names of Aurora's pattern in the folder.
    pub fn names(&self) -> Result<Vec<String>> {
        if !self.is_there()? {
            return Ok(Vec::new());
        }
        let mut names = Vec::new();
        for entry in fs::read_dir(&self.0)? {
            names.extend(entry?.file_name().into_string().ok().filter(|name| is_ours(name)));
        }
        Ok(names)
    }

    /// Of these, the copies that are not in `named`: they are to go.
    pub fn leaving(&self, named: &[String]) -> Result<Vec<String>> {
        Ok(self.names()?.into_iter().filter(|name| is_copy(name) && !named.contains(name)).collect())
    }

    /// The bytes of all copies and parts that lie there, but for the files named in `but`.
    pub fn bytes(&self, but: &[String]) -> Result<u64> {
        let names = self.names()?.into_iter().filter(|name| !but.contains(name));
        Ok(names.filter_map(|name| self.find(&name)).map(|(_, facts)| facts.len()).sum())
    }

    /// Where a file of the folder is, when it is there as a plain file.
    pub fn find(&self, name: &str) -> Option<(PathBuf, Metadata)> {
        if !is_ours(name) || !self.is_there().unwrap_or(false) {
            return None;
        }
        let path = self.0.join(name);
        let facts = fs::symlink_metadata(&path).ok().filter(Metadata::is_file)?;
        Some((path, facts))
    }

    /// An empty file in place of what was there before.
    pub fn fresh(&self, name: &str) -> Result<File> {
        self.make()?;
        self.remove(name)?;
        OpenOptions::new().write(true).create_new(true).open(self.0.join(name))
    }

    /// Goes on at the end of a file.
    pub fn go_on(&self, name: &str) -> Result<File> {
        let (path, _) = self.find(name).ok_or_else(|| Error::from(ErrorKind::NotFound))?;
        OpenOptions::new().append(true).open(path)
    }

    /// Gives a whole part the name of a copy, one that was never used before.
    pub fn finish(&self, song_id: i64, format: &str) -> Result<String> {
        let (part, _) = self.find(&part_of(song_id)).ok_or_else(|| Error::from(ErrorKind::NotFound))?;
        let mut random = [0u8; 8];
        getrandom::fill(&mut random).map_err(|_| Error::other("no random numbers"))?;
        let ending = ENDINGS.iter().find(|e| **e == format).unwrap_or(&"audio");
        let name = format!("song-{song_id}-{}.{ending}", aurora_core::hex(&random));
        let path = self.0.join(&name);
        if fs::symlink_metadata(&path).is_ok() {
            return Err(Error::from(ErrorKind::AlreadyExists));
        }
        fs::rename(part, path)?;
        Ok(name)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const COPY: &str = "song-7-0123456789abcdef.flac";

    fn folder() -> (tempfile::TempDir, Folder) {
        let data = tempfile::tempdir().unwrap();
        let folder = Folder::new(data.path());
        folder.make().unwrap();
        (data, folder)
    }

    #[test]
    fn two_songs_at_once_can_both_need_the_folder() {
        for _ in 0..200 {
            let data = tempfile::tempdir().unwrap();
            let folder = Folder::new(data.path());
            let start = std::sync::Barrier::new(8);
            std::thread::scope(|s| {
                let all: Vec<_> = (0..8).map(|_| s.spawn(|| { start.wait(); folder.make() })).collect();
                all.into_iter().for_each(|one| one.join().unwrap().unwrap());
            });
        }
    }

    #[cfg(unix)]
    fn link(to: &Path, at: &Path) -> bool {
        std::os::unix::fs::symlink(to, at).unwrap();
        true
    }

    /// Windows lets not every account make links.
    #[cfg(windows)]
    fn link(to: &Path, at: &Path) -> bool {
        let made = if to.is_dir() {
            std::os::windows::fs::symlink_dir(to, at)
        } else {
            std::os::windows::fs::symlink_file(to, at)
        };
        made.is_ok()
    }

    #[test]
    fn its_own_files_are_removed_and_one_that_is_gone_is_no_error() {
        let (data, folder) = folder();
        for name in [COPY, "song-7.part", "song-7.etag", "song-12-ffffffffffffffff.audio"] {
            let path = data.path().join("kept").join(name);
            fs::write(&path, "x").unwrap();
            folder.remove(name).unwrap();
            assert!(!path.exists(), "{name}");
            folder.remove(name).unwrap();
        }
        fs::remove_dir(data.path().join("kept")).unwrap();
        folder.remove(COPY).unwrap();
    }

    #[test]
    fn a_copy_that_is_held_stays_until_it_is_let_go() {
        let (data, folder) = folder();
        let path = data.path().join("kept").join(COPY);
        fs::write(&path, "x").unwrap();
        let (one, two) = (File::open(&path).unwrap(), File::open(&path).unwrap());
        one.try_lock_shared().unwrap();
        two.try_lock_shared().unwrap();
        for held in [one, two] {
            assert_eq!(folder.remove(COPY).unwrap_err().kind(), ErrorKind::WouldBlock);
            assert_eq!(fs::read(&path).unwrap(), b"x", "and can be read");
            drop(held);
        }
        folder.remove(COPY).unwrap();
        assert!(!path.exists());
    }

    #[test]
    fn no_other_name_is_removed() {
        let (data, folder) = folder();
        let outside = data.path().join("song-7.part");
        fs::write(&outside, "x").unwrap();
        let odd = [
            "", ".", "..", "../song-7.part", "..\\song-7.part", "/etc/passwd", "C:\\song-7.part", "C:song-7.part",
            "./song-7.part", "kept/song-7.part", "song-7.part/", "song-7.part.", "song-7.part ", "song-7.part:x",
            "song-7.PART", "Song-7.part", "song-.part", "song-07.part", "song--7.part", "song-7", "song-7.flac",
            "song-7-0123456789abcdef.exe", "song-7-0123456789ABCDEF.flac", "song-7-0123456789abcde.flac",
            "song-7-0123456789abcdef.flac.bak", "song-7-0123456789abcdef.part", "song-7-../../aurora.db",
            "song-7\0.part", "song-٧.part", "aurora.db", "notes.txt", "my song.flac",
        ];
        for name in odd {
            assert_eq!(folder.remove(name).unwrap_err().kind(), ErrorKind::InvalidInput, "{name:?}");
        }
        let absolute = outside.to_str().unwrap();
        assert!(folder.remove(absolute).is_err());
        assert!(outside.exists());
        let mine = data.path().join("kept").join("my song.flac");
        fs::write(&mine, "x").unwrap();
        assert!(folder.names().unwrap().is_empty(), "a file of the user's is not even listed");
        assert!(folder.remove("my song.flac").is_err() && mine.exists());
    }

    #[test]
    fn a_folder_in_the_place_of_a_file_stays() {
        let (data, folder) = folder();
        let place = data.path().join("kept").join(COPY);
        fs::create_dir(&place).unwrap();
        fs::write(place.join("inside"), "x").unwrap();
        assert!(folder.remove(COPY).is_err());
        assert!(place.join("inside").exists());
        assert!(folder.find(COPY).is_none());
        assert!(folder.go_on(COPY).is_err() && folder.fresh(COPY).is_err());
    }

    #[test]
    fn nothing_is_removed_read_or_written_through_a_link() {
        let (data, folder) = folder();
        let target = data.path().join("precious.flac");
        fs::write(&target, "precious").unwrap();
        let at = data.path().join("kept").join(COPY);
        if !link(&target, &at) {
            eprintln!("this account cannot make links");
            return;
        }
        assert!(folder.remove(COPY).is_err());
        assert!(fs::symlink_metadata(&at).is_ok(), "the link itself stays too");
        assert!(folder.find(COPY).is_none());
        assert!(folder.go_on(COPY).is_err() && folder.fresh(COPY).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"precious");
    }

    #[test]
    fn a_link_in_the_place_of_the_folder_is_not_followed() {
        let data = tempfile::tempdir().unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        let file = elsewhere.path().join(COPY);
        fs::write(&file, "x").unwrap();
        if !link(elsewhere.path(), &data.path().join("kept")) {
            eprintln!("this account cannot make links");
            return;
        }
        let folder = Folder::new(data.path());
        assert!(folder.remove(COPY).is_err() && folder.names().is_err() && folder.make().is_err());
        assert!(folder.find(COPY).is_none() && folder.fresh("song-7.part").is_err());
        assert!(file.exists());
    }

    /// A folder can be joined to another place on Windows without any right to make links.
    #[cfg(windows)]
    #[test]
    fn a_junction_in_the_place_of_the_folder_is_not_followed() {
        let data = tempfile::tempdir().unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        let file = elsewhere.path().join(COPY);
        fs::write(&file, "x").unwrap();
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(data.path().join("kept"))
            .arg(elsewhere.path())
            .status()
            .unwrap();
        assert!(made.success());
        let folder = Folder::new(data.path());
        assert!(folder.remove(COPY).is_err() && folder.names().is_err() && folder.make().is_err());
        assert!(file.exists());
    }

    #[test]
    fn its_size_is_that_of_copies_and_parts_and_of_nothing_else() {
        let (data, folder) = folder();
        assert_eq!(folder.bytes(&[]).unwrap(), 0);
        for (name, len) in [(COPY, 5), ("song-8.part", 7), ("my song.flac", 11)] {
            fs::write(data.path().join("kept").join(name), vec![0; len]).unwrap();
        }
        assert_eq!(folder.bytes(&[]).unwrap(), 12);
        assert_eq!(folder.bytes(&["song-8.part".into()]).unwrap(), 5);
    }

    #[test]
    fn a_whole_part_gets_a_name_of_aurora_s_own() {
        let (data, folder) = folder();
        for (format, ending) in [("flac", "flac"), ("../../x", "audio"), ("exe", "audio"), ("", "audio")] {
            folder.fresh("song-7.part").unwrap();
            let name = folder.finish(7, format).unwrap();
            assert!(is_ours(&name) && name.ends_with(&format!(".{ending}")), "{name}");
            assert!(data.path().join("kept").join(&name).is_file());
            assert!(folder.find("song-7.part").is_none());
        }
        assert_eq!(folder.names().unwrap().len(), 4);
    }
}
