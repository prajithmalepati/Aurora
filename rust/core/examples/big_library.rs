//! Writes the generated library of `aurora_core::big_library` for the measurements.
//!
//!   big_library library <data dir> <songs> <sound file>...
//!   big_library files <folder> <count>
//!
//! `library` makes `<data dir>/aurora.db`, its covers, and under `<data dir>/music` one hard link to a sound file for
//! every song, so that songs can be played. `files` makes `count` small sound files to scan. Both paths have to lie
//! below the temporary directory.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result, ensure};
use aurora_core::big_library::{Options, build};

/// ext4 allows 65000 links to one file; the sound files are used in turn.
fn link_songs(conn: &aurora_core::rusqlite::Connection, sounds: &[PathBuf]) -> Result<()> {
    let mut rows = conn.prepare("SELECT file_path FROM songs WHERE file_path IS NOT NULL ORDER BY id")?;
    let paths = rows.query_map([], |r| r.get::<_, String>(0))?;
    for (at, path) in paths.enumerate() {
        let path = PathBuf::from(path?);
        std::fs::create_dir_all(path.parent().context("a song without a folder")?)?;
        std::fs::hard_link(&sounds[at % sounds.len()], &path)?;
    }
    Ok(())
}

fn library(dir: &Path, songs: usize, sounds: &[PathBuf]) -> Result<()> {
    std::fs::create_dir_all(dir)?;
    let conn = aurora_core::db::open_and_migrate(&dir.join("aurora.db"))?;
    let root = dir.join("music");
    let root = root.to_str().context("a path that is not text")?;
    let art = dir.join("album-art");
    build(&conn, &Options { songs, root, peaks: 1000, art_dir: Some(&art) })?;
    if !sounds.is_empty() {
        link_songs(&conn, sounds)?;
    }
    conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;
    Ok(())
}

/// 0.1 s of noise: a header and 4410 samples. Noise, so that the peaks of a scanned row are as long as a song's.
fn small_wav() -> Vec<u8> {
    let data = 4410u32 * 2;
    let mut wav = Vec::new();
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    for word in [16u32, 1 | (1 << 16), 44_100, 88_200, 2 | (16 << 16)] {
        wav.extend_from_slice(&word.to_le_bytes());
    }
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data.to_le_bytes());
    let mut x = 0x9E37_79B9u32;
    for _ in 0..data / 2 {
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        wav.extend_from_slice(&(x as u16).to_le_bytes());
    }
    wav
}

fn files(dir: &Path, count: usize) -> Result<()> {
    let wav = small_wav();
    for at in 0..count {
        let folder = dir.join(format!("artist {}/album {}", at / 200, at / 10));
        std::fs::create_dir_all(&folder)?;
        std::fs::write(folder.join(format!("song {at:06}.wav")), &wav)?;
    }
    Ok(())
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    ensure!(args.len() >= 3, "usage: big_library library|files <folder> <count> [sound file]...");
    let dir = PathBuf::from(&args[1]);
    ensure!(dir.starts_with(std::env::temp_dir()), "the folder has to be below the temporary directory");
    let count = args[2].parse()?;
    match args[0].as_str() {
        "library" => library(&dir, count, &args[3..].iter().map(PathBuf::from).collect::<Vec<_>>()),
        "files" => files(&dir, count),
        other => anyhow::bail!("unknown: {other}"),
    }
}
