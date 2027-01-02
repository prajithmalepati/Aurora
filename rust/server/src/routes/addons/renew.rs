//! A link that ends in the middle of its song. The add-on is asked once for a
//! new one, and the song goes on at the same byte when it is the same file.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, PoisonError};

use reqwest::header::{CONTENT_ENCODING, CONTENT_LENGTH, CONTENT_RANGE, ETAG, HeaderMap};

use super::{AddonState, enabled_owner, fresh_link, open_link};
use crate::AppState;

/// Enough to know a file again under another link.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct SameFile {
    pub size: u64,
    pub etag: Option<String>,
}

/// The bytes of a file an answer holds; `end` is the first one after them.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Part {
    pub file: SameFile,
    pub start: u64,
    pub end: u64,
}

/// `None` when the answer does not say all of it.
pub(super) fn part_of(status: u16, headers: &HeaderMap) -> Option<Part> {
    let text = |name| headers.get(name).and_then(|v| v.to_str().ok());
    if headers.contains_key(CONTENT_ENCODING) {
        return None;
    }
    let length: Option<u64> = text(CONTENT_LENGTH).and_then(|l| l.parse().ok());
    let (start, end, size) = match status {
        200 => (0, length?, length?),
        206 => {
            let (bytes, size) = text(CONTENT_RANGE)?.strip_prefix("bytes ")?.split_once('/')?;
            let (first, last) = bytes.split_once('-')?;
            (first.parse().ok()?, last.parse::<u64>().ok()?.checked_add(1)?, size.parse().ok()?)
        }
        _ => return None,
    };
    if start >= end || end > size || length.is_some_and(|l| l != end - start) {
        return None;
    }
    Some(Part { file: SameFile { size, etag: text(ETAG).map(str::to_string) }, start, end })
}

/// First and last byte of `bytes=N-` or `bytes=N-M`.
pub(super) fn asked_range(range: &str) -> Option<(u64, Option<u64>)> {
    let (first, last) = range.strip_prefix("bytes=")?.split_once('-')?;
    let last = if last.is_empty() { None } else { Some(last.parse().ok()?) };
    Some((first.parse().ok()?, last))
}

/// The files of the songs played last, by song.
#[derive(Default)]
pub(super) struct Heard(Mutex<VecDeque<(String, SameFile)>>);

impl Heard {
    pub(crate) fn keep(&self, song: String, file: SameFile) {
        let mut heard = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        heard.retain(|(id, _)| *id != song);
        heard.push_back((song, file));
        if heard.len() > 32 {
            heard.pop_front();
        }
    }

    pub(crate) fn of(&self, song: &str) -> Option<SameFile> {
        let heard = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        heard.iter().find(|(id, _)| id == song).map(|(_, file)| file.clone())
    }
}

/// The right to ask a song's add-on for one new link.
pub(super) struct Renewal {
    pub state: Arc<AppState>,
    /// The song that keeps the new link; none for one that is not in the library.
    pub song_id: Option<i64>,
    pub addon_id: String,
    pub external_id: String,
    pub opus: bool,
    /// The link that broke off.
    pub ended: String,
}

impl Renewal {
    /// The bytes `from..end` of `file` under a new link; `None` when it is not surely the same file.
    pub(crate) async fn go_on(self, file: &SameFile, from: u64, end: u64) -> Option<reqwest::Response> {
        let (url, expires) = fresh_link(&self.state, &self.addon_id, &self.external_id, self.opus, Some(&self.ended)).await.ok()?;
        let owner = enabled_owner(&self.state, &*self.state.conn.lock().await, &self.addon_id);
        let addons: &AddonState = &self.state.addon_state;
        let range = format!("bytes={from}-{}", end.checked_sub(1)?);
        let answer = open_link(addons, owner.as_ref(), &url, Some(&range)).await.ok()?;
        let part = part_of(answer.status().as_u16(), answer.headers())?;
        if part != (Part { file: file.clone(), start: from, end }) {
            return None;
        }
        if let Some(song_id) = self.song_id {
            let conn = self.state.conn.lock().await;
            let _ = aurora_core::db::queries::update_song_stream_url(&conn, song_id, &url, &expires);
        }
        Some(answer)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(all: &[(&'static str, &str)]) -> HeaderMap {
        all.iter().map(|(name, value)| (name.parse().unwrap(), value.parse().unwrap())).collect()
    }

    #[test]
    fn a_part_is_known_only_when_the_answer_says_all_of_it() {
        let whole = part_of(200, &headers(&[("content-length", "100"), ("etag", "\"a\"")])).unwrap();
        assert_eq!((whole.start, whole.end, whole.file.size), (0, 100, 100));
        let some = part_of(206, &headers(&[("content-range", "bytes 40-99/100"), ("etag", "\"a\"")])).unwrap();
        assert_eq!((some.start, some.end), (40, 100));
        assert_eq!(some.file, whole.file);
        for (status, all) in [
            (200, vec![]),
            (200, vec![("content-length", "100"), ("content-encoding", "gzip")]),
            (206, vec![("content-length", "60")]),
            (206, vec![("content-range", "bytes 40-99/*")]),
            (206, vec![("content-range", "bytes 40-120/100")]),
            (206, vec![("content-range", "bytes 40-99/100"), ("content-length", "7")]),
            (206, vec![("content-range", "bytes 0-18446744073709551615/100")]),
            (404, vec![("content-length", "100")]),
        ] {
            assert_eq!(part_of(status, &headers(&all)), None, "{status} {all:?}");
        }
    }

    #[test]
    fn ranges() {
        assert_eq!(asked_range("bytes=5-"), Some((5, None)));
        assert_eq!(asked_range("bytes=5-9"), Some((5, Some(9))));
        for other in ["bytes=-5", "bytes=1-2,4-5", "items=1-2", "bytes=a-"] {
            assert_eq!(asked_range(other), None, "{other}");
        }
    }
}
