//! M3U and M3U8 playlist files.

use percent_encoding::percent_decode_str;

/// A list of 50,000 songs with a line of words for each. Anything longer is not a playlist.
pub(crate) const MAX_LINES: usize = 100_000;

#[derive(Debug, Default, PartialEq)]
pub struct Entry {
    /// The line as the list has it.
    pub path: String,
    pub title: String,
    pub artist: String,
    pub duration: Option<f64>,
}

#[derive(Debug, Default, PartialEq)]
pub struct Playlist {
    pub name: Option<String>,
    pub entries: Vec<Entry>,
}

#[derive(Debug, PartialEq, thiserror::Error)]
pub enum Error {
    #[error("This is not a playlist Aurora can read.")]
    NotAPlaylist,
    #[error("This playlist is too long.")]
    TooLong,
}

pub fn read(bytes: &[u8]) -> Result<Playlist, Error> {
    // a song or a picture under a list's name
    if bytes.contains(&0) {
        return Err(Error::NotAPlaylist);
    }
    let text = text(bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes));
    let lines = || text.split(['\n', '\r']).map(str::trim).filter(|l| !l.is_empty());
    if lines().nth(MAX_LINES).is_some() {
        return Err(Error::TooLong);
    }

    let mut list = Playlist::default();
    let mut words = Entry::default();
    for line in lines() {
        if let Some(info) = line.strip_prefix("#EXTINF:") {
            words = extinf(info);
        } else if let Some(name) = line.strip_prefix("#PLAYLIST:") {
            list.name = Some(name.trim().to_string()).filter(|n| !n.is_empty());
        } else if !line.starts_with('#') {
            list.entries.push(Entry { path: line.to_string(), ..std::mem::take(&mut words) });
        }
    }
    Ok(list)
}

/// `seconds,Artist - Title`; some programs put more between the seconds and the comma.
fn extinf(info: &str) -> Entry {
    let (seconds, label) = info.split_once(',').unwrap_or((info, ""));
    let duration = seconds.split_whitespace().next().and_then(|s| s.parse::<f64>().ok()).filter(|s| *s > 0.0);
    let (artist, title) = label.split_once(" - ").unwrap_or(("", label));
    Entry { path: String::new(), title: title.trim().to_string(), artist: artist.trim().to_string(), duration }
}

/// UTF-8, or else Windows-1252, which older Windows players write.
pub(crate) fn text(bytes: &[u8]) -> String {
    const HIGH: [char; 32] = [
        '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8D}', 'Ž', '\u{8F}',
        '\u{90}', '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\u{9D}', 'ž', 'Ÿ',
    ];
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => bytes
            .iter()
            .map(|&b| match b {
                0x80..=0x9F => HIGH[usize::from(b - 0x80)],
                _ => char::from(b),
            })
            .collect(),
    }
}

/// The path a line of a list names, with forward slashes. None for an address on the network.
pub fn local_path(line: &str) -> Option<String> {
    let line = line.trim();
    let path = match line.get(..5) {
        Some(scheme) if scheme.eq_ignore_ascii_case("file:") => {
            let rest = &line[5..];
            let rest = match rest.strip_prefix("//") {
                // file:///path and file://localhost/path are here, file://name/path is a share
                Some(after) => match after.strip_prefix("localhost/") {
                    Some(p) => format!("/{p}"),
                    None if after.starts_with('/') => after.to_string(),
                    None => rest.to_string(),
                },
                None => rest.to_string(),
            };
            let decoded = text(&percent_decode_str(&rest).collect::<Vec<u8>>());
            match decoded.strip_prefix('/') {
                Some(p) if has_drive(p) => p.to_string(),
                _ => decoded,
            }
        }
        _ if is_address(line) => return None,
        _ => line.to_string(),
    };
    Some(path.replace('\\', "/"))
}

/// `C:` and what follows.
pub fn has_drive(path: &str) -> bool {
    matches!(path.as_bytes(), [letter, b':', ..] if letter.is_ascii_alphabetic())
}

fn is_address(line: &str) -> bool {
    line.split_once("://").is_some_and(|(scheme, _)| {
        scheme.len() > 1 && scheme.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(path: &str, artist: &str, title: &str, duration: Option<f64>) -> Entry {
        Entry { path: path.into(), artist: artist.into(), title: title.into(), duration }
    }

    #[test]
    fn words_belong_to_the_next_path_only() {
        let list = read(
            b"\xEF\xBB\xBF#EXTM3U\r\n#PLAYLIST: Night drive \r\n\r\n#EXTINF:215,Art - One - Live\r\n#EXTVLCOPT:x\r\n  a/1.mp3  \r\nb/2.mp3\r\n#EXTINF:-1,Only a title\r\nc/3.mp3\r\n",
        )
        .unwrap();
        assert_eq!(list.name.as_deref(), Some("Night drive"));
        assert_eq!(
            list.entries,
            [
                entry("a/1.mp3", "Art", "One - Live", Some(215.0)),
                entry("b/2.mp3", "", "", None),
                entry("c/3.mp3", "", "Only a title", None),
            ]
        );
    }

    #[test]
    fn a_line_end_of_any_sort_will_do() {
        let paths: Vec<String> = read(b"1.mp3\r2.mp3\n3.mp3").unwrap().entries.into_iter().map(|e| e.path).collect();
        assert_eq!(paths, ["1.mp3", "2.mp3", "3.mp3"]);
    }

    #[test]
    fn bytes_that_are_not_utf8_are_windows_1252() {
        let list = read(b"#EXTINF:1,Beyonc\xE9 - Don\x92t\nD:\\Musik\\\x8Aal.mp3\n").unwrap();
        assert_eq!(list.entries, [entry("D:\\Musik\\Šal.mp3", "Beyoncé", "Don’t", Some(1.0))]);
    }

    #[test]
    fn what_is_no_list_is_refused() {
        assert_eq!(read(b"ID3\0\0\0"), Err(Error::NotAPlaylist));
        assert_eq!(read("a.mp3\n".repeat(MAX_LINES + 1).as_bytes()), Err(Error::TooLong));
        assert_eq!(read("a.mp3\n".repeat(MAX_LINES).as_bytes()).unwrap().entries.len(), MAX_LINES);
    }

    #[test]
    fn paths_of_every_sort() {
        for (line, path) in [
            ("/media/a/Music/x 100%.mp3", "/media/a/Music/x 100%.mp3"),
            ("..\\Album\\x.mp3", "../Album/x.mp3"),
            ("file:///media/a/My%20Music/%C3%A9t%C3%A9%20%23%31.mp3", "/media/a/My Music/été #1.mp3"),
            ("file:///C:/Music/caf%E9.mp3", "C:/Music/café.mp3"),
            ("FILE://localhost/C:/Music/x.mp3", "C:/Music/x.mp3"),
            ("file://nas/music/x.mp3", "//nas/music/x.mp3"),
        ] {
            assert_eq!(local_path(line).as_deref(), Some(path), "{line}");
        }
        assert_eq!(local_path("http://radio.example/live.mp3"), None);
        assert_eq!(local_path("HTTPS://example.com/a.mp3"), None);
    }
}
