//! A remote file as something to read and seek in, fetched in pieces as the tag
//! reader asks for them, and only so much of it.

use std::collections::HashMap;
use std::io::{self, Read, Seek, SeekFrom};

use crate::scanner::remote::{FileTags, read_tags};
use crate::subsonic::Error;

pub const PIECE: u64 = 128 * 1024;
/// The most fetched of one file in the first try, with its picture.
pub const BUDGET: u64 = 2 * 1024 * 1024;
/// What the second try, without the picture, has of its own.
const WORDS: u64 = 512 * 1024;
/// What fetching a large picture on purpose may take.
const PICTURE: u64 = 12 * 1024 * 1024;
/// An ID3v2 picture frame up to this size is left where it is.
const SMALL_FRAME: u64 = 64 * 1024;

pub struct Pieces<F> {
    len: u64,
    at: u64,
    have: HashMap<u64, Vec<u8>>,
    fetched: u64,
    limit: u64,
    /// Something was not fetched because it was past the limit.
    short: bool,
    /// The bytes from the first to the second number, both included.
    fetch: F,
    /// Why a piece did not come, which says nothing about the file.
    pub failed: Option<Error>,
}

impl<F: FnMut(u64, u64) -> Result<Vec<u8>, Error>> Pieces<F> {
    pub fn new(len: u64, fetch: F) -> Self {
        Self { len, at: 0, have: HashMap::new(), fetched: 0, limit: BUDGET, short: false, fetch, failed: None }
    }

    pub fn fetched(&self) -> u64 {
        self.fetched
    }

    /// Allows `more` bytes beyond what has been fetched.
    fn allow(&mut self, more: u64) {
        self.limit = self.fetched + more;
        self.short = false;
    }

    fn piece(&mut self, n: u64) -> io::Result<&[u8]> {
        if !self.have.contains_key(&n) {
            let from = n * PIECE;
            let to = (from + PIECE).min(self.len) - 1;
            self.short |= self.fetched + (to - from + 1) > self.limit;
            if self.failed.is_some() || self.fetched + (to - from + 1) > self.limit {
                return Err(io::Error::other("no more of this file is fetched"));
            }
            let bytes = (self.fetch)(from, to).map_err(|e| {
                self.failed = Some(e);
                io::Error::other("a piece did not come")
            })?;
            if bytes.len() as u64 != to - from + 1 {
                self.failed = Some(Error::Unreachable("the connection broke"));
                return Err(io::Error::other("a piece came short"));
            }
            self.fetched += bytes.len() as u64;
            self.have.insert(n, bytes);
        }
        Ok(self.have.get(&n).map_or(&[], Vec::as_slice))
    }
}

impl<F: FnMut(u64, u64) -> Result<Vec<u8>, Error>> Read for Pieces<F> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.at >= self.len || buf.is_empty() {
            return Ok(0);
        }
        let start = (self.at % PIECE) as usize;
        let piece = self.piece(self.at / PIECE)?;
        let n = buf.len().min(piece.len().saturating_sub(start));
        buf[..n].copy_from_slice(&piece[start..start + n]);
        self.at += n as u64;
        Ok(n)
    }
}

impl<F: FnMut(u64, u64) -> Result<Vec<u8>, Error>> Seek for Pieces<F> {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let to = match to {
            SeekFrom::Start(n) => Some(n),
            SeekFrom::End(n) => self.len.checked_add_signed(n),
            SeekFrom::Current(n) => self.at.checked_add_signed(n),
        };
        self.at = to.ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;
        Ok(self.at)
    }
}

/// What a first look at a file gave.
pub struct Looked {
    pub tags: Option<FileTags>,
    /// Its picture did not fit: [`large_picture`] can fetch it.
    pub picture_left: bool,
}

/// The words and length of a file, and its picture when it fits the budget.
pub fn look<F: FnMut(u64, u64) -> Result<Vec<u8>, Error>>(pieces: &mut Pieces<F>, ext: &str) -> Looked {
    let first = read_tags(pieces, ext, true);
    if !pieces.short {
        // a broken picture must not cost the words either
        let tags = first.or_else(|| read_tags(pieces, ext, false));
        return Looked { tags, picture_left: false };
    }
    pieces.allow(WORDS);
    let tags = without_pictures(pieces).ok().and_then(|mut rest| read_tags(&mut rest, ext, false));
    Looked { picture_left: tags.is_some(), tags: tags.or(first) }
}

/// The picture [`look`] left behind.
pub fn large_picture<F: FnMut(u64, u64) -> Result<Vec<u8>, Error>>(
    pieces: &mut Pieces<F>,
    ext: &str,
) -> Option<Vec<u8>> {
    pieces.allow(PICTURE);
    read_tags(pieces, ext, true)?.art
}

/// Bytes of our own, or a stretch of the file.
enum Part {
    Own(Vec<u8>),
    File { at: u64, len: u64 },
}

impl Part {
    fn len(&self) -> u64 {
        match self {
            Part::Own(bytes) => bytes.len() as u64,
            Part::File { len, .. } => *len,
        }
    }
}

/// A file put together from parts of another.
struct Spliced<'a, R> {
    file: &'a mut R,
    parts: Vec<Part>,
    at: u64,
}

impl<R: Read + Seek> Read for Spliced<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let mut before = 0;
        for part in &self.parts {
            let len = part.len();
            if self.at < before + len {
                let inside = self.at - before;
                let n = buf.len().min(usize::try_from(len - inside).unwrap_or(usize::MAX));
                let n = match part {
                    Part::Own(bytes) => {
                        let from = inside as usize;
                        buf[..n].copy_from_slice(&bytes[from..from + n]);
                        n
                    }
                    Part::File { at, .. } => {
                        self.file.seek(SeekFrom::Start(at + inside))?;
                        self.file.read(&mut buf[..n])?
                    }
                };
                self.at += n as u64;
                return Ok(n);
            }
            before += len;
        }
        Ok(0)
    }
}

impl<R> Seek for Spliced<'_, R> {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let len: u64 = self.parts.iter().map(Part::len).sum();
        let to = match to {
            SeekFrom::Start(n) => Some(n),
            SeekFrom::End(n) => len.checked_add_signed(n),
            SeekFrom::Current(n) => self.at.checked_add_signed(n),
        };
        self.at = to.ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;
        Ok(self.at)
    }
}

/// Seven bits to a byte, as ID3v2 writes sizes.
fn syncsafe(b: &[u8]) -> u64 {
    b.iter().fold(0, |n, byte| (n << 7) | u64::from(byte & 0x7F))
}

/// The file with the large pictures of a leading ID3v2 tag left out. The tag
/// reader reads through a frame it is told to skip, which would fetch all of it.
/// A tag written in a way not understood here is left as it is.
fn without_pictures<R: Read + Seek>(file: &mut R) -> io::Result<Spliced<'_, R>> {
    let len = file.seek(SeekFrom::End(0))?;
    let parts = id3_parts(file, len)?.unwrap_or_else(|| vec![Part::File { at: 0, len }]);
    Ok(Spliced { file, parts, at: 0 })
}

fn id3_parts<R: Read + Seek>(file: &mut R, len: u64) -> io::Result<Option<Vec<Part>>> {
    let mut head = [0u8; 10];
    file.seek(SeekFrom::Start(0))?;
    if len < 10 || file.read_exact(&mut head).is_err() || &head[..3] != b"ID3" {
        return Ok(None);
    }
    let (version, flags) = (head[3], head[5]);
    // unsynchronised throughout, an extended header or a footer
    if !(2..=4).contains(&version) || flags & 0xD0 != 0 {
        return Ok(None);
    }
    let end = 10 + syncsafe(&head[6..]);
    let (name, header) = if version == 2 { (3, 6) } else { (4, 10) };
    let mut kept = Vec::new();
    let mut size = 0;
    let mut at = 10;
    while at + header <= end.min(len) {
        let mut frame = [0u8; 10];
        file.seek(SeekFrom::Start(at))?;
        file.read_exact(&mut frame[..header as usize])?;
        // padding
        if frame[0] == 0 {
            break;
        }
        let body = match version {
            2 => frame[3..6].iter().fold(0, |n, b| (n << 8) | u64::from(*b)),
            3 => frame[4..8].iter().fold(0, |n, b| (n << 8) | u64::from(*b)),
            _ => syncsafe(&frame[4..8]),
        };
        let whole = header + body;
        if at + whole > end {
            return Ok(None);
        }
        let picture = matches!(&frame[..name], b"APIC" | b"PIC");
        if !picture || body <= SMALL_FRAME {
            kept.push(Part::File { at, len: whole });
            size += whole;
        }
        at += whole;
    }
    head[6..].copy_from_slice(&[21, 14, 7, 0].map(|shift| ((size >> shift) & 0x7F) as u8));
    let mut parts = vec![Part::Own(head.to_vec())];
    parts.extend(kept);
    parts.push(Part::File { at: end.min(len), len: len.saturating_sub(end) });
    Ok(Some(parts))
}

#[cfg(test)]
#[path = "format_tests.rs"]
mod format_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pieces_are_fetched_once_and_only_up_to_the_budget() {
        let mut asked = Vec::new();
        let len = 10 * BUDGET + 5;
        let mut p = Pieces::new(len, |from, to| {
            asked.push((from, to));
            Ok(vec![(from / PIECE) as u8; (to - from + 1) as usize])
        });
        let mut two = [0u8; 2];
        p.read_exact(&mut two).unwrap();
        p.seek(SeekFrom::Start(PIECE - 1)).unwrap();
        p.read_exact(&mut two).unwrap();
        assert_eq!(two, [0, 1]);
        p.seek(SeekFrom::End(-2)).unwrap();
        p.read_exact(&mut two).unwrap();
        let mut rest = Vec::new();
        p.seek(SeekFrom::Start(0)).unwrap();
        assert!(p.read_to_end(&mut rest).is_err());
        assert!(rest.len() as u64 <= BUDGET);
        assert!(p.failed.is_none(), "the budget is not the server's failure");
        assert_eq!(asked[..2], [(0, PIECE - 1), (PIECE, 2 * PIECE - 1)]);
        assert_eq!(asked[2].1, len - 1);
        assert_eq!(asked.iter().collect::<std::collections::HashSet<_>>().len(), asked.len());
        assert!(asked.iter().map(|(a, b)| b - a + 1).sum::<u64>() <= BUDGET);
    }

    #[test]
    fn a_piece_that_does_not_come_is_told_apart() {
        let mut p = Pieces::new(100, |_, _| Err(Error::Unreachable("gone")));
        assert!(p.read(&mut [0; 4]).is_err());
        assert_eq!(p.failed, Some(Error::Unreachable("gone")));
    }
}
