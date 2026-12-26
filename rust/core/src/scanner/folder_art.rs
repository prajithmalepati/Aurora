//! The picture beside the songs (`cover.jpg`, `folder.png`, …) for songs of this
//! computer that have none of their own.
//!
//! Its name among the album art starts with [`MARK`] and is made from the
//! picture's path, size and time. So a song shows where its cover came from, and
//! an unchanged picture is known without being read.

use std::collections::{BTreeMap, HashMap};
use std::io::{self, Cursor, Read};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::UNIX_EPOCH;

use anyhow::Result;
use image::{ImageFormat, ImageReader};
use regex::Regex;
use rusqlite::{Connection, Transaction, TransactionBehavior};

use super::analysis;
use super::crash_guard::{ReadGuard, scanning_dir};
use super::remote::Art;
use crate::db::servers::{copy_art, set_art};
use crate::webdav::names::cover_rank;

const MARK: &str = "folder-";
const MAX_BYTES: u64 = 20 * 1024 * 1024;
const MAX_PIXELS: u64 = 64_000_000;
/// Pictures decoded at the same time: a large one takes some 200 MB.
const AT_ONCE: usize = 4;

/// `CD1`, `Disc 2`, `Disc 1 - Early Songs`.
static DISC: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(?:cd|dis[ck])[ ._-]*\d{1,2}(?:\W.*)?$").expect("a fixed pattern")
});

/// What it took, and how many songs have another cover or none now.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Looked {
    pub folders: usize,
    pub pictures: usize,
    pub songs: usize,
}

struct Song {
    id: i64,
    art: Option<String>,
    has_colors: bool,
}

impl Song {
    fn has(&self, picture: &Picture) -> bool {
        self.has_colors && self.art.as_deref().and_then(|a| a.rsplit_once('.')).is_some_and(|(stem, _)| stem == picture.stem)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct Picture {
    path: PathBuf,
    /// Its name among the album art, without the ending.
    stem: String,
}

/// The pictures that may stand for the songs of one folder, the best name first.
fn pictures_in(folder: &Path) -> io::Result<Vec<Picture>> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(folder)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(rank) = name.to_str().and_then(cover_rank) else { continue };
        // of the entry itself: a link is no normal file
        let meta = entry.metadata()?;
        if meta.is_file() && meta.len() <= MAX_BYTES {
            let path = entry.path();
            let stem = stem_of(&path, &meta);
            found.push((rank, name, Picture { path, stem }));
        }
    }
    found.sort_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1)));
    Ok(found.into_iter().map(|(_, _, picture)| picture).collect())
}

fn stem_of(path: &Path, meta: &std::fs::Metadata) -> String {
    use sha1::{Digest, Sha1};
    let time = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos());
    let mut hasher = Sha1::new();
    hasher.update(path.as_os_str().as_encoded_bytes());
    hasher.update(format!("\0{}\0{time}", meta.len()).as_bytes());
    format!("{MARK}{}", crate::hex(&hasher.finalize()))
}

/// The folders looked at, each once. `None` for one that could not be read.
#[derive(Default)]
struct Folders(HashMap<PathBuf, Option<Vec<Picture>>>);

impl Folders {
    fn pictures(&mut self, folder: &Path) -> Option<Vec<Picture>> {
        self.0.entry(folder.to_path_buf()).or_insert_with(|| pictures_in(folder).ok()).clone()
    }

    fn beside_songs_in(&mut self, folder: &Path) -> Option<Vec<Picture>> {
        let mut found = self.pictures(folder)?;
        let disc = folder.file_name().and_then(|n| n.to_str()).is_some_and(|n| DISC.is_match(n));
        if let Some(above) = folder.parent().filter(|_| disc) {
            found.extend(self.pictures(above)?);
        }
        Some(found)
    }
}

/// Songs below the scanned folder without a picture of their own, by folder.
fn bare_songs(conn: &Connection, folder_path: &str) -> rusqlite::Result<BTreeMap<PathBuf, Vec<Song>>> {
    let mut stmt = conn.prepare(
        "SELECT id, file_path, NULLIF(album_art_path, ''), dominant_color IS NOT NULL FROM songs \
         WHERE file_path IS NOT NULL AND source NOT LIKE 'server:%' AND missing_since IS NULL \
           AND substr(file_path, 1, length(?1)) = ?1 \
           AND (COALESCE(album_art_path, '') = '' OR substr(album_art_path, 1, length(?2)) = ?2)",
    )?;
    let prefix = super::missing::folder_prefix(folder_path);
    let rows = stmt.query_map([prefix.as_str(), MARK], |r| {
        Ok((r.get::<_, String>(1)?, Song { id: r.get(0)?, art: r.get(2)?, has_colors: r.get(3)? }))
    })?;
    let mut by_folder: BTreeMap<PathBuf, Vec<Song>> = BTreeMap::new();
    for row in rows {
        let (path, song) = row?;
        if let Some(folder) = Path::new(&path).parent() {
            by_folder.entry(folder.to_path_buf()).or_default().push(song);
        }
    }
    Ok(by_folder)
}

enum Cover {
    Read(Art),
    /// A song of the album has it already.
    OfSong(i64),
}

fn cover_for(pictures: &[Picture], songs: &[Song]) -> Option<Cover> {
    pictures.iter().find_map(|picture| match songs.iter().find(|s| s.has(picture)) {
        Some(song) => Some(Cover::OfSong(song.id)),
        None => read(picture).map(Cover::Read),
    })
}

/// `None` when it cannot be read as a picture. One that brought Aurora down
/// twice is not tried again, as with songs.
fn read(picture: &Picture) -> Option<Art> {
    ReadGuard::begin(scanning_dir())
        .read(&picture.path, || std::panic::catch_unwind(|| decode(picture)).ok().flatten())
        .flatten()
}

fn decode(picture: &Picture) -> Option<Art> {
    let mut bytes = Vec::new();
    std::fs::File::open(&picture.path).ok()?.take(MAX_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_BYTES {
        return None;
    }
    let format = image::guess_format(&bytes).ok()?;
    let ending = match format {
        ImageFormat::Png => "png",
        ImageFormat::Jpeg => "jpg",
        _ => return None,
    };
    let (width, height) = ImageReader::with_format(Cursor::new(&bytes), format).into_dimensions().ok()?;
    if u64::from(width) * u64::from(height) > MAX_PIXELS {
        return None;
    }
    let img = image::load_from_memory_with_format(&bytes, format).ok()?;
    let (color, color_2) = analysis::dominant_colors_of(&img);
    let (thumb, x, y, w, h) = analysis::bright_region_of(&img);
    let file = format!("{}.{ending}", picture.stem);
    keep(&file, &bytes).ok()?;
    Some(Art { file, color, color_2, thumb, region: (x, y, w, h) })
}

fn keep(file: &str, bytes: &[u8]) -> io::Result<()> {
    let dir = &*crate::paths::ALBUM_ART_DIR;
    std::fs::create_dir_all(dir)?;
    let whole = dir.join(file);
    if std::fs::metadata(&whole).is_ok_and(|m| m.len() == bytes.len() as u64) {
        return Ok(());
    }
    // whole or not at all, also when two scans keep the same one
    let half = dir.join(format!("{file}.{:?}.part", std::thread::current().id()));
    std::fs::write(&half, bytes)?;
    std::fs::rename(&half, whole).inspect_err(|_| {
        let _ = std::fs::remove_file(&half);
    })
}

/// Give the songs below `folder_path` the picture beside them, and take it away
/// where it is gone. A folder that cannot be read, or a picture that cannot be
/// decoded, changes nothing. Opens its own short transactions.
pub fn settle(conn: &Connection, folder_path: &str, cancel: Option<&AtomicBool>) -> Result<Looked> {
    let mut folders = Folders::default();
    let mut gone: Vec<i64> = Vec::new();
    // discs share the picture above them, so songs are gathered by picture
    let mut to_give: HashMap<Vec<Picture>, Vec<Song>> = HashMap::new();
    let cancelled = || cancel.is_some_and(|t| t.load(Ordering::Relaxed));
    for (folder, songs) in bare_songs(conn, folder_path)? {
        if cancelled() {
            return Ok(Looked::default());
        }
        let Some(pictures) = folders.beside_songs_in(&folder) else { continue };
        match pictures.first() {
            None => gone.extend(songs.iter().filter(|s| s.art.is_some()).map(|s| s.id)),
            Some(best) if songs.iter().all(|s| s.has(best)) => {}
            Some(_) => to_give.entry(pictures).or_default().extend(songs),
        }
    }

    let mut looked = Looked { folders: folders.0.len(), pictures: 0, songs: take_away(conn, &gone)? };
    let to_give: Vec<_> = to_give.into_iter().collect();
    for some in to_give.chunks(AT_ONCE) {
        if cancelled() {
            break;
        }
        let covers: Vec<Option<Cover>> = std::thread::scope(|scope| {
            let reading: Vec<_> = some.iter().map(|(pictures, songs)| scope.spawn(move || cover_for(pictures, songs))).collect();
            reading.into_iter().map(|r| r.join().unwrap_or(None)).collect()
        });
        let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
        for ((_, songs), cover) in some.iter().zip(&covers) {
            let Some(cover) = cover else { continue };
            looked.pictures += usize::from(matches!(cover, Cover::Read(_)));
            looked.songs += give(&tx, songs, cover)?;
        }
        tx.commit()?;
    }
    Ok(looked)
}

fn give(conn: &Connection, songs: &[Song], cover: &Cover) -> Result<usize> {
    let held = match cover {
        Cover::OfSong(id) => songs.iter().find(|s| s.id == *id).and_then(|s| s.art.as_deref()),
        Cover::Read(_) => None,
    };
    let mut given = 0;
    for song in songs.iter().filter(|s| held.is_none() || s.art.as_deref() != held || !s.has_colors) {
        // another scan may have found a picture of its own meanwhile
        let still_bare: bool = conn
            .prepare_cached(
                "SELECT EXISTS(SELECT 1 FROM songs WHERE id = ?1 \
                 AND (COALESCE(album_art_path, '') = '' OR substr(album_art_path, 1, length(?2)) = ?2))",
            )?
            .query_row(rusqlite::params![song.id, MARK], |r| r.get(0))?;
        if !still_bare {
            continue;
        }
        match cover {
            Cover::Read(art) => set_art(conn, song.id, art)?,
            Cover::OfSong(from) => copy_art(conn, *from, song.id)?,
        }
        given += 1;
    }
    Ok(given)
}

fn take_away(conn: &Connection, songs: &[i64]) -> Result<usize> {
    if songs.is_empty() {
        return Ok(0);
    }
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let mut taken = 0;
    for id in songs {
        taken += tx
            .prepare_cached(
                "UPDATE songs SET album_art_path = NULL, dominant_color = NULL, dominant_color_2 = NULL, \
                 bleed_thumb = NULL, bleed_region_x = 0, bleed_region_y = 0, bleed_region_w = 0, bleed_region_h = 0 \
                 WHERE id = ?1 AND substr(album_art_path, 1, length(?2)) = ?2",
            )?
            .execute(rusqlite::params![id, MARK])?;
    }
    tx.commit()?;
    Ok(taken)
}

#[cfg(test)]
mod tests;
