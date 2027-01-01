//! Songs of a source Aurora brings along that have played, saved as music files that play anywhere, and here again without
//! a connection. Only while the listener wants it, and only those of a playlist or the library. The files are the
//! listener's: Aurora moves them with their folder, and removes none. Which song is which file stands in a list.

use std::collections::{BTreeMap, HashSet};
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Cursor, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use aurora_core::db::sought;
use aurora_core::scanner::db::KEPT_FOLDER;
use aurora_core::scanner::named_file::{Words, named_file};
use serde::Serialize;
use sha2::{Digest, Sha256};

use super::{Settings, keeper, limit, read_settings, write_settings};
use crate::AppState;
use crate::own_folder::OwnFolder;

/// The endings of the files, and the kind a window is told. WebM only where a song could not be made into a file of Opus.
const SOUNDS: [(&str, &str); 5] =
    [("opus", "audio/ogg"), ("webm", "audio/webm"), ("m4a", "audio/mp4"), ("mp3", "audio/mpeg"), ("ogg", "audio/ogg")];
/// Those not every window plays.
const OPUS: [&str; 2] = ["opus", "webm"];
const PICTURES: [(&str, &str); 3] = [("jpg", "image/jpeg"), ("webp", "image/webp"), ("png", "image/png")];
/// A file that is being written, and one that says whether a folder takes files.
const PART: &str = "aurora.part";
const PART_OF_PICTURE: &str = "part";
const NAME_LEN: usize = 32;
/// With less room than this the next song may not fit.
const A_SONG: u64 = 10 * 1024 * 1024;

/// Two at once would each take the room, and the list, for themselves.
static WRITING: Mutex<()> = Mutex::new(());

/// A kind and the bytes of it.
pub type Content = (&'static str, Vec<u8>);

// ── Covers, in the data folder, for when there is no connection ──────

fn name_of(what: &str) -> String {
    let mut name = aurora_core::hex(&Sha256::digest(what));
    name.truncate(NAME_LEN);
    name
}

fn is_ours(name: &str) -> bool {
    let hex = |b: u8| b.is_ascii_digit() || (b'a'..=b'f').contains(&b);
    name.split_once('.').is_some_and(|(stem, ending)| {
        let known = PICTURES.iter().any(|(e, _)| *e == ending) || ending == PART_OF_PICTURE;
        stem.len() == NAME_LEN && stem.bytes().all(hex) && known
    })
}

fn covers(db_path: &Path) -> OwnFolder {
    OwnFolder::new(db_path.with_file_name("played-covers"), is_ours)
}

fn cover_in(folder: &OwnFolder, url: &str) -> Option<(PathBuf, &'static str)> {
    let stem = name_of(url);
    PICTURES.iter().find_map(|(ending, kind)| Some((folder.find(&format!("{stem}.{ending}"))?.0, *kind)))
}

/// The cover of a saved song, by its address.
pub async fn picture(state: &AppState, url: &str) -> Option<Content> {
    let db_path = state.db_path.clone()?;
    let url = url.to_string();
    let read = tokio::task::spawn_blocking(move || {
        let (path, kind) = cover_in(&covers(&db_path), &url)?;
        Some((kind, fs::read(path).ok().filter(|bytes| !bytes.is_empty())?))
    });
    read.await.ok().flatten()
}

fn keep_cover(folder: &OwnFolder, url: &str, (kind, bytes): &(String, Vec<u8>)) -> io::Result<()> {
    let Some((ending, _)) = PICTURES.iter().find(|(_, k)| k == kind) else { return Ok(()) };
    let (stem, part) = (name_of(url), format!("{}.{PART_OF_PICTURE}", name_of(url)));
    let written = folder.fresh(&part).and_then(|mut file| file.write_all(bytes));
    written.and_then(|()| folder.rename(&part, &format!("{stem}.{ending}"))).inspect_err(|_| {
        let _ = folder.remove(&part);
    })
}

/// The cover as a square JPEG: what is beside or above the picture of a video is no part of it.
fn square((_, bytes): &(String, Vec<u8>)) -> Option<Vec<u8>> {
    let picture = image::load_from_memory(bytes).ok()?.into_rgb8();
    let (width, height) = picture.dimensions();
    // 4:3 is a wide picture between two bars
    let side = if width * 3 == height * 4 { height * 3 / 4 } else { width.min(height) };
    let cut = image::imageops::crop_imm(&picture, (width - side) / 2, (height - side) / 2, side, side).to_image();
    let mut jpeg = Cursor::new(Vec::new());
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 90).encode_image(&cut).ok()?;
    Some(jpeg.into_inner())
}

// ── The files ────────────────────────────────────────────────────────

/// Which song is which file in the folder. One whose file is gone stays in it: the listener took it away, and it is not
/// saved once more.
type Files = BTreeMap<String, String>;

fn list(db_path: &Path) -> PathBuf {
    db_path.with_file_name("played.json")
}

fn read_list(db_path: &Path) -> Files {
    fs::read(list(db_path)).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

fn write_list(db_path: &Path, files: &Files) -> io::Result<()> {
    let new = db_path.with_file_name("played.json.new");
    fs::write(&new, serde_json::to_vec(files)?)?;
    fs::rename(new, list(db_path))
}

fn key(source: &str, id: &str) -> String {
    format!("{source}/{id}")
}

fn folder_in(place: Option<&Path>, db_path: &Path) -> PathBuf {
    place.map_or_else(|| db_path.with_file_name("played"), |place| place.join(KEPT_FOLDER))
}

fn is_file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|facts| facts.is_file())
}

fn kind_of(name: &str, opus: bool) -> Option<&'static str> {
    let ending = Path::new(name).extension()?.to_str()?;
    let (ending, kind) = SOUNDS.iter().find(|(e, _)| *e == ending)?;
    (opus || !OPUS.contains(ending)).then_some(*kind)
}

/// Where a song's file is, for one who plays Opus or does not.
fn file_of(db_path: &Path, source: &str, id: &str, opus: bool) -> Option<(PathBuf, &'static str)> {
    let files = read_list(db_path);
    let name = files.get(&key(source, id))?;
    let path = folder_in(read_settings(db_path).place.as_deref(), db_path).join(name);
    let kind = kind_of(name, opus)?;
    is_file(&path).then_some((path, kind))
}

/// The sound of a saved song, unless it is Opus for one who cannot play that.
pub async fn sound(state: &AppState, source: &str, id: &str, opus: bool) -> Option<Content> {
    let db_path = state.db_path.clone()?;
    let (source, id) = (source.to_string(), id.to_string());
    let read = tokio::task::spawn_blocking(move || {
        let (path, kind) = file_of(&db_path, &source, &id, opus)?;
        Some((kind, fs::read(path).ok().filter(|bytes| !bytes.is_empty())?))
    });
    read.await.ok().flatten()
}

pub fn has(state: &AppState, source: &str, id: &str, opus: bool) -> bool {
    state.db_path.as_deref().is_some_and(|db| file_of(db, source, id, opus).is_some())
}

pub fn is_on(state: &AppState) -> bool {
    state.db_path.as_deref().is_some_and(|db| read_settings(db).played)
}

/// What the library says of a song, and the address of its cover; `None` for one that is not in there.
pub async fn wanted(state: &AppState, source: &str, id: &str) -> Option<(Words, Option<String>)> {
    sought::words_of(&*state.conn.lock().await, source, id).ok()?
}

/// A song as its source sent it.
pub struct Song<'a> {
    pub source: &'a str,
    pub id: &'a str,
    pub words: Words,
    pub kind: String,
    pub bytes: Vec<u8>,
    /// Its address, its kind and its bytes.
    pub cover: Option<(String, (String, Vec<u8>))>,
}

/// Makes a file of a song, unless it has had one or there is no room for it.
pub async fn keep(state: &AppState, song: Song<'_>) -> anyhow::Result<()> {
    let Some(db_path) = state.db_path.clone() else { return Ok(()) };
    let covers_needed = sought::known_songs(&*state.conn.lock().await, song.source)?;
    let Song { words, kind, bytes, cover, .. } = song;
    let key = key(song.source, song.id);
    tokio::task::spawn_blocking(move || {
        let _one = WRITING.lock().unwrap_or_else(|e| e.into_inner());
        // it may have been switched off while the cover came, and the drive of the folder may be gone
        let settings = read_settings(&db_path);
        let mut files = read_list(&db_path);
        if !settings.played || settings.place.as_ref().is_some_and(|place| !place.is_dir()) || files.contains_key(&key) {
            return Ok(());
        }
        let raw = || Some((SOUNDS.iter().find(|(_, k)| *k == kind)?.0, bytes.clone()));
        let picture = cover.as_ref().and_then(|(_, picture)| square(picture));
        let Some((ending, file)) = named_file(&bytes, &words, picture).or_else(raw) else { return Ok(()) };
        let folder = folder_in(settings.place.as_deref(), &db_path);
        if room(&db_path, &folder, &files).is_some_and(|room| room < file.len() as u64) {
            return Ok(());
        }
        if let Some((url, picture)) = &cover {
            let needed: HashSet<String> = covers_needed.iter().filter_map(|(_, s)| s.cover.as_deref().map(name_of)).collect();
            let covers = covers(&db_path);
            for name in covers.names()?.iter().filter(|name| !needed.contains(name.split('.').next().unwrap_or_default())) {
                let _ = covers.remove(name);
            }
            // without it the song is a file all the same
            let _ = keep_cover(&covers, url, picture);
        }
        let name = put(&folder, &words.file_name(), ending, |part| part.write_all(&file))?;
        files.insert(key, name.clone());
        write_list(&db_path, &files).inspect_err(|_| {
            // it is not known as this song's file: it would be made again beside itself
            let _ = fs::remove_file(folder.join(name));
        })?;
        Ok(())
    })
    .await?
}

/// How much more may be saved, for these and the kept lists together.
fn room(db_path: &Path, folder: &Path, files: &Files) -> Option<u64> {
    let taken = there(folder, files).map(|(_, size)| size).sum::<u64>() + keeper(db_path).folder.bytes(&[]).unwrap_or(0);
    limit(db_path).map(|limit| limit.saturating_sub(taken))
}

/// The songs whose files are there, and the size of each.
fn there<'a>(folder: &'a Path, files: &'a Files) -> impl Iterator<Item = (&'a str, u64)> {
    files.iter().filter_map(|(key, name)| {
        let facts = fs::symlink_metadata(folder.join(name)).ok().filter(|facts| facts.is_file())?;
        Some((key.as_str(), facts.len()))
    })
}

/// The folder, made where it is not there yet. Not through a link: that could lead anywhere.
fn make(folder: &Path) -> io::Result<()> {
    match fs::symlink_metadata(folder) {
        Ok(facts) if facts.is_dir() => Ok(()),
        Ok(_) => Err(ErrorKind::AlreadyExists.into()),
        Err(_) => fs::create_dir(folder),
    }
}

/// Writes a file under the first name that is free: "Artist - Title.opus", "Artist - Title (2).opus". Never over another.
fn put(folder: &Path, stem: &str, ending: &str, write: impl FnOnce(&mut File) -> io::Result<()>) -> io::Result<String> {
    make(folder)?;
    let part = folder.join(PART);
    let written = begin(&part).and_then(|mut file| {
        write(&mut file)?;
        file.sync_all()
    });
    let named = written.and_then(|()| {
        let name = reserve(folder, stem, ending)?;
        fs::rename(&part, folder.join(&name)).inspect_err(|_| {
            let _ = fs::remove_file(folder.join(&name));
        })?;
        Ok(name)
    });
    named.inspect_err(|_| {
        let _ = fs::remove_file(&part);
    })
}

/// Aurora's own unfinished file, begun anew: what is left of one that was broken off goes.
fn begin(part: &Path) -> io::Result<File> {
    match fs::remove_file(part) {
        Err(e) if e.kind() != ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    OpenOptions::new().write(true).create_new(true).open(part)
}

/// An empty file under a name nobody had, so that nobody else takes it.
fn reserve(folder: &Path, stem: &str, ending: &str) -> io::Result<String> {
    for n in 1..10_000 {
        let name = if n == 1 { format!("{stem}.{ending}") } else { format!("{stem} ({n}).{ending}") };
        match OpenOptions::new().write(true).create_new(true).open(folder.join(&name)) {
            Ok(_) => return Ok(name),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    Err(ErrorKind::AlreadyExists.into())
}

/// What a listener sees of it.
#[derive(Serialize)]
pub struct Status {
    pub on: bool,
    pub songs: usize,
    pub bytes: u64,
    /// In bytes, for these and the kept lists together; `None` is no limit.
    pub limit: Option<u64>,
    /// There is no room for another song.
    pub full: bool,
    /// The ids of the saved songs in the library.
    pub here: Vec<i64>,
    pub folder: PathBuf,
    /// The place of the folder is there: a drive can be away.
    pub reachable: bool,
}

pub async fn status(state: &AppState, db_path: &Path, sources: &[String]) -> anyhow::Result<Status> {
    let settings = read_settings(db_path);
    let folder = folder_in(settings.place.as_deref(), db_path);
    let files = read_list(db_path);
    let saved: BTreeMap<&str, u64> = there(&folder, &files).collect();
    let mut here = Vec::new();
    if !saved.is_empty() {
        let conn = state.conn.lock().await;
        for source in sources {
            let known = sought::known_songs(&conn, source)?.into_iter();
            here.extend(known.filter(|(_, song)| saved.contains_key(key(source, &song.id).as_str())).map(|(id, _)| id));
        }
    }
    Ok(Status {
        on: settings.played,
        songs: saved.len(),
        bytes: saved.values().sum(),
        limit: limit(db_path),
        full: room(db_path, &folder, &files).is_some_and(|room| room < A_SONG),
        here,
        reachable: settings.place.is_none_or(|place| place.is_dir()),
        folder,
    })
}

/// Switched on, the files go beside the listener's `music` when that can be written. Switched off, they stay where they
/// are, and a song whose file was taken away may be saved again the next time.
pub fn switch(db_path: &Path, on: bool, music: Option<PathBuf>) -> io::Result<()> {
    let _one = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let settings = read_settings(db_path);
    let mut files = read_list(db_path);
    let place = match settings.place {
        None if on && files.is_empty() => music.filter(|music| can_be_written(&folder_in(Some(music), db_path))),
        place => place,
    };
    let folder = folder_in(place.as_deref(), db_path);
    write_settings(db_path, &Settings { played: on, place, ..settings })?;
    if !on && folder.is_dir() {
        files.retain(|_, name| is_file(&folder.join(name)));
        write_list(db_path, &files)?;
        remove_empty(&folder);
    }
    Ok(())
}

fn can_be_written(folder: &Path) -> bool {
    let part = folder.join(PART);
    make(folder).and_then(|()| begin(&part)).is_ok() && fs::remove_file(part).is_ok()
}

fn remove_empty(folder: &Path) {
    // it stays when anything is in it
    let _ = fs::remove_dir(folder);
}

/// The files live in Aurora's folder in `place` from now on, and those that are there move: all of them or none.
pub fn move_to(db_path: &Path, place: &Path) -> io::Result<()> {
    let _one = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    // the folder itself may be what was picked
    let place = place.parent().filter(|_| place.ends_with(KEPT_FOLDER)).unwrap_or(place);
    let settings = read_settings(db_path);
    let (old, new) = (folder_in(settings.place.as_deref(), db_path), folder_in(Some(place), db_path));
    if old == new {
        return Ok(());
    }
    if !place.is_absolute() || !place.is_dir() || !can_be_written(&new) {
        return Err(ErrorKind::NotFound.into());
    }
    let before = read_list(db_path);
    let mut files = before.clone();
    let mut moved = Vec::new();
    let mut all = || {
        for name in files.values_mut() {
            if !is_file(&old.join(&*name)) {
                continue;
            }
            let was = std::mem::replace(name, carry(&old, name, &new)?);
            moved.push((was, name.clone()));
        }
        write_list(db_path, &files)?;
        write_settings(db_path, &Settings { place: Some(place.to_path_buf()), ..settings })
    };
    let done = all();
    if done.is_err() {
        for (was, name) in &moved {
            let _ = fs::rename(new.join(name), old.join(was)).or_else(|_| copy(&new.join(name), &old.join(was)));
        }
        let _ = write_list(db_path, &before);
    }
    remove_empty(if done.is_ok() { &old } else { &new });
    done
}

/// Moves a file into another folder, also on another drive. Returns the name it has there.
fn carry(from: &Path, name: &str, to: &Path) -> io::Result<String> {
    let path = from.join(name);
    let text = |part: Option<&std::ffi::OsStr>| part.map(OsString::from).and_then(|p| p.into_string().ok()).unwrap_or_default();
    let (stem, ending) = (text(path.file_stem()), text(path.extension()));
    let free = reserve(to, &stem, &ending)?;
    if fs::rename(&path, to.join(&free)).is_ok() {
        return Ok(free);
    }
    fs::remove_file(to.join(&free))?;
    let facts = fs::metadata(&path)?;
    let made = put(to, &stem, &ending, |part| {
        io::copy(&mut File::open(&path)?, part)?;
        part.set_modified(facts.modified()?)
    })?;
    fs::remove_file(&path).inspect_err(|_| {
        let _ = fs::remove_file(to.join(&made));
    })?;
    Ok(made)
}

/// The way back of a move that failed.
fn copy(from: &Path, to: &Path) -> io::Result<()> {
    fs::copy(from, to)?;
    fs::remove_file(from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_file_is_ever_written_over() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("Mira Vale - Boats.opus"), "the listener's own").unwrap();
        let folder = dir.path();
        let names = ["a", "b"].map(|what| put(folder, "Mira Vale - Boats", "opus", |file| file.write_all(what.as_bytes())).unwrap());
        assert_eq!(names, ["Mira Vale - Boats (2).opus", "Mira Vale - Boats (3).opus"]);
        let read = |name: &str| fs::read_to_string(folder.join(name)).unwrap();
        assert_eq!((read("Mira Vale - Boats.opus"), read(&names[0]), read(&names[1])), ("the listener's own".into(), "a".into(), "b".into()));
        assert!(put(folder, "x", "opus", |_| Err(ErrorKind::StorageFull.into())).is_err());
        assert_eq!(fs::read_dir(folder).unwrap().count(), 3, "nothing is left of one that failed");
    }

    #[test]
    fn a_cover_is_cut_to_what_is_the_picture() {
        let side = |width, height| {
            let mut png = Cursor::new(Vec::new());
            image::RgbImage::new(width, height).write_to(&mut png, image::ImageFormat::Png).unwrap();
            image::load_from_memory(&square(&("image/png".into(), png.into_inner())).unwrap()).unwrap().into_rgb8().dimensions()
        };
        assert_eq!([side(1280, 720), side(480, 360), side(600, 600)], [(720, 720), (270, 270), (600, 600)]);
        assert_eq!(square(&("image/jpeg".into(), vec![7; 100])), None);
    }
}
