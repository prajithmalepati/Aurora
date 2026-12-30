//! Reads the files of a ZIP, by its own directory at its end.

use std::io::Read;

use flate2::Crc;
use flate2::read::DeflateDecoder;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Fault {
    Damaged,
    HasPassword,
    /// More than may be unpacked.
    TooLarge,
}

fn number(bytes: &[u8], at: usize, length: usize) -> Result<usize, Fault> {
    let bytes = at.checked_add(length).and_then(|end| bytes.get(at..end)).ok_or(Fault::Damaged)?;
    Ok(bytes.iter().rev().fold(0, |sum, b| (sum << 8) | usize::from(*b)))
}

/// What `wants` makes of the names of the files, with what is in them; those it makes nothing of are not unpacked.
/// `left` is how much may still be unpacked. A program may stand before the ZIP.
pub(crate) fn unzipped<T>(zip: &[u8], left: &mut usize, mut wants: impl FnMut(&str) -> Option<T>) -> Result<Vec<(T, Vec<u8>)>, Fault> {
    let end = zip.windows(4).rposition(|four| four == b"PK\x05\x06").ok_or(Fault::Damaged)?;
    let (count, size, start) = (number(zip, end + 10, 2)?, number(zip, end + 12, 4)?, number(zip, end + 16, 4)?);
    // the places inside count from where the ZIP itself begins
    let mut at = end.checked_sub(size).ok_or(Fault::Damaged)?;
    let zip = zip.get(at.checked_sub(start).ok_or(Fault::Damaged)?..).ok_or(Fault::Damaged)?;
    at = start;
    let mut found = Vec::new();
    for _ in 0..count {
        let field = |offset: usize, length: usize| number(zip, at + offset, length);
        if zip.get(at..at + 4) != Some(&b"PK\x01\x02"[..]) {
            return Err(Fault::Damaged);
        }
        let (flags, method, packed, from) = (field(8, 2)?, field(10, 2)?, field(20, 4)?, field(42, 4)?);
        let sum = field(16, 4)?;
        let (name, extra, comment) = (field(28, 2)?, field(30, 2)?, field(32, 2)?);
        let name_bytes = zip.get(at + 46..at + 46 + name).ok_or(Fault::Damaged)?;
        at += 46 + name + extra + comment;
        let Some(wanted) = wants(&String::from_utf8_lossy(name_bytes)) else { continue };
        if flags & 1 != 0 {
            return Err(Fault::HasPassword);
        }
        // the lengths before the file itself may differ from those in the directory
        let from = from + 30 + number(zip, from + 26, 2)? + number(zip, from + 28, 2)?;
        let packed = zip.get(from..from + packed).ok_or(Fault::Damaged)?;
        let mut file = Vec::new();
        let most = *left as u64 + 1;
        let read = match method {
            0 => packed.take(most).read_to_end(&mut file),
            8 => DeflateDecoder::new(packed).take(most).read_to_end(&mut file),
            _ => return Err(Fault::Damaged),
        };
        read.map_err(|_| Fault::Damaged)?;
        *left = left.checked_sub(file.len()).ok_or(Fault::TooLarge)?;
        let mut crc = Crc::new();
        crc.update(&file);
        if crc.sum() as usize != sum {
            return Err(Fault::Damaged);
        }
        found.push((wanted, file));
    }
    Ok(found)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use flate2::{Compression, write::DeflateEncoder};
    use std::io::Write;

    /// A ZIP as the usual programs write it; every second file is stored as it is.
    pub(crate) fn zip(files: &[(&str, &[u8])]) -> Vec<u8> {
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

    #[test]
    fn a_program_may_stand_before_it() {
        let whole = [b"#!/usr/bin/env python3\n".as_slice(), &zip(&[("a.py", b"print(1)"), ("b/c.py", b"")])].concat();
        let found = unzipped(&whole, &mut 100, |name| name.ends_with(".py").then(|| name.to_string())).unwrap();
        assert_eq!(found, [("a.py".to_string(), b"print(1)".to_vec()), ("b/c.py".to_string(), vec![])]);
    }

    #[test]
    fn no_more_is_unpacked_than_allowed_and_nothing_that_is_not_whole() {
        let whole = zip(&[("a", &[7; 50]), ("b", &[7; 51])]);
        assert_eq!(unzipped(&whole, &mut 100, |_| Some(())), Err(Fault::TooLarge));
        // the last two bytes say how long a comment is
        for cut in 0..whole.len() - 2 {
            assert_eq!(unzipped(&whole[..cut], &mut 1000, |_| Some(())), Err(Fault::Damaged), "{cut}");
        }
    }
}
