//! Songs of a source Aurora brings along that have played, kept on this computer so that they play again without a
//! connection. Only while the listener wants it, and only those of a playlist or the library. What says that a song is
//! kept is its file: it gets its name once it is whole.

use std::collections::{HashMap, HashSet};
use std::fs::{File, Metadata};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use aurora_core::db::waiting::{self, Outside};
use aurora_core::scanner::db::KEPT_FOLDER;
use serde::Serialize;
use sha2::{Digest, Sha256};

use super::{Settings, keeper, limit, read_settings, write_settings};
use crate::AppState;
use crate::own_folder::OwnFolder;

/// The formats that are kept, by the ending they get. Every window plays them, except the first.
const SOUNDS: [(&str, &str); 4] = [("webm", "audio/webm"), ("m4a", "audio/mp4"), ("mp3", "audio/mpeg"), ("ogg", "audio/ogg")];
const PICTURES: [(&str, &str); 3] = [("jpg", "image/jpeg"), ("webp", "image/webp"), ("png", "image/png")];
/// A file that is being written.
const PART: &str = "part";
const NAME_LEN: usize = 32;

fn playable(opus: bool) -> &'static [(&'static str, &'static str)] {
    if opus { &SOUNDS } else { &SOUNDS[1..] }
}

/// Two at once would each take the room for themselves.
static WRITING: Mutex<()> = Mutex::new(());

/// A song's id there says which letters are small, a file's name on some disks does not.
fn name_of(what: &str) -> String {
    let mut name = aurora_core::hex(&Sha256::digest(what));
    name.truncate(NAME_LEN);
    name
}

fn name_of_song(source: &str, id: &str) -> String {
    name_of(&format!("{source}/{id}"))
}

fn is_ours(name: &str) -> bool {
    let hex = |b: u8| b.is_ascii_digit() || (b'a'..=b'f').contains(&b);
    name.split_once('.').is_some_and(|(stem, ending)| {
        let known = SOUNDS.iter().chain(&PICTURES).any(|(e, _)| *e == ending) || ending == PART;
        stem.len() == NAME_LEN && stem.bytes().all(hex) && known
    })
}

fn folder_in(place: Option<&Path>, db_path: &Path) -> OwnFolder {
    OwnFolder::new(place.map_or_else(|| db_path.with_file_name("played"), |place| place.join(KEPT_FOLDER)), is_ours)
}

fn folder(db_path: &Path) -> OwnFolder {
    folder_in(read_settings(db_path).place.as_deref(), db_path)
}

fn stem_of(name: &str) -> &str {
    name.split('.').next().unwrap_or_default()
}

fn is_one_of(name: &str, kinds: &[(&str, &str)]) -> bool {
    name.split_once('.').is_some_and(|(_, ending)| kinds.iter().any(|(e, _)| *e == ending))
}

/// The file of that name in one of these formats, and its kind.
fn find(folder: &OwnFolder, stem: &str, kinds: &[(&str, &'static str)]) -> Option<(std::path::PathBuf, &'static str)> {
    kinds.iter().find_map(|(ending, kind)| Some((folder.find(&format!("{stem}.{ending}"))?.0, *kind)))
}

/// A kind and the bytes of it.
pub type Content = (&'static str, Vec<u8>);

async fn read(state: &AppState, stem: String, kinds: &'static [(&'static str, &'static str)]) -> Option<Content> {
    let db_path = state.db_path.clone()?;
    let read = tokio::task::spawn_blocking(move || {
        let (path, kind) = find(&folder(&db_path), &stem, kinds)?;
        let bytes = std::fs::read(&path).ok()?;
        // those that have not played for longest make room for others
        if let Ok(file) = File::options().write(true).open(&path) {
            let _ = file.set_modified(SystemTime::now());
        }
        (!bytes.is_empty()).then_some((kind, bytes))
    });
    read.await.ok().flatten()
}

/// The sound of a kept song, unless it is Opus for one who cannot play that.
pub async fn sound(state: &AppState, source: &str, id: &str, opus: bool) -> Option<Content> {
    read(state, name_of_song(source, id), playable(opus)).await
}

/// The cover of a kept song, by its address.
pub async fn picture(state: &AppState, url: &str) -> Option<Content> {
    read(state, name_of(url), &PICTURES).await
}

pub fn has(state: &AppState, source: &str, id: &str, opus: bool) -> bool {
    let found = state.db_path.as_deref().and_then(|db| find(&folder(db), &name_of_song(source, id), playable(opus)));
    found.is_some()
}

pub fn is_on(state: &AppState) -> bool {
    state.db_path.as_deref().is_some_and(|db| read_settings(db).played)
}

/// The song as the library or a playlist has it; `None` for one that is in neither.
pub async fn wanted(state: &AppState, source: &str, id: &str) -> Option<Outside> {
    let songs = waiting::outside_songs(&*state.conn.lock().await, source).ok()?;
    let mut of_it = songs.into_iter().filter(|song| song.id == id);
    let first = of_it.next()?;
    Some(if first.cover.is_none() { of_it.find(|song| song.cover.is_some()).unwrap_or(first) } else { first })
}

/// Puts a song and its cover on the disk, and takes away what is not needed any more or has no room.
pub async fn keep(state: &AppState, source: &str, id: &str, sound: (String, Vec<u8>), cover: Option<(String, (String, Vec<u8>))>) -> anyhow::Result<()> {
    let Some(db_path) = state.db_path.clone() else { return Ok(()) };
    let songs = waiting::outside_songs(&*state.conn.lock().await, source)?;
    let (source, id) = (source.to_string(), id.to_string());
    tokio::task::spawn_blocking(move || {
        let _one = WRITING.lock().unwrap_or_else(|e| e.into_inner());
        // it may have been switched off while the cover came, and the drive of the folder may be gone
        let settings = read_settings(&db_path);
        if !settings.played || settings.place.is_some_and(|place| !place.is_dir()) {
            return Ok(());
        }
        let folder = folder(&db_path);
        let needed: HashSet<String> =
            songs.iter().flat_map(|s| [Some(name_of_song(&source, &s.id)), s.cover.as_deref().map(name_of)]).flatten().collect();
        let new = sound.1.len() as u64 + cover.as_ref().map_or(0, |(_, (_, bytes))| bytes.len() as u64);
        let room = limit(&db_path).map(|limit| limit.saturating_sub(keeper(&db_path).folder.bytes(&[]).unwrap_or(0)));
        if !make_room(&folder, &needed, new, room)? {
            return Ok(());
        }
        // the song counts as kept once its file is there: then its cover is too
        if let Some((url, picture)) = cover {
            write(&folder, &name_of(&url), &PICTURES, &picture)?;
        }
        write(&folder, &name_of_song(&source, &id), &SOUNDS, &sound)
    })
    .await?
}

/// Removes what is not `needed`, then the songs that have not played for longest until `new` bytes fit into `room`.
/// False when they cannot.
fn make_room(folder: &OwnFolder, needed: &HashSet<String>, new: u64, room: Option<u64>) -> anyhow::Result<bool> {
    let mut stay: Vec<(String, Metadata)> = Vec::new();
    for name in folder.names()? {
        if !needed.contains(stem_of(&name)) || name.ends_with(PART) {
            let _ = folder.remove(&name);
        } else if let Some((_, facts)) = folder.find(&name) {
            stay.push((name, facts));
        }
    }
    let Some(room) = room else { return Ok(true) };
    if new > room {
        return Ok(false);
    }
    let mut taken: u64 = stay.iter().map(|(_, facts)| facts.len()).sum();
    stay.retain(|(name, _)| is_one_of(name, &SOUNDS));
    stay.sort_by_key(|(_, facts)| facts.modified().ok());
    for (name, facts) in stay {
        if taken + new <= room {
            break;
        }
        folder.remove(&name)?;
        taken -= facts.len();
    }
    Ok(taken + new <= room)
}

fn write(folder: &OwnFolder, stem: &str, kinds: &[(&str, &'static str)], (kind, bytes): &(String, Vec<u8>)) -> anyhow::Result<()> {
    let Some((ending, _)) = kinds.iter().find(|(_, k)| k == kind) else { return Ok(()) };
    // Opus is fetched as something else for a window that cannot play it, and gives way to that
    let there = find(folder, stem, kinds).map(|(_, kind)| kind);
    if there.is_some_and(|there| there != SOUNDS[0].1 || kind == there) {
        return Ok(());
    }
    let part = format!("{stem}.{PART}");
    let written = folder.fresh(&part).and_then(|mut file| {
        file.write_all(bytes)?;
        file.sync_all()
    });
    if let Err(e) = written.and_then(|()| folder.rename(&part, &format!("{stem}.{ending}"))) {
        let _ = folder.remove(&part);
        return Err(e.into());
    }
    if there.is_some() {
        folder.remove(&format!("{stem}.{}", SOUNDS[0].0))?;
    }
    Ok(())
}

/// What a listener sees of it.
#[derive(Serialize)]
pub struct Status {
    pub on: bool,
    pub songs: usize,
    pub bytes: u64,
    /// In bytes, for these and the kept lists together; `None` is no limit.
    pub limit: Option<u64>,
    /// The ids of the kept songs, by the source they are from.
    pub here: HashMap<String, Vec<String>>,
    pub folder: PathBuf,
    /// The place of the folder is there: a drive can be away.
    pub reachable: bool,
}

pub async fn status(state: &AppState, db_path: &Path, sources: &[String]) -> anyhow::Result<Status> {
    let settings = read_settings(db_path);
    let folder = folder_in(settings.place.as_deref(), db_path);
    let names = folder.names()?;
    let stems: HashSet<&str> = names.iter().filter(|name| is_one_of(name, &SOUNDS)).map(|name| stem_of(name)).collect();
    let mut here = HashMap::new();
    if !stems.is_empty() {
        let conn = state.conn.lock().await;
        for source in sources {
            let ids: HashSet<String> = waiting::outside_songs(&conn, source)?.into_iter().map(|song| song.id).collect();
            let kept = ids.into_iter().filter(|id| stems.contains(name_of_song(source, id).as_str())).collect();
            here.insert(source.clone(), kept);
        }
    }
    let bytes = names.iter().filter_map(|name| folder.find(name)).map(|(_, facts)| facts.len()).sum();
    Ok(Status {
        on: settings.played,
        songs: here.values().map(Vec::len).sum(),
        bytes,
        limit: limit(db_path),
        here,
        folder: folder.path().to_path_buf(),
        reachable: settings.place.is_none_or(|place| place.is_dir()),
    })
}

/// Switched on, the songs go beside the listener's `music` when that can be written. Switched off, nothing of it stays.
pub fn switch(db_path: &Path, on: bool, music: Option<PathBuf>) -> io::Result<()> {
    let _one = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let settings = read_settings(db_path);
    let folder = folder_in(settings.place.as_deref(), db_path);
    let names = folder.names()?;
    let place = match settings.place {
        None if on && names.is_empty() => music.filter(|music| can_be_written(&folder_in(Some(music), db_path))),
        place => place,
    };
    write_settings(db_path, &Settings { played: on, place, ..settings })?;
    if !on {
        for name in names {
            folder.remove(&name)?;
        }
        remove_empty(&folder);
    }
    Ok(())
}

fn can_be_written(folder: &OwnFolder) -> bool {
    let name = format!("{}.{PART}", name_of("can this be written?"));
    folder.fresh(&name).is_ok() && folder.remove(&name).is_ok()
}

fn remove_empty(folder: &OwnFolder) {
    // it stays when the listener has put something there
    let _ = std::fs::remove_dir(folder.path());
}

/// The songs live in Aurora's folder in `place` from now on, and those that are kept move there: all of them or none.
pub fn move_to(db_path: &Path, place: &Path) -> io::Result<()> {
    let _one = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    // the folder itself may be what was picked
    let place = place.parent().filter(|_| place.ends_with(KEPT_FOLDER)).unwrap_or(place);
    let (old, new) = (folder(db_path), folder_in(Some(place), db_path));
    if old.path() == new.path() {
        return Ok(());
    }
    if !place.is_absolute() || !place.is_dir() || !can_be_written(&new) {
        return Err(io::ErrorKind::NotFound.into());
    }
    let names = old.names()?;
    let moved = || {
        for name in &names {
            carry(&old, &new, name)?;
        }
        write_settings(db_path, &Settings { place: Some(place.to_path_buf()), ..read_settings(db_path) })
    };
    let done = moved();
    let left = if done.is_ok() { &old } else { &new };
    if done.is_err() {
        for name in &names {
            let _ = carry(&new, &old, name);
        }
    }
    remove_empty(left);
    done
}

/// Moves one file, also to another drive. One that is not there needs nothing.
fn carry(from: &OwnFolder, to: &OwnFolder, name: &str) -> io::Result<()> {
    let Some((path, facts)) = from.find(name) else { return Ok(()) };
    to.remove(name)?;
    if std::fs::rename(&path, to.path().join(name)).is_ok() {
        return Ok(());
    }
    let part = format!("{}.{PART}", stem_of(name));
    let copied = to.fresh(&part).and_then(|mut file| {
        io::copy(&mut File::open(&path)?, &mut file)?;
        // how long ago it played says which one makes room
        file.set_modified(facts.modified()?)?;
        file.sync_all()
    });
    if let Err(e) = copied.and_then(|()| to.rename(&part, name)) {
        let _ = to.remove(&part);
        return Err(e);
    }
    from.remove(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(folder: &OwnFolder, what: &str, len: usize, age: u64) -> String {
        let stem = name_of(what);
        write(folder, &stem, &SOUNDS, &("audio/mp4".to_string(), vec![1; len])).unwrap();
        let (path, _) = find(folder, &stem, &SOUNDS).unwrap();
        let then = SystemTime::now() - std::time::Duration::from_secs(age);
        File::options().write(true).open(path).unwrap().set_modified(then).unwrap();
        stem
    }

    #[test]
    fn what_no_list_has_goes_first_then_what_has_not_played_for_longest() {
        let data = tempfile::tempdir().unwrap();
        let folder = folder(&data.path().join("aurora.db"));
        let [old, new, middle, gone] = [("a", 300), ("b", 100), ("c", 200), ("d", 1)].map(|(what, age)| put(&folder, what, 10, age));
        folder.fresh(&format!("{old}.part")).unwrap();
        let needed = HashSet::from([old.clone(), new.clone(), middle.clone()]);
        let left = || [&old, &new, &middle, &gone].map(|stem| find(&folder, stem, &SOUNDS).is_some());
        assert!(make_room(&folder, &needed, 5, Some(35)).unwrap());
        assert_eq!((left(), folder.names().unwrap().len()), ([true, true, true, false], 3));
        assert!(!make_room(&folder, &needed, 50, Some(40)).unwrap(), "nothing goes for what cannot fit");
        assert_eq!(left(), [true, true, true, false]);
        assert!(make_room(&folder, &needed, 15, Some(30)).unwrap());
        assert_eq!(left(), [false, true, false, false]);
        assert!(make_room(&folder, &needed, 1000, None).unwrap());
    }

    #[test]
    fn only_its_own_names_are_touched() {
        let data = tempfile::tempdir().unwrap();
        let folder = folder(&data.path().join("aurora.db"));
        folder.make().unwrap();
        let mine = data.path().join("played").join("my song.m4a");
        std::fs::write(&mine, "x").unwrap();
        assert!(make_room(&folder, &HashSet::new(), 1, Some(1)).unwrap());
        assert!(mine.exists());
        for name in ["../aurora.db", "0123456789abcdef0123456789abcdef.exe", "0123456789ABCDEF0123456789abcdef.m4a", "x.m4a"] {
            assert!(folder.remove(name).is_err(), "{name}");
        }
    }

    #[test]
    fn ids_that_differ_only_in_large_letters_have_names_of_their_own() {
        assert_ne!(name_of_song("s", "aaaaaaaaaaA").to_lowercase(), name_of_song("s", "aaaaaaaaaaa").to_lowercase());
    }
}
