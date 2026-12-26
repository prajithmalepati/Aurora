//! Scanner DB operations — ported from Python `file_scanner.py`.
//!
//! `scan_folder`: recursive walk, filter by supported extensions, skip symlinks.
//! `_replace_song`: SAVEPOINT-based atomic replacement (preserves tags/playlists).
//! `import_scanned_songs`: main import logic with dedup, format-tier replace,
//!   playlist handling, single commit.

use anyhow::{Context, Result};
use rusqlite::{Connection, TransactionBehavior};
use rusqlite::OptionalExtension;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError, mpsc};

use super::crash_guard::{scanning_dir, ReadGuard};
use super::folder_playlists::ScanFolders;
use super::{extract_metadata, format_tier, ScannedMetadata};
use crate::db::edits;
use crate::db::queries::chrono_now;
use crate::paths;

/// Supported audio file extensions (lowercase, with dot).
/// Matches Python `AUDIO_EXTENSIONS` exactly.
pub const SUPPORTED_EXTENSIONS: &[&str] = &[
    ".mp3", ".flac", ".m4a", ".ogg", ".opus", ".wav", ".wma", ".aac", ".aiff", ".ape", ".wv",
];

/// What a scan does beyond bringing files into the library.
#[derive(Debug, Clone, Copy, Default)]
pub struct ImportOptions {
    /// Give every folder that directly holds songs a playlist of its own.
    pub folder_playlists: bool,
}

/// Scan result summary.
#[derive(Debug, Clone, Default)]
pub struct ScanResult {
    pub scanned: usize,
    pub imported: usize,
    pub replaced: usize,
    pub skipped: usize,
    pub skipped_exact: usize,
    pub skipped_same_format: usize,
    pub skipped_lower_quality: usize,
    pub errors: Vec<ScanError>,
    pub songs: Vec<serde_json::Value>,
    pub replaced_songs: Vec<serde_json::Value>,
    pub art_extracted: usize,
    pub playlists_created: usize,
    /// Songs the library did not have.
    pub new_songs: usize,
    /// Songs found again at another path.
    pub moved: usize,
    /// Rows waiting in playlists that got their song.
    pub waiting_found: usize,
    /// Songs whose cover from the folder is new, another or gone.
    pub pictures: usize,
    /// Songs whose file is gone since the last scan, or there again.
    pub marked: usize,
    /// Songs that left a folder's playlist with the copy that brought them in.
    pub copies_gone: usize,
}

impl ScanResult {
    /// Whether the library is another one than before the scan.
    pub fn changed_library(&self) -> bool {
        self.imported
            + self.replaced
            + self.marked
            + self.copies_gone
            + self.waiting_found
            + self.pictures
            + self.playlists_created
            > 0
    }
}

/// Scan error entry.
#[derive(Debug, Clone)]
pub struct ScanError {
    pub file: String,
    pub error: String,
}

/// Progress event for SSE streaming.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(tag = "type")]
pub enum ScanProgress {
    #[serde(rename = "total")]
    Total { total: usize },
    #[serde(rename = "progress")]
    Progress {
        done: usize,
        total: usize,
        current: String,
    },
    #[serde(rename = "done")]
    Done {
        scanned: usize,
        imported: usize,
        replaced: usize,
        skipped: usize,
        skipped_exact: usize,
        skipped_same_format: usize,
        skipped_lower_quality: usize,
        #[serde(rename = "errors")]
        errors: Vec<serde_json::Value>,
        art_extracted: usize,
        playlists_created: usize,
        #[serde(default)]
        new_songs: usize,
        #[serde(default)]
        moved: usize,
        #[serde(default)]
        pictures: usize,
    },
    #[serde(rename = "error")]
    Error { message: String },
}

/// Walk a folder recursively, skipping symlinks, collecting audio files.
/// Returns paths to files matching SUPPORTED_EXTENSIONS.
/// Returns empty vec if folder doesn't exist (matches Python behavior).
pub fn walk_audio_files(folder_path: &str) -> Result<Vec<PathBuf>> {
    let root = Path::new(folder_path);
    if !root.exists() || !root.is_dir() {
        return Ok(Vec::new()); // match Python: rglob on nonexistent = empty
    }

    let mut results = Vec::new();
    walk_recursive(root, &mut results);
    Ok(results)
}

#[allow(clippy::collapsible_if)]
fn walk_recursive(dir: &Path, out: &mut Vec<PathBuf>) {
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        let path = entry.path();
        // Skip symlinks
        if path.is_symlink() {
            continue;
        }
        if path.is_dir() {
            walk_recursive(&path, out);
        } else if path.is_file() {
            if is_supported(&path) {
                out.push(path);
            }
        }
    }
}

/// Whether the file's name is that of an audio file Aurora reads.
pub(super) fn is_supported(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| SUPPORTED_EXTENSIONS.contains(&format!(".{}", ext.to_lowercase()).as_str()))
}

/// Atomically replace an existing song row with a higher-quality version.
/// Migrates song_tags and playlist_songs to the new row, then deletes the old row.
/// Uses a SQLite SAVEPOINT so a failure rolls back only this operation.
/// Returns the new song_id.
pub fn replace_song(
    conn: &Connection,
    old_id: i64,
    metadata: &ScannedMetadata,
    album_art_path: Option<&str>,
    now: &str,
) -> Result<i64> {
    conn.execute("SAVEPOINT replace_song", [])?;

    let result = (|| -> Result<i64> {
        // Insert new song row
        let artists_json = serde_json::to_string(&metadata.artists).ok();
        let featured_json = metadata
            .featured_artists
            .as_ref()
            .and_then(|fa| serde_json::to_string(fa).ok());
        let peaks_json = metadata
            .waveform_peaks
            .as_ref()
            .and_then(|p| serde_json::to_string(p).ok());

        conn.execute(
            "INSERT INTO songs
               (title, artist, album, duration, file_path, file_format,
                album_art_path, source, waveform_peaks, dominant_color,
                dominant_color_2, bleed_thumb, bleed_region_x, bleed_region_y,
                bleed_region_w, bleed_region_h, file_mtime,
                bitrate, sample_rate, bit_depth, file_size,
                replaygain_track_gain, replaygain_track_peak,
                replaygain_album_gain, replaygain_album_peak,
                artists, featured_artists,
                created_at, updated_at,
                year, genre, track_number, disc_number, album_artist,
                metadata_version)
             VALUES (?1,?2,?3,?4,?5,?6,?7,'local_scan',?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?25,?26,?27,?28,?29,?30,?31,?32,?33,1)",
            rusqlite::params![
                metadata.title,
                metadata.artist,
                metadata.album,
                metadata.duration,
                metadata.file_path,
                metadata.file_format,
                album_art_path,
                peaks_json,
                metadata.dominant_color,
                metadata.dominant_color_2,
                metadata.bleed_thumb,
                metadata.bleed_region_x,
                metadata.bleed_region_y,
                metadata.bleed_region_w,
                metadata.bleed_region_h,
                metadata.file_mtime,
                metadata.bitrate,
                metadata.sample_rate,
                metadata.bit_depth,
                metadata.file_size,
                metadata.replaygain_track_gain,
                metadata.replaygain_track_peak,
                metadata.replaygain_album_gain,
                metadata.replaygain_album_peak,
                artists_json,
                featured_json,
                now, now,
                metadata.year,
                metadata.genre,
                metadata.track_number,
                metadata.disc_number,
                metadata.album_artist,
            ],
        )?;
        let new_id = conn.last_insert_rowid();

        // Migrate tags
        let mut tag_stmt = conn.prepare("SELECT tag_id FROM song_tags WHERE song_id = ?1")?;
        let tag_ids: Vec<i64> = tag_stmt
            .query_map([old_id], |r| r.get(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        for tid in tag_ids {
            conn.execute(
                "INSERT OR IGNORE INTO song_tags (song_id, tag_id) VALUES (?1, ?2)",
                rusqlite::params![new_id, tid],
            )?;
        }

        // Migrate playlist memberships
        conn.execute(
            "UPDATE playlist_songs SET song_id = ?1 WHERE song_id = ?2",
            rusqlite::params![new_id, old_id],
        )?;

        // Migrate listening history: play stats, play events (their scrobble
        // queue rows follow by play_event_id) and the lyrics cache. Without
        // this the old row's ON DELETE CASCADE would drop them.
        for sql in [
            "UPDATE OR REPLACE aurora_ext SET song_id = ?1 WHERE song_id = ?2",
            "UPDATE play_events SET song_id = ?1 WHERE song_id = ?2",
            "UPDATE OR REPLACE lyrics_cache SET song_id = ?1 WHERE song_id = ?2",
        ] {
            conn.execute(sql, rusqlite::params![new_id, old_id])?;
        }

        crate::db::edits::carry_over(conn, old_id, new_id)?;
        crate::db::waiting::carry_refused(conn, old_id, new_id)?;
        set_recording(conn, new_id, metadata)?;

        // Delete old song
        conn.execute("DELETE FROM songs WHERE id = ?1", [old_id])?;

        Ok(new_id)
    })();

    match result {
        Ok(new_id) => {
            conn.execute("RELEASE SAVEPOINT replace_song", [])?;
            Ok(new_id)
        }
        Err(e) => {
            // Best-effort rollback
            let _ = conn.execute("ROLLBACK TO SAVEPOINT replace_song", []);
            Err(e)
        }
    }
}

/// What became of one file of a scan before its turn to be written.
enum Read {
    Unchanged,
    Song(Box<ScannedMetadata>),
    Failed(&'static str),
}

/// How many files are read at the same time.
fn scan_workers() -> usize {
    #[cfg(test)]
    if let Some(n) = std::env::var("SCAN_TEST_WORKERS").ok().and_then(|v| v.parse().ok()) {
        return n;
    }
    std::thread::available_parallelism().map_or(1, usize::from).min(8)
}

fn read_file(guard: &mut ReadGuard, file_path: &Path) -> Read {
    let read = guard.read(file_path, || {
        #[cfg(test)]
        super::crash_guard::tests::die_here(file_path);
        // A panic over one broken file must not take the scan with it.
        std::panic::catch_unwind(|| extract_metadata(&file_path.to_string_lossy())).ok().flatten()
    });
    match read {
        Some(Some(m)) => Read::Song(Box::new(m)),
        Some(None) => Read::Failed("Could not read metadata"),
        None => Read::Failed("Skipped: Aurora closed unexpectedly twice while reading this file. It will be tried again once the file changes."),
    }
}

/// A row of exactly this file.
struct SameFile {
    id: i64,
    missing: bool,
}

/// The row at `path` if it was stored from a file with this mtime and size. Some
/// tag editors keep the time; a size that was never stored says nothing.
fn row_of_same_file(
    conn: &Connection,
    path: &str,
    mtime: Option<f64>,
    size: Option<i64>,
) -> rusqlite::Result<Option<SameFile>> {
    let row = conn
        .prepare_cached("SELECT id, file_mtime, missing_since, file_size FROM songs WHERE file_path = ?1")?
        .query_row([path], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, Option<f64>>(1)?,
                r.get::<_, Option<String>>(2)?.is_some(),
                r.get::<_, Option<i64>>(3)?,
            ))
        })
        .optional()?;
    Ok(row.and_then(|(id, stored, missing, stored_size)| {
        let same = stored.zip(mtime).is_some_and(|(a, b)| (a - b).abs() < 1.0) && agree(stored_size, size);
        same.then_some(SameFile { id, missing })
    }))
}

/// Asked before reading a file: nothing to read if the library already has it.
fn unchanged(conn: &Connection, file_path: &Path) -> rusqlite::Result<Option<SameFile>> {
    let size = std::fs::metadata(file_path).ok().map(|m| m.len() as i64);
    row_of_same_file(conn, &super::stored_path(file_path), super::file_mtime(file_path), size)
}

fn keep_unchanged(
    conn: &Connection,
    row: SameFile,
    result: &mut ScanResult,
    playlist_song_ids: &mut Vec<i64>,
) -> rusqlite::Result<()> {
    if row.missing {
        result.marked += conn.execute("UPDATE songs SET missing_since = NULL WHERE id = ?1", [row.id])?;
    }
    result.skipped_exact += 1;
    result.skipped += 1;
    playlist_song_ids.push(row.id);
    Ok(())
}

/// Number of files whose database writes are committed together.
const SCAN_BATCH_SIZE: usize = 50;

/// Scan folder, import new songs, optionally add to playlist.
///
/// Format-aware dedup: if the same recording (title, artist, album, length,
/// disc and track) already exists at lower quality, the existing song is
/// replaced and its tags/playlists are migrated.
///
/// `cancel_token`: if set, checked before each file — allows cancellation.
/// `progress_cb`: if set, called with progress events for SSE streaming.
///
/// Files are read several at a time and written in walk order, committed in
/// batches of `SCAN_BATCH_SIZE` files (and on cancel), so the write lock is held
/// only briefly; metadata extraction happens outside any open transaction. If a batch fails, earlier batches stay committed, the
/// failing batch is rolled back and the error is returned.
///
/// Returns a detailed summary.
#[allow(clippy::collapsible_if)]
pub fn import_scanned_songs(
    conn: &Connection,
    folder_path: &str,
    playlist_name: Option<&str>,
    cancel_token: Option<&AtomicBool>,
    progress_cb: Option<&dyn Fn(ScanProgress)>,
) -> Result<ScanResult> {
    let options = ImportOptions::default();
    import_scanned_songs_opts(conn, folder_path, playlist_name, cancel_token, progress_cb, options)
}

/// Same as [`import_scanned_songs`], with [`ImportOptions`]. Folder playlists
/// that exist, or that a watched folder asks for, are kept up either way.
#[allow(clippy::collapsible_if)]
pub fn import_scanned_songs_opts(
    conn: &Connection,
    folder_path: &str,
    playlist_name: Option<&str>,
    cancel_token: Option<&AtomicBool>,
    progress_cb: Option<&dyn Fn(ScanProgress)>,
    options: ImportOptions,
) -> Result<ScanResult> {
    let audio_files = walk_audio_files(folder_path)?;
    let total_files = audio_files.len();

    if let Some(cb) = progress_cb {
        cb(ScanProgress::Total { total: total_files });
    }


    let mut result = ScanResult::default();
    let mut playlist_song_ids: Vec<i64> = Vec::new();
    let now = chrono_now();
    let scan_prefix = super::missing::folder_prefix(folder_path);
    let mut folders = ScanFolders::before_scan(conn, folder_path)?;

    // Reading (waveform, art, colours) is the slow part: workers do it, with no
    // write lock held. This thread writes what they read, in walk order, in one
    // short transaction per batch.
    let mut done = 0usize; // files handed out
    let mut written = 0usize;
    let mut cancelled_early = false;
    std::thread::scope(|scope| -> Result<()> {
        // Both channels end with this closure, which is what ends the workers.
        let (job_tx, job_rx) = mpsc::channel::<usize>();
        let (read_tx, read_rx) = mpsc::channel::<(usize, Read)>();
        let job_rx = Arc::new(Mutex::new(job_rx));
        let workers = scan_workers();
        for _ in 0..workers {
            let (job_rx, read_tx, files) = (job_rx.clone(), read_tx.clone(), &audio_files);
            scope.spawn(move || {
                let mut guard = None;
                loop {
                    let job = job_rx.lock().unwrap_or_else(PoisonError::into_inner).recv();
                    let Ok(i) = job else { break };
                    let guard = guard.get_or_insert_with(|| ReadGuard::begin(scanning_dir()));
                    if read_tx.send((i, read_file(guard, &files[i]))).is_err() {
                        break;
                    }
                }
            });
        }
        drop(read_tx);

        // Files `written..done`, None while a worker has them.
        let mut pending: VecDeque<Option<Read>> = VecDeque::new();
        let mut in_flight = 0;
        let mut own_guard = None;
        loop {
            while in_flight < workers && done < total_files && pending.len() < 2 * SCAN_BATCH_SIZE {
                if cancelled_early || cancel_token.is_some_and(|t| t.load(Ordering::Relaxed)) {
                    cancelled_early = true;
                    break;
                }
                let file_path = &audio_files[done];
                if let Some(cb) = progress_cb {
                    let current = file_path.file_name().and_then(|n| n.to_str()).unwrap_or("");
                    cb(ScanProgress::Progress {
                        done,
                        total: total_files,
                        current: current.to_string(),
                    });
                }
                if unchanged(conn, file_path)?.is_some() {
                    pending.push_back(Some(Read::Unchanged));
                } else {
                    job_tx.send(done)?;
                    pending.push_back(None);
                    in_flight += 1;
                }
                done += 1;
            }

            let ready = pending.iter().take_while(|r| r.is_some()).count();
            let last = in_flight == 0 && (cancelled_early || done == total_files);
            if ready >= SCAN_BATCH_SIZE || (last && ready > 0) {
                let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
                for read in pending.drain(..ready.min(SCAN_BATCH_SIZE)).flatten() {
                    let file_path = &audio_files[written];
                    written += 1;
                    result.scanned += 1;
                    let read = match read {
                        Read::Unchanged => match unchanged(conn, file_path)? {
                            Some(row) => {
                                folders.add(&super::stored_path(file_path), row.id, false);
                                keep_unchanged(conn, row, &mut result, &mut playlist_song_ids)?;
                                continue;
                            }
                            // Its row went to another file earlier in this scan.
                            None => read_file(
                                own_guard.get_or_insert_with(|| ReadGuard::begin(scanning_dir())),
                                file_path,
                            ),
                        },
                        read => read,
                    };
                    let metadata = match read {
                        Read::Song(m) => m,
                        Read::Failed(error) => {
                            result.errors.push(ScanError {
                                file: file_path.to_string_lossy().to_string(),
                                error: error.to_string(),
                            });
                            continue;
                        }
                        Read::Unchanged => continue,
                    };
                    let outcome = import_one(
                        conn,
                        &metadata,
                        &now,
                        &scan_prefix,
                        &mut result,
                        &mut playlist_song_ids,
                    )?;
                    if let Outcome::Replaced(old) = outcome {
                        // files read earlier in this scan spoke of the old row
                        if let Some(&new) = playlist_song_ids.last() {
                            folders.rename(old, new);
                            playlist_song_ids.iter_mut().filter(|id| **id == old).for_each(|id| *id = new);
                        }
                    }
                    if let Some(&song_id) = playlist_song_ids.last() {
                        folders.add(&metadata.file_path, song_id, !matches!(outcome, Outcome::Known));
                    }
                }
                tx.commit()?;
                crate::db::leave_a_turn();
                continue;
            }
            if in_flight == 0 {
                if last {
                    return Ok(());
                }
                continue;
            }
            let (i, read) = read_rx.recv().context("a scan worker stopped")?;
            pending[i - written] = Some(read);
            in_flight -= 1;
        }
    })?;

    // Files that vanished from this folder are flagged, not deleted.
    let cancelled = cancelled_early || cancel_token.is_some_and(|t| t.load(Ordering::Relaxed));
    if total_files == 0 {
        println!("Scan of {folder_path} found no audio files; not flagging missing songs");
    } else if !cancelled {
        result.marked += super::missing::mark_missing_under(conn, folder_path, &now)?;
    }

    if !cancelled && Path::new(folder_path).is_dir() {
        // a picked path may be written in another way than the watched one
        crate::db::queries::watched_folder_was_read(conn, &super::stored_path(Path::new(folder_path)))?;
    }

    result.playlists_created = folders.update_playlists(conn, options.folder_playlists)?;
    if total_files > 0 && !cancelled {
        result.copies_gone = folders.drop_deleted_copies(conn, &scan_prefix)?;
    }

    // Optional playlist creation/population
    let ordered_ids = dedup_preserve_order(&playlist_song_ids);
    if let Some(pl_name) = playlist_name {
        if !ordered_ids.is_empty() {
            let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
            let existing_playlist = conn
                .query_row(
                    "SELECT id FROM playlists WHERE name = ?1",
                    [pl_name],
                    |row| row.get::<_, i64>(0),
                )
                .optional()?;

            let smart = match existing_playlist {
                Some(pid) => {
                    conn.query_row(
                        "SELECT COUNT(*) FROM smart_playlist_definitions WHERE playlist_id = ?1",
                        [pid],
                        |row| row.get::<_, i64>(0),
                    )? > 0
                }
                None => false,
            };
            if smart {
                println!("Scan: playlist '{pl_name}' is a smart playlist; not adding songs to it");
                tx.commit()?;
            } else {
            let playlist_id = if let Some(pid) = existing_playlist {
                pid
            } else {
                conn.execute(
                    "INSERT INTO playlists (name, created_at, updated_at) VALUES (?1, ?2, ?3)",
                    rusqlite::params![pl_name, now, now],
                )?;
                conn.last_insert_rowid()
            };

            let end = crate::db::waiting::end_of(conn, playlist_id)?;

            for (i, song_id) in ordered_ids.iter().enumerate() {
                conn.execute(
                    "INSERT OR IGNORE INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (?1, ?2, ?3, ?4)",
                    rusqlite::params![playlist_id, song_id, end + i as i64, now],
                )?;
            }
            tx.commit()?;
            }
        }
    }

    result.waiting_found = crate::db::waiting::settle_after_change(conn);

    // Last, and never a reason for a scan to fail: the songs are in the library.
    if total_files > 0 && !cancelled {
        match super::folder_art::settle(conn, folder_path, cancel_token) {
            Ok(looked) => result.pictures = looked.songs,
            Err(e) => eprintln!("Scan: the pictures beside the songs were not taken: {e}"),
        }
    }

    // Send done event (after commit, matching Python order)
    if let Some(cb) = progress_cb {
        let errors_json: Vec<serde_json::Value> = result
            .errors
            .iter()
            .map(|e| serde_json::json!({"file": e.file, "error": e.error}))
            .collect();
        cb(ScanProgress::Done {
            scanned: result.scanned,
            imported: result.imported,
            replaced: result.replaced,
            skipped: result.skipped,
            skipped_exact: result.skipped_exact,
            skipped_same_format: result.skipped_same_format,
            skipped_lower_quality: result.skipped_lower_quality,
            errors: errors_json,
            art_extracted: result.art_extracted,
            playlists_created: result.playlists_created,
            new_songs: result.new_songs,
            moved: result.moved,
            pictures: result.pictures,
        });
    }

    Ok(result)
}

/// A row with the title and artist of a scanned file. That alone does not make
/// it the same song: albums are full of "Intro"s and "Allegro"s.
pub(super) struct Namesake {
    pub(super) id: i64,
    path: Option<String>,
    format: Option<String>,
    source: String,
    missing: bool,
    duration: Option<i64>,
    album: Option<String>,
    disc: Option<i64>,
    track: Option<i64>,
}

/// All rows with this title and artist, the flagged ones first. A song of the
/// user's server has no file, so no file on disk can stand for it.
pub(super) fn namesakes(conn: &Connection, title: &str, artist: &str) -> rusqlite::Result<Vec<Namesake>> {
    // by the words shown, and by the words of the file where a person typed others
    let columns = format!(
        "id, file_path, file_format, source, missing_since, duration, {} AS album, \
         {} AS disc_number, {} AS track_number",
        edits::said("album"),
        edits::said("disc_number"),
        edits::said("track_number")
    );
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT * FROM (
           SELECT {columns} FROM songs
            WHERE title = ?1 AND artist = ?2 AND source NOT LIKE 'server:%'
           UNION
           SELECT {columns} FROM songs
            WHERE user_edits IS NOT NULL AND {} = ?1 AND {} = ?2 AND source NOT LIKE 'server:%'
         ) ORDER BY missing_since IS NULL, id",
        edits::said("title"),
        edits::said("artist")
    ))?;
    let rows = stmt.query_map([title, artist], |row| {
        Ok(Namesake {
            id: row.get(0)?,
            path: row.get(1)?,
            format: row.get(2)?,
            source: row.get(3)?,
            missing: row.get::<_, Option<String>>(4)?.is_some(),
            duration: row.get(5)?,
            album: row.get(6)?,
            disc: row.get(7)?,
            track: row.get(8)?,
        })
    })?;
    rows.collect()
}

/// Lengths of one recording differ by at most this much between files.
const SAME_LENGTH_SECS: i64 = 2;

/// Equal wherever both are known.
fn agree(a: Option<i64>, b: Option<i64>) -> bool {
    a.zip(b).is_none_or(|(a, b)| a == b)
}

impl Namesake {
    fn tier(&self) -> i32 {
        format_tier(self.format.as_deref().unwrap_or(""))
    }

    fn same_album(&self, file: &ScannedMetadata) -> bool {
        self.album.as_deref().unwrap_or("") == file.album.as_deref().unwrap_or("")
    }

    /// Only such a row may be replaced by the file, or cause it to be skipped.
    pub(super) fn same_recording(&self, file: &ScannedMetadata) -> bool {
        self.same_album(file)
            && self
                .duration
                .zip(file.duration)
                .is_some_and(|(a, b)| (a - b).abs() <= SAME_LENGTH_SECS)
            && agree(self.disc, file.disc_number)
            && agree(self.track, file.track_number)
    }

    fn file_present(&self) -> bool {
        self.path
            .as_deref()
            .is_some_and(|p| matches!(Path::new(p).try_exists(), Ok(true)))
    }

    /// The row's file is definitely gone, and its folder is still there.
    fn file_confirmed_gone(&self, scan_prefix: &str) -> bool {
        self.path.as_deref().is_some_and(|p| {
            let old = Path::new(p);
            old.is_absolute()
                && matches!(old.try_exists(), Ok(false))
                && old.parent().is_some_and(|d| std::fs::read_dir(d).is_ok())
                && (self.missing || p.starts_with(scan_prefix))
        })
    }

    /// The file may be this row's own, moved. Any row whose file is not there
    /// takes a file of its recording that is no worse: the old place need not
    /// have been scanned, or still be there to be looked at.
    fn may_have_moved_to(&self, file: &ScannedMetadata, scan_prefix: &str) -> bool {
        self.path.as_deref().is_some_and(|p| {
            let old = Path::new(p);
            old.is_absolute()
                && self.source == "local_scan"
                && matches!(old.try_exists(), Ok(false))
                && (((self.missing || p.starts_with(scan_prefix))
                    && self
                        .duration
                        .zip(file.duration)
                        .is_none_or(|(a, b)| (a - b).abs() <= SAME_LENGTH_SECS))
                    || (self.same_recording(file) && format_tier(&file.file_format) >= self.tier()))
        })
    }

    /// Smallest for the row a moved file most likely had: its album, then the
    /// nearest length, then disc and track, then the file's name.
    fn distance_to(&self, file: &ScannedMetadata) -> (bool, i64, bool, bool) {
        let length = self.duration.zip(file.duration);
        (
            !self.same_album(file),
            length.map_or(i64::MAX, |(a, b)| (a - b).abs()),
            !(agree(self.disc, file.disc_number) && agree(self.track, file.track_number)),
            self.path.as_deref().and_then(|p| Path::new(p).file_name())
                != Path::new(&file.file_path).file_name(),
        )
    }
}

/// The song a file on disk stands for: the row of that path, else the row a
/// scan would count it as a copy of.
pub(crate) fn song_of_file(
    conn: &Connection,
    file_path: &Path,
    scan_prefix: &str,
) -> rusqlite::Result<Option<i64>> {
    let stored = super::stored_path(file_path);
    let exact = conn
        .prepare_cached("SELECT id FROM songs WHERE file_path = ?1")?
        .query_row([&stored], |r| r.get(0))
        .optional()?;
    if exact.is_some() {
        return Ok(exact);
    }
    let path = file_path.to_string_lossy();
    let Some(file) = std::panic::catch_unwind(|| super::read_metadata(&path, false)).ok().flatten()
    else {
        return Ok(None);
    };
    let mut rows = namesakes(conn, &file.title, &file.artist)?;
    rows.retain(|r| !r.missing);
    Ok(duplicate_of(&rows, &file, scan_prefix).map(|r| r.id))
}

/// The row to re-attach a moved file to. A file that is a second copy of a
/// song still on disk may only take back a row of that same recording.
fn moved_from<'a>(rows: &'a [Namesake], file: &ScannedMetadata, scan_prefix: &str) -> Option<&'a Namesake> {
    let second_copy = rows.iter().any(|r| r.same_recording(file) && r.file_present());
    rows.iter()
        .filter(|r| r.may_have_moved_to(file, scan_prefix))
        .filter(|r| !second_copy || r.same_recording(file))
        .min_by_key(|r| r.distance_to(file))
}

/// The row that already holds this recording: the one in the best format. A row
/// whose file is gone does not keep the file out unless the file is better.
fn duplicate_of<'a>(rows: &'a [Namesake], file: &ScannedMetadata, scan_prefix: &str) -> Option<&'a Namesake> {
    let incoming = format_tier(&file.file_format);
    rows.iter()
        .filter(|r| r.same_recording(file))
        .filter(|r| incoming > r.tier() || !r.file_confirmed_gone(scan_prefix))
        .min_by_key(|r| std::cmp::Reverse(r.tier()))
}

/// What a scanned file meant for the library.
enum Outcome {
    /// A song it already had.
    Known,
    Added,
    /// A better copy took the place of the song with this id.
    Replaced(i64),
}

/// Apply one scanned file to the database: dedup, replace, move or insert.
/// Runs inside the caller's batch transaction.
#[allow(clippy::collapsible_if)]
fn import_one(
    conn: &Connection,
    metadata: &ScannedMetadata,
    now: &str,
    scan_prefix: &str,
    result: &mut ScanResult,
    playlist_song_ids: &mut Vec<i64>,
) -> Result<Outcome> {
    let incoming_path = &metadata.file_path;
    let incoming_fmt = &metadata.file_format;
    let incoming_mtime = metadata.file_mtime;

    // Rule 1: exact file_path match
    if let Some(row) = row_of_same_file(conn, incoming_path, incoming_mtime, metadata.file_size)? {
        keep_unchanged(conn, row, result, playlist_song_ids)?;
        return Ok(Outcome::Known);
    }
    let exact: Option<i64> = conn
        .query_row("SELECT id FROM songs WHERE file_path = ?1", [incoming_path], |r| r.get(0))
        .optional()?;

    if let Some(existing_id) = exact {
        // F6: the file changed → update in place + count as imported
        let art_path = save_art(metadata.album_art_bytes.as_deref());
        if art_path.is_some() {
            result.art_extracted += 1;
        }

        update_song_in_place(conn, existing_id, metadata, art_path.as_deref(), now)?;

        // F6: count as imported, push full song JSON with existing id
        result.imported += 1;
        let song_json = song_json_from_metadata(metadata, existing_id);
        result.songs.push(song_json);
        playlist_song_ids.push(existing_id);
        return Ok(Outcome::Known);
    }

    // Rules 2-5: rows with the same title and artist
    let rows = namesakes(conn, &metadata.title, &metadata.artist)?;

    // Moved file: the old location is definitely gone, so keep the row
    // (tags, playlists, history) and point it at the new file.
    if let Some(row) = moved_from(&rows, metadata, scan_prefix) {
        let art_path = save_art(metadata.album_art_bytes.as_deref());
        if art_path.is_some() {
            result.art_extracted += 1;
        }
        update_song_in_place(conn, row.id, metadata, art_path.as_deref(), now)?;
        result.imported += 1;
        result.moved += 1;
        result.songs.push(song_json_from_metadata(metadata, row.id));
        playlist_song_ids.push(row.id);
        return Ok(Outcome::Known);
    }

    if let Some(row) = duplicate_of(&rows, metadata, scan_prefix) {
        let incoming_tier = format_tier(incoming_fmt);
        if incoming_tier > row.tier() {
            // Incoming is HIGHER quality → replace
            let art_path = save_art(metadata.album_art_bytes.as_deref());
            if art_path.is_some() {
                result.art_extracted += 1;
            }

            match replace_song(conn, row.id, metadata, art_path.as_deref(), now) {
                Ok(new_id) => {
                    result.replaced += 1;
                    let song_json = song_json_from_metadata(metadata, new_id);
                    result.replaced_songs.push(song_json);
                    playlist_song_ids.push(new_id);
                    return Ok(Outcome::Replaced(row.id));
                }
                Err(e) => {
                    result.errors.push(ScanError {
                        file: incoming_path.clone(),
                        error: format!("Replace failed (kept existing): {}", e),
                    });
                    playlist_song_ids.push(row.id);
                }
            }
        } else {
            if incoming_tier == row.tier() {
                result.skipped_same_format += 1;
            } else {
                result.skipped_lower_quality += 1;
            }
            result.skipped += 1;
            playlist_song_ids.push(row.id);
        }
        return Ok(Outcome::Known);
    }

    // No match → fresh import
    let art_path = save_art(metadata.album_art_bytes.as_deref());
    if art_path.is_some() {
        result.art_extracted += 1;
    }

    let artists_json = serde_json::to_string(&metadata.artists).ok();
    let featured_json = metadata
        .featured_artists
        .as_ref()
        .and_then(|fa| serde_json::to_string(fa).ok());
    let peaks_json = metadata
        .waveform_peaks
        .as_ref()
        .and_then(|p| serde_json::to_string(p).ok());

    conn.execute(
        "INSERT INTO songs
           (title, artist, album, duration, file_path, file_format,
            album_art_path, source, waveform_peaks, dominant_color,
            dominant_color_2, bleed_thumb, bleed_region_x, bleed_region_y,
            bleed_region_w, bleed_region_h, file_mtime,
            bitrate, sample_rate, bit_depth, file_size,
            replaygain_track_gain, replaygain_track_peak,
            replaygain_album_gain, replaygain_album_peak,
            artists, featured_artists,
            created_at, updated_at,
            year, genre, track_number, disc_number, album_artist,
            metadata_version)
         VALUES (?1,?2,?3,?4,?5,?6,?7,'local_scan',?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?25,?26,?27,?28,?29,?30,?31,?32,?33,1)",
        rusqlite::params![
            metadata.title, metadata.artist, metadata.album,
            metadata.duration, incoming_path, incoming_fmt,
            art_path,
            peaks_json, metadata.dominant_color, metadata.dominant_color_2,
            metadata.bleed_thumb, metadata.bleed_region_x, metadata.bleed_region_y,
            metadata.bleed_region_w, metadata.bleed_region_h, incoming_mtime,
            metadata.bitrate, metadata.sample_rate, metadata.bit_depth, metadata.file_size,
            metadata.replaygain_track_gain, metadata.replaygain_track_peak,
            metadata.replaygain_album_gain, metadata.replaygain_album_peak,
            artists_json, featured_json, now, now,
            metadata.year,
            metadata.genre,
            metadata.track_number,
            metadata.disc_number,
            metadata.album_artist,
        ],
    )?;
    let song_id = conn.last_insert_rowid();
    set_recording(conn, song_id, metadata)?;

    result.imported += 1;
    result.new_songs += 1;
    let song_json = song_json_from_metadata(metadata, song_id);
    result.songs.push(song_json);
    playlist_song_ids.push(song_id);
    Ok(Outcome::Added)
}

/// Save album art bytes to the art directory.
/// Returns the saved filename or None.
/// Uses real SHA-1 (matching Python hashlib.sha1) for content-addressed dedup.
/// Extension matches Python: "png" if PNG magic bytes, else "jpg".
pub(super) fn save_art(art_bytes: Option<&[u8]>) -> Option<String> {
    let art_bytes = art_bytes?;

    let art_dir = paths::ALBUM_ART_DIR.clone();
    std::fs::create_dir_all(&art_dir).ok()?;

    // F4: Real SHA-1 — matches Python hashlib.sha1(art_data).hexdigest()
    use sha1::{Digest, Sha1};
    let mut hasher = Sha1::new();
    hasher.update(art_bytes);
    let hash = crate::hex(&hasher.finalize());

    // Extension: match Python logic — "png" if PNG magic bytes, else "jpg"
    let ext = if art_bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        "png"
    } else {
        "jpg"
    };

    let filename = format!("{}.{}", hash, ext);
    let art_path = art_dir.join(&filename);

    // a write that was cut short left a file of another length
    let whole = std::fs::metadata(&art_path).is_ok_and(|m| m.len() == art_bytes.len() as u64);
    if !whole {
        write_beside(&art_path, art_bytes).ok()?;
    }

    Some(filename)
}

/// Write under a name of its own, then rename, so that nobody finds half a file.
fn write_beside(target: &Path, bytes: &[u8]) -> std::io::Result<()> {
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);
    let sequence = SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let temp = target.with_extension(format!("{}-{sequence}.tmp", std::process::id()));
    let written = std::fs::write(&temp, bytes).and_then(|()| std::fs::rename(&temp, target));
    if written.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    written
}

/// Rewrite an existing row from freshly scanned metadata (same id), clearing
/// `missing_since`. Used for mtime changes and for re-attaching moved files.
fn update_song_in_place(
    conn: &Connection,
    id: i64,
    metadata: &ScannedMetadata,
    art_path: Option<&str>,
    now: &str,
) -> Result<()> {
    let artists_json = serde_json::to_string(&metadata.artists).ok();
    let featured_json = metadata
        .featured_artists
        .as_ref()
        .and_then(|fa| serde_json::to_string(fa).ok());
    let peaks_json = metadata
        .waveform_peaks
        .as_ref()
        .and_then(|p| serde_json::to_string(p).ok());

    let words = [
        ("title", "?1"),
        ("artist", "?2"),
        ("album", "?3"),
        ("artists", "?24"),
        ("featured_artists", "?25"),
        ("year", "?28"),
        ("genre", "?29"),
        ("track_number", "?30"),
        ("disc_number", "?31"),
        ("album_artist", "?32"),
    ];
    // what a person typed stays; the rest is taken from the file
    let sets: String = words.iter().map(|(c, v)| format!("{c}={}, ", edits::kept(c, v))).collect();
    let says = edits::file_says(words);
    conn.execute(
        &format!("UPDATE songs SET {sets}
           user_edits={says}, duration=?4, file_format=?5,
           album_art_path=COALESCE(?6, album_art_path),
           waveform_peaks=?7, dominant_color=?8, dominant_color_2=?9,
           bleed_thumb=?10, bleed_region_x=?11, bleed_region_y=?12,
           bleed_region_w=?13, bleed_region_h=?14, file_mtime=?15,
           bitrate=?16, sample_rate=?17, bit_depth=?18, file_size=?19,
           replaygain_track_gain=?20, replaygain_track_peak=?21,
           replaygain_album_gain=?22, replaygain_album_peak=?23,
           updated_at=?26, file_path=?33, metadata_version=1, missing_since=NULL
         WHERE id=?27"),
        rusqlite::params![
            metadata.title,
            metadata.artist,
            metadata.album,
            metadata.duration,
            metadata.file_format,
            art_path,
            peaks_json,
            metadata.dominant_color,
            metadata.dominant_color_2,
            metadata.bleed_thumb,
            metadata.bleed_region_x,
            metadata.bleed_region_y,
            metadata.bleed_region_w,
            metadata.bleed_region_h,
            metadata.file_mtime,
            metadata.bitrate,
            metadata.sample_rate,
            metadata.bit_depth,
            metadata.file_size,
            metadata.replaygain_track_gain,
            metadata.replaygain_track_peak,
            metadata.replaygain_album_gain,
            metadata.replaygain_album_peak,
            artists_json,
            featured_json,
            now,
            id,
            metadata.year,
            metadata.genre,
            metadata.track_number,
            metadata.disc_number,
            metadata.album_artist,
        metadata.file_path,
        ],
    )?;
    set_recording(conn, id, metadata)?;
    Ok(())
}

/// What the recording is known by. With it, everything Aurora takes from the tags is read.
fn set_recording(conn: &Connection, id: i64, metadata: &ScannedMetadata) -> rusqlite::Result<()> {
    conn.prepare_cached("UPDATE songs SET isrc = ?2, mbid = ?3, metadata_version = ?4 WHERE id = ?1")?
        .execute(rusqlite::params![id, metadata.isrc, metadata.mbid, super::backfill::ALL_READ])?;
    Ok(())
}

/// Build a full JSON song representation from metadata (for SSE streaming).
/// Matches Python's full metadata dict shape. Omits bleed_thumb (raw bytes).
fn song_json_from_metadata(metadata: &ScannedMetadata, song_id: i64) -> serde_json::Value {
    serde_json::json!({
        "id": song_id,
        "title": metadata.title,
        "artist": metadata.artist,
        "album": metadata.album,
        "duration": metadata.duration,
        "file_path": metadata.file_path,
        "file_format": metadata.file_format,
        "source": "local_scan",
        "year": metadata.year,
        "genre": metadata.genre,
        "track_number": metadata.track_number,
        "disc_number": metadata.disc_number,
        "album_artist": metadata.album_artist,
        "play_count": 0,
        "last_played_at": null,
        "file_mtime": metadata.file_mtime,
        "bitrate": metadata.bitrate,
        "sample_rate": metadata.sample_rate,
        "bit_depth": metadata.bit_depth,
        "file_size": metadata.file_size,
        // in the library, and `GET /songs/{id}` gives them: in the answer of a first scan they were ten kilobytes a
        // song, and a large folder's answer took gigabytes
        "waveform_peaks": null,
        "dominant_color": metadata.dominant_color,
        "dominant_color_2": metadata.dominant_color_2,
        "replaygain_track_gain": metadata.replaygain_track_gain,
        "replaygain_track_peak": metadata.replaygain_track_peak,
        "replaygain_album_gain": metadata.replaygain_album_gain,
        "replaygain_album_peak": metadata.replaygain_album_peak,
        "artists": metadata.artists,
        "featured_artists": metadata.featured_artists,
        "bleed_region_x": metadata.bleed_region_x,
        "bleed_region_y": metadata.bleed_region_y,
        "bleed_region_w": metadata.bleed_region_w,
        "bleed_region_h": metadata.bleed_region_h,
    })
}

/// Deduplicate a slice preserving order.
fn dedup_preserve_order(ids: &[i64]) -> Vec<i64> {
    let mut seen = std::collections::HashSet::new();
    ids.iter().copied().filter(|id| seen.insert(*id)).collect()
}

/// Create a minimal valid WAV file (1 second of silence at 44100Hz).
/// Shared between unit tests and integration tests.
#[cfg(any(test, feature = "test-utils"))]
pub fn create_minimal_wav() -> Vec<u8> {
    let sample_rate: u32 = 44100;
    let num_samples: u32 = sample_rate; // 1 second
    let num_channels: u16 = 1;
    let bits_per_sample: u16 = 16;
    let byte_rate = sample_rate * num_channels as u32 * bits_per_sample as u32 / 8;
    let block_align = num_channels * bits_per_sample / 8;
    let data_size = num_samples * num_channels as u32 * bits_per_sample as u32 / 8;

    let mut wav = Vec::new();
    // RIFF header
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_size).to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    // fmt chunk
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes()); // chunk size
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&num_channels.to_le_bytes());
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    wav.extend_from_slice(&byte_rate.to_le_bytes());
    wav.extend_from_slice(&block_align.to_le_bytes());
    wav.extend_from_slice(&bits_per_sample.to_le_bytes());
    // data chunk
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_size.to_le_bytes());
    wav.extend_from_slice(&vec![0u8; data_size as usize]);
    wav
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_walk_audio_files_nonexistent() {
        let result = walk_audio_files("/nonexistent/path/xyz").unwrap();
        assert!(result.is_empty());
    }

    #[test]
    fn test_walk_audio_files_not_dir() {
        // Create a temp file — should return empty, not error
        let tmp = tempfile::NamedTempFile::new().unwrap();
        let result = walk_audio_files(tmp.path().to_str().unwrap()).unwrap();
        assert!(result.is_empty());
    }

    #[test]
    fn test_walk_audio_files_empty_dir() {
        let tmp = tempfile::tempdir().unwrap();
        let result = walk_audio_files(tmp.path().to_str().unwrap()).unwrap();
        assert!(result.is_empty());
    }

    #[test]
    fn test_walk_audio_files_with_wav() {
        let tmp = tempfile::tempdir().unwrap();
        // Create a minimal WAV file
        let wav_path = tmp.path().join("test.wav");
        std::fs::write(&wav_path, create_minimal_wav()).unwrap();
        // Create a non-audio file
        let txt_path = tmp.path().join("readme.txt");
        std::fs::write(&txt_path, b"not audio").unwrap();

        let result = walk_audio_files(tmp.path().to_str().unwrap()).unwrap();
        assert_eq!(result.len(), 1);
        assert!(result[0].to_string_lossy().contains("test.wav"));
    }

    #[test]
    fn test_walk_audio_files_skips_symlinks() {
        let tmp = tempfile::tempdir().unwrap();
        let wav_path = tmp.path().join("real.wav");
        std::fs::write(&wav_path, create_minimal_wav()).unwrap();
        let link_path = tmp.path().join("link.wav");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&wav_path, &link_path).unwrap();
        #[cfg(windows)]
        std::os::windows::fs::symlink_file(&wav_path, &link_path).unwrap();

        let result = walk_audio_files(tmp.path().to_str().unwrap()).unwrap();
        assert_eq!(result.len(), 1);
    }

    #[test]
    fn test_save_art_sha1_deterministic() {
        // Known bytes → known SHA-1 hex digest (40 chars)
        // hashlib.sha1(b"test art data").hexdigest()
        let art_bytes = b"test art data";
        use sha1::{Digest, Sha1};
        let mut hasher = Sha1::new();
        hasher.update(art_bytes);
        let hash = crate::hex(&hasher.finalize());
        assert_eq!(hash.len(), 40, "SHA-1 digest must be 40 hex chars");
        // Verify determinism
        let mut hasher2 = Sha1::new();
        hasher2.update(art_bytes);
        let hash2 = crate::hex(&hasher2.finalize());
        assert_eq!(hash, hash2);
    }

    #[test]
    fn test_save_art_png_extension() {
        // PNG magic bytes → .png extension
        let mut png_data = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
        png_data.extend_from_slice(&[0u8; 100]);
        let result = save_art(Some(&png_data));
        assert!(result.is_some());
        assert!(result.unwrap().ends_with(".png"));
    }

    #[test]
    fn test_save_art_jpg_extension() {
        // JPEG magic bytes → .jpg extension
        let mut jpg_data = vec![0xFF, 0xD8, 0xFF, 0xE0];
        jpg_data.extend_from_slice(&[0u8; 100]);
        let result = save_art(Some(&jpg_data));
        assert!(result.is_some());
        assert!(result.unwrap().ends_with(".jpg"));
    }

    #[test]
    fn a_cover_that_was_cut_short_is_made_whole() {
        let art = [&[0xFF, 0xD8, 0xFF, 0xE0][..], &[7u8; 500]].concat();
        let file = paths::ALBUM_ART_DIR.join(save_art(Some(&art)).unwrap());
        assert_eq!(std::fs::read(&file).unwrap(), art);
        std::fs::write(&file, &art[..100]).unwrap();

        save_art(Some(&art)).unwrap();

        assert_eq!(std::fs::read(&file).unwrap(), art);
        let stem = file.file_stem().unwrap().to_str().unwrap();
        let of_it = std::fs::read_dir(file.parent().unwrap()).unwrap().flatten();
        let left = of_it.filter(|e| e.file_name().to_string_lossy().starts_with(stem)).count();
        assert_eq!(left, 1, "nothing is left beside it");
    }

    #[test]
    fn test_save_art_none_bytes() {
        let result = save_art(None);
        assert!(result.is_none());
    }

    /// F7: chrono_now() format matches Python datetime.now(timezone.utc).isoformat()
    #[test]
    fn test_chrono_now_format() {
        let now = crate::db::queries::chrono_now();
        // Must match: 2026-07-02T15:01:08.347620+00:00
        let re = regex::Regex::new(
            r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}\+00:00$",
        )
        .unwrap();
        assert!(
            re.is_match(&now),
            "chrono_now() format mismatch: {}",
            now
        );
    }

    /// F1: Stream scan writes to real DB, songs visible via API.
    #[test]
    fn test_stream_scan_persists_to_db() {
        use crate::db::open_memory;
        let conn = open_memory().unwrap();

        let tmp = tempfile::tempdir().unwrap();
        let wav_path = tmp.path().join("test.wav");
        std::fs::write(&wav_path, create_minimal_wav()).unwrap();

        // Import via the same function the stream handler uses
        let result = import_scanned_songs(
            &conn,
            tmp.path().to_str().unwrap(),
            None,
            None,
            None,
        )
        .unwrap();

        assert_eq!(result.imported, 1, "Should import 1 song");

        // Verify song is visible via a SELECT on the same connection
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM songs", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1, "Song should be persisted in DB");
    }

    /// Scans commit in batches: a failure in batch N leaves batches < N
    /// committed, rolls back batch N and reports the error.
    #[test]
    fn test_transaction_rollback_on_conflict() {
        use crate::db::open_memory;
        let conn = open_memory().unwrap();
        conn.execute_batch(
            "CREATE TRIGGER fail_on_zz BEFORE INSERT ON songs
             WHEN (SELECT COUNT(*) FROM songs) >= 52
             BEGIN SELECT RAISE(ABORT, 'boom'); END;",
        )
        .unwrap();

        let tmp = tempfile::tempdir().unwrap();
        // 50 files fill batch 1; the trigger fails the 53rd insert inside batch 2.
        for i in 0..53 {
            std::fs::write(tmp.path().join(format!("f{i:03}.wav")), create_minimal_wav()).unwrap();
        }

        let res = import_scanned_songs(&conn, tmp.path().to_str().unwrap(), None, None, None);
        assert!(res.is_err(), "failing batch must report the error");

        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM songs", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 50, "batch 1 stays committed, batch 2 rolled back");

        // Re-scan after dropping the trigger: exact duplicates skip, rest import.
        conn.execute_batch("DROP TRIGGER fail_on_zz").unwrap();
        let r2 = import_scanned_songs(&conn, tmp.path().to_str().unwrap(), None, None, None).unwrap();
        assert_eq!(r2.skipped_exact, 50);
        assert_eq!(r2.imported, 3);
    }

    /// Repeat scan of an unchanged folder still skips exact matches.
    #[test]
    fn test_rescan_skips_exact() {
        use crate::db::open_memory;
        let conn = open_memory().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join("test.wav"), create_minimal_wav()).unwrap();
        let p = tmp.path().to_str().unwrap();
        assert_eq!(import_scanned_songs(&conn, p, None, None, None).unwrap().imported, 1);
        let r2 = import_scanned_songs(&conn, p, None, None, None).unwrap();
        assert_eq!((r2.skipped_exact, r2.imported), (1, 0));
    }

    /// F5: Done event has errors as list.
    #[test]
    fn test_done_event_shape() {
        use crate::db::open_memory;
        let conn = open_memory().unwrap();

        let tmp = tempfile::tempdir().unwrap();
        let wav_path = tmp.path().join("test.wav");
        std::fs::write(&wav_path, create_minimal_wav()).unwrap();

        let events = std::cell::RefCell::new(Vec::<ScanProgress>::new());
        let cb = |evt: ScanProgress| {
            // We can't move out of the closure, so we serialize/deserialize
            let json = serde_json::to_string(&evt).unwrap();
            let parsed: ScanProgress = serde_json::from_str(&json).unwrap();
            events.borrow_mut().push(parsed);
        };

        let result = import_scanned_songs(&conn, tmp.path().to_str().unwrap(), None, None, Some(&cb)).unwrap();

        let events = events.borrow();
        // Find the done event
        let done = events.iter().find(|e| matches!(e, ScanProgress::Done { .. }));
        assert!(done.is_some(), "Should have a done event");

        if let Some(ScanProgress::Done { errors, .. }) = done {
            // errors must be a Vec (not an int)
            assert!(errors.is_empty(), "No errors expected for valid WAV");
            // the answer of `POST /scan` has the imported song, with full metadata fields
            assert_eq!(result.songs.len(), 1);
            let song = &result.songs[0];
            assert!(song.get("file_mtime").is_some(), "Song must have file_mtime");
            assert_eq!(song.get("waveform_peaks"), Some(&serde_json::Value::Null));
            assert!(song.get("bitrate").is_some(), "Song must have bitrate");
            assert!(song.get("artists").is_some(), "Song must have artists");
            // Must NOT have bleed_thumb bytes
            assert!(song.get("bleed_thumb").is_none(), "Song must not have bleed_thumb");
            assert!(result.replaced_songs.is_empty());
        } else {
            panic!("Expected Done variant");
        }
    }

    #[test]
    fn the_last_event_of_a_scan_does_not_grow_with_the_library() {
        let conn = crate::db::open_memory().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        for i in 0..50 {
            std::fs::write(tmp.path().join(format!("{i}.wav")), create_minimal_wav()).unwrap();
        }
        let last = std::cell::RefCell::new(String::new());
        let cb = |event: ScanProgress| *last.borrow_mut() = serde_json::to_string(&event).unwrap();

        import_scanned_songs(&conn, tmp.path().to_str().unwrap(), None, None, Some(&cb)).unwrap();

        let last = last.borrow();
        assert!(last.contains(r#""new_songs":50"#), "{last}");
        assert!(last.len() < 2000, "{} bytes", last.len());
    }

    /// F6: mtime-changed update counts as imported.
    #[test]
    fn test_mtime_update_counts_as_imported() {
        use crate::db::open_memory;
        let conn = open_memory().unwrap();

        let tmp = tempfile::tempdir().unwrap();
        let wav_path = tmp.path().join("test.wav");
        std::fs::write(&wav_path, create_minimal_wav()).unwrap();

        // First import
        let result = import_scanned_songs(
            &conn,
            tmp.path().to_str().unwrap(),
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(result.imported, 1);
        let original_id: i64 = conn
            .query_row("SELECT id FROM songs LIMIT 1", [], |r| r.get(0))
            .unwrap();

        // Modify the file to change mtime (>1s difference)
        std::thread::sleep(std::time::Duration::from_millis(1100));
        std::fs::write(&wav_path, create_minimal_wav()).unwrap();

        // Re-scan
        let result2 = import_scanned_songs(
            &conn,
            tmp.path().to_str().unwrap(),
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(result2.imported, 1, "mtime-changed update should count as imported");
        assert_eq!(result2.songs.len(), 1);
        assert_eq!(result2.songs[0]["id"].as_i64().unwrap(), original_id, "Should keep same id");
    }

    /// A song of the user's server has no file: a local file of the same title
    /// and artist is imported beside it and never takes over or removes its row.
    #[test]
    fn test_scan_leaves_server_songs_alone() {
        for server_format in [None, Some("flac")] {
            let conn = crate::db::open_memory().unwrap();
            let tmp = tempfile::tempdir().unwrap();
            let path = tmp.path().join("song.wav");
            std::fs::write(&path, create_minimal_wav()).unwrap();
            let meta = extract_metadata(&path.to_string_lossy()).unwrap();
            conn.execute(
                "INSERT INTO songs (id, title, artist, source, external_id, file_format, created_at, updated_at)
                 VALUES (50, ?1, ?2, 'server:1', 'r1', ?3, 'x', 'x')",
                rusqlite::params![meta.title, meta.artist, server_format],
            )
            .unwrap();

            let result =
                import_scanned_songs(&conn, tmp.path().to_str().unwrap(), None, None, None).unwrap();

            assert_eq!((result.imported, result.replaced, result.skipped), (1, 0, 0), "{server_format:?}");
            let server_row: i64 = conn
                .query_row("SELECT COUNT(*) FROM songs WHERE id = 50 AND file_path IS NULL", [], |r| r.get(0))
                .unwrap();
            assert_eq!(server_row, 1, "{server_format:?}");
        }
    }

    fn server_row_and_file() -> (rusqlite::Connection, tempfile::TempDir, ScannedMetadata) {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("song.wav");
        std::fs::write(&path, create_minimal_wav()).unwrap();
        let meta = extract_metadata(&path.to_string_lossy()).unwrap();
        let conn = crate::db::open_memory().unwrap();
        conn.execute(
            "INSERT INTO songs (title, artist, album, duration, source, external_id, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 'server:1', 'r1', 'x', 'x')",
            rusqlite::params![meta.title, meta.artist, meta.album, meta.duration],
        )
        .unwrap();
        (conn, tmp, meta)
    }

    #[test]
    fn a_server_song_is_nobodys_namesake() {
        let (conn, _tmp, meta) = server_row_and_file();
        assert!(namesakes(&conn, &meta.title, &meta.artist).unwrap().is_empty());
    }

    #[test]
    fn a_server_song_has_moved_nowhere() {
        let (conn, tmp, meta) = server_row_and_file();
        let gone = tmp.path().join("gone.wav");
        conn.execute("UPDATE songs SET source = 'local_scan', file_path = ?1", [gone.to_str().unwrap()])
            .unwrap();
        let mut row = namesakes(&conn, &meta.title, &meta.artist).unwrap().remove(0);
        row.missing = true;
        let scan_prefix = super::super::missing::folder_prefix(tmp.path().to_str().unwrap());
        assert!(row.may_have_moved_to(&meta, &scan_prefix), "a local row in its place would move");
        row.source = "server:1".into();
        assert!(!row.may_have_moved_to(&meta, &scan_prefix));
    }

    /// D15: a format-tier replacement keeps the song's listening history.
    #[test]
    fn test_replace_song_keeps_play_stats_history_and_lyrics() {
        let conn = crate::db::open_memory().unwrap();
        conn.execute_batch(
            "INSERT INTO songs (title, artist, created_at, updated_at, file_path, file_format)
              VALUES ('Song', 'Artist', 'x', 'x', '/m/song.mp3', 'mp3');
             INSERT INTO tags (name, created_at) VALUES ('rock', 'x');
             INSERT INTO song_tags (song_id, tag_id) VALUES (1, 1);
             INSERT INTO playlists (name, created_at, updated_at) VALUES ('P', 'x', 'x');
             INSERT INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (1, 1, 0, 'x');
             INSERT INTO aurora_ext (song_id, play_count, last_played_at) VALUES (1, 4, 'y');
             INSERT INTO play_events (song_id, started_at, listened_ms) VALUES (1, 1000, 60000);
             INSERT INTO play_events (song_id, started_at, listened_ms) VALUES (1, 2000, 60000);
             INSERT INTO scrobble_queue (play_event_id, provider, title, artist, state)
              VALUES (1, 'listenbrainz', 'Song', 'Artist', 'pending');
             INSERT INTO lyrics_cache (song_id, source, plain, fetched_at) VALUES (1, 'lrc', 'la', 5);
             INSERT INTO playlist_missing (playlist_id, position, title, artist, refused, added_at) VALUES
              (1, 1, 'a', 'Artist', '11 1 21', 'x'), (1, 2, 'b', 'Artist', '11 21', 'x'), (1, 3, 'c', 'Artist', NULL, 'x');",
        )
        .unwrap();

        let meta = ScannedMetadata {
            title: "Song".into(),
            artist: "Artist".into(),
            album: None,
            artists: vec!["Artist".into()],
            featured_artists: None,
            duration: Some(200),
            file_path: "/m/song.flac".into(),
            file_format: "flac".into(),
            file_mtime: None,
            bitrate: None,
            sample_rate: None,
            bit_depth: None,
            file_size: None,
            replaygain_track_gain: None,
            replaygain_track_peak: None,
            replaygain_album_gain: None,
            replaygain_album_peak: None,
            album_art_bytes: None,
            waveform_peaks: None,
            dominant_color: None,
            dominant_color_2: None,
            bleed_thumb: None,
            bleed_region_x: 0,
            bleed_region_y: 0,
            bleed_region_w: 0,
            bleed_region_h: 0,
            year: None,
            genre: None,
            track_number: None,
            disc_number: None,
            album_artist: None,
            isrc: None,
            mbid: None,
        };
        let new_id = replace_song(&conn, 1, &meta, None, "now").unwrap();
        assert_ne!(new_id, 1);

        let q = |sql: &str| -> i64 { conn.query_row(sql, [new_id], |r| r.get(0)).unwrap() };
        assert_eq!(q("SELECT play_count FROM aurora_ext WHERE song_id = ?1"), 4);
        assert_eq!(q("SELECT COUNT(*) FROM play_events WHERE song_id = ?1"), 2);
        assert_eq!(
            q("SELECT COUNT(*) FROM scrobble_queue sq JOIN play_events pe ON pe.id = sq.play_event_id WHERE pe.song_id = ?1"),
            1
        );
        assert_eq!(q("SELECT COUNT(*) FROM lyrics_cache WHERE song_id = ?1"), 1);
        assert_eq!(q("SELECT COUNT(*) FROM song_tags WHERE song_id = ?1"), 1);
        assert_eq!(q("SELECT COUNT(*) FROM playlist_songs WHERE song_id = ?1"), 1);
        let refused: String = conn
            .query_row("SELECT group_concat(COALESCE(refused, '-'), ',') FROM playlist_missing", [], |r| r.get(0))
            .unwrap();
        assert_eq!(refused, format!("11 {new_id} 21,11 21,-"));
        let old_rows: i64 = conn
            .query_row(
                "SELECT (SELECT COUNT(*) FROM songs WHERE id = 1)
                      + (SELECT COUNT(*) FROM aurora_ext WHERE song_id = 1)
                      + (SELECT COUNT(*) FROM play_events WHERE song_id = 1)",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(old_rows, 0);
    }

    /// Writers fill year/genre/track/disc/album artist and metadata_version.
    #[test]
    fn test_scan_writes_tag_fields() {
        if !crate::scanner::tests::ffmpeg_available() {
            eprintln!("skipping: ffmpeg not on PATH");
            return;
        }
        use crate::db::open_memory;
        let conn = open_memory().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let ok = std::process::Command::new("ffmpeg")
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=duration=0.5", "-c:a", "flac"])
            .args(["-metadata", "date=2001", "-metadata", "genre=Electronic"])
            .args(["-metadata", "track=3/12", "-metadata", "disc=1/2", "-metadata", "discnumber=1/2"])
            .args(["-metadata", "album_artist=AA"])
            .arg(tmp.path().join("t.flac"))
            .status()
            .unwrap()
            .success();
        assert!(ok);

        let q = |conn: &Connection| {
            conn.query_row(
                "SELECT year, genre, track_number, disc_number, album_artist, metadata_version FROM songs",
                [],
                |r| {
                    Ok((
                        r.get::<_, Option<i64>>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<i64>>(2)?,
                        r.get::<_, Option<i64>>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, i64>(5)?,
                    ))
                },
            )
            .unwrap()
        };
        let expected = (
            Some(2001),
            Some("Electronic".to_string()),
            Some(3),
            Some(1),
            Some("AA".to_string()),
            3,
        );

        // new-song INSERT
        import_scanned_songs(&conn, tmp.path().to_str().unwrap(), None, None, None).unwrap();
        assert_eq!(q(&conn), expected);

        // mtime-changed UPDATE
        conn.execute(
            "UPDATE songs SET year=NULL, genre=NULL, track_number=NULL, disc_number=NULL,
             album_artist=NULL, metadata_version=0, file_mtime=0",
            [],
        )
        .unwrap();
        import_scanned_songs(&conn, tmp.path().to_str().unwrap(), None, None, None).unwrap();
        assert_eq!(q(&conn), expected);

        // replace_song INSERT
        let mut meta = extract_metadata(&tmp.path().join("t.flac").to_string_lossy()).unwrap();
        meta.genre = Some("Jazz".into());
        meta.file_path = "/elsewhere/t.flac".into();
        let old_id: i64 = conn.query_row("SELECT id FROM songs", [], |r| r.get(0)).unwrap();
        replace_song(&conn, old_id, &meta, None, "now").unwrap();
        let (y, g, _, _, _, v) = q(&conn);
        assert_eq!((y, g.as_deref(), v), (Some(2001), Some("Jazz"), 3));
    }

    /// The tags are the user's own: a scan stores the genre and adds none.
    #[test]
    fn test_scan_adds_no_tags() {
        if !crate::scanner::tests::ffmpeg_available() {
            eprintln!("skipping: ffmpeg not on PATH");
            return;
        }
        let conn = crate::db::open_memory().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let ok = std::process::Command::new("ffmpeg")
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=duration=0.5", "-c:a", "flac"])
            .args(["-metadata", "genre=Jazz"])
            .arg(tmp.path().join("t.flac"))
            .status()
            .unwrap()
            .success();
        assert!(ok);
        import_scanned_songs(&conn, tmp.path().to_str().unwrap(), None, None, None).unwrap();
        let count = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(count("SELECT COUNT(*) FROM songs WHERE genre = 'Jazz'"), 1);
        assert_eq!(count("SELECT COUNT(*) FROM tags"), 0);
    }

    #[test]
    fn test_moved_file_keeps_row_and_empty_folder_flags_nothing() {
        let conn = crate::db::open_memory().unwrap();
        let root = tempfile::tempdir().unwrap();
        let (d1, d2) = (root.path().join("one"), root.path().join("two"));
        std::fs::create_dir_all(&d1).unwrap();
        std::fs::create_dir_all(&d2).unwrap();
        let old = d1.join("s.wav");
        std::fs::write(&old, create_minimal_wav()).unwrap();
        let scan = |c: &Connection| {
            import_scanned_songs(c, root.path().to_str().unwrap(), None, None, None).unwrap()
        };
        scan(&conn);
        let id: i64 = conn.query_row("SELECT id FROM songs", [], |r| r.get(0)).unwrap();
        conn.execute("INSERT INTO tags (name, created_at) VALUES ('fav', '')", []).unwrap();
        conn.execute("INSERT INTO song_tags (song_id, tag_id) SELECT ?1, id FROM tags", [id]).unwrap();

        let new = d2.join("s.wav");
        std::fs::rename(&old, &new).unwrap();
        scan(&conn);
        let (n, id2, path, missing): (i64, i64, String, Option<String>) = conn
            .query_row(
                "SELECT (SELECT COUNT(*) FROM songs), id, file_path, missing_since FROM songs",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!((n, id2), (1, id));
        assert!(Path::new(&path).ends_with("two/s.wav"), "{path}");
        assert!(missing.is_none());
        let tags: i64 = conn.query_row("SELECT COUNT(*) FROM song_tags WHERE song_id=?1", [id], |r| r.get(0)).unwrap();
        assert_eq!(tags, 1);

        // empty mountpoint: nothing flagged
        std::fs::remove_file(&new).unwrap();
        scan(&conn);
        let flagged: i64 = conn
            .query_row("SELECT COUNT(*) FROM songs WHERE missing_since IS NOT NULL", [], |r| r.get(0))
            .unwrap();
        assert_eq!(flagged, 0);
    }

    #[test]
    fn test_gone_row_with_different_duration_does_not_block_new_file() {
        let conn = crate::db::open_memory().unwrap();
        let root = tempfile::tempdir().unwrap();
        let (d1, d2) = (root.path().join("one"), root.path().join("two"));
        std::fs::create_dir_all(&d1).unwrap();
        std::fs::create_dir_all(&d2).unwrap();
        let old = d1.join("s.wav");
        std::fs::write(&old, create_minimal_wav()).unwrap();
        let scan = |c: &Connection| {
            import_scanned_songs(c, root.path().to_str().unwrap(), None, None, None).unwrap()
        };
        scan(&conn);
        let old_id: i64 = conn.query_row("SELECT id FROM songs", [], |r| r.get(0)).unwrap();
        conn.execute("UPDATE songs SET duration = 200", []).unwrap();
        std::fs::remove_file(&old).unwrap();
        // an empty folder could be an unmounted drive
        std::fs::write(d1.join("cover.txt"), b"x").unwrap();
        let new = d2.join("s.wav");
        std::fs::write(&new, create_minimal_wav()).unwrap();
        scan(&conn);
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM songs", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 2);
        let old_missing: Option<String> = conn
            .query_row("SELECT missing_since FROM songs WHERE id = ?1", [old_id], |r| r.get(0))
            .unwrap();
        assert!(old_missing.is_some());
        let visible: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM songs WHERE missing_since IS NULL AND id <> ?1 AND file_path LIKE '%s.wav'",
                [old_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(visible, 1);
        // a rescan stays stable
        scan(&conn);
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM songs", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 2);
    }

    #[test]
    fn test_scan_does_not_add_static_members_to_a_smart_playlist() {
        let conn = crate::db::open_memory().unwrap();
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("s.wav"), create_minimal_wav()).unwrap();
        conn.execute("INSERT INTO playlists (name, created_at, updated_at) VALUES ('Smart', '', '')", []).unwrap();
        let pid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO smart_playlist_definitions (playlist_id, query, created_at, updated_at) VALUES (?1, '', '', '')",
            [pid],
        )
        .unwrap();
        import_scanned_songs(&conn, root.path().to_str().unwrap(), Some("Smart"), None, None).unwrap();
        let members: i64 = conn
            .query_row("SELECT COUNT(*) FROM playlist_songs WHERE playlist_id = ?1", [pid], |r| r.get(0))
            .unwrap();
        assert_eq!(members, 0);
        let songs: i64 = conn.query_row("SELECT COUNT(*) FROM songs", [], |r| r.get(0)).unwrap();
        assert_eq!(songs, 1);
    }
    fn ids_in_playlist(conn: &Connection, name: &str) -> Vec<i64> {
        conn.prepare(
            "SELECT song_id FROM playlist_songs JOIN playlists p ON p.id = playlist_id
             WHERE p.name = ?1 ORDER BY position",
        )
        .unwrap()
        .query_map([name], |r| r.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
    }

    /// Put other bytes in a file without changing its mtime.
    fn write_keeping_mtime(path: &Path, bytes: &[u8]) {
        let mtime = std::fs::metadata(path).unwrap().modified().unwrap();
        std::fs::write(path, bytes).unwrap();
        let file = std::fs::File::options().write(true).open(path).unwrap();
        file.set_modified(mtime).unwrap();
    }

    #[test]
    fn a_file_changed_by_a_program_that_keeps_its_time_is_read_again() {
        let conn = crate::db::open_memory().unwrap();
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("s.wav");
        std::fs::write(&file, create_minimal_wav()).unwrap();
        let scan = || import_scanned_songs(&conn, root.path().to_str().unwrap(), None, None, None).unwrap();
        scan();
        let mut longer = create_minimal_wav();
        longer.resize(44 + 3 * 88_200, 0);
        longer[4..8].copy_from_slice(&(36 + 3 * 88_200u32).to_le_bytes());
        longer[40..44].copy_from_slice(&(3 * 88_200u32).to_le_bytes());
        write_keeping_mtime(&file, &longer);

        let again = scan();

        assert_eq!((again.imported, again.new_songs), (1, 0));
        let duration: i64 = conn.query_row("SELECT duration FROM songs", [], |r| r.get(0)).unwrap();
        assert_eq!(duration, 3);
        assert_eq!(scan().skipped_exact, 1);
        // rows of an old library have no size
        conn.execute("UPDATE songs SET file_size = NULL", []).unwrap();
        assert_eq!(scan().skipped_exact, 1);
    }

    #[test]
    fn an_unchanged_file_is_not_read_again() {
        let conn = crate::db::open_memory().unwrap();
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("s.wav");
        std::fs::write(&file, create_minimal_wav()).unwrap();
        let folder = root.path().to_str().unwrap();
        import_scanned_songs(&conn, folder, None, None, None).unwrap();
        conn.execute("UPDATE songs SET missing_since = 'then'", []).unwrap();
        write_keeping_mtime(&file, &vec![b'x'; create_minimal_wav().len()]);

        let result = import_scanned_songs(&conn, folder, Some("P"), None, None).unwrap();

        assert!(result.errors.is_empty(), "{:?}", result.errors);
        assert_eq!((result.scanned, result.skipped_exact, result.skipped), (1, 1, 1));
        let (id, missing): (i64, Option<String>) = conn
            .query_row("SELECT id, missing_since FROM songs", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(missing, None);
        assert_eq!(ids_in_playlist(&conn, "P"), vec![id]);
    }

    /// A row seen as unchanged can be gone by the time its turn comes: a better
    /// copy read earlier in the same scan took its place.
    #[test]
    fn an_unchanged_file_whose_row_was_replaced_is_still_accounted_for() {
        if !crate::scanner::tests::ffmpeg_available() {
            return;
        }
        let conn = crate::db::open_memory().unwrap();
        let root = tempfile::tempdir().unwrap();
        let make = |name: &str| {
            let out = root.path().join(name);
            let ok = std::process::Command::new("ffmpeg")
                .args(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=duration=1"])
                .args(["-metadata", "title=Same", "-metadata", "artist=Same"])
                .arg(&out)
                .status()
                .unwrap()
                .success();
            assert!(ok);
            out
        };
        make("x.mp3");
        let folder = root.path().to_str().unwrap();
        import_scanned_songs(&conn, folder, None, None, None).unwrap();
        make("x.flac");
        let order = walk_audio_files(folder).unwrap();

        let result = import_scanned_songs(&conn, folder, Some("P"), None, None).unwrap();

        let (songs, id): (i64, i64) = conn
            .query_row("SELECT COUNT(*), MAX(id) FROM songs", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(songs, 1, "order {order:?}");
        assert_eq!(result.replaced, 1);
        assert_eq!(ids_in_playlist(&conn, "P"), vec![id]);
    }
    /// `n` files of different lengths, the first read being the longest, so
    /// that they are not finished in the order they are started.
    fn uneven_library(n: usize) -> tempfile::TempDir {
        let root = tempfile::tempdir().unwrap();
        for i in 0..n {
            std::fs::write(root.path().join(format!("{i:03}.wav")), create_minimal_wav()).unwrap();
        }
        let order = walk_audio_files(root.path().to_str().unwrap()).unwrap();
        for (i, path) in order.iter().enumerate() {
            let mut wav = create_minimal_wav();
            let data = if i % 7 == 0 { 40 * 88_200 } else { 2 * (i + 1) * 100 };
            wav.truncate(44);
            wav[4..8].copy_from_slice(&(36 + data as u32).to_le_bytes());
            wav[40..44].copy_from_slice(&(data as u32).to_le_bytes());
            wav.resize(44 + data, 0);
            std::fs::write(path, wav).unwrap();
        }
        root
    }

    fn paths_by_id(conn: &Connection) -> Vec<String> {
        conn.prepare("SELECT file_path FROM songs ORDER BY id")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    fn in_walk_order(folder: &str) -> Vec<String> {
        walk_audio_files(folder)
            .unwrap()
            .iter()
            .map(|p| crate::scanner::stored_path(p))
            .collect()
    }

    #[test]
    fn ids_playlist_and_progress_follow_the_walk() {
        let conn = crate::db::open_memory().unwrap();
        let root = uneven_library(2 * SCAN_BATCH_SIZE + 9);
        let folder = root.path().to_str().unwrap();
        let done = std::cell::RefCell::new(Vec::new());
        let progress = |event: ScanProgress| {
            if let ScanProgress::Progress { done: n, .. } = event {
                done.borrow_mut().push(n);
            }
        };

        import_scanned_songs(&conn, folder, Some("P"), None, Some(&progress)).unwrap();

        assert_eq!(paths_by_id(&conn), in_walk_order(folder));
        let ids: Vec<i64> = (1..=109).collect();
        assert_eq!(ids_in_playlist(&conn, "P"), ids);
        assert_eq!(*done.borrow(), (0..109).collect::<Vec<usize>>());
    }

    #[test]
    fn cancel_in_the_middle_keeps_what_was_started_and_no_more() {
        let conn = crate::db::open_memory().unwrap();
        let root = uneven_library(30);
        let folder = root.path().to_str().unwrap();
        let cancel = AtomicBool::new(false);
        let progress = |event: ScanProgress| {
            if matches!(event, ScanProgress::Progress { done: 2, .. }) {
                cancel.store(true, Ordering::Relaxed);
            }
        };

        let result =
            import_scanned_songs(&conn, folder, Some("P"), Some(&cancel), Some(&progress)).unwrap();

        assert_eq!((result.scanned, result.imported), (3, 3));
        assert_eq!(paths_by_id(&conn), in_walk_order(folder)[..3]);
        assert_eq!(ids_in_playlist(&conn, "P"), [1, 2, 3]);
    }
}

#[cfg(test)]
mod namesake_tests;
