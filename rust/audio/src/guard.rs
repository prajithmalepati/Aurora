//! Refuses audio files whose headers ask a decoder for unreasonable memory.
//! Same check as `aurora_core::scanner::audio_guard`; this crate does not depend on core.

use symphonia::core::codecs::audio::{well_known::CODEC_ID_ALAC, AudioCodecParameters};

/// Largest packet, in samples per channel, worth decoding. FLAC allows 65 535;
/// ALAC files use 4096.
const MAX_PACKET_FRAMES: u64 = 65_536;
/// Sample rates and channel counts worth believing. Code that resamples sizes
/// its output by the stated rate, so a rate of 1 Hz asks for gigabytes.
const RATES: std::ops::RangeInclusive<u32> = 4000..=768_000;
const CHANNELS: std::ops::RangeInclusive<usize> = 1..=32;

/// False when the header states an unbelievable rate, channel count or packet
/// length; values it leaves out pass.
/// ALAC sizes its buffers from the first field of its header, unchecked, so a
/// damaged file could ask for tens of gigabytes and abort the process.
pub(crate) fn header_ok(params: &AudioCodecParameters) -> bool {
    if params.sample_rate.is_some_and(|r| !RATES.contains(&r))
        || params.channels.as_ref().is_some_and(|c| !CHANNELS.contains(&c.count()))
    {
        return false;
    }
    if params.max_frames_per_packet.is_some_and(|n| n > MAX_PACKET_FRAMES) {
        return false;
    }
    params.codec != CODEC_ID_ALAC
        || params
            .extra_data
            .as_deref()
            .and_then(|d| d.first_chunk::<4>())
            .is_some_and(|b| u64::from(u32::from_be_bytes(*b)) <= MAX_PACKET_FRAMES)
}

#[cfg(test)]
mod tests {
    use super::*;
    use symphonia::core::codecs::audio::well_known::CODEC_ID_FLAC;

    fn alac(frame_length: u32) -> AudioCodecParameters {
        let mut header = vec![0u8; 24];
        header[..4].copy_from_slice(&frame_length.to_be_bytes());
        let mut params = AudioCodecParameters::new();
        params.for_codec(CODEC_ID_ALAC).with_extra_data(header.into_boxed_slice());
        params
    }

    #[test]
    fn alac_with_a_huge_or_missing_frame_length_is_refused() {
        assert!(header_ok(&alac(4096)));
        assert!(!header_ok(&alac(u32::MAX)));
        let mut bare = AudioCodecParameters::new();
        bare.for_codec(CODEC_ID_ALAC);
        assert!(!header_ok(&bare));
    }

    #[test]
    fn unbelievable_sample_rates_are_refused() {
        let mut flac = AudioCodecParameters::new();
        flac.for_codec(CODEC_ID_FLAC);
        for (rate, ok) in [(0, false), (1, false), (8000, true), (44_100, true), (384_000, true), (u32::MAX, false)] {
            flac.with_sample_rate(rate);
            assert_eq!(header_ok(&flac), ok, "{rate} Hz");
        }
    }

    #[test]
    fn other_codecs_are_judged_by_their_declared_packet_size() {
        let mut flac = AudioCodecParameters::new();
        flac.for_codec(CODEC_ID_FLAC);
        assert!(header_ok(&flac));
        flac.with_max_frames_per_packet(65_535);
        assert!(header_ok(&flac));
        flac.with_max_frames_per_packet(1 << 32);
        assert!(!header_ok(&flac));
    }
}
