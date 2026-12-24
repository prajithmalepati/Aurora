//! Ogg pages put together by hand, for the tests of files no encoder writes.

/// Ogg's page checksum.
fn crc(page: &[u8]) -> u32 {
    page.iter().fold(0u32, |mut c, &b| {
        c ^= u32::from(b) << 24;
        for _ in 0..8 {
            c = if c & 0x8000_0000 != 0 {
                (c << 1) ^ 0x04c1_1db7
            } else {
                c << 1
            };
        }
        c
    })
}

/// Bytes of the page that `bytes` begins with.
pub fn page_len(bytes: &[u8]) -> usize {
    let segments = usize::from(bytes[26]);
    let body: usize = bytes[27..27 + segments]
        .iter()
        .map(|&s| usize::from(s))
        .sum();
    27 + segments + body
}

/// Make the page's checksum fit what is in it.
pub fn sign(page: &mut [u8]) {
    page[22..26].fill(0);
    let sum = crc(page).to_le_bytes();
    page[22..26].copy_from_slice(&sum);
}

/// The two header pages of `file`, followed by `pages` pages of 255 packets of
/// 120 ms of silence each, two bytes apiece. `granule` states each page's place.
pub fn silent_pages(file: &[u8], pages: u32, granule: impl Fn(u32) -> u64) -> Vec<u8> {
    let headers = page_len(file) + page_len(&file[page_len(file)..]);
    let mut bytes = file[..headers].to_vec();
    // six empty frames of 20 ms
    let packet = [0xfbu8, 0x06];
    for page in 0..pages {
        let mut out = b"OggS\0\0".to_vec();
        out.extend(granule(page).to_le_bytes());
        out.extend(&file[14..18]);
        out.extend((page + 2).to_le_bytes());
        out.extend([0; 4]);
        out.push(255);
        out.extend([packet.len() as u8; 255]);
        out.extend(packet.repeat(255));
        sign(&mut out);
        bytes.extend(out);
    }
    bytes
}
