//! One song from its server into its `.part`, whole and of the right size, or not at all.

use std::io;
use std::path::PathBuf;
use std::time::Duration;

use aurora_core::db::kept::Song;
use aurora_core::subsonic::Error;
use aurora_core::webdav::Busy;
use axum::http::header;
use tokio::io::{AsyncWrite, AsyncWriteExt};

use super::folder::{Folder, note_of, part_of};
use crate::routes::servers::{Remote, is_page, said_type};
use crate::webdav::{file_if, wait_for_songs};

/// Waits for a 429 or 503 of a music server, as `webdav::Client` has them for cloud storage.
const TRIES: u32 = 6;
const LONGEST_WAIT: Duration = Duration::from_secs(120);

const BROKE: Error = Error::Unreachable("the connection broke");
const BUSY: Error = Error::Unreachable("it says it is too busy");

/// Why a song did not come.
#[derive(Debug)]
pub(crate) enum Fault {
    Remote(Error),
    /// The file is not of the size the library knows: another one than at the last look.
    Changed,
    /// Larger than any song Aurora takes from a server.
    TooLarge,
    /// It would go over the limit.
    NoRoom,
    Disk(io::Error),
}

impl From<Error> for Fault {
    fn from(e: Error) -> Self {
        Fault::Remote(e)
    }
}

impl From<io::Error> for Fault {
    fn from(e: io::Error) -> Self {
        Fault::Disk(e)
    }
}

/// The largest song taken from a server, whether it is played or kept.
pub(crate) fn largest(remote: &Remote) -> u64 {
    match remote {
        Remote::Storage(s) => s.client.limits().stream_bytes,
        Remote::Music(client) => client.limits().stream_bytes,
    }
}

/// The file, or what follows `from.0` bytes if it still has the ETag `from.1`.
async fn ask(remote: &Remote, song: &Song, from: Option<(u64, &str)>) -> Result<reqwest::Response, Error> {
    let range = from.map(|(at, _)| format!("bytes={at}-"));
    let (range, etag) = (range.as_deref(), from.map(|(_, etag)| etag));
    match remote {
        Remote::Storage(s) => s.client.paced(|| file_if(&s.addons, &s.client, &song.remote_id, range, etag)).await,
        Remote::Music(client) => {
            for attempt in 0..TRIES {
                let resp = client.file(&song.remote_id, range, etag).await?;
                let Some(asked) = resp.busy() else { return Ok(resp) };
                tokio::time::sleep(asked.unwrap_or(Duration::from_secs(1 << attempt)).min(LONGEST_WAIT)).await;
            }
            Err(BUSY)
        }
    }
}

fn said<'a>(resp: &'a reqwest::Response, name: &header::HeaderName) -> Option<&'a str> {
    resp.headers().get(name)?.to_str().ok()
}

/// An ETag that stands for the very bytes.
fn strong_etag(resp: &reqwest::Response) -> Option<&str> {
    said(resp, &header::ETAG).filter(|e| e.len() > 2 && e.starts_with('"') && e.ends_with('"'))
}

/// `(first, whole)` of a `Content-Range: bytes first-last/whole`.
fn content_range(resp: &reqwest::Response) -> Option<(u64, u64)> {
    let (part, whole) = said(resp, &header::CONTENT_RANGE)?.strip_prefix("bytes ")?.split_once('/')?;
    Some((part.split_once('-')?.0.parse().ok()?, whole.parse().ok()?))
}

/// How much of this version of the file is there, and the ETag it came with.
fn half(folder: &Folder, song: &Song) -> Option<(u64, String)> {
    let (note, _) = folder.find(&note_of(song.id))?;
    let (_, facts) = folder.find(&part_of(song.id))?;
    let note = std::fs::read_to_string(note).ok()?;
    let (stamp, etag) = note.split_once('\n')?;
    (stamp == song.stamp && facts.len() > 0).then(|| (facts.len(), etag.to_string()))
}

/// Fetch `song` into its `.part` and say how large it is. `room` is how large it may be. `key` names its server:
/// what plays from there goes first.
pub(crate) async fn fetch(
    folder: &Folder,
    remote: &Remote,
    song: &Song,
    room: Option<u64>,
    key: &(PathBuf, i64),
) -> Result<u64, Fault> {
    let got = into_part(folder, remote, song, room, key).await;
    // what broke off can go on later; anything else is worth nothing
    if !matches!(got, Ok(_) | Err(Fault::Remote(_))) {
        let _ = folder.remove(&part_of(song.id));
        let _ = folder.remove(&note_of(song.id));
    }
    got
}

async fn into_part(
    folder: &Folder,
    remote: &Remote,
    song: &Song,
    room: Option<u64>,
    key: &(PathBuf, i64),
) -> Result<u64, Fault> {
    wait_for_songs(key).await;
    let mut at = 0;
    let mut answer = None;
    if let Some((have, etag)) = half(folder, song) {
        let resp = ask(remote, song, Some((have, etag.as_str()))).await?;
        let same = resp.status() == 206
            && strong_etag(&resp) == Some(etag.as_str())
            && content_range(&resp).is_some_and(|(first, whole)| first == have && whole > have);
        if same {
            at = have;
        }
        // a 200 is the file from its start: the server knows no parts, or the file is another one now
        answer = (same || resp.status() == 200).then_some(resp);
    }
    let resp = match answer {
        Some(resp) => resp,
        None => ask(remote, song, None).await?,
    };
    if at == 0 && resp.status() != 200 {
        return Err(Error::Unreachable("it did not send the whole file").into());
    }
    if is_page(&said_type(&resp)) {
        return Err(Error::NotWebdav("the answer is not audio").into());
    }
    let told = if at > 0 { content_range(&resp).map(|(_, whole)| whole) } else { resp.content_length() };
    let size = match (told, song.size) {
        (Some(told), Some(known)) if told != known => return Err(Fault::Changed),
        (Some(size), _) | (None, Some(size)) if size > 0 => size,
        _ => return Err(Error::Unreachable("it does not say how large the file is").into()),
    };
    if size > largest(remote) {
        return Err(Fault::TooLarge);
    }
    if room.is_some_and(|room| size > room) {
        return Err(Fault::NoRoom);
    }

    let part = part_of(song.id);
    let file = if at > 0 {
        folder.go_on(&part)?
    } else {
        let file = folder.fresh(&part)?;
        match strong_etag(&resp) {
            Some(etag) => {
                let mut note = tokio::fs::File::from_std(folder.fresh(&note_of(song.id))?);
                note.write_all(format!("{}\n{etag}", song.stamp).as_bytes()).await?;
                note.flush().await?;
            }
            None => folder.remove(&note_of(song.id))?,
        }
        file
    };
    let mut file = tokio::fs::File::from_std(file);
    let poured = pour(resp, &mut file, size - at, key).await;
    // also what came before the break has to be there to go on from
    file.flush().await?;
    poured?;
    file.sync_all().await?;
    if file.metadata().await?.len() != size {
        return Err(Fault::Changed);
    }
    Ok(size)
}

/// Exactly `left` bytes of the answer.
async fn pour(
    mut resp: reqwest::Response,
    out: &mut (impl AsyncWrite + Unpin),
    mut left: u64,
    key: &(PathBuf, i64),
) -> Result<(), Fault> {
    while let Some(chunk) = resp.chunk().await.map_err(|_| BROKE)? {
        left = left.checked_sub(chunk.len() as u64).ok_or(Fault::Changed)?;
        out.write_all(&chunk).await?;
        wait_for_songs(key).await;
    }
    if left > 0 { Err(Fault::Changed) } else { Ok(()) }
}

#[cfg(test)]
mod tests {
    use std::pin::Pin;
    use std::task::{Context, Poll};

    use super::*;

    /// A disk with room for `0` bytes.
    struct Full(usize);

    impl AsyncWrite for Full {
        fn poll_write(mut self: Pin<&mut Self>, _: &mut Context<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
            if self.0 == 0 {
                return Poll::Ready(Err(io::ErrorKind::StorageFull.into()));
            }
            let n = buf.len().min(self.0);
            self.0 -= n;
            Poll::Ready(Ok(n))
        }
        fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
            Poll::Ready(Ok(()))
        }
        fn poll_shutdown(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
            Poll::Ready(Ok(()))
        }
    }

    #[tokio::test]
    async fn a_full_disk_and_a_wrong_length_are_told_apart() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::any())
            .respond_with(wiremock::ResponseTemplate::new(200).set_body_bytes(vec![1u8; 100]))
            .mount(&server)
            .await;
        let key = (PathBuf::from("no such library"), 1);
        let answer = async || reqwest::Client::builder().no_proxy().build().unwrap().get(server.uri()).send().await.unwrap();
        let full = pour(answer().await, &mut Full(40), 100, &key).await;
        assert!(matches!(&full, Err(Fault::Disk(e)) if e.kind() == io::ErrorKind::StorageFull), "{full:?}");
        for wrong in [99, 101] {
            assert!(matches!(pour(answer().await, &mut Full(1000), wrong, &key).await, Err(Fault::Changed)), "{wrong}");
        }
        assert!(pour(answer().await, &mut Full(1000), 100, &key).await.is_ok());
    }
}
