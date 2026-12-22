//! Refuses audio files whose headers ask a decoder for unreasonable memory.
//! Same check as `aurora_core::scanner::audio_guard`; this crate does not depend on core.

use symphonia::core::codecs::{CodecParameters, CODEC_TYPE_ALAC};

/// Largest packet, in samples per channel, worth decoding. FLAC allows 65 535;
/// ALAC files use 4096.
const MAX_PACKET_FRAMES: u64 = 65_536;

/// False when a decoder for `params` would allocate for absurdly long packets.
/// ALAC sizes its buffers from the first field of its header, unchecked, so a
/// damaged file could ask for tens of gigabytes and abort the process.
pub(crate) fn packet_size_ok(params: &CodecParameters) -> bool {
    if params.max_frames_per_packet.is_some_and(|n| n > MAX_PACKET_FRAMES) {
        return false;
    }
    params.codec != CODEC_TYPE_ALAC
        || params
            .extra_data
            .as_deref()
            .and_then(|d| d.first_chunk::<4>())
            .is_some_and(|b| u64::from(u32::from_be_bytes(*b)) <= MAX_PACKET_FRAMES)
}

#[cfg(test)]
mod tests {
    use super::*;
    use symphonia::core::codecs::CODEC_TYPE_FLAC;

    fn alac(frame_length: u32) -> CodecParameters {
        let mut header = vec![0u8; 24];
        header[..4].copy_from_slice(&frame_length.to_be_bytes());
        let mut params = CodecParameters::new();
        params.for_codec(CODEC_TYPE_ALAC).with_extra_data(header.into_boxed_slice());
        params
    }

    #[test]
    fn alac_with_a_huge_or_missing_frame_length_is_refused() {
        assert!(packet_size_ok(&alac(4096)));
        assert!(!packet_size_ok(&alac(u32::MAX)));
        let mut bare = CodecParameters::new();
        bare.for_codec(CODEC_TYPE_ALAC);
        assert!(!packet_size_ok(&bare));
    }

    #[test]
    fn other_codecs_are_judged_by_their_declared_packet_size() {
        let mut flac = CodecParameters::new();
        flac.for_codec(CODEC_TYPE_FLAC);
        assert!(packet_size_ok(&flac));
        flac.with_max_frames_per_packet(65_535);
        assert!(packet_size_ok(&flac));
        flac.with_max_frames_per_packet(1 << 32);
        assert!(!packet_size_ok(&flac));
    }
}
