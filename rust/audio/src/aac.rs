//! HE-AAC keeps the highs (and in its second version the stereo) in an extra part that symphonia
//! leaves out without a word. Such songs are for another engine.

use symphonia::core::audio::Channels;
use symphonia::core::codecs::{CODEC_TYPE_AAC, CodecParameters};
use symphonia::core::errors::Result;
use symphonia::core::io::{BitReaderLtr, ReadBitsLtr};

/// Object types of the AudioSpecificConfig (ISO/IEC 14496-3).
const LC: u32 = 2;
const SBR: u32 = 5;
const PS: u32 = 29;
/// Announces an extension behind a config that older decoders understand.
const EXTENSION: u32 = 0x2b7;

/// Whether the header says that the song is HE-AAC. Files that only show it inside the sound
/// itself (raw .aac always does) pass: finding out takes a full decoder.
pub(crate) fn is_he(params: &CodecParameters) -> bool {
    params.codec == CODEC_TYPE_AAC
        && params.extra_data.as_deref().is_some_and(|config| says_he(config).unwrap_or(false))
}

/// The channels in the order they stand in the sound, center first (ISO/IEC 14496-3, table 1.19).
/// symphonia hands them over like that, while its own list has them in the order of a WAV file.
pub(crate) fn order(count: usize) -> Vec<Channels> {
    let mut order = vec![Channels::FRONT_CENTRE];
    if count == 8 {
        order.extend([Channels::FRONT_LEFT_CENTRE, Channels::FRONT_RIGHT_CENTRE]);
    }
    order.extend([Channels::FRONT_LEFT, Channels::FRONT_RIGHT]);
    match count {
        4 => order.push(Channels::REAR_CENTRE),
        5.. => order.extend([Channels::SIDE_LEFT, Channels::SIDE_RIGHT]),
        _ => {}
    }
    if count >= 6 {
        order.push(Channels::LFE1);
    }
    order
}

/// An error means that the config ends before it says so.
fn says_he(config: &[u8]) -> Result<bool> {
    let mut bits = BitReaderLtr::new(config);
    let kind = object_type(&mut bits)?;
    if kind == SBR || kind == PS {
        return Ok(true);
    }
    skip_sample_rate(&mut bits)?;
    let channels = bits.read_bits_leq32(4)?;
    // Everything else is refused by the decoder.
    if kind != LC || channels == 0 {
        return Ok(false);
    }
    bits.ignore_bits(1)?; // frame length
    if bits.read_bool()? {
        bits.ignore_bits(14)?; // delay of the core coder
    }
    bits.ignore_bits(1)?; // extension flag, always 0 for LC
    Ok(bits.read_bits_leq32(11)? == EXTENSION && object_type(&mut bits)? == SBR && bits.read_bool()?)
}

fn object_type(bits: &mut BitReaderLtr) -> Result<u32> {
    Ok(match bits.read_bits_leq32(5)? {
        31 => 32 + bits.read_bits_leq32(6)?,
        kind => kind,
    })
}

fn skip_sample_rate(bits: &mut BitReaderLtr) -> Result<()> {
    if bits.read_bits_leq32(4)? == 15 {
        bits.ignore_bits(24)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Packs (value, bits) pairs, with zeros up to the full byte.
    fn config(fields: &[(u32, usize)]) -> Vec<u8> {
        let mut bits: Vec<u8> = fields
            .iter()
            .flat_map(|&(value, n)| (0..n).rev().map(move |i| ((value >> i) & 1) as u8))
            .collect();
        bits.resize(bits.len().next_multiple_of(8), 0);
        bits.chunks(8).map(|byte| byte.iter().fold(0, |sum, bit| (sum << 1) | bit)).collect()
    }

    fn he(fields: &[(u32, usize)]) -> bool {
        let mut params = CodecParameters::new();
        params.for_codec(CODEC_TYPE_AAC).with_extra_data(config(fields).into_boxed_slice());
        is_he(&params)
    }

    #[test]
    fn he_aac_is_known_by_its_header() {
        // 22 050 Hz inside, 44 100 Hz in full
        assert!(he(&[(SBR, 5), (7, 4), (2, 4), (4, 4), (LC, 5), (0, 3)]));
        assert!(he(&[(PS, 5), (7, 4), (1, 4), (4, 4), (LC, 5), (0, 3)]));
        // written so that older decoders take it for LC
        let lc = [(LC, 5), (7, 4), (2, 4), (0, 3)];
        let extension = [(EXTENSION, 11), (SBR, 5), (1, 1), (4, 4)];
        assert!(he(&[&lc[..], &extension].concat()));
        // the rate written out, and a core coder's delay
        let long = [(LC, 5), (15, 4), (22_050, 24), (2, 4), (0, 1), (1, 1), (99, 14), (0, 1)];
        assert!(he(&[&long[..], &extension].concat()));
    }

    #[test]
    fn every_channel_of_a_surround_song_has_a_name() {
        for count in [3, 4, 5, 6, 8] {
            assert_eq!(order(count).len(), count);
        }
    }

    #[test]
    fn plain_aac_is_not_taken_for_it() {
        for rate in [3, 4, 7, 11] {
            let lc = [(LC, 5), (rate, 4), (2, 4), (0, 3)];
            assert!(!he(&lc));
            assert!(!he(&[&lc[..], &[(EXTENSION, 11), (SBR, 5), (0, 1)]].concat()), "says there is none");
            assert!(!he(&[&lc[..], &[(0, 16)]].concat()));
        }
        assert!(!he(&[]));
        assert!(!is_he(CodecParameters::new().for_codec(CODEC_TYPE_AAC)), "raw .aac has no config");
    }
}
