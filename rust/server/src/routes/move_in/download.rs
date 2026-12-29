//! What Spotify hands out under "Download your data": a ZIP with `Playlist1.json`, `Playlist2.json`… and
//! `YourLibrary.json`, or these files by themselves.

use std::io::Read;

use aurora_core::csv_list::Entry;
use axum::http::StatusCode;
use flate2::Crc;
use flate2::read::DeflateDecoder;
use serde_json::Value;

use super::{Found, Refusal, word};

/// All files of a download together, unpacked: a library of 100,000 songs is far below it.
const MOST_BYTES: usize = 128 * 1024 * 1024;
const MOST_SONGS: usize = 100_000;
const LIKED: &str = "Liked on Spotify";

fn no(why: &str) -> Refusal {
    Refusal(StatusCode::BAD_REQUEST, why.to_string())
}

fn damaged() -> Refusal {
    no("This ZIP file is damaged or not complete. Download it again.")
}

/// The number in `Playlist3.json`; the liked songs come after all playlists.
fn place(name: &str) -> Option<u32> {
    let file = name.rsplit(['/', '\\']).next()?.to_ascii_lowercase();
    let stem = file.strip_suffix(".json")?;
    if stem == "yourlibrary" {
        return Some(u32::MAX);
    }
    match stem.strip_prefix("playlist")? {
        "" => Some(0),
        number => number.trim_start_matches('_').parse().ok(),
    }
}

/// The playlists of one or more files as the user chose them, and the liked songs as the last one.
pub(super) fn read(files: Vec<(String, Vec<u8>)>) -> Result<Vec<Found>, Refusal> {
    let mut left = MOST_BYTES;
    let mut parts: Vec<(u32, Vec<u8>)> = Vec::new();
    for (name, bytes) in files {
        if bytes.starts_with(b"PK") {
            parts.extend(unzipped(&bytes, &mut left)?);
        } else {
            // a second download of the same file is called "Playlist1 (1).json"
            parts.push((place(&name).unwrap_or(0), bytes));
        }
    }
    if parts.is_empty() {
        return Err(no("There are no playlists in this ZIP file. In Spotify's download, choose “Account data”."));
    }
    parts.sort_by_key(|(place, _)| *place);

    let mut lists = Vec::new();
    for (_, bytes) in &parts {
        lists.extend(lists_of(bytes)?);
    }
    lists.retain(|list| !list.songs.is_empty());
    if lists.is_empty() {
        return Err(no("There are no songs in the playlists of this file."));
    }
    if lists.iter().map(|list| list.songs.len()).sum::<usize>() > MOST_SONGS {
        return Err(no("There are more songs in this download than Aurora can bring in at once. Choose its Playlist files one by one."));
    }
    Ok(lists)
}

fn lists_of(bytes: &[u8]) -> Result<Vec<Found>, Refusal> {
    let unreadable = || no("This is not a playlist file of Spotify's download.");
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let data: Value = serde_json::from_slice(bytes).map_err(|_| unreadable())?;
    if let Some(playlists) = data["playlists"].as_array() {
        let list = |list: &Value| Found {
            name: Some(word(&list["name"])).filter(|n| !n.is_empty()).unwrap_or_else(|| "From Spotify".into()),
            songs: list["items"].as_array().into_iter().flatten().filter_map(item).collect(),
            cut: None,
        };
        return Ok(playlists.iter().map(list).collect());
    }
    let liked = data["tracks"].as_array().ok_or_else(unreadable)?;
    let songs = liked.iter().filter_map(|song| entry(&song["track"], &song["artist"], &song["album"])).collect();
    Ok(vec![Found { name: LIKED.into(), songs, cut: None }])
}

fn entry(title: &Value, artist: &Value, album: &Value) -> Option<Entry> {
    let title = Some(word(title)).filter(|t| !t.is_empty())?;
    let album = Some(word(album)).filter(|a| !a.is_empty());
    Some(Entry { title, artist: word(artist), album, ..Default::default() })
}

/// A song, or a file of the user's own; None for an episode or an audiobook.
fn item(item: &Value) -> Option<Entry> {
    let track = &item["track"];
    if track.is_object() {
        return entry(&track["trackName"], &track["artistName"], &track["albumName"]);
    }
    // spotify:local:Artist:Album:Title:Seconds
    let local = item["localTrack"]["uri"].as_str()?.strip_prefix("spotify:local:")?;
    let parts: Vec<Value> = local.split(':').map(|part| Value::String(decoded(part))).collect();
    let [artist, album, title, seconds] = &parts[..] else { return None };
    let duration = seconds.as_str().and_then(|s| s.parse::<f64>().ok()).filter(|s| s.is_finite() && *s > 0.0);
    Some(Entry { duration, ..entry(title, artist, album)? })
}

/// `+` for a blank and `%C3%A9` for é.
fn decoded(part: &str) -> String {
    let whole = part.replace('&', "%26").replace('=', "%3D");
    url::form_urlencoded::parse(whole.as_bytes()).next().map(|(text, _)| text.into_owned()).unwrap_or_default()
}

fn number(bytes: &[u8], at: usize, length: usize) -> Option<usize> {
    let bytes = bytes.get(at..at.checked_add(length)?)?;
    Some(bytes.iter().rev().fold(0, |sum, b| (sum << 8) | usize::from(*b)))
}

/// Only the files that hold playlists, found by the ZIP's own directory at its end. `left` is what may still be unpacked.
fn unzipped(zip: &[u8], left: &mut usize) -> Result<Vec<(u32, Vec<u8>)>, Refusal> {
    let end = zip.windows(4).rposition(|four| four == b"PK\x05\x06").ok_or_else(damaged)?;
    let count = number(zip, end + 10, 2).ok_or_else(damaged)?;
    let mut at = number(zip, end + 16, 4).ok_or_else(damaged)?;
    let mut found = Vec::new();
    for _ in 0..count {
        let field = |offset: usize, length: usize| number(zip, at + offset, length).ok_or_else(damaged);
        if zip.get(at..at + 4) != Some(&b"PK\x01\x02"[..]) {
            return Err(damaged());
        }
        let (flags, method, packed, start) = (field(8, 2)?, field(10, 2)?, field(20, 4)?, field(42, 4)?);
        let sum = field(16, 4)?;
        let (name, extra, comment) = (field(28, 2)?, field(30, 2)?, field(32, 2)?);
        let name_bytes = zip.get(at + 46..at + 46 + name).ok_or_else(damaged)?;
        at += 46 + name + extra + comment;
        let Some(place) = place(&String::from_utf8_lossy(name_bytes)) else { continue };
        if flags & 1 != 0 {
            return Err(no("This ZIP file has a password. Unpack it first and choose its Playlist files."));
        }
        // the lengths before the file itself may differ from those in the directory
        let skip = number(zip, start + 26, 2).zip(number(zip, start + 28, 2)).ok_or_else(damaged)?;
        let from = start + 30 + skip.0 + skip.1;
        let packed = zip.get(from..from + packed).ok_or_else(damaged)?;
        let mut file = Vec::new();
        let most = *left as u64 + 1;
        let read = match method {
            0 => packed.take(most).read_to_end(&mut file),
            8 => DeflateDecoder::new(packed).take(most).read_to_end(&mut file),
            _ => return Err(damaged()),
        };
        read.map_err(|_| damaged())?;
        *left = left.checked_sub(file.len()).ok_or_else(|| no("The files in this ZIP are too large to read."))?;
        let mut crc = Crc::new();
        crc.update(&file);
        if crc.sum() as usize != sum {
            return Err(damaged());
        }
        found.push((place, file));
    }
    Ok(found)
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use flate2::{Compression, write::DeflateEncoder};
    use serde_json::json;
    use std::io::Write;

    /// A ZIP as the usual programs write it; every second file is stored as it is.
    pub(in crate::routes::move_in) fn zip(files: &[(&str, &[u8])]) -> Vec<u8> {
        let (mut out, mut directory) = (Vec::<u8>::new(), Vec::<u8>::new());
        for (n, (name, bytes)) in files.iter().enumerate() {
            let (method, packed) = if n % 2 == 1 {
                (0u16, bytes.to_vec())
            } else {
                let mut packer = DeflateEncoder::new(Vec::new(), Compression::fast());
                packer.write_all(bytes).unwrap();
                (8u16, packer.finish().unwrap())
            };
            let start = out.len() as u32;
            let mut about = Vec::<u8>::new();
            about.extend([20u8, 0, 0, 0]);
            about.extend(method.to_le_bytes());
            about.extend([0u8; 4]);
            let mut sum = Crc::new();
            sum.update(bytes);
            about.extend(sum.sum().to_le_bytes());
            about.extend((packed.len() as u32).to_le_bytes());
            about.extend((bytes.len() as u32).to_le_bytes());
            about.extend((name.len() as u16).to_le_bytes());
            out.extend(b"PK\x03\x04");
            out.extend(&about);
            out.extend([3u8, 0]);
            out.extend(name.as_bytes());
            out.extend(b"abc");
            out.extend(&packed);
            directory.extend(b"PK\x01\x02\x14\x00");
            directory.extend(&about);
            directory.extend([0u8; 12]);
            directory.extend(start.to_le_bytes());
            directory.extend(name.as_bytes());
        }
        let (start, count) = (out.len() as u32, (files.len() as u16).to_le_bytes());
        out.extend(&directory);
        out.extend(b"PK\x05\x06\0\0\0\0");
        out.extend(count);
        out.extend(count);
        out.extend((directory.len() as u32).to_le_bytes());
        out.extend(start.to_le_bytes());
        out.extend([0u8, 0]);
        out
    }

    fn playlists(name: &str, items: Value) -> Vec<u8> {
        json!({"playlists": [{"name": name, "lastModifiedDate": "2026-01-01", "items": items, "description": null, "numberOfFollowers": 0}]})
            .to_string()
            .into_bytes()
    }

    fn track(title: &str) -> Value {
        json!({"track": {"trackName": title, "artistName": "Mira Vale", "albumName": "Harbor", "trackUri": "spotify:track:1"}, "episode": null, "localTrack": null, "addedDate": "2026-01-01"})
    }

    fn song(title: &str) -> Entry {
        Entry { title: title.into(), artist: "Mira Vale".into(), album: Some("Harbor".into()), ..Default::default() }
    }

    fn read_zip(files: &[(&str, &[u8])]) -> Result<Vec<Found>, Refusal> {
        read(vec![("my_spotify_data.zip".into(), zip(files))])
    }

    #[test]
    fn the_whole_download_in_one_go() {
        let library = json!({
            "tracks": [{"artist": "Mira Vale", "album": "Harbor", "track": "Low Tide", "uri": "spotify:track:1"}],
            "albums": [{"artist": "Mira Vale", "album": "Harbor", "uri": "x"}], "shows": [], "episodes": [],
        });
        let local = json!({"track": null, "episode": null, "localTrack": {"uri": "spotify:local:Caf%C3%A9+%26+Co:Demos:One%3A+Two+%2B+3:185"}});
        let episode = json!({"track": null, "episode": {"episodeName": "A talk", "showName": "x"}, "localTrack": null});
        let lists = read_zip(&[
            ("Spotify Account Data/YourLibrary.json", library.to_string().as_bytes()),
            ("Spotify Account Data/Playlist10.json", &playlists("Ten", json!([track("C")]))),
            ("Spotify Account Data/Playlist2.json", &playlists("Two", json!([track("B"), episode, local]))),
            ("Spotify Account Data/Playlist1.json", &playlists("Empty", json!([]))),
            ("Spotify Account Data/PlaylistInABottle.json", b"not even JSON"),
            ("Spotify Account Data/Userdata.json", b"not even JSON"),
        ])
        .unwrap();
        let names: Vec<&str> = lists.iter().map(|l| &l.name[..]).collect();
        assert_eq!(names, ["Two", "Ten", "Liked on Spotify"]);
        let demo = Entry { title: "One: Two + 3".into(), artist: "Café & Co".into(), album: Some("Demos".into()), duration: Some(185.0), ..Default::default() };
        assert_eq!(lists[0].songs, [song("B"), demo]);
        assert_eq!(lists[2].songs, [song("Low Tide")]);
    }

    #[test]
    fn files_taken_out_of_the_download() {
        let one = playlists("One", json!([track("A")]));
        let two = playlists("Two", json!([track("B")]));
        let lists = read(vec![("Playlist2.json".into(), two), ("Playlist1 (1).json".into(), one)]).unwrap();
        assert_eq!(lists.iter().map(|l| &l.name[..]).collect::<Vec<_>>(), ["One", "Two"]);
    }

    #[test]
    fn three_thousand_songs() {
        let items: Vec<Value> = (0..3000).map(|n| track(&format!("Song {n}"))).collect();
        let lists = read_zip(&[("Playlist1.json", &playlists("Long", json!(items)))]).unwrap();
        assert_eq!((lists[0].songs.len(), &lists[0].songs[2999]), (3000, &song("Song 2999")));
    }

    #[test]
    fn what_is_no_download_is_refused() {
        let good = zip(&[("Playlist1.json", &playlists("One", json!([track("A")])))]);
        for (files, why) in [
            (vec![("x.zip", zip(&[("song.mp3", b"ID3")]))], "no playlists in this ZIP"),
            (vec![("x.zip", zip(&[("Playlist1.json", b"{}")]))], "not a playlist file"),
            (vec![("x.zip", zip(&[("Playlist1.json", &playlists("E", json!([])))]))], "no songs"),
            (vec![("x.zip", good[..good.len() / 2].to_vec())], "damaged"),
            (vec![("x.zip", b"PK\x05\x06".to_vec())], "damaged"),
            (vec![("Playlist1.json", b"hello".to_vec())], "not a playlist file"),
        ] {
            let files = files.into_iter().map(|(name, bytes)| (name.to_string(), bytes)).collect();
            let refusal = read(files).unwrap_err();
            assert!(refusal.1.contains(why), "{why}: {}", refusal.1);
        }
        // a letter that is another one now
        let mut other = zip(&[("Userdata.json", b"{}"), ("Playlist1.json", &playlists("One", json!([track("A")])))]);
        let at = other.windows(6).position(|six| six == b"Harbor").unwrap();
        other[at] = b'B';
        assert_eq!(read(vec![("x.zip".into(), other)]).unwrap_err(), damaged());
        // any byte of it may be wrong: an answer, never a crash
        for at in 0..good.len() {
            let mut bad = good.clone();
            bad[at] ^= 0xFF;
            let _ = read(vec![("x.zip".into(), bad)]);
        }
    }

    #[test]
    fn a_small_file_that_unpacks_to_very_much_is_stopped() {
        let bomb = zip(&[("Playlist1.json", &vec![b' '; 5000][..])]);
        assert!(unzipped(&bomb, &mut 4999).unwrap_err().1.contains("too large"));
        assert_eq!(unzipped(&bomb, &mut 5000).unwrap()[0].1.len(), 5000);
    }
}
