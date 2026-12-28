//! Unpacks a gzip file as it comes in, and tells whether it is the one the table means.

use std::io::{self, ErrorKind, Write};

use flate2::write::GzDecoder;
use sha2::{Digest, Sha256};

use super::Reason;

struct Out<W> {
    file: W,
    hash: Sha256,
    /// How many bytes may still come.
    left: u64,
    /// Why the disk did not take them. All other errors are of the bytes.
    disk: Option<Reason>,
}

impl<W: Write> Write for Out<W> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.left = self.left.checked_sub(bytes.len() as u64).ok_or(ErrorKind::InvalidData)?;
        if let Err(e) = self.file.write_all(bytes) {
            self.disk = Some(Reason::of(&e));
            return Err(e);
        }
        self.hash.update(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
    }
}

pub(crate) struct Unpacker<W: Write>(GzDecoder<Out<W>>);

impl<W: Write> Unpacker<W> {
    /// `size` is that of the unpacked file; nothing past it is written.
    pub(crate) fn new(file: W, size: u64) -> Self {
        Self(GzDecoder::new(Out { file, hash: Sha256::new(), left: size, disk: None }))
    }

    fn why(&self) -> Reason {
        self.0.get_ref().disk.unwrap_or(Reason::Damaged)
    }

    pub(crate) fn push(&mut self, packed: &[u8]) -> Result<(), Reason> {
        self.0.write_all(packed).map_err(|_| self.why())
    }

    /// The file, when all of it came and it has this hash.
    pub(crate) fn finish(&mut self, sha256: &str) -> Result<&mut W, Reason> {
        self.0.try_finish().map_err(|_| self.why())?;
        let out = self.0.get_mut();
        let same = out.left == 0 && aurora_core::hex(&out.hash.clone().finalize()) == sha256;
        if same { Ok(&mut out.file) } else { Err(Reason::Damaged) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A disk with room for so many bytes.
    struct Full(usize, ErrorKind);

    impl Write for Full {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            let n = bytes.len().min(self.0);
            self.0 -= n;
            if n == 0 { Err(self.1.into()) } else { Ok(n) }
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    fn unpack(out: impl Write, packed: &[u8], raw: &[u8]) -> Result<(), Reason> {
        let mut unpacker = Unpacker::new(out, raw.len() as u64);
        packed.chunks(7).try_for_each(|chunk| unpacker.push(chunk))?;
        unpacker.finish(&aurora_core::hex(&Sha256::digest(raw))).map(|_| ())
    }

    #[test]
    fn a_full_disk_is_not_taken_for_a_damaged_file() {
        let raw: Vec<u8> = (0..100_000u32).map(|i| (i.wrapping_mul(2_654_435_761) >> 13) as u8).collect();
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gz.write_all(&raw).unwrap();
        let packed = gz.finish().unwrap();
        assert_eq!(unpack(Vec::new(), &packed, &raw), Ok(()));
        assert_eq!(unpack(Full(50_000, ErrorKind::StorageFull), &packed, &raw), Err(Reason::DiskFull));
        assert_eq!(unpack(Full(50_000, ErrorKind::PermissionDenied), &packed, &raw), Err(Reason::Other));
        assert_eq!(unpack(Vec::new(), &packed, &raw[1..]), Err(Reason::Damaged));
        assert_eq!(unpack(Vec::new(), &packed[..packed.len() - 1], &raw), Err(Reason::Damaged));
    }

    #[test]
    fn nothing_is_written_past_the_known_size() {
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
        gz.write_all(&vec![0; 10_000_000]).unwrap();
        let packed = gz.finish().unwrap();
        let mut out = Vec::new();
        assert_eq!(unpack(&mut out, &packed, &[0; 1000]), Err(Reason::Damaged));
        assert!(out.len() <= 1000);
    }
}
