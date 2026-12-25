//! Fewer channels without losing any. rodio would keep the first ones and throw the rest away: a
//! film's voices, or the right side of a song.

use crate::source::BoxedDecoder;
use rodio::source::SeekError;
use rodio::{ChannelCount, SampleRate, Source};
use std::f64::consts::FRAC_1_SQRT_2;
use std::num::NonZero;
use std::time::Duration;
use symphonia::core::audio::Channels;

pub(crate) const STEREO: ChannelCount = NonZero::new(2).unwrap();
const MONO: ChannelCount = NonZero::new(1).unwrap();

/// Surround to stereo; mono and stereo are handed back as they are. `layout` names the channels in
/// the order they come in, and is asked only for surround.
pub(crate) fn to_stereo(src: BoxedDecoder, layout: impl FnOnce() -> Option<Vec<Channels>>) -> BoxedDecoder {
    let count = usize::from(src.channels().get());
    if count <= 2 {
        return src;
    }
    let weights = weights(count, layout());
    Box::new(Mixdown { src, weights, right: None })
}

struct Mixdown {
    src: BoxedDecoder,
    /// How much of each channel goes to the left and to the right.
    weights: Vec<[f64; 2]>,
    /// The second half of the frame that is on its way out.
    right: Option<f32>,
}

impl Iterator for Mixdown {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        if let Some(right) = self.right.take() {
            return Some(right);
        }
        let mut sums = [0.0; 2];
        for weights in &self.weights {
            let sample = f64::from(self.src.next()?);
            for (sum, weight) in sums.iter_mut().zip(weights) {
                *sum += sample * weight;
            }
        }
        self.right = Some(sums[1] as f32);
        Some(sums[0] as f32)
    }
}

impl Source for Mixdown {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> ChannelCount {
        STEREO
    }
    fn sample_rate(&self) -> SampleRate {
        self.src.sample_rate()
    }
    fn total_duration(&self) -> Option<Duration> {
        self.src.total_duration()
    }
    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
        self.right = None;
        self.src.try_seek(pos)
    }
}

/// Front left and right in full, center and surround at -3 dB, the bass channel left out; all of
/// it turned down so far that full scale on every channel stays within full scale.
fn weights(count: usize, layout: Option<Vec<Channels>>) -> Vec<[f64; 2]> {
    let named = layout.filter(|l| l.len() == count);
    // For a WAV that names no channels symphonia hands over the first bits in a row.
    let unnamed = named.as_ref().is_none_or(|l| l.iter().enumerate().all(|(i, c)| c.bits() == 1 << i));
    // Four channels in a WAV that names none look the same as three and a bass. So that nothing is
    // lost in either case, the last two go to both sides.
    let mut weights: Vec<[f64; 2]> = if count == 4 && named.is_some() && unnamed {
        let both = [FRAC_1_SQRT_2; 2];
        vec![[1.0, 0.0], [0.0, 1.0], both, both]
    } else {
        let layout = named.filter(|_| !unnamed).unwrap_or_else(|| usual(count).iter().collect());
        layout.into_iter().map(weight).collect()
    };
    // Channels beyond those anybody has a name for.
    weights.resize(count, [FRAC_1_SQRT_2; 2]);
    let loudest = (0..2).map(|side| weights.iter().map(|w| w[side]).sum::<f64>()).fold(1.0, f64::max);
    for weight in weights.iter_mut().flatten() {
        *weight /= loudest;
    }
    weights
}

/// The channels a WAV file of that many usually holds.
fn usual(count: usize) -> Channels {
    let front = Channels::FRONT_LEFT | Channels::FRONT_RIGHT;
    let rear = Channels::REAR_LEFT | Channels::REAR_RIGHT;
    let side = Channels::SIDE_LEFT | Channels::SIDE_RIGHT;
    let (center, bass) = (Channels::FRONT_CENTRE, Channels::LFE1);
    match count {
        3 => front | center,
        4 => front | rear,
        5 => front | center | rear,
        6 => front | center | bass | rear,
        7 => front | center | bass | Channels::REAR_CENTRE | side,
        8 => front | center | bass | rear | side,
        _ => Channels::from_bits_truncate(((1u64 << count.min(32)) - 1) as u32),
    }
}

fn weight(channel: Channels) -> [f64; 2] {
    let left = Channels::REAR_LEFT
        | Channels::SIDE_LEFT
        | Channels::FRONT_LEFT_CENTRE
        | Channels::REAR_LEFT_CENTRE
        | Channels::FRONT_LEFT_WIDE
        | Channels::FRONT_LEFT_HIGH
        | Channels::TOP_FRONT_LEFT
        | Channels::TOP_REAR_LEFT;
    let right = Channels::REAR_RIGHT
        | Channels::SIDE_RIGHT
        | Channels::FRONT_RIGHT_CENTRE
        | Channels::REAR_RIGHT_CENTRE
        | Channels::FRONT_RIGHT_WIDE
        | Channels::FRONT_RIGHT_HIGH
        | Channels::TOP_FRONT_RIGHT
        | Channels::TOP_REAR_RIGHT;
    if channel == Channels::FRONT_LEFT {
        [1.0, 0.0]
    } else if channel == Channels::FRONT_RIGHT {
        [0.0, 1.0]
    } else if (Channels::LFE1 | Channels::LFE2).contains(channel) {
        [0.0, 0.0]
    } else if left.contains(channel) {
        [FRAC_1_SQRT_2, 0.0]
    } else if right.contains(channel) {
        [0.0, FRAC_1_SQRT_2]
    } else {
        [FRAC_1_SQRT_2; 2]
    }
}

/// Stereo for an output with one channel: the mean of both sides.
pub(crate) struct Mean<S>(pub S);

impl<S: Source> Iterator for Mean<S> {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        let (left, right) = (self.0.next()?, self.0.next()?);
        Some((left + right) * 0.5)
    }
}

impl<S: Source> Source for Mean<S> {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> ChannelCount {
        MONO
    }
    fn sample_rate(&self) -> SampleRate {
        self.0.sample_rate()
    }
    fn total_duration(&self) -> Option<Duration> {
        self.0.total_duration()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rodio::buffer::SamplesBuffer;

    fn mixed(channels: u16, samples: &[f32]) -> Vec<f32> {
        let rate = NonZero::new(48_000).unwrap();
        let src = SamplesBuffer::new(NonZero::new(channels).unwrap(), rate, samples.to_vec());
        to_stereo(Box::new(src), || None).collect()
    }

    /// Which sides each channel is heard on, alone.
    fn sides(count: usize, layout: Option<Channels>) -> Vec<(bool, bool)> {
        let layout = layout.map(|l| l.iter().collect());
        weights(count, layout).iter().map(|w| (w[0] > 0.0, w[1] > 0.0)).collect()
    }

    const LEFT: (bool, bool) = (true, false);
    const RIGHT: (bool, bool) = (false, true);
    const BOTH: (bool, bool) = (true, true);
    const NONE: (bool, bool) = (false, false);

    #[test]
    fn mono_and_stereo_pass_as_they_are() {
        let samples = [0.1, -0.7, 1.5, f32::MIN_POSITIVE];
        for channels in [1, 2] {
            assert_eq!(mixed(channels, &samples), samples);
        }
    }

    #[test]
    fn center_and_surround_are_3_db_down_and_the_bass_channel_is_out() {
        let five_one = usual(6);
        let w = weights(6, Some(five_one.iter().collect()));
        let down = 20.0 * (w[2][0] / w[0][0]).log10();
        assert!((down + 3.0).abs() < 0.02, "{down}");
        assert_eq!(w[2][0], w[2][1]);
        assert_eq!(w[4][0], w[2][0]);
        assert_eq!(sides(6, Some(five_one)), [LEFT, RIGHT, BOTH, NONE, LEFT, RIGHT]);
    }

    #[test]
    fn the_order_follows_the_channels_the_file_names() {
        let front = Channels::FRONT_LEFT | Channels::FRONT_RIGHT;
        let side = Channels::SIDE_LEFT | Channels::SIDE_RIGHT;
        let six_one = front | Channels::FRONT_CENTRE | Channels::LFE1 | Channels::REAR_CENTRE | side;
        assert_eq!(sides(7, Some(six_one)), [LEFT, RIGHT, BOTH, NONE, BOTH, LEFT, RIGHT]);
        assert_eq!(sides(3, Some(front | Channels::LFE1)), [LEFT, RIGHT, NONE]);
        assert_eq!(sides(4, Some(front | side)), [LEFT, RIGHT, LEFT, RIGHT]);
    }

    #[test]
    fn aac_has_its_center_first() {
        let sides = |count| -> Vec<_> {
            let order = crate::aac::order(count);
            weights(count, Some(order)).iter().map(|w| (w[0] > 0.0, w[1] > 0.0)).collect()
        };
        assert_eq!(sides(3), [BOTH, LEFT, RIGHT]);
        assert_eq!(sides(4), [BOTH, LEFT, RIGHT, BOTH]);
        assert_eq!(sides(6), [BOTH, LEFT, RIGHT, LEFT, RIGHT, NONE]);
        assert_eq!(sides(8), [BOTH, LEFT, RIGHT, LEFT, RIGHT, LEFT, RIGHT, NONE]);
    }

    #[test]
    fn channels_nobody_named_are_in_the_usual_order() {
        let in_a_row = |n: u32| Some(Channels::from_bits_truncate((1 << n) - 1));
        for layout in [None, in_a_row(5)] {
            assert_eq!(sides(5, layout), [LEFT, RIGHT, BOTH, LEFT, RIGHT]);
        }
        assert_eq!(sides(4, None), [LEFT, RIGHT, LEFT, RIGHT]);
        assert_eq!(sides(4, in_a_row(4)), [LEFT, RIGHT, BOTH, BOTH]);
        assert_eq!(sides(6, in_a_row(2)), sides(6, None), "a layout that does not fit");
    }

    #[test]
    fn full_scale_on_every_channel_stays_within_full_scale() {
        for count in 3..=32u16 {
            for sign in [1.0, -1.0] {
                let heard = mixed(count, &vec![sign; usize::from(count) * 4]);
                assert_eq!(heard.len(), 8, "{count} channels");
                // with 10 channels, say, one side has more of them than the other
                let loudest = heard.iter().fold(0f32, |m, s| m.max(s.abs()));
                assert!(loudest <= 1.0 && loudest > 0.999, "{count}: {heard:?}");
            }
        }
    }

    #[test]
    fn a_frame_cut_short_is_left_out() {
        assert_eq!(mixed(3, &[0.0; 7]).len(), 4);
    }
}
