//! A remote file as something to read and seek in, fetched in pieces as the tag
//! reader asks for them, and only so much of it.

use std::collections::HashMap;
use std::io::{self, Read, Seek, SeekFrom};

use crate::subsonic::Error;

pub const PIECE: u64 = 128 * 1024;
/// The most fetched of one file.
pub const BUDGET: u64 = 2 * 1024 * 1024;

pub struct Pieces<F> {
    len: u64,
    at: u64,
    have: HashMap<u64, Vec<u8>>,
    fetched: u64,
    /// The bytes from the first to the second number, both included.
    fetch: F,
    /// Why a piece did not come, which says nothing about the file.
    pub failed: Option<Error>,
}

impl<F: FnMut(u64, u64) -> Result<Vec<u8>, Error>> Pieces<F> {
    pub fn new(len: u64, fetch: F) -> Self {
        Self { len, at: 0, have: HashMap::new(), fetched: 0, fetch, failed: None }
    }

    fn piece(&mut self, n: u64) -> io::Result<&[u8]> {
        if !self.have.contains_key(&n) {
            let from = n * PIECE;
            let to = (from + PIECE).min(self.len) - 1;
            if self.failed.is_some() || self.fetched + (to - from + 1) > BUDGET {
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
