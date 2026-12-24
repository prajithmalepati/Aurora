//! Opus for the engine: rodio decodes through symphonia, which has no decoder for it.

use aurora_opus::{OpusFile, RATE};
use rodio::source::SeekError;
use rodio::{ChannelCount, SampleRate, Source};
use std::num::NonZero;
use std::sync::Arc;
use std::time::Duration;

pub(crate) struct OpusSource {
    file: OpusFile,
    channels: ChannelCount,
    block: Vec<f32>,
    at: usize,
}

impl OpusSource {
    pub fn new(file: OpusFile) -> Option<Self> {
        let channels = NonZero::new(file.channels())?;
        Some(Self {
            file,
            channels,
            block: Vec::new(),
            at: 0,
        })
    }
}

impl Iterator for OpusSource {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        // a packet may have nothing to be heard
        while self.at == self.block.len() {
            let next = self.file.next_block()?;
            self.block.clear();
            self.block.extend_from_slice(next);
            self.at = 0;
        }
        let sample = self.block.get(self.at).copied()?;
        self.at += 1;
        Some(sample)
    }
}

impl Source for OpusSource {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> ChannelCount {
        self.channels
    }
    fn sample_rate(&self) -> SampleRate {
        NonZero::new(RATE).expect("the Opus rate is not zero")
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
        let frame = (pos.as_secs_f64() * f64::from(RATE)).round() as u64;
        self.file
            .seek(frame)
            .map_err(|e| SeekError::Other(Arc::new(e)))?;
        self.block.clear();
        self.at = 0;
        Ok(())
    }
}
