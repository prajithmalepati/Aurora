//! A generated library of any size, the same for the same size and seed.
//!
//! Songs are filled in by the scanner's own update. Rows carry what a scanned row carries (1000 peaks, a bleed thumb, a
//! cover), since the size of a row decides what reading it costs.

use std::path::Path;

use anyhow::Result;
use rusqlite::{Connection, params};

use crate::db::queries;
use crate::scanner::ScannedMetadata;
use crate::scanner::db::update_song_in_place;

pub const SEED: u64 = 0x2545_F491_4F6C_DD1D;

/// xorshift64: no package, and the same everywhere.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n.max(1) as u64) as usize
    }

    fn pick<'a>(&mut self, of: &'a [&'a str]) -> &'a str {
        of[self.below(of.len())]
    }
}

const WORDS: &[&str] = &[
    "river", "night", "Ash", "glass", "Étoile", "winter", "signal", "harbor", "Über", "paper", "comet", "orchard",
    "static", "lantern", "north", "velvet", "ember", "atlas", "quiet", "mirror", "tide", "copper", "zenith", "moss",
];
const TOPS: &[&str] = &["Rock", "rock", "Electronic", "Jazz", "Classical", "Hip Hop", "Ambient", "Folk", "Pop_50%"];
const GENRES: &[&str] = &["Rock", "Electronic", "Jazz", "Classical", "Hip Hop", "Ambient", "Folk", "Synthpop"];
const FORMATS: &[&str] = &["flac", "mp3", "m4a", "opus"];
const TAG_COUNT: usize = 60;
const PLAYLIST_COUNT: usize = 40;

/// The smart playlists of the library, by name and query.
pub const SMART: [(&str, &str); 6] = [
    ("Recently added", "added:<30d"),
    ("Never played", "last_played:never"),
    ("Most played", "played:>=10"),
    ("Forgotten favourites", "played:>5 AND last_played:>90d"),
    ("Old jazz", "genre:jazz AND year:<1990"),
    ("Tagged", "tag01 AND NOT tag02"),
];

/// The name of the playlist that holds a fifth of the library.
pub const LONG_PLAYLIST: &str = "Everything good";

struct Album {
    title: String,
    artist: usize,
    folder: String,
    cover: Option<String>,
    color: String,
    year: i64,
    genre: &'static str,
}

/// Where and how to build.
pub struct Options<'a> {
    pub songs: usize,
    /// The folder the songs' files are said to be in.
    pub root: &'a str,
    /// Waveform peaks a row holds; a scanned song has 1000. Tests that do not time anything make fewer.
    pub peaks: usize,
    /// Where covers are written; none without it.
    pub art_dir: Option<&'a Path>,
}

fn words(rng: &mut Rng, n: usize) -> String {
    let mut out = (0..n).map(|_| rng.pick(WORDS)).collect::<Vec<_>>().join(" ");
    if let Some(first) = out.get(..1) {
        let upper = first.to_uppercase();
        out.replace_range(..1, &upper);
    }
    out
}

/// A small cover of its own colours.
fn cover(dir: &Path, at: usize, rng: &mut Rng) -> Result<String> {
    let (a, b) = (rng.next().to_le_bytes(), rng.next().to_le_bytes());
    let picture = image::RgbImage::from_fn(160, 160, |x, y| {
        let c = if (x / 20 + y / 40).is_multiple_of(2) { a } else { b };
        image::Rgb([c[0], c[1], c[2]])
    });
    let name = format!("gen{at:06}.jpg");
    picture.save(dir.join(&name))?;
    Ok(name)
}

fn albums(rng: &mut Rng, opts: &Options, artists: &[String]) -> Result<Vec<Album>> {
    let count = (opts.songs * 9 / 100).max(1);
    if let Some(dir) = opts.art_dir {
        std::fs::create_dir_all(dir)?;
    }
    (0..count)
        .map(|at| {
            let artist = rng.below(artists.len());
            // one name in twenty is another album's too
            let title = if at.is_multiple_of(20) { "Greatest Hits".to_string() } else { format!("{} {at}", words(rng, 2)) };
            let folder = format!("{}/{}/{}/{title}", opts.root, rng.pick(TOPS), artists[artist]);
            let art = match opts.art_dir {
                Some(dir) if !at.is_multiple_of(12) => Some(cover(dir, at, rng)?),
                _ => None,
            };
            Ok(Album {
                title,
                artist,
                folder,
                cover: art,
                color: format!("oklch(0.6 0.1 {})", rng.below(360)),
                year: 1960 + rng.below(66) as i64,
                genre: GENRES[rng.below(GENRES.len())],
            })
        })
        .collect()
}

fn metadata(rng: &mut Rng, at: usize, album: &Album, artists: &[String]) -> ScannedMetadata {
    let artist = artists[album.artist].clone();
    // short titles repeat, so that ties are broken by id
    let title_words = 1 + rng.below(3);
    let title = words(rng, title_words);
    let format = rng.pick(FORMATS);
    let track = (at % 14 + 1) as i64;
    let featured = (rng.below(12) == 0).then(|| vec![artists[rng.below(artists.len())].clone()]);
    let shown = match &featured {
        Some(f) => format!("{artist} feat. {}", f[0]),
        None => artist.clone(),
    };
    ScannedMetadata {
        artists: vec![artist.clone()],
        featured_artists: featured,
        duration: Some(90 + rng.below(330) as i64),
        file_path: format!("{}/{track:02} {title} {at}.{format}", album.folder),
        title,
        artist: shown,
        album: (!at.is_multiple_of(97)).then(|| album.title.clone()),
        file_format: format.to_uppercase(),
        file_mtime: Some(1_700_000_000.0 + at as f64),
        bitrate: Some(320 + rng.below(900) as i64),
        sample_rate: Some(44_100),
        bit_depth: Some(16),
        file_size: Some(3_000_000 + rng.below(30_000_000) as i64),
        replaygain_track_gain: Some(-6.5),
        replaygain_track_peak: Some(0.98),
        replaygain_album_gain: None,
        replaygain_album_peak: None,
        album_art_bytes: None,
        dominant_color: Some(album.color.clone()),
        dominant_color_2: Some(album.color.clone()),
        bleed_thumb: Some(vec![(at % 251) as u8; 2048]),
        bleed_region_x: 0,
        bleed_region_y: 0,
        bleed_region_w: 64,
        bleed_region_h: 64,
        year: (rng.below(20) != 0).then_some(album.year),
        genre: (rng.below(15) != 0).then(|| album.genre.to_string()),
        track_number: Some(track),
        disc_number: Some(1),
        album_artist: (!album.artist.is_multiple_of(3)).then(|| artists[album.artist].clone()),
        isrc: None,
        mbid: None,
    }
}

/// `2024-03-05T12:00:07.000000+00:00`, somewhere in 2024 to 2026.
fn added_at(rng: &mut Rng) -> String {
    format!(
        "{}-{:02}-{:02}T12:{:02}:{:02}.000000+00:00",
        2024 + rng.below(3),
        1 + rng.below(12),
        1 + rng.below(28),
        rng.below(60),
        rng.below(60)
    )
}

fn insert_songs(conn: &Connection, rng: &mut Rng, opts: &Options) -> Result<Vec<i64>> {
    let artists: Vec<String> = (0..(opts.songs / 40).max(1)).map(|i| format!("{} {i}", words(rng, 2))).collect();
    let albums = albums(rng, opts, &artists)?;
    // peaks of three digits, as `scanner::waveforms` stores them
    let peaks: Vec<f32> = (0..opts.peaks).map(|_| rng.below(1000) as f32 / 1000.0).collect();
    let peaks = serde_json::to_string(&peaks)?;
    let mut ids = Vec::with_capacity(opts.songs);
    for at in 0..opts.songs {
        let album = &albums[rng.below(albums.len())];
        let song = metadata(rng, at, album, &artists);
        let added = added_at(rng);
        conn.prepare_cached(
            "INSERT INTO songs (title, artist, source, created_at, updated_at) VALUES ('', '', 'local_scan', ?1, ?1)",
        )?
        .execute([&added])?;
        let id = conn.last_insert_rowid();
        update_song_in_place(conn, id, &song, album.cover.as_deref(), &added)?;
        conn.prepare_cached("UPDATE songs SET waveform_peaks = ?1 WHERE id = ?2")?.execute(params![peaks, id])?;
        ids.push(id);
    }
    Ok(ids)
}

fn tag_songs(conn: &Connection, rng: &mut Rng, ids: &[i64]) -> Result<()> {
    for &id in ids {
        let names: Vec<String> = (0..rng.below(4))
            // the low numbers are the common ones
            .map(|_| format!("tag{:02}", rng.below(TAG_COUNT).min(rng.below(TAG_COUNT))))
            .collect();
        // not `assign_tags`: it takes a transaction of its own for each song
        for name in &names {
            conn.prepare_cached("INSERT OR IGNORE INTO tags (name, created_at) VALUES (?1, '2026-01-01T00:00:00+00:00')")?
                .execute([name])?;
            conn.prepare_cached("INSERT OR IGNORE INTO song_tags (song_id, tag_id) SELECT ?1, id FROM tags WHERE name = ?2")?
                .execute(params![id, name])?;
        }
    }
    Ok(())
}

fn add_to(conn: &Connection, playlist: i64, song: i64, position: usize) -> Result<()> {
    conn.execute(
        "INSERT OR IGNORE INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (?1, ?2, ?3, '')",
        params![playlist, song, position as i64],
    )?;
    Ok(())
}

/// The long playlist takes a fifth of the library; the others a few dozen songs each.
/// `add_song_to_playlist` looks at the whole playlist for each song, so the rows are written here.
fn playlists(conn: &Connection, rng: &mut Rng, ids: &[i64]) -> Result<()> {
    let long = queries::create_playlist(conn, LONG_PLAYLIST, None, None).map_err(|e| anyhow::anyhow!("{e:?}"))?;
    let mut order = ids.to_vec();
    for at in 0..ids.len() / 5 {
        order.swap(at, at + rng.below(ids.len() - at));
        add_to(conn, long, order[at], at)?;
    }
    for n in 1..PLAYLIST_COUNT {
        let id = queries::create_playlist(conn, &format!("Playlist {n:02}"), None, None)
            .map_err(|e| anyhow::anyhow!("{e:?}"))?;
        for at in 0..20 + rng.below(60) {
            add_to(conn, id, ids[rng.below(ids.len())], at)?;
        }
    }
    Ok(())
}

/// Play counts for three songs in ten, over the last two years; the history; some files gone, some songs of a server.
fn history(conn: &Connection, rng: &mut Rng, ids: &[i64]) -> Result<()> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_secs() as i64;
    for &id in ids {
        if rng.below(10) < 3 {
            let at = now - rng.below(730 * 86_400) as i64;
            conn.execute(
                "INSERT INTO aurora_ext (song_id, play_count, last_played_at) \
                 VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%S+00:00', ?3, 'unixepoch'))",
                params![id, 1 + rng.below(30) as i64, at],
            )?;
        }
    }
    for n in 0..ids.len() / 5 {
        conn.execute(
            "INSERT OR IGNORE INTO play_events (song_id, started_at, listened_ms, source) VALUES (?1, ?2, ?3, 'manual')",
            params![ids[rng.below(ids.len())], now - n as i64 * 600, 60_000 + rng.below(200_000) as i64],
        )?;
    }
    for n in 0..ids.len() / 200 {
        let id = ids[rng.below(ids.len())];
        if n.is_multiple_of(2) {
            conn.execute("UPDATE songs SET missing_since = '2025-01-01' WHERE id = ?1", [id])?;
        } else {
            conn.execute("UPDATE songs SET source = 'server:1', external_id = 'x' || id WHERE id = ?1", [id])?;
        }
    }
    Ok(())
}

/// Fill the empty library `conn` as `opts` says. Returns the songs' ids.
pub fn build(conn: &Connection, opts: &Options) -> Result<Vec<i64>> {
    let mut rng = Rng(SEED);
    let tx = conn.unchecked_transaction()?;
    let ids = insert_songs(&tx, &mut rng, opts)?;
    tag_songs(&tx, &mut rng, &ids)?;
    playlists(&tx, &mut rng, &ids)?;
    history(&tx, &mut rng, &ids)?;
    tx.commit()?;
    // each takes a transaction of its own
    for (name, query) in SMART {
        queries::create_smart_playlist(conn, name, None, None, query).map_err(|e| anyhow::anyhow!("{e:?}"))?;
    }
    Ok(ids)
}
