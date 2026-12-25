//! Songs on disks that are slow, broken or do not answer at all.

use crate::ahead::{Files, Input};
use crate::{AudioError, Engine, ErrorSink, Event, OpenOutput, Output, Reason};
use crossbeam_channel::Receiver;
use rodio::mixer::{MixerSource, mixer};
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::num::NonZero;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::sleep;
use std::time::{Duration, Instant};

const RATE: u32 = 48_000;
const FRAMES: u32 = 3 * RATE;
/// Up to here the disk is in order: about 1.56 s into the song.
const GOOD_BYTES: u64 = 600_000;

struct Disk {
    /// None: it does not answer. Some(false): an error. Some(true): in order.
    state: Mutex<Option<bool>>,
    changed: Condvar,
    /// Files that are open.
    open: AtomicUsize,
}

impl Disk {
    fn new(state: Option<bool>) -> Arc<Self> {
        Arc::new(Self { state: Mutex::new(state), changed: Condvar::new(), open: AtomicUsize::new(0) })
    }

    fn becomes(&self, state: Option<bool>) {
        *self.state.lock().unwrap() = state;
        self.changed.notify_all();
    }

    fn answer(&self) -> io::Result<()> {
        let mut state = self.state.lock().unwrap();
        loop {
            match *state {
                Some(true) => return Ok(()),
                Some(false) => return Err(io::Error::other("the disk is gone")),
                None => state = self.changed.wait(state).unwrap(),
            }
        }
    }

    fn files(self: &Arc<Self>) -> Files {
        let disk = self.clone();
        Arc::new(move |path: &Path| -> io::Result<(Box<dyn Input>, u64)> {
            let file = File::open(path)?;
            let len = file.metadata()?.len();
            disk.open.fetch_add(1, Ordering::SeqCst);
            Ok((Box::new(OnDisk { file, at: 0, disk: disk.clone() }), len))
        })
    }

    /// Every file is closed, so every decoder is gone.
    fn all_closed(&self) {
        until("a file stays open", || self.open.load(Ordering::SeqCst) == 0);
    }
}

struct OnDisk {
    file: File,
    at: u64,
    disk: Arc<Disk>,
}

impl Read for OnDisk {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let mut most = buf.len();
        if self.at < GOOD_BYTES {
            most = most.min((GOOD_BYTES - self.at) as usize);
        } else {
            self.disk.answer()?;
        }
        let n = self.file.read(&mut buf[..most])?;
        self.at += n as u64;
        Ok(n)
    }
}

impl Seek for OnDisk {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        self.at = self.file.seek(pos)?;
        Ok(self.at)
    }
}

impl Drop for OnDisk {
    fn drop(&mut self) {
        self.disk.open.fetch_sub(1, Ordering::SeqCst);
    }
}

/// An output the test pulls by hand.
struct Hand(crossbeam_channel::Sender<MixerSource>);

impl Output for Hand {
    fn default_device(&self) -> Option<String> {
        Some("hand".into())
    }

    fn open(&self, _: ErrorSink) -> Result<OpenOutput, AudioError> {
        let (two, rate) = (NonZero::new(2).unwrap(), NonZero::new(RATE).unwrap());
        let (mixer, source) = mixer(two, rate);
        mixer.add(rodio::source::Zero::new(two, rate));
        self.0.send(source).unwrap();
        Ok(OpenOutput::new(mixer, two, rate, "hand", "hand".into(), Box::new(())))
    }
}

struct H {
    engine: Engine,
    events: Receiver<Event>,
    out: MixerSource,
    file: PathBuf,
    /// How long to wait for sound: short while the disk does not answer.
    patience: Duration,
    _dir: tempfile::TempDir,
}

/// Never 0, and different from one frame to the next.
fn sample(i: u32) -> f32 {
    (i % 1_000 + 1) as f32 / 2_000.0
}

/// A song on that disk, loaded and playing as "a".
fn playing(disk: &Arc<Disk>) -> H {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("t.wav");
    let bytes = FRAMES * 8;
    let mut wav = Vec::new();
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + bytes).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&3u16.to_le_bytes()); // float
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&RATE.to_le_bytes());
    wav.extend_from_slice(&(RATE * 8).to_le_bytes());
    wav.extend_from_slice(&8u16.to_le_bytes());
    wav.extend_from_slice(&32u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&bytes.to_le_bytes());
    for i in 0..FRAMES {
        wav.extend_from_slice(&sample(i).to_le_bytes());
        wav.extend_from_slice(&(-sample(i)).to_le_bytes());
    }
    std::fs::write(&file, wav).unwrap();

    let (tx, out) = crossbeam_channel::bounded(1);
    let (engine, events) = Engine::with_files(Box::new(Hand(tx)), Duration::MAX, disk.files()).unwrap();
    engine.load("a", &file).unwrap();
    engine.play("a");
    assert!(engine.is_playing("a"));
    until("not ready", || engine.state("a").ready);
    H { engine, events, out: out.recv().unwrap(), file, patience: Duration::from_millis(200), _dir: dir }
}

fn until(what: &str, done: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !done() {
        assert!(Instant::now() < deadline, "{what}");
        sleep(Duration::from_millis(1));
    }
}

/// It must not have waited for the disk.
fn at_once(what: &str, act: impl FnOnce()) {
    let start = Instant::now();
    act();
    assert!(start.elapsed() < Duration::from_millis(500), "{what} took {:?}", start.elapsed());
}

impl H {
    /// So many frames, a tenth of a second at a time as long as the decoder keeps up.
    fn pull(&mut self, frames: usize) -> Vec<[f32; 2]> {
        let mut heard = Vec::new();
        while heard.len() < frames {
            let start = Instant::now();
            while !self.engine.state("a").ready && start.elapsed() < self.patience {
                sleep(Duration::from_millis(1));
            }
            for _ in 0..(frames - heard.len()).min(4_800) {
                heard.push([self.out.next().unwrap(), self.out.next().unwrap()]);
            }
        }
        heard
    }
}

/// The frames of the song from `first` on, up to the first silent one: how many.
fn song(heard: &[[f32; 2]], first: usize) -> usize {
    let len = heard.iter().position(|y| *y == [0.0; 2]).unwrap_or(heard.len());
    for (i, y) in heard[..len].iter().enumerate() {
        let want = sample((first + i) as u32);
        assert_eq!(*y, [want, -want], "frame {}", first + i);
    }
    len
}

fn is_end(e: &Event) -> bool {
    matches!(e, Event::End { .. })
}

#[test]
fn a_disk_that_sleeps_makes_a_song_wait_not_end() {
    let disk = Disk::new(None);
    let mut h = playing(&disk);
    let heard = h.pull(2 * RATE as usize);
    let there = song(&heard, 0);
    assert!((60_000..75_000).contains(&there), "{there} frames");
    assert!(heard[there..].iter().all(|y| *y == [0.0; 2]), "silence, not noise");
    let place = h.engine.position("a");
    assert!((place - there as f64 / f64::from(RATE)).abs() < 1e-6, "stands at {place}");
    h.pull(4_800);
    assert_eq!(h.engine.position("a"), place);
    assert!(h.engine.is_playing("a"));
    assert!(!h.events.try_iter().any(|e| is_end(&e) || matches!(e, Event::PlayError { .. })));

    disk.becomes(Some(true));
    h.patience = Duration::from_secs(20);
    until("it does not go on", || h.engine.state("a").ready);
    let rest = h.pull(FRAMES as usize - there);
    // it comes back over 8 ms
    let quiet = 400;
    for (i, y) in rest[..quiet].iter().enumerate() {
        assert!(y[0].abs() <= sample((there + i) as u32).abs(), "frame {i} after the hole");
    }
    let whole = FRAMES as usize - there - quiet;
    assert_eq!(song(&rest[quiet..], there + quiet), whole, "every sample of the rest");
    h.pull(1);
    let ends = |h: &H| h.events.try_iter().filter(is_end).count();
    until("no End", || ends(&h) == 1);
    h.pull(4_800);
    assert_eq!(ends(&h), 0, "once");
    disk.all_closed();
}

#[test]
fn a_read_error_in_mid_song_is_an_error_after_what_was_read() {
    let disk = Disk::new(Some(false));
    let mut h = playing(&disk);
    let there = song(&h.pull(2 * RATE as usize), 0);
    assert!((60_000..75_000).contains(&there), "{there} frames");
    let error = loop {
        match h.events.recv_timeout(Duration::from_secs(10)).unwrap() {
            Event::End { .. } => panic!("taken for the end of the song"),
            Event::PlayError { reason, message, .. } => break (reason, message),
            _ => {}
        }
    };
    assert_eq!(error.0, Reason::File);
    assert!(error.1.contains("the disk is gone"), "{}", error.1);
    assert!(!h.engine.is_playing("a"));
    let place = h.engine.position("a");
    assert!((place - there as f64 / f64::from(RATE)).abs() < 1e-6, "keeps its place: {place}");
    disk.all_closed();

    // Play tries again from there
    disk.becomes(Some(true));
    h.patience = Duration::from_secs(20);
    h.engine.play("a");
    let rest = h.pull(FRAMES as usize - there + 4_800);
    assert!(rest[4_800][0] > 0.0);
    until("no End", || h.events.try_iter().any(|e| is_end(&e)));
}

#[test]
fn nobody_waits_for_a_disk_that_never_answers() {
    let disk = Disk::new(None);
    let mut h = playing(&disk);
    let file = h.file.clone();
    h.pull(2 * RATE as usize);
    at_once("a seek", || {
        h.engine.seek("a", 2.5);
        assert_eq!(h.engine.position("a"), 2.5);
    });
    at_once("pause and play", || {
        h.engine.pause("a");
        h.engine.play("a");
        assert!(h.engine.is_playing("a"));
    });
    at_once("unload", || {
        h.engine.unload("a");
        assert!(!h.engine.is_loaded("a"));
    });
    at_once("another song", || {
        h.engine.load("b", &file).unwrap();
        h.engine.play("b");
        assert!(h.engine.is_playing("b"));
    });
    at_once("the callback", || {
        for _ in 0..2 * RATE {
            h.out.next();
        }
    });
    let H { engine, .. } = h;
    at_once("the engine's end", || drop(engine));
    assert!(disk.open.load(Ordering::SeqCst) > 0, "the disk still holds them");
    disk.becomes(Some(true));
    disk.all_closed();
}

#[test]
fn a_song_is_not_read_further_than_its_ring() {
    let disk = Disk::new(Some(false));
    let mut h = playing(&disk);
    // The error lies just behind the ring's 1.5 s: with it full, nobody has met it yet.
    h.engine.pause("a");
    sleep(Duration::from_millis(200));
    assert_eq!(disk.open.load(Ordering::SeqCst), 1, "the decoder waits");
    h.engine.unload("a");
    disk.all_closed();
    h.pull(10);
}
