//! Sound devices that come, go, refuse and stand still. All of them are pretended.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use aurora_audio::{
    AudioError, DeviceWatch, Devices, Engine, ErrorSink, Event, Gains, Meter, NullOutput, OpenOutput, Output,
    Reason,
};
use crossbeam_channel::{Receiver, RecvTimeoutError};
use std::path::PathBuf;
use std::sync::Arc;
use std::thread::sleep;
use std::time::{Duration, Instant};

/// Three seconds of a tone.
fn tone() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/seek_3s.flac")
}

const PATIENCE: Duration = Duration::from_secs(2);

struct H {
    engine: Engine,
    rx: Receiver<Event>,
    meter: Arc<Meter>,
    devices: Arc<Devices>,
}

/// An engine in real time; `before` sets the devices up before it starts.
fn start(patience: Duration, before: impl Fn(&Devices)) -> H {
    let out = NullOutput::new(1.0);
    let (meter, devices) = (out.meter(), out.devices());
    before(&devices);
    let (engine, rx) = Engine::with_patience(Box::new(out), patience).unwrap();
    H { engine, rx, meter, devices }
}

fn playing(patience: Duration, before: impl Fn(&Devices)) -> H {
    let h = start(patience, before);
    h.engine.load("a", &tone()).unwrap();
    h.engine.play("a");
    sleep(Duration::from_millis(500));
    assert!(h.engine.is_playing("a"));
    h
}

fn is_end(e: &Event) -> bool {
    matches!(e, Event::End { .. })
}

fn is_lost(e: &Event) -> bool {
    matches!(e, Event::DeviceLost { .. })
}

impl H {
    /// The events up to the first that is `last`, without the clock.
    fn until(&self, last: impl Fn(&Event) -> bool) -> Vec<Event> {
        let deadline = Instant::now() + Duration::from_secs(20);
        let mut seen = Vec::new();
        while let Some(left) = deadline.checked_duration_since(Instant::now()) {
            match self.rx.recv_timeout(left) {
                Ok(Event::Position { .. }) => {}
                Ok(e) => {
                    let done = last(&e);
                    seen.push(e);
                    if done {
                        return seen;
                    }
                }
                Err(_) => break,
            }
        }
        panic!("it never came: {seen:?}");
    }

    /// Plays to the end, and nobody hears of any trouble.
    fn ends_undisturbed(&self) {
        let seen = self.until(is_end);
        let calm = |e: &Event| {
            matches!(
                e,
                Event::Load { .. } | Event::Play { .. } | Event::Buffering { .. } | Event::End { .. }
            )
        };
        assert!(seen.iter().all(calm), "{seen:?}");
    }

    /// Every second of the song is heard once.
    fn heard(&self, secs: f64) {
        let heard = self.meter.active_seconds();
        assert!((heard - secs).abs() < 0.2, "{heard} s of {secs} s");
    }

    fn opens(&self, devices: &[&str]) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while self.devices.opened() != devices {
            assert!(Instant::now() < deadline, "{:?}", self.devices.opened());
            sleep(Duration::from_millis(5));
        }
    }
}

#[test]
fn a_new_default_device_takes_over_at_the_same_place() {
    let h = playing(PATIENCE, |_| {});
    h.devices.plug_in("headphones");
    let since = Instant::now();
    h.opens(&["null", "headphones"]);
    assert!(since.elapsed() < Duration::from_secs(2), "{:?}", since.elapsed());
    h.ends_undisturbed();
    h.heard(3.0);
}

#[test]
fn every_voice_goes_to_the_new_device() {
    let h = playing(PATIENCE, |_| {});
    h.engine.load("b", &tone()).unwrap();
    h.engine.seek("b", 1.0);
    h.engine.play("b");
    h.devices.plug_in("headphones");
    h.opens(&["null", "headphones"]);
    let seen = [h.until(is_end), h.until(is_end)].concat();
    assert!(!seen.iter().any(|e| is_lost(e) || matches!(e, Event::PlayError { .. })), "{seen:?}");
}

#[test]
fn the_equalizer_stays_set_on_the_new_device() {
    let h = playing(PATIENCE, |_| {});
    let before = h.meter.peak();
    let gains: Gains = [-12.0, -12.0, -12.0, -12.0, -12.0, -12.0, -12.0, 0.0, 0.0, 0.0];
    h.engine.set_equalizer(Some(gains));
    h.devices.plug_in("headphones");
    h.opens(&["null", "headphones"]);
    sleep(Duration::from_millis(300));
    h.meter.reset();
    sleep(Duration::from_millis(300));
    let after = h.meter.peak();
    assert!(after > 0.0 && after < before * 0.7, "{after} after {before}");
}

#[test]
fn when_the_device_is_gone_the_song_waits_at_its_place_for_play() {
    let h = playing(PATIENCE, |d| d.plug_in("headphones"));
    h.devices.pull_out("headphones");
    let seen = h.until(is_lost);
    assert!(
        matches!(seen.last(), Some(Event::DeviceLost { voice, at_play: false, .. }) if voice == "a"),
        "{seen:?}"
    );
    assert!(!h.engine.is_playing("a"));
    let place = h.engine.position("a");
    // the sound goes down over a few milliseconds
    sleep(Duration::from_millis(50));
    let heard = h.meter.active_seconds();
    assert!((place - heard).abs() < 0.1, "at {place} after {heard} s of sound");

    sleep(Duration::from_millis(700));
    assert_eq!(h.engine.position("a"), place, "the clock stands");
    assert_eq!(h.meter.active_seconds(), heard, "nothing sounds");
    assert_eq!(h.rx.try_iter().count(), 0, "neither a skip nor an end");

    h.engine.play("a");
    h.ends_undisturbed();
    h.opens(&["headphones", "null"]);
    h.heard(3.0);
}

#[test]
fn a_device_that_goes_without_a_word_is_noticed_too() {
    let h = playing(PATIENCE, |d| d.plug_in("headphones"));
    h.devices.pull_out_without_a_word("headphones");
    let since = Instant::now();
    h.until(is_lost);
    assert!(since.elapsed() < Duration::from_secs(2), "{:?}", since.elapsed());
    assert!(!h.engine.is_playing("a"));
    h.engine.play("a");
    h.ends_undisturbed();
    h.heard(3.0);
}

#[test]
fn without_any_device_play_says_so_until_there_is_one() {
    let h = playing(Duration::from_millis(400), |_| {});
    h.devices.pull_out("null");
    h.until(is_lost);

    h.engine.play("a");
    let seen = h.until(is_lost);
    assert!(matches!(&seen[..], [Event::DeviceLost { at_play: true, .. }]), "{seen:?}");
    assert!(!h.engine.is_playing("a"));

    h.devices.plug_in("speakers");
    h.engine.play("a");
    h.ends_undisturbed();
    h.heard(3.0);
}

#[test]
fn a_song_loaded_without_a_device_plays_once_there_is_one() {
    let h = start(PATIENCE, |d| d.pull_out("null"));
    assert_eq!(h.engine.output_name(), "none");
    assert!((h.engine.load("a", &tone()).unwrap() - 3.0).abs() < 0.05);
    h.engine.seek("a", 1.0);
    assert_eq!(h.engine.position("a"), 1.0);
    h.devices.plug_in("speakers");
    h.engine.play("a");
    h.ends_undisturbed();
    h.heard(2.0);
}

#[test]
fn a_stream_that_breaks_off_goes_on_by_itself() {
    let h = playing(PATIENCE, |_| {});
    h.devices.break_off();
    h.opens(&["null", "null"]);
    h.ends_undisturbed();
    h.heard(3.0);
}

#[test]
fn a_stream_that_keeps_breaking_off_is_given_up() {
    let h = playing(PATIENCE, |_| {});
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        assert!(Instant::now() < deadline, "{:?}", h.devices.opened());
        h.devices.break_off();
        sleep(Duration::from_millis(50));
        if h.rx.try_iter().any(|e| is_lost(&e)) {
            break;
        }
    }
    assert!(h.devices.opened().len() <= 5, "{:?}", h.devices.opened());
    h.engine.play("a");
    h.ends_undisturbed();
}

#[test]
fn a_device_that_stands_still_is_opened_again_and_then_given_up() {
    let h = playing(Duration::from_millis(400), |_| {});
    h.devices.hold(true);
    h.until(is_lost);
    h.opens(&["null", "null"]);
    h.devices.hold(false);
    h.engine.play("a");
    h.ends_undisturbed();
    h.heard(3.0);
}

#[test]
fn a_device_that_refuses_is_an_error_not_silence() {
    let h = start(PATIENCE, |d| d.refuse(true));
    h.engine.load("a", &tone()).unwrap();
    h.engine.play("a");
    let seen = h.until(|e| matches!(e, Event::PlayError { .. }));
    assert!(
        matches!(seen.last(), Some(Event::PlayError { reason: Reason::Device, .. })),
        "{seen:?}"
    );
    assert!(!h.engine.is_playing("a"));
    h.devices.refuse(false);
    h.engine.play("a");
    h.ends_undisturbed();
    h.heard(3.0);
}

#[test]
fn a_new_default_device_that_refuses_leaves_the_song_where_it_is() {
    let h = playing(PATIENCE, |_| {});
    h.devices.refuse(true);
    h.devices.plug_in("broken");
    h.ends_undisturbed();
    h.opens(&["null"]);
    h.heard(3.0);
}

#[test]
fn a_paused_song_keeps_its_place_while_devices_change() {
    let h = playing(PATIENCE, |d| d.plug_in("headphones"));
    h.engine.pause("a");
    let place = h.engine.position("a");
    h.devices.pull_out("headphones");
    sleep(Duration::from_millis(300));
    assert!((h.engine.position("a") - place).abs() < 0.05);
    let seen: Vec<Event> = h.rx.try_iter().filter(|e| !matches!(e, Event::Position { .. })).collect();
    assert!(matches!(seen.last(), Some(Event::Pause { .. })), "nothing after the pause: {seen:?}");
    h.engine.play("a");
    h.ends_undisturbed();
    h.opens(&["headphones", "null"]);
    h.heard(3.0);
}

/// "a" at its first second, told to play while no output can be opened.
fn waiting_at_play(before: impl Fn(&Devices)) -> H {
    let h = start(PATIENCE, before);
    h.engine.load("a", &tone()).unwrap();
    h.engine.seek("a", 1.0);
    h.engine.play("a");
    sleep(Duration::from_millis(300));
    let seen: Vec<Event> = h.rx.try_iter().collect();
    let told = |e: &Event| is_lost(e) || matches!(e, Event::PlayError { .. } | Event::Play { .. });
    assert!(!seen.iter().any(told), "{seen:?}");
    h
}

#[test]
fn play_waits_a_moment_for_a_device_that_does_not_open() {
    let h = waiting_at_play(|d| d.refuse(true));
    h.devices.refuse(false);
    h.ends_undisturbed();
    h.opens(&["null"]);
    h.heard(2.0);
}

#[test]
fn play_waits_a_moment_for_any_device() {
    let h = waiting_at_play(|d| d.pull_out("null"));
    h.devices.plug_in("headphones");
    let seen = h.until(is_end);
    let plays = seen.iter().filter(|e| matches!(e, Event::Play { .. })).count();
    assert_eq!(plays, 1, "{seen:?}");
    h.heard(2.0);
}

#[test]
fn a_song_that_waits_at_play_can_be_put_elsewhere() {
    let h = waiting_at_play(|d| d.refuse(true));
    h.engine.seek("a", 2.0);
    assert_eq!(h.engine.position("a"), 2.0);
    h.devices.refuse(false);
    h.ends_undisturbed();
    h.heard(1.0);
}

#[test]
fn pause_stop_and_unload_end_the_wait_at_play() {
    let acts: [fn(&Engine); 3] = [|e| e.pause("a"), |e| e.stop("a"), |e| e.unload("a")];
    for act in acts {
        let h = waiting_at_play(|d| d.refuse(true));
        act(&h.engine);
        assert!(!h.engine.is_playing("a"));
        h.devices.refuse(false);
        sleep(PATIENCE);
        let seen: Vec<Event> = h.rx.try_iter().collect();
        let calm = |e: &Event| matches!(e, Event::Pause { .. } | Event::Position { .. });
        assert!(seen.iter().all(calm), "{seen:?}");
        h.opens(&[]);
    }
}

#[test]
fn a_device_that_goes_during_the_wait_at_play_is_a_loss_not_another_device() {
    let h = waiting_at_play(|d| {
        d.plug_in("headphones");
        d.refuse(true);
    });
    h.devices.pull_out("headphones");
    h.devices.refuse(false);
    let seen = h.until(is_lost);
    assert!(matches!(&seen[..], [Event::DeviceLost { at_play: false, .. }]), "{seen:?}");
    assert!(!h.engine.is_playing("a"));
    h.opens(&[]);
}

/// Opens, but takes the engine's thread down when Play asks for the device.
struct Fatal(NullOutput);

impl Output for Fatal {
    fn default_device(&self) -> Option<String> {
        panic!("pretended crash")
    }

    fn open(&self, errors: ErrorSink) -> Result<OpenOutput, AudioError> {
        self.0.open(errors)
    }
}

#[test]
fn an_engine_whose_thread_died_is_noticed() {
    let (engine, rx) = Engine::new(Box::new(Fatal(NullOutput::new(1.0)))).unwrap();
    engine.load("a", &tone()).unwrap();
    assert!(!engine.is_over());
    engine.play("a");
    let deadline = Instant::now() + Duration::from_secs(10);
    let gone = loop {
        match rx.recv_deadline(deadline) {
            Ok(_) => {}
            Err(e) => break e,
        }
    };
    assert_eq!(gone, RecvTimeoutError::Disconnected, "its events end");
    while !engine.is_over() {
        assert!(Instant::now() < deadline);
        sleep(Duration::from_millis(5));
    }
    assert!(matches!(engine.load("a", &tone()), Err(AudioError::Closed)));
}

fn watched() -> (DeviceWatch, Arc<Devices>) {
    let out = NullOutput::new(1.0);
    let devices = out.devices();
    devices.plug_in("headphones");
    (DeviceWatch::new(Arc::new(out)), devices)
}

#[test]
fn a_watch_tells_once_that_the_device_is_gone() {
    let (mut watch, devices) = watched();
    assert!(!watch.is_lost());
    devices.pull_out("headphones");
    assert!(watch.is_lost());
    assert!(!watch.is_lost(), "once");
    devices.pull_out("null");
    assert!(watch.is_lost(), "the last one");
    devices.plug_in("headphones");
    assert!(!watch.is_lost(), "a new one is no loss");
}

#[test]
fn a_watch_is_silent_when_the_user_chooses_another_device() {
    let (mut watch, devices) = watched();
    devices.choose("null");
    assert!(!watch.is_lost());
    sleep(Duration::from_millis(1100));
    assert!(!watch.is_lost());
    devices.pull_out("headphones");
    assert!(!watch.is_lost(), "nothing was heard there any more");
}

#[test]
fn a_watch_notices_a_device_that_goes_a_moment_after_it_was_the_default() {
    let (mut watch, devices) = watched();
    devices.choose("null");
    assert!(!watch.is_lost());
    devices.pull_out("headphones");
    assert!(watch.is_lost());
}
