//! Reading and decoding, on a thread of its own for each song and ahead of what is heard. The
//! sound card's callback only takes finished samples out of a [`Ring`].

use crate::AudioError;
use crate::engine::{Command, VoiceId};
use crossbeam_channel::Sender;
use rodio::{ChannelCount, SampleRate, Source};
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::{self, Thread};

pub(crate) type BoxedDecoder = Box<dyn Source<Item = f32> + Send>;

/// Seconds of sound a ring holds.
const AHEAD_SECS: f64 = 1.5;
/// Seconds that must be there (or the whole rest of the song) before a voice counts as ready.
const FIRST_SECS: f64 = 0.25;
/// Samples a ring holds at most, whatever rate and channels a file claims: 16 MB.
const MOST: usize = 1 << 22;
/// The decoder is woken each time this share of the ring was heard.
const WAKES: usize = 8;

// ---------------------------------------------------------------- files

pub(crate) trait Input: Read + Seek + Send + Sync {}
impl<T: Read + Seek + Send + Sync> Input for T {}

/// Opens a song's file and tells its length in bytes. Tests put slow and broken disks here.
pub(crate) type Files = Arc<dyn Fn(&Path) -> io::Result<(Box<dyn Input>, u64)> + Send + Sync>;

pub(crate) fn real_files() -> Files {
    Arc::new(|path: &Path| -> io::Result<(Box<dyn Input>, u64)> {
        let file = File::open(path)?;
        let len = file.metadata()?.len();
        Ok((Box::new(file), len))
    })
}

/// Why the last read failed, if it did. A decoder does not tell that from the end of the song.
/// Only the threads that read lock it, never the callback.
#[derive(Clone, Default)]
pub(crate) struct Fault(Arc<Mutex<Option<String>>>);

impl Fault {
    fn set(&self, message: Option<String>) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = message;
    }

    fn take(&self) -> Option<String> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).take()
    }
}

/// A file that keeps the words of its last error.
pub(crate) struct Watched {
    pub file: Box<dyn Input>,
    pub fault: Fault,
}

impl Read for Watched {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let read = self.file.read(buf);
        self.fault.set(read.as_ref().err().map(ToString::to_string));
        read
    }
}

impl Seek for Watched {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        self.file.seek(pos)
    }
}

// ---------------------------------------------------------------- ring

/// Finished samples between one writer (the decoder's thread) and one reader (the callback).
///
/// All of it is atomics in memory laid out beforehand, so neither side can make the other wait:
/// `written` belongs to the writer and `read` to the reader, both only grow, and a sample is
/// touched by one side at a time. To wake the writer the reader uses `Thread::unpark`, which sets
/// an atomic and at most makes one wake-up call to the system.
pub(crate) struct Ring {
    samples: Box<[AtomicU32]>,
    written: AtomicU64,
    read: AtomicU64,
    /// Nothing more will be written.
    complete: AtomicBool,
    /// It is complete because of an error, not because the song is over.
    failed: AtomicBool,
    /// The reader took the last sample of a complete ring and is through.
    drained: AtomicBool,
    stopped: Arc<AtomicBool>,
    writer: Thread,
    pub channels: ChannelCount,
    pub rate: SampleRate,
}

impl Ring {
    /// To be made on the thread that writes.
    pub(crate) fn new(channels: ChannelCount, rate: SampleRate, stopped: Arc<AtomicBool>) -> Self {
        let frame = usize::from(channels.get());
        let frames = (AHEAD_SECS * f64::from(rate.get())) as usize;
        // whole frames, and whole frames in each of the parts
        let part = (frames * frame).clamp(frame * WAKES, MOST) / (frame * WAKES) * frame;
        Self {
            samples: (0..part * WAKES).map(|_| AtomicU32::new(0)).collect(),
            written: AtomicU64::new(0),
            read: AtomicU64::new(0),
            complete: AtomicBool::new(false),
            failed: AtomicBool::new(false),
            drained: AtomicBool::new(false),
            stopped,
            writer: thread::current(),
            channels,
            rate,
        }
    }

    fn slot(&self, count: u64) -> &AtomicU32 {
        &self.samples[(count % self.samples.len() as u64) as usize]
    }

    /// Samples written and not yet heard.
    pub(crate) fn len(&self) -> usize {
        let read = self.read.load(Ordering::Acquire);
        (self.written.load(Ordering::Acquire).saturating_sub(read)) as usize
    }

    fn is_full(&self) -> bool {
        self.len() >= self.samples.len()
    }

    /// Writer only, and only while it is not full.
    pub(crate) fn push(&self, sample: f32) {
        let written = self.written.load(Ordering::Relaxed);
        self.slot(written).store(sample.to_bits(), Ordering::Relaxed);
        self.written.store(written + 1, Ordering::Release);
    }

    /// Writer only: the song is over, or cannot be read any further.
    pub(crate) fn complete(&self, failed: bool) {
        while !self.written.load(Ordering::Relaxed).is_multiple_of(self.channels.get().into()) {
            if self.is_full() {
                break;
            }
            self.push(0.0);
        }
        self.failed.store(failed, Ordering::Relaxed);
        self.complete.store(true, Ordering::Release);
    }

    /// Reader only, and only while there is something.
    pub(crate) fn pop(&self) -> f32 {
        let read = self.read.load(Ordering::Relaxed);
        let sample = f32::from_bits(self.slot(read).load(Ordering::Relaxed));
        self.read.store(read + 1, Ordering::Release);
        if (read + 1).is_multiple_of((self.samples.len() / WAKES) as u64) {
            self.writer.unpark();
        }
        sample
    }

    /// Before asking for [`Ring::len`]: what is there afterwards is all there will be.
    pub(crate) fn is_complete(&self) -> bool {
        self.complete.load(Ordering::Acquire)
    }

    /// Reader only: every sample was handed out. The writer passes the word on.
    pub(crate) fn drain(&self) {
        self.drained.store(true, Ordering::Release);
        self.writer.unpark();
    }

    /// The song was heard to its end.
    pub(crate) fn is_over(&self) -> bool {
        self.drained.load(Ordering::Acquire) && !self.failed.load(Ordering::Relaxed)
    }

    pub(crate) fn is_stopped(&self) -> bool {
        self.stopped.load(Ordering::Relaxed)
    }

    /// There is enough to go on with for a moment.
    pub(crate) fn has_some(&self) -> bool {
        let second = f64::from(self.rate.get()) * f64::from(self.channels.get());
        self.is_complete() || self.len() >= ((FIRST_SECS * second) as usize).min(self.samples.len() / 2)
    }

    /// Seconds of the song handed out so far.
    pub(crate) fn heard_secs(&self) -> f64 {
        self.read.load(Ordering::Relaxed) as f64
            / (f64::from(self.rate.get()) * f64::from(self.channels.get()))
    }
}

// -------------------------------------------------------------- the thread

/// Ends the decoder's thread when it is dropped, without waiting for it, and makes the ring's
/// reader go quiet and end.
pub(crate) struct Leash {
    stopped: Arc<AtomicBool>,
    thread: Thread,
}

impl Leash {
    /// The thread decodes no further. If it has not said [`Command::Ready`] yet, it does so now.
    pub(crate) fn stop(&self) {
        self.stopped.store(true, Ordering::Relaxed);
        self.thread.unpark();
    }
}

impl Drop for Leash {
    fn drop(&mut self) {
        self.stop();
    }
}

/// A decoder and what its file has to say.
pub(crate) struct Opened {
    pub decoder: BoxedDecoder,
    pub fault: Fault,
}

/// Starts the thread that opens a song with `open` and decodes it into a ring until the end or
/// until the leash is dropped. It answers with [`Command::Ready`] once there is something to
/// hear, and after the last sample was handed out with [`Command::Ended`] or
/// [`Command::SourceFailed`].
pub(crate) fn decode_ahead(
    id: VoiceId,
    serial: u64,
    tx: Sender<Command>,
    open: impl FnOnce() -> Result<Opened, AudioError> + Send + 'static,
) -> io::Result<Leash> {
    let stopped = Arc::new(AtomicBool::new(false));
    let flag = stopped.clone();
    let thread = thread::Builder::new().name("aurora-audio-ahead".into()).spawn(move || {
        let opened = match open() {
            Ok(opened) => opened,
            Err(e) => {
                let _ = tx.send(Command::Ready { id, serial, ring: Err(e) });
                return;
            }
        };
        let ring = Arc::new(Ring::new(opened.decoder.channels(), opened.decoder.sample_rate(), flag));
        let mut ready = false;
        let mut tell_ready = || {
            if !ready && ring.has_some() {
                ready = true;
                let ring = Ok(ring.clone());
                let _ = tx.send(Command::Ready { id: id.clone(), serial, ring });
            }
        };
        let failure = fill(&ring, opened, &mut tell_ready);
        ring.complete(failure.is_some());
        tell_ready();
        while !ring.drained.load(Ordering::Acquire) {
            if ring.is_stopped() {
                return;
            }
            thread::park();
        }
        let _ = tx.send(match failure {
            None => Command::Ended { id, serial },
            Some(message) => Command::SourceFailed { id, serial, message },
        });
    })?;
    Ok(Leash { stopped, thread: thread.thread().clone() })
}

/// Decodes until the song is over or the ring is stopped; what went wrong, if something did.
/// The file is closed afterwards.
fn fill(ring: &Ring, opened: Opened, on_sample: &mut impl FnMut()) -> Option<String> {
    let Opened { mut decoder, fault } = opened;
    let decoded = catch_unwind(AssertUnwindSafe(|| {
        while !ring.is_stopped() {
            if ring.is_full() {
                // Woken when a part of it was heard, or by the leash.
                thread::park();
                continue;
            }
            let Some(sample) = decoder.next() else {
                return fault.take();
            };
            ring.push(sample);
            on_sample();
        }
        None
    }));
    decoded.unwrap_or_else(|_| Some("decoder panicked".into()))
}
