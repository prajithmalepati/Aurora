//! Songs on disks that are slow, broken or do not answer at all.

use crate::ahead::{Files, Input};
use crate::{AudioError, Devices, Engine, ErrorSink, Event, NullOutput, OpenOutput, Output, Reason};
use crossbeam_channel::Receiver;
use rodio::mixer::{MixerSource, mixer};
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::num::NonZero;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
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
    /// Up to this byte of a file it is in order whatever the state.
    good: AtomicU64,
    /// Files that are open.
    open: AtomicUsize,
}

impl Disk {
    fn new(state: Option<bool>) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(state),
            changed: Condvar::new(),
            good: AtomicU64::new(GOOD_BYTES),
            open: AtomicUsize::new(0),
        })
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

    /// From now on it does not even answer when a song is opened.
    fn falls_asleep(&self) {
        self.good.store(0, Ordering::SeqCst);
        self.becomes(None);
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
        let good = self.disk.good.load(Ordering::SeqCst);
        if self.at < good {
            most = most.min((good - self.at) as usize);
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
struct Hand {
    out: crossbeam_channel::Sender<MixerSource>,
    /// Held by the test, by this and by every output that is open.
    held: Arc<()>,
}

impl Output for Hand {
    fn default_device(&self) -> Option<String> {
        Some("hand".into())
    }

    fn open(&self, _: ErrorSink) -> Result<OpenOutput, AudioError> {
        let (two, rate) = (NonZero::new(2).unwrap(), NonZero::new(RATE).unwrap());
        let (mixer, source) = mixer(two, rate);
        mixer.add(rodio::source::Zero::new(two, rate));
        self.out.send(source).unwrap();
        Ok(OpenOutput::new(mixer, two, rate, "hand", "hand".into(), Box::new(self.held.clone())))
    }
}

struct H {
    engine: Engine,
    events: Receiver<Event>,
    out: MixerSource,
    /// Outputs opened later.
    outs: Receiver<MixerSource>,
    held: Arc<()>,
    file: PathBuf,
    /// How long to wait for sound: short while the disk does not answer.
    patience: Duration,
    _dir: tempfile::TempDir,
}

/// Never 0, and different from one frame to the next.
fn sample(i: u32) -> f32 {
    (i % 1_000 + 1) as f32 / 2_000.0
}

/// Three seconds of [`sample`].
fn write_song(file: &Path) {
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
    std::fs::write(file, wav).unwrap();
}

/// A song on that disk, loaded and playing as "a".
fn playing(disk: &Arc<Disk>) -> H {
    playing_until_rest(disk, Duration::MAX)
}

/// The same; the output is closed after `rest_after` of quiet.
fn playing_until_rest(disk: &Arc<Disk>, rest_after: Duration) -> H {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("t.wav");
    write_song(&file);
    let (tx, outs) = crossbeam_channel::bounded(1);
    let held = Arc::new(());
    let hand = Hand { out: tx, held: held.clone() };
    let (engine, events) =
        Engine::with_files(Box::new(hand), Duration::MAX, rest_after, disk.files()).unwrap();
    engine.load("a", &file).unwrap();
    engine.play("a");
    assert!(engine.is_playing("a"));
    until("not ready", || engine.state("a").ready);
    let out = outs.recv().unwrap();
    H { engine, events, out, outs, held, file, patience: Duration::from_millis(200), _dir: dir }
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
    /// The events so far, without the clock.
    fn seen(&self) -> Vec<Event> {
        self.events.try_iter().filter(|e| !matches!(e, Event::Position { .. })).collect()
    }

    fn output_is_open(&self) -> bool {
        Arc::strong_count(&self.held) > 2
    }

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

// ------------------------------------------------------------- loading

fn loads(events: &[Event], id: &str) -> usize {
    events.iter().filter(|e| matches!(e, Event::Load { voice, .. } if voice == id)).count()
}

#[test]
fn a_song_that_does_not_load_holds_up_nobody_else() {
    let disk = Disk::new(Some(true));
    let mut h = playing(&disk);
    h.pull(4_800);
    // "a" gets the time to read ahead: it is not to need the disk here
    sleep(Duration::from_millis(300));
    disk.falls_asleep();
    h.engine.load_nowait("b", &h.file);
    until("not opened", || disk.open.load(Ordering::SeqCst) == 2);

    at_once("volume", || {
        h.engine.set_volume("a", 0.5);
        assert_eq!(h.engine.volume("a"), 0.5);
    });
    at_once("a fade", || {
        h.engine.fade("a", 0.5, 1.0, 50);
        until("the fade stands", || h.engine.volume("a") == 1.0);
    });
    let place = h.engine.position("a");
    let heard = h.pull(9_600);
    assert!(heard.iter().all(|y| *y != [0.0; 2]), "the sound goes on");
    assert!((h.engine.position("a") - place - 0.2).abs() < 1e-6);
    at_once("pause", || {
        h.engine.pause("a");
        assert!(!h.engine.is_playing("a"));
    });
    assert!(!h.engine.is_loaded("b"));
    assert_eq!(loads(&h.seen(), "b"), 0);
    let H { engine, .. } = h;
    at_once("the engine's end", || drop(engine));
    disk.becomes(Some(true));
    disk.all_closed();
}

#[test]
fn what_a_loading_voice_is_told_is_done_once_the_song_is_there() {
    let disk = Disk::new(Some(true));
    let mut h = playing(&disk);
    h.engine.unload("a");
    h.pull(1_000);
    h.seen();
    disk.falls_asleep();
    h.engine.load_nowait("b", &h.file);
    h.engine.play("b");
    h.engine.pause("b");
    h.engine.seek("b", 2.0);
    h.engine.seek("b", 1.0);
    h.engine.set_volume("b", 0.5);
    h.engine.play("b");
    let state = h.engine.state("b");
    assert!(!state.playing && !state.loaded && !state.ready, "{state:?}");
    assert_eq!((state.position, state.volume), (1.0, 0.5));
    let voice = || "b".to_string();
    assert_eq!(h.seen(), [Event::Buffering { voice: voice(), buffering: true }]);

    disk.becomes(Some(true));
    until("it does not play", || h.engine.is_playing("b"));
    assert_eq!(
        h.seen(),
        [
            Event::Load { voice: voice(), duration: 3.0 },
            Event::Buffering { voice: voice(), buffering: false },
            Event::Play { voice: voice() },
            Event::Pause { voice: voice() },
            Event::Play { voice: voice() },
        ]
    );
    until("not ready", || h.engine.state("b").ready);
    let heard = h.pull(4_800);
    // it comes in over 8 ms
    for (i, y) in heard.iter().enumerate().skip(400) {
        let want = sample(RATE + i as u32) * 0.5;
        assert!((y[0] - want).abs() < 1e-6, "frame {i}: {} for {want}", y[0]);
    }
}

#[test]
fn a_second_load_wins_over_the_first() {
    let disk = Disk::new(Some(true));
    let h = playing(&disk);
    h.engine.unload("a");
    disk.all_closed();
    h.seen();
    disk.falls_asleep();
    std::thread::scope(|s| {
        let first = s.spawn(|| h.engine.load("b", &h.file));
        until("not opened", || disk.open.load(Ordering::SeqCst) == 1);
        h.engine.play("b");
        h.engine.fade("b", 1.0, 0.25, 0);
        h.engine.load_nowait("b", &h.file);
        assert!(matches!(first.join().unwrap(), Err(AudioError::NotLoaded)));
    });
    disk.becomes(Some(true));
    until("not loaded", || h.engine.is_loaded("b"));
    until("the first one is still there", || disk.open.load(Ordering::SeqCst) == 1);
    let seen = h.seen();
    assert_eq!(loads(&seen, "b"), 1, "{seen:?}");
    assert!(!seen.iter().any(|e| matches!(e, Event::Play { .. })), "Play was for the first: {seen:?}");
    assert!(!h.engine.is_playing("b"));
    assert_eq!(h.engine.volume("b"), 0.25, "the volume is the voice's");
}

#[test]
fn an_unload_ends_the_loading() {
    let disk = Disk::new(Some(true));
    let mut h = playing(&disk);
    h.engine.unload("a");
    h.seen();
    disk.falls_asleep();
    h.engine.load_nowait("b", &h.file);
    h.engine.play("b");
    h.engine.unload("b");
    assert!(!h.engine.is_loaded("b"));
    disk.becomes(Some(true));
    disk.all_closed();
    let heard = h.pull(4_800);
    assert!(heard[1_000..].iter().all(|y| *y == [0.0; 2]));
    assert_eq!(h.seen(), [Event::Buffering { voice: "b".into(), buffering: true }]);
    assert!(!h.engine.is_playing("b"));
}

#[test]
fn a_song_that_cannot_be_read_says_so_and_play_adds_nothing() {
    let disk = Disk::new(Some(true));
    let h = playing(&disk);
    h.engine.unload("a");
    h.seen();
    disk.falls_asleep();
    h.engine.load_nowait("b", &h.file);
    h.engine.play("b");
    disk.becomes(Some(false));
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut seen = Vec::new();
    while seen.len() < 3 {
        seen.push(h.events.recv_deadline(deadline).unwrap());
    }
    assert!(
        matches!(
            &seen[..],
            [
                Event::Buffering { buffering: true, .. },
                Event::LoadError { reason: Reason::File | Reason::Format, .. },
                Event::Buffering { buffering: false, .. },
            ]
        ),
        "{seen:?}"
    );
    assert!(!h.engine.is_playing("b"));
    assert_eq!(h.seen(), []);
}

// ------------------------------------------------- the output at rest

#[test]
fn an_output_nobody_needs_is_closed_and_play_goes_on_at_the_same_sample() {
    let disk = Disk::new(Some(true));
    let mut h = playing_until_rest(&disk, Duration::from_millis(100));
    h.patience = Duration::from_secs(20);
    h.pull(20_011);
    sleep(Duration::from_millis(300));
    assert!(h.output_is_open(), "it plays");
    h.seen();
    h.engine.pause("a");
    until("it stays open", || !h.output_is_open());
    disk.all_closed();
    assert_eq!(h.seen(), [Event::Pause { voice: "a".into() }]);
    let place = h.engine.position("a");
    let first = (place * f64::from(RATE)).round() as usize;
    assert!((20_011..20_500).contains(&first), "stands at frame {first}");
    assert!(h.engine.is_loaded("a"));
    assert!(h.outs.is_empty(), "nobody opens it");

    h.engine.play("a");
    h.out = h.outs.recv_timeout(Duration::from_secs(20)).unwrap();
    assert!(h.engine.is_playing("a"));
    until("not ready", || h.engine.state("a").ready);
    let rest = h.pull(FRAMES as usize - first);
    // it comes back over 8 ms
    let quiet = 400;
    assert_eq!(song(&rest[quiet..], first + quiet), rest.len() - quiet, "every sample of the rest");
    assert_eq!(h.seen(), [Event::Play { voice: "a".into() }]);
}

#[test]
fn an_output_is_not_closed_while_a_song_loads() {
    let disk = Disk::new(Some(true));
    let h = playing_until_rest(&disk, Duration::from_millis(100));
    disk.falls_asleep();
    h.engine.load_nowait("b", &h.file);
    h.engine.unload("a");
    sleep(Duration::from_millis(400));
    assert!(h.output_is_open());
    disk.becomes(Some(true));
    until("it stays open", || !h.output_is_open());
    assert!(h.engine.is_loaded("b"));
}

#[test]
fn a_stop_before_an_unload_does_not_open_the_song_again() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("t.wav");
    write_song(&file);
    let opened = Arc::new(AtomicUsize::new(0));
    let count = opened.clone();
    let real = crate::ahead::real_files();
    let files: Files = Arc::new(move |path: &Path| {
        count.fetch_add(1, Ordering::SeqCst);
        real(path)
    });
    let out = Box::new(NullOutput::new(1.0));
    let (engine, _events) = Engine::with_files(out, Duration::MAX, Duration::MAX, files).unwrap();
    engine.load("a", &file).unwrap();
    engine.play("a");
    until("not ready", || engine.state("a").ready);
    let before = opened.load(Ordering::SeqCst);
    engine.stop("a");
    assert_eq!(engine.position("a"), 0.0);
    engine.unload("a");
    assert!(!engine.is_loaded("a"));
    // long enough for a thread that was started after all
    sleep(Duration::from_millis(300));
    assert_eq!(opened.load(Ordering::SeqCst), before);
}

/// An engine on pretended devices whose output is closed after a moment of quiet.
fn at_rest(dir: &Path) -> (Engine, Receiver<Event>, Arc<Devices>, Arc<crate::Meter>, PathBuf) {
    let file = dir.join("t.wav");
    write_song(&file);
    let out = NullOutput::new(1.0);
    let (devices, meter) = (out.devices(), out.meter());
    let files = crate::ahead::real_files();
    let rest_after = Duration::from_millis(100);
    let (engine, events) =
        Engine::with_files(Box::new(out), Duration::from_secs(2), rest_after, files).unwrap();
    engine.load("a", &file).unwrap();
    engine.seek("a", 2.0);
    sleep(Duration::from_millis(500));
    (engine, events, devices, meter, file)
}

fn quiet_events(events: &Receiver<Event>) -> Vec<Event> {
    let trouble = |e: &Event| {
        matches!(e, Event::DeviceLost { .. } | Event::PlayError { .. } | Event::Pause { .. })
    };
    events.try_iter().filter(trouble).collect()
}

#[test]
fn a_device_that_becomes_the_default_during_the_rest_gets_the_song() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, events, devices, meter, _) = at_rest(dir.path());
    devices.plug_in("headphones");
    sleep(Duration::from_millis(200));
    assert_eq!(devices.opened(), ["null"], "nothing opens it during the rest");
    assert_eq!(engine.position("a"), 2.0);
    engine.play("a");
    assert!(engine.is_playing("a"));
    until("no End", || !engine.is_playing("a"));
    assert_eq!(devices.opened(), ["null", "headphones"]);
    let heard = meter.active_seconds();
    assert!((heard - 1.0).abs() < 0.2, "{heard} s of the last second");
    assert_eq!(quiet_events(&events), []);
}

#[test]
fn a_song_loaded_during_the_rest_opens_the_output_with_play() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, events, devices, _, file) = at_rest(dir.path());
    engine.load("b", &file).unwrap();
    engine.seek("b", 2.5);
    sleep(Duration::from_millis(200));
    assert_eq!(devices.opened(), ["null"]);
    engine.play("b");
    assert!(engine.is_playing("b"));
    until("no End", || !engine.is_playing("b"));
    assert_eq!(devices.opened(), ["null", "null"]);
    assert_eq!(quiet_events(&events), []);
}

#[test]
fn a_song_still_loading_when_the_device_goes_waits_for_play_like_the_others() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("t.wav");
    write_song(&file);
    let disk = Disk::new(Some(true));
    let out = NullOutput::new(1.0);
    let devices = out.devices();
    devices.plug_in("headphones");
    let (engine, events) =
        Engine::with_files(Box::new(out), Duration::from_secs(2), Duration::MAX, disk.files()).unwrap();
    engine.load("a", &file).unwrap();
    engine.play("a");
    until("not ready", || engine.state("a").ready);
    disk.falls_asleep();
    engine.load_nowait("b", &file);
    engine.play("b");
    assert!(engine.is_playing("a"));
    devices.pull_out("headphones");
    let mut lost = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(20);
    while lost.len() < 2 {
        if let Event::DeviceLost { voice, at_play: false, .. } = events.recv_deadline(deadline).unwrap() {
            lost.push(voice);
        }
    }
    lost.sort();
    assert_eq!(lost, ["a", "b"]);
    disk.becomes(Some(true));
    until("not loaded", || engine.is_loaded("b"));
    assert!(!engine.is_playing("b"), "not over the speakers");
    assert_eq!(devices.opened(), ["headphones"]);
}

/// "b" is to play and still loads, on its own: the song before it was skipped. `rest`: the output
/// was closed before.
fn loading_alone(dir: &Path, disk: &Arc<Disk>, rest: bool) -> (Engine, Receiver<Event>, Arc<Devices>) {
    let file = dir.join("t.wav");
    write_song(&file);
    let out = NullOutput::new(1.0);
    let devices = out.devices();
    devices.plug_in("headphones");
    let rest_after = if rest { Duration::from_millis(50) } else { Duration::MAX };
    let (engine, events) =
        Engine::with_files(Box::new(out), Duration::from_secs(2), rest_after, disk.files()).unwrap();
    engine.load("a", &file).unwrap();
    if rest {
        sleep(Duration::from_millis(400));
    } else {
        engine.play("a");
        until("not ready", || engine.state("a").ready);
    }
    disk.falls_asleep();
    engine.load_nowait("b", &file);
    engine.play("b");
    engine.unload("a");
    assert!(!engine.is_playing("b"));
    (engine, events, devices)
}

fn lost(events: &Receiver<Event>) -> (String, bool) {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        match events.recv_deadline(deadline).expect("nobody says that the device is gone") {
            Event::DeviceLost { voice, at_play, .. } => return (voice, at_play),
            Event::Play { voice } if voice == "b" => panic!("it plays"),
            _ => {}
        }
    }
}

#[test]
fn a_song_loading_on_its_own_is_told_that_the_device_is_gone() {
    for tells in [true, false] {
        let dir = tempfile::tempdir().unwrap();
        let disk = Disk::new(Some(true));
        let (engine, events, devices) = loading_alone(dir.path(), &disk, false);
        if tells {
            devices.pull_out("headphones");
        } else {
            devices.pull_out_without_a_word("headphones");
        }
        assert_eq!(lost(&events), ("b".into(), false));
        disk.becomes(Some(true));
        until("not loaded", || engine.is_loaded("b"));
        sleep(Duration::from_millis(300));
        assert!(!engine.is_playing("b"), "not over the speakers");
        assert_eq!(devices.opened(), ["headphones"]);
        engine.play("b");
        assert!(engine.is_playing("b"), "Play goes on over the speakers");
    }
}

#[test]
fn a_song_that_is_there_just_after_its_device_went_does_not_go_to_another() {
    let dir = tempfile::tempdir().unwrap();
    let disk = Disk::new(Some(true));
    let (engine, events, devices) = loading_alone(dir.path(), &disk, false);
    devices.pull_out_without_a_word("headphones");
    disk.becomes(Some(true));
    let deadline = Instant::now() + Duration::from_secs(20);
    while !matches!(events.recv_deadline(deadline).unwrap(), Event::DeviceLost { at_play: false, .. }) {}
    assert!(!engine.is_playing("b"));
    assert_eq!(devices.opened(), ["headphones"]);
}

#[test]
fn a_song_told_to_play_during_the_rest_belongs_to_the_device_of_that_moment() {
    let dir = tempfile::tempdir().unwrap();
    let disk = Disk::new(Some(true));
    let (engine, events, devices) = loading_alone(dir.path(), &disk, true);
    devices.pull_out("headphones");
    assert_eq!(lost(&events), ("b".into(), false));
    disk.becomes(Some(true));
    until("not loaded", || engine.is_loaded("b"));
    sleep(Duration::from_millis(300));
    assert!(!engine.is_playing("b"));
    assert!(!devices.opened().contains(&"null".to_string()), "{:?}", devices.opened());
}

#[test]
fn a_device_that_went_before_play_was_pressed_is_no_loss_for_a_song_that_loads() {
    let dir = tempfile::tempdir().unwrap();
    let disk = Disk::new(Some(true));
    let (engine, events, devices) = loading_alone(dir.path(), &disk, false);
    engine.pause("b");
    assert!(!engine.is_playing("b"));
    devices.pull_out_without_a_word("headphones");
    engine.play("b");
    disk.becomes(Some(true));
    until("it does not play", || engine.is_playing("b"));
    until("no End", || !engine.is_playing("b"));
    assert_eq!(devices.opened(), ["headphones", "null"]);
    let trouble = |e: &Event| matches!(e, Event::DeviceLost { .. } | Event::PlayError { .. });
    assert!(!events.try_iter().any(|e| trouble(&e)));
}

#[test]
fn another_device_pulled_out_changes_nothing_for_a_song_that_loads() {
    let dir = tempfile::tempdir().unwrap();
    let disk = Disk::new(Some(true));
    let (engine, events, devices) = loading_alone(dir.path(), &disk, false);
    devices.pull_out("null");
    sleep(Duration::from_millis(700));
    disk.becomes(Some(true));
    until("it does not play", || engine.is_playing("b"));
    until("no End", || !engine.is_playing("b"));
    assert_eq!(devices.opened(), ["headphones"]);
    assert!(!events.try_iter().any(|e| matches!(e, Event::DeviceLost { .. })));
}
