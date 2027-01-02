#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use aurora_audio::{Engine, Event, Meter, NullOutput, Reason};
use crossbeam_channel::Receiver;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

struct H {
    engine: Engine,
    rx: Receiver<Event>,
    meter: Arc<Meter>,
}

fn harness(speed: f64) -> H {
    let out = NullOutput::new(speed);
    let meter = out.meter();
    let (engine, rx) = Engine::new(Box::new(out)).unwrap();
    H { engine, rx, meter }
}

/// Fast enough that a 1 s file ends in ~20 ms of wall time.
const FAST: f64 = 50.0;
const REAL: f64 = 1.0;

impl H {
    /// First event matching `pred` within `secs`, skipping everything before it.
    fn wait(&self, secs: f64, pred: impl Fn(&Event) -> bool) -> Option<Event> {
        let deadline = Instant::now() + Duration::from_secs_f64(secs);
        while let Some(left) = deadline.checked_duration_since(Instant::now()) {
            match self.rx.recv_timeout(left) {
                Ok(e) if pred(&e) => return Some(e),
                Ok(_) => {}
                Err(_) => return None,
            }
        }
        None
    }

    /// Every non-position event arriving within `secs`.
    fn collect(&self, secs: f64) -> Vec<Event> {
        let deadline = Instant::now() + Duration::from_secs_f64(secs);
        let mut out = Vec::new();
        while let Some(left) = deadline.checked_duration_since(Instant::now()) {
            match self.rx.recv_timeout(left) {
                Ok(Event::Position { .. }) => {}
                Ok(e) => out.push(e),
                Err(_) => break,
            }
        }
        out
    }

    fn ends(&self, id: &str, secs: f64) -> usize {
        self.collect(secs)
            .iter()
            .filter(|e| matches!(e, Event::End { voice } if voice == id))
            .count()
    }
}

fn is_end(id: &'static str) -> impl Fn(&Event) -> bool {
    move |e| matches!(e, Event::End { voice } if voice == id)
}

// ---------------------------------------------------------------- load

#[test]
fn load_reports_duration_and_emits_buffering_then_load() {
    let h = harness(FAST);
    let d = h.engine.load("a", &fixture("tone_16_44.flac")).unwrap();
    assert!((d - 1.0).abs() < 0.05);
    let evs = h.collect(0.1);
    assert_eq!(
        evs,
        vec![
            Event::Buffering {
                voice: "a".into(),
                buffering: true
            },
            Event::Load {
                voice: "a".into(),
                duration: d
            },
        ]
    );
    assert!(h.engine.is_loaded("a"));
    assert_eq!(h.engine.duration("a"), d);
}

#[test]
fn every_decodable_format_loads_plays_and_ends() {
    for name in [
        "tone_16_44.flac",
        "tone_24_96.flac",
        "tone_24_192.flac",
        "tone.mp3",
        "tone.ogg",
        "tone.opus",
        "tone.m4a",
        "tone_alac.m4a",
        "tone.wav",
    ] {
        let h = harness(FAST);
        let d = h
            .engine
            .load("a", &fixture(name))
            .unwrap_or_else(|e| panic!("{name}: {e}"));
        assert!(d > 0.0 && (d - 1.0).abs() < 0.05, "{name}: {d}");
        h.engine.play("a");
        assert!(h.wait(10.0, is_end("a")).is_some(), "{name}: no End");
        let heard = h.meter.active_seconds();
        assert!(
            heard > 0.8 && heard < 1.2,
            "{name}: {heard}s of audio reached the mixer"
        );
    }
}

#[test]
fn opus_seek_lands_within_50ms_measured_from_decoded_audio() {
    let h = harness(FAST);
    h.engine.load("a", &fixture("step_3s.opus")).unwrap();
    for (target, expect) in [(2.5, 0.5), (2.1, 0.9), (0.5, 1.0), (2.8, 0.2)] {
        let heard = heard_after_seek(&h, target);
        assert!((heard - expect).abs() <= 0.05, "seek {target}: heard {heard}, want {expect}");
        let p = h.engine.position("a");
        assert!((p - 3.0).abs() <= 0.05, "{p}");
    }
    assert_eq!(h.ends("a", 0.2), 0, "no second End");
}

#[test]
fn missing_and_disallowed_paths_are_load_errors() {
    let h = harness(FAST);
    assert!(h.engine.load("a", &fixture("nope.flac")).is_err());
    let d = tempfile::tempdir().unwrap();
    let txt = d.path().join("x.txt");
    std::fs::write(&txt, b"hi").unwrap();
    assert!(h.engine.load("a", &txt).is_err());
}

#[test]
fn commands_right_after_load_are_applied_when_load_completes() {
    let h = harness(FAST);
    h.engine.load_nowait("a", &fixture("seek_3s.flac"));
    h.engine.set_volume("a", 0.25);
    h.engine.seek("a", 2.0);
    h.engine.play("a");
    // up to the end of the song, however long the machine takes for it
    let mut evs = Vec::new();
    while !evs.iter().any(is_end("a")) {
        let next = h.wait(10.0, |_| true);
        assert!(next.is_some(), "no end: {evs:?}");
        evs.extend(next);
    }
    // Order: load completes before the queued play takes effect.
    let load = evs
        .iter()
        .position(|e| matches!(e, Event::Load { .. }))
        .expect("load event");
    let play = evs
        .iter()
        .position(|e| matches!(e, Event::Play { .. }))
        .expect("play event");
    assert!(load < play, "{evs:?}");
    assert!((h.engine.volume("a") - 0.25).abs() < 1e-6);
    // It played from the seek position (1 s left), at the queued volume.
    assert!(
        (h.meter.active_seconds() - 1.0).abs() < 0.1,
        "{}",
        h.meter.active_seconds()
    );
    assert!(
        h.meter.peak() <= 0.25 * 0.2,
        "volume applied: peak {}",
        h.meter.peak()
    );
}

#[test]
fn reload_on_same_voice_replaces_the_source() {
    let h = harness(FAST);
    h.engine.load("a", &fixture("seek_3s.flac")).unwrap();
    let d = h.engine.load("a", &fixture("tone_16_44.flac")).unwrap();
    assert!((d - 1.0).abs() < 0.05);
    assert_eq!(h.engine.duration("a"), d);
}

// ------------------------------------------------------------ transport

#[test]
fn play_emits_buffering_false_then_play_and_position_events_flow() {
    let h = harness(REAL);
    h.engine.load("a", &fixture("seek_3s.flac")).unwrap();
    h.engine.play("a");
    let evs = h.collect(0.35);
    let seq: Vec<_> = evs
        .iter()
        .filter(|e| !matches!(e, Event::Position { .. }))
        .collect();
    assert!(
        matches!(
            seq[seq.len() - 2],
            Event::Buffering {
                buffering: false,
                ..
            }
        ),
        "{evs:?}"
    );
    assert!(matches!(seq[seq.len() - 1], Event::Play { .. }), "{evs:?}");
    assert!(h.engine.is_playing("a"));
    let p = h.engine.position("a");
    assert!(p > 0.1 && p < 0.6, "position after ~0.35s real time: {p}");
    // Position events at roughly 10 Hz while playing.
    let mut n = 0;
    let t0 = Instant::now();
    while t0.elapsed() < Duration::from_millis(500) {
        if let Ok(Event::Position { secs, .. }) = h.rx.recv_timeout(Duration::from_millis(50)) {
            assert!(secs > 0.0);
            n += 1;
        }
    }
    assert!((3..=8).contains(&n), "{n} position events in 0.5 s");
}

#[test]
fn pause_holds_position_and_emits_pause_once() {
    let h = harness(REAL);
    h.engine.load("a", &fixture("seek_3s.flac")).unwrap();
    h.engine.play("a");
    std::thread::sleep(Duration::from_millis(300));
    h.engine.pause("a");
    h.engine.pause("a");
    let p1 = h.engine.position("a");
    std::thread::sleep(Duration::from_millis(300));
    let p2 = h.engine.position("a");
    assert!((p1 - p2).abs() < 0.02, "{p1} vs {p2}");
    assert!(p1 > 0.1);
    let pauses = h
        .collect(0.05)
        .iter()
        .filter(|e| matches!(e, Event::Pause { .. }))
        .count();
    assert_eq!(pauses, 1);
    assert!(!h.engine.is_playing("a"));
    h.engine.play("a");
    std::thread::sleep(Duration::from_millis(200));
    assert!(
        h.engine.position("a") > p2 + 0.1,
        "resumes from where it paused"
    );
}

#[test]
fn stop_resets_position_and_no_end_follows() {
    let h = harness(REAL);
    h.engine.load("a", &fixture("tone_16_44.flac")).unwrap();
    h.engine.play("a");
    std::thread::sleep(Duration::from_millis(150));
    h.engine.stop("a");
    assert_eq!(h.engine.position("a"), 0.0);
    assert!(!h.engine.is_playing("a"));
    assert_eq!(h.ends("a", 1.4), 0, "the 1 s file would have ended by now");
}

#[test]
fn pause_prevents_end() {
    let h = harness(REAL);
    h.engine.load("a", &fixture("tone_16_44.flac")).unwrap();
    h.engine.play("a");
    std::thread::sleep(Duration::from_millis(150));
    h.engine.pause("a");
    assert_eq!(h.ends("a", 1.4), 0);
}

#[test]
fn unload_prevents_end_and_is_idempotent() {
    let h = harness(REAL);
    h.engine.load("a", &fixture("tone_16_44.flac")).unwrap();
    h.engine.play("a");
    std::thread::sleep(Duration::from_millis(150));
    h.engine.unload("a");
    h.engine.unload("a");
    h.engine.unload("never-existed");
    assert_eq!(h.ends("a", 1.4), 0);
    assert!(!h.engine.is_loaded("a"));
    assert_eq!(h.engine.position("a"), 0.0);
    assert_eq!(h.engine.duration("a"), 0.0);
}

#[test]
fn commands_on_unknown_voice_are_harmless() {
    let h = harness(FAST);
    h.engine.pause("x");
    h.engine.stop("x");
    h.engine.seek("x", 5.0);
    h.engine.unload("x");
    assert_eq!(h.engine.position("x"), 0.0);
    assert!(!h.engine.is_playing("x"));
    assert!(h.collect(0.05).is_empty());
}

#[test]
fn play_without_a_song_answers_with_an_error() {
    let h = harness(FAST);
    h.engine.set_volume("known", 0.5);
    for id in ["unknown", "known"] {
        h.engine.play(id);
        let evs = h.collect(0.05);
        assert!(
            matches!(&evs[..], [Event::PlayError { voice, reason: Reason::Engine, .. }] if voice == id),
            "{evs:?}"
        );
        assert!(!h.engine.is_playing(id));
    }
}

#[test]
fn play_after_a_failed_load_adds_nothing_to_its_error() {
    let h = harness(FAST);
    assert!(h.engine.load("a", &fixture("not_there.flac")).is_err());
    let failed = |e: &Event| matches!(e, Event::LoadError { reason: Reason::File, .. });
    assert!(h.wait(5.0, failed).is_some());
    h.engine.play("a");
    let evs = h.collect(0.05);
    assert!(evs.iter().all(|e| matches!(e, Event::Buffering { .. })), "{evs:?}");
}

#[test]
fn end_fires_exactly_once_on_natural_end() {
    let h = harness(FAST);
    h.engine.load("a", &fixture("tone_16_44.flac")).unwrap();
    h.engine.play("a");
    assert!(h.wait(5.0, is_end("a")).is_some());
    assert!(!h.engine.is_playing("a"));
    assert!((h.engine.position("a") - 1.0).abs() < 0.05);
    assert_eq!(h.ends("a", 0.4), 0, "no second End");
}

#[test]
fn replay_after_end_plays_again_from_zero_without_reload() {
    let h = harness(FAST);
    h.engine.load("a", &fixture("tone_16_44.flac")).unwrap();
    h.engine.play("a");
    assert!(h.wait(5.0, is_end("a")).is_some());
    h.meter.reset();
    h.engine.play("a");
    assert!(h.wait(5.0, |e| matches!(e, Event::Play { .. })).is_some());
    assert!(h.wait(5.0, is_end("a")).is_some(), "second End");
    assert!(
        (h.meter.active_seconds() - 1.0).abs() < 0.1,
        "{}",
        h.meter.active_seconds()
    );
    assert!(h.engine.is_loaded("a"));
}

#[test]
fn seek_after_end_then_play_resumes_from_there() {
    let h = harness(FAST);
    h.engine.load("a", &fixture("seek_3s.flac")).unwrap();
    h.engine.seek("a", 2.5);
    h.engine.play("a");
    assert!(h.wait(5.0, is_end("a")).is_some());
    h.engine.seek("a", 1.0);
    assert!((h.engine.position("a") - 1.0).abs() < 0.05);
    h.meter.reset();
    h.engine.play("a");
    assert!(h.wait(5.0, is_end("a")).is_some());
    assert!(
        (h.meter.active_seconds() - 2.0).abs() < 0.1,
        "{}",
        h.meter.active_seconds()
    );
}

// -------------------------------------------------------------- volume

#[test]
fn volume_set_before_load_is_applied_after_load() {
    let h = harness(FAST);
    h.engine.set_volume("a", 0.5);
    assert!((h.engine.volume("a") - 0.5).abs() < 1e-6);
    h.engine.load("a", &fixture("tone_16_44.flac")).unwrap();
    assert!((h.engine.volume("a") - 0.5).abs() < 1e-6);
    h.engine.play("a");
    assert!(h.wait(5.0, is_end("a")).is_some());
    let half = h.meter.peak();

    let h2 = harness(FAST);
    h2.engine.load("a", &fixture("tone_16_44.flac")).unwrap();
    h2.engine.play("a");
    assert!(h2.wait(5.0, is_end("a")).is_some());
    let full = h2.meter.peak();
    assert!(full > 0.05, "fixture should be audible at volume 1: {full}");
    assert!((half / full - 0.5).abs() < 0.05, "{half} vs {full}");
}

#[test]
fn volume_zero_is_silent() {
    let h = harness(FAST);
    h.engine.set_volume("a", 0.0);
    h.engine.load("a", &fixture("tone_16_44.flac")).unwrap();
    h.engine.play("a");
    assert!(h.wait(5.0, is_end("a")).is_some());
    assert_eq!(h.meter.peak(), 0.0);
}

#[test]
fn volume_reflects_in_flight_fade() {
    let h = harness(REAL);
    h.engine.load("a", &fixture("seek_3s.flac")).unwrap();
    h.engine.fade("a", 0.0, 1.0, 1000);
    std::thread::sleep(Duration::from_millis(400));
    let v = h.engine.volume("a");
    assert!(v > 0.25 && v < 0.6, "mid-fade volume {v}");
    let v2 = h.engine.volume("a");
    assert!(v2 >= v, "monotonic ramp");
    std::thread::sleep(Duration::from_millis(800));
    assert_eq!(h.engine.volume("a"), 1.0);
}

#[test]
fn set_volume_during_fade_wins() {
    let h = harness(REAL);
    h.engine.load("a", &fixture("seek_3s.flac")).unwrap();
    h.engine.fade("a", 0.0, 1.0, 600);
    std::thread::sleep(Duration::from_millis(100));
    h.engine.set_volume("a", 0.3);
    std::thread::sleep(Duration::from_millis(800));
    assert!(
        (h.engine.volume("a") - 0.3).abs() < 1e-6,
        "fade must not resume"
    );
}

#[test]
fn new_fade_replaces_running_fade() {
    let h = harness(REAL);
    h.engine.load("a", &fixture("seek_3s.flac")).unwrap();
    h.engine.fade("a", 0.0, 1.0, 5000);
    std::thread::sleep(Duration::from_millis(100));
    h.engine.fade("a", 0.8, 0.2, 300);
    std::thread::sleep(Duration::from_millis(600));
    assert!((h.engine.volume("a") - 0.2).abs() < 1e-6);
}

#[test]
fn pause_snaps_fade_to_target() {
    let h = harness(REAL);
    h.engine.load("a", &fixture("seek_3s.flac")).unwrap();
    h.engine.play("a");
    h.engine.fade("a", 1.0, 0.0, 5000);
    std::thread::sleep(Duration::from_millis(100));
    h.engine.pause("a");
    assert_eq!(h.engine.volume("a"), 0.0);
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(h.engine.volume("a"), 0.0, "no fade left running");
}

#[test]
fn zero_length_fade_is_a_set() {
    let h = harness(FAST);
    h.engine.fade("a", 1.0, 0.4, 0);
    assert!((h.engine.volume("a") - 0.4).abs() < 1e-6);
}

// ---------------------------------------------------------------- seek

#[test]
fn seek_lands_where_decoding_resumes() {
    let h = harness(FAST);
    h.engine.load("a", &fixture("seek_3s.flac")).unwrap();
    h.engine.seek("a", 2.0);
    h.engine.play("a");
    assert!(h.wait(5.0, is_end("a")).is_some());
    let heard = h.meter.active_seconds();
    assert!(
        (heard - 1.0).abs() <= 0.05,
        "heard {heard}s after seeking to 2.0 of 3.0"
    );
}

#[test]
fn a_seek_waits_for_nobody() {
    let out = NullOutput::new(0.0); // a device that fetches nothing
    let (engine, rx) = Engine::new(Box::new(out)).unwrap();
    engine.load("a", &fixture("seek_3s.flac")).unwrap();
    engine.play("a");
    let t0 = Instant::now();
    engine.seek("a", 1.0);
    assert_eq!(engine.position("a"), 1.0, "at once where it was told to go");
    assert!(t0.elapsed() < Duration::from_millis(500), "the control thread went on");
    settle(&engine, "a");
    assert_eq!(engine.position("a"), 1.0);
    assert!(engine.is_playing("a"));
    assert!(!rx.try_iter().any(|e| matches!(e, Event::PlayError { .. })));
}

/// Until the voice stands where it was told to, with sound for a moment.
fn settle(engine: &Engine, id: &str) {
    let deadline = Instant::now() + Duration::from_secs(60);
    while !engine.state(id).ready {
        assert!(Instant::now() < deadline, "still on its way");
        std::thread::sleep(Duration::from_millis(2));
    }
}

/// Three hours of silence: a frame of 32 kbit/s, again and again.
fn write_long_mp3(path: &std::path::Path) {
    const FRAME: usize = 104;
    const FRAMES: usize = 3 * 3600 * 44_100 / 1152;
    let mut frame = [0u8; FRAME];
    frame[..4].copy_from_slice(&[0xFF, 0xFB, 0x10, 0xC4]);
    std::fs::write(path, frame.repeat(FRAMES)).unwrap();
}

#[test]
fn a_long_seek_neither_stops_the_sound_nor_fails() {
    let dir = tempfile::tempdir().unwrap();
    let mix = dir.path().join("mix.mp3");
    write_long_mp3(&mix);
    let h = harness(REAL);
    let length = h.engine.load("mix", &mix).unwrap();
    assert!((length - 10_800.0).abs() < 120.0, "{length}");
    h.engine.load("tone", &fixture("seek_3s.flac")).unwrap();
    h.engine.play("mix");
    h.engine.play("tone");
    std::thread::sleep(Duration::from_millis(100));

    h.meter.reset();
    let start = Instant::now();
    h.engine.seek("mix", 10_000.0);
    assert!(h.engine.position("mix") >= 10_000.0);
    assert!(start.elapsed() < Duration::from_millis(500), "the control thread went on");
    // the tone lasts three seconds, the way there may take longer
    while !h.engine.state("mix").ready && start.elapsed() < Duration::from_millis(2_500) {
        std::thread::sleep(Duration::from_millis(5));
    }
    let took = start.elapsed().as_secs_f64();
    let heard = h.meter.active_seconds();
    assert!(heard > took * 0.5 - 0.05, "{heard} s of sound in the {took} s of the seek");
    settle(&h.engine, "mix");
    assert!(h.engine.is_playing("mix"));
    assert!((10_000.0..10_010.0).contains(&h.engine.position("mix")));
    assert!(!h.collect(0.05).iter().any(|e| matches!(e, Event::PlayError { .. })));
}

// ------------------------------------------------------- multiple voices

#[test]
fn two_voices_are_mixed_together() {
    // Pulled by hand, so that both start on the same frame.
    let peak = |voices: &[&str]| {
        let (tx, out) = crossbeam_channel::bounded(1);
        let (engine, events) = Engine::with_patience(Box::new(Hand(tx)), Duration::MAX).unwrap();
        let mut out = out.recv().unwrap();
        for id in voices {
            engine.load(id, &fixture("tone_16_44.flac")).unwrap();
        }
        for id in voices {
            engine.play(id);
            assert!(engine.is_playing(id));
        }
        let peak = pull(&engine, voices, &mut out, 1.5);
        let mut ended = Vec::new();
        while ended.len() < voices.len() {
            if let Event::End { voice } = events.recv_timeout(Duration::from_secs(5)).unwrap() {
                ended.push(voice);
            }
        }
        ended.sort();
        assert_eq!(ended, voices);
        peak
    };
    let (one, two) = (peak(&["a"]), peak(&["a", "b"]));
    assert!(
        two > one * 1.9,
        "mixed peak {two} should be twice the single {one}"
    );
}

#[test]
fn voices_are_independent() {
    let h = harness(REAL);
    h.engine.load("a", &fixture("seek_3s.flac")).unwrap();
    h.engine.load("b", &fixture("tone_16_44.flac")).unwrap();
    h.engine.set_volume("a", 0.2);
    h.engine.play("a");
    h.engine.play("b");
    std::thread::sleep(Duration::from_millis(200));
    h.engine.pause("b");
    assert!(h.engine.is_playing("a"));
    assert!(!h.engine.is_playing("b"));
    assert_eq!(h.engine.volume("b"), 1.0);
    assert!((h.engine.volume("a") - 0.2).abs() < 1e-6);
    h.engine.unload("b");
    assert!(h.engine.is_playing("a"), "unloading b leaves a alone");
}

/// Seconds of tone heard after seeking into `step_3s.flac` (2 s silence, then 1 s tone)
/// and playing to the end: measured from decoded audio, not from `position()`.
fn heard_after_seek(h: &H, target: f64) -> f64 {
    h.engine.seek("a", target);
    h.meter.reset();
    h.engine.play("a");
    assert!(h.wait(10.0, is_end("a")).is_some());
    h.meter.active_seconds()
}

#[test]
fn seek_lands_within_50ms_measured_from_decoded_audio() {
    let h = harness(FAST);
    h.engine.load("a", &fixture("step_3s.flac")).unwrap();
    for (target, expect) in [(2.5, 0.5), (2.1, 0.9), (0.5, 1.0), (2.8, 0.2)] {
        let heard = heard_after_seek(&h, target);
        assert!(
            (heard - expect).abs() <= 0.05,
            "seek {target}: heard {heard}, want {expect}"
        );
        let p = h.engine.position("a");
        assert!((p - 3.0).abs() <= 0.05, "{p}");
    }
}

#[test]
fn seek_during_playback_lands_in_decoded_audio() {
    let h = harness(5.0);
    h.engine.load("a", &fixture("step_3s.flac")).unwrap();
    h.engine.play("a");
    std::thread::sleep(Duration::from_millis(40)); // ~0.2 s of audio
    h.engine.seek("a", 2.4);
    h.meter.reset();
    assert!(h.wait(10.0, is_end("a")).is_some());
    let heard = h.meter.active_seconds();
    assert!((heard - 0.6).abs() <= 0.1, "{heard}");
}

#[test]
fn seek_is_clamped_to_the_file_without_errors() {
    let h = harness(FAST);
    h.engine.load("a", &fixture("seek_3s.flac")).unwrap();
    h.engine.seek("a", 99.0);
    assert!(h.engine.position("a") <= h.engine.duration("a") + 1e-9);
    h.engine.seek("a", -4.0);
    assert_eq!(h.engine.position("a"), 0.0);
    h.engine.seek("a", f64::NAN);
    assert_eq!(h.engine.position("a"), 0.0);
    let evs = h.collect(0.1);
    assert!(
        !evs.iter().any(|e| matches!(e, Event::PlayError { .. })),
        "{evs:?}"
    );
}

#[test]
fn fade_out_attenuates_the_mix_mid_ramp() {
    let h = harness(REAL);
    h.engine.load("a", &fixture("seek_3s.flac")).unwrap();
    h.engine.play("a");
    let began = Instant::now();
    h.engine.fade("a", 1.0, 0.0, 800);
    std::thread::sleep(Duration::from_millis(60));
    // a busy computer sleeps longer than asked
    let down = began.elapsed().as_secs_f32() / 0.8;
    h.meter.reset();
    std::thread::sleep(Duration::from_millis(100));
    let early = h.meter.peak();
    std::thread::sleep(Duration::from_millis(450));
    h.meter.reset();
    std::thread::sleep(Duration::from_millis(100));
    let late = h.meter.peak();
    assert!(
        early > 0.08 * (1.0 - down),
        "the level follows the ramp from its start: {early}, {down} of the way down"
    );
    assert!(
        late < early * 0.4,
        "end of the ramp is much quieter: {late} vs {early}"
    );
}

#[test]
fn play_after_stop_starts_from_zero() {
    let h = harness(5.0);
    h.engine.load("a", &fixture("step_3s.flac")).unwrap();
    h.engine.seek("a", 2.2);
    h.engine.play("a");
    std::thread::sleep(Duration::from_millis(40)); // ~0.2 s: position ~2.4
    h.engine.stop("a");
    assert_eq!(h.engine.position("a"), 0.0);
    h.meter.reset();
    h.engine.play("a");
    assert!(h.wait(10.0, is_end("a")).is_some());
    let heard = h.meter.active_seconds();
    assert!(
        (heard - 1.0).abs() <= 0.06,
        "whole tone heard after restart from 0: {heard}"
    );
}

/// Deterministic xorshift so a failure reproduces.
fn rng(seed: &mut u64) -> u64 {
    *seed ^= *seed << 13;
    *seed ^= *seed >> 7;
    *seed ^= *seed << 17;
    *seed
}

#[test]
fn channels_never_swap_across_pause_resume_seek() {
    // L = 440 Hz tone, R = digital silence. A one-sample slip would leak the tone into R.
    let h = harness(20.0);
    h.engine.load("a", &fixture("lr_3s.flac")).unwrap();
    let mut seed = 0x9E3779B97F4A7C15;
    h.engine.play("a");
    for _ in 0..300 {
        match rng(&mut seed) % 4 {
            0 => h.engine.pause("a"),
            1 => h.engine.play("a"),
            2 => h.engine.seek("a", (rng(&mut seed) % 2000) as f64 / 1000.0),
            _ => {}
        }
        std::thread::sleep(Duration::from_micros(rng(&mut seed) % 3000));
    }
    h.engine.play("a");
    // the last seek may still be on its way
    settle(&h.engine, "a");
    std::thread::sleep(Duration::from_millis(50));
    assert!(h.meter.peak_channel(0) > 0.05, "left carries the tone");
    assert_eq!(h.meter.peak_channel(1), 0.0, "right must stay silent");
}

#[test]
fn seek_posted_around_a_natural_end_neither_stalls_nor_errors() {
    let h = harness(20.0);
    for i in 0..15u32 {
        h.engine.load("a", &fixture("tone_16_44.flac")).unwrap();
        h.engine.seek("a", 0.9);
        h.engine.play("a");
        std::thread::sleep(Duration::from_millis(u64::from(i % 5) * 2));
        let t0 = Instant::now();
        h.engine.seek("a", 0.5);
        let _ = h.engine.position("a");
        assert!(
            t0.elapsed() < Duration::from_millis(500),
            "seek stalled the control thread"
        );
        h.engine.play("a"); // no-op unless it ended meanwhile
        assert!(
            h.wait(5.0, is_end("a")).is_some(),
            "iteration {i}: still plays through to End"
        );
    }
    let evs = h.collect(0.1);
    assert!(
        !evs.iter().any(|e| matches!(e, Event::PlayError { .. })),
        "{evs:?}"
    );
}

#[test]
fn pause_racing_a_natural_end_yields_exactly_one_end() {
    let h = harness(5.0);
    for i in 0..30u64 {
        h.engine.load("a", &fixture("tone_16_44.flac")).unwrap();
        h.engine.seek("a", 0.95);
        let _ = h.collect(0.0);
        h.engine.play("a");
        std::thread::sleep(Duration::from_micros(2000 + i * 400));
        h.engine.pause("a");
        let evs = h.collect(0.15);
        let ends = evs
            .iter()
            .filter(|e| matches!(e, Event::End { .. }))
            .count();
        if ends == 0 {
            // pause won: resuming plays to a single End
            h.engine.play("a");
            assert!(
                h.wait(5.0, is_end("a")).is_some(),
                "iteration {i}: resume must reach End"
            );
            assert_eq!(h.ends("a", 0.2), 0);
        } else {
            assert_eq!(ends, 1, "iteration {i}: {evs:?}");
            assert!(!h.engine.is_playing("a"));
        }
    }
}

#[test]
fn non_finite_volumes_become_silence() {
    let h = harness(FAST);
    h.engine.set_volume("a", f32::NAN);
    assert_eq!(h.engine.volume("a"), 0.0);
    h.engine.set_volume("a", f32::INFINITY);
    assert_eq!(h.engine.volume("a"), 0.0);
    h.engine.fade("a", f32::NAN, f32::NEG_INFINITY, 0);
    assert_eq!(h.engine.volume("a"), 0.0);
    h.engine.fade("a", f32::NAN, 0.5, 5000);
    let v = h.engine.volume("a");
    assert!(v.is_finite() && (0.0..=0.5).contains(&v), "{v}");
}

// ---------------------------------------------------------------- rates

/// An output the test pulls by hand, so that a number of frames is a time.
struct Hand(crossbeam_channel::Sender<rodio::mixer::MixerSource>);

const HAND_RATE: u32 = 48_000;

impl aurora_audio::Output for Hand {
    fn default_device(&self) -> Option<String> {
        Some("hand".into())
    }

    fn open(
        &self,
        _: aurora_audio::ErrorSink,
    ) -> Result<aurora_audio::OpenOutput, aurora_audio::AudioError> {
        let two = std::num::NonZero::new(2).unwrap();
        let rate = std::num::NonZero::new(HAND_RATE).unwrap();
        let (mixer, source) = rodio::mixer::mixer(two, rate);
        mixer.add(rodio::source::Zero::new(two, rate));
        self.0.send(source).unwrap();
        let device = "hand".into();
        Ok(aurora_audio::OpenOutput::new(mixer, two, rate, "hand", device, Box::new(())))
    }
}

/// Pulls so much sound and tells its peak. A hand is faster than any sound card, so it lets the
/// decoders go ahead.
fn pull(engine: &Engine, voices: &[&str], out: &mut rodio::mixer::MixerSource, secs: f64) -> f32 {
    let mut left = (secs * f64::from(HAND_RATE)) as usize;
    let mut peak = 0f32;
    while left > 0 {
        voices.iter().for_each(|id| settle(engine, id));
        let now = left.min(HAND_RATE as usize / 10);
        peak = (0..now * 2).filter_map(|_| out.next()).fold(peak, |m, s| m.max(s.abs()));
        left -= now;
    }
    peak
}

#[test]
fn position_and_seek_follow_the_file_above_48_khz() {
    for name in ["tone_alac_88k.m4a", "tone_alac_96k.m4a"] {
        let (tx, out) = crossbeam_channel::bounded(1);
        let (engine, events) = Engine::with_patience(Box::new(Hand(tx)), Duration::MAX).unwrap();
        let mut out = out.recv().unwrap();
        let near = |got: f64, want: f64| assert!((got - want).abs() < 0.02, "{name}: {got} for {want}");

        near(engine.load("a", &fixture(name)).unwrap(), 1.0);
        engine.play("a");
        assert!(engine.is_playing("a"));
        pull(&engine, &["a"], &mut out, 0.25);
        near(engine.position("a"), 0.25);

        engine.pause("a");
        engine.seek("a", 0.6);
        near(engine.position("a"), 0.6);
        settle(&engine, "a");
        engine.play("a");
        assert!(engine.is_playing("a"));
        pull(&engine, &["a"], &mut out, 0.2);
        near(engine.position("a"), 0.8);
        // 0.2 s are left of the file: not over before, over after
        pull(&engine, &["a"], &mut out, 0.15);
        assert!(!events.try_iter().any(|e| matches!(e, Event::End { .. })), "{name}: ended early");
        pull(&engine, &["a"], &mut out, 0.1);
        let mut late = std::iter::from_fn(|| events.recv_timeout(Duration::from_secs(5)).ok());
        assert!(late.any(|e| matches!(e, Event::End { .. })), "{name}: no End");
    }
}
