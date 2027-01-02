//! Counts the engine's own threads. Alone in its file, so that no other test's threads are there.
#![cfg(target_os = "linux")]
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use aurora_audio::{Engine, NullOutput};
use std::path::PathBuf;
use std::time::{Duration, Instant};

/// The folders of the decoders' threads. The system keeps 15 letters of a name.
fn decoders() -> Vec<PathBuf> {
    let tasks = std::fs::read_dir("/proc/self/task").unwrap();
    tasks
        .filter_map(|t| Some(t.ok()?.path()))
        .filter(|t| std::fs::read_to_string(t.join("comm")).is_ok_and(|n| n.trim() == "aurora-audio-ah"))
        .collect()
}

fn expect(count: usize, when: &str) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while decoders().len() != count {
        assert!(Instant::now() < deadline, "{when}: {} instead of {count}", decoders().len());
        std::thread::sleep(Duration::from_millis(2));
    }
}

/// How often the threads went to sleep so far.
fn naps() -> Vec<String> {
    let of = |t: PathBuf| {
        let status = std::fs::read_to_string(t.join("status")).unwrap();
        status.lines().filter(|l| l.contains("ctxt_switches")).collect::<String>()
    };
    decoders().into_iter().map(of).collect()
}

#[test]
fn one_thread_for_each_song_asleep_when_there_is_nothing_to_do_and_none_left_over() {
    let file = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/seek_3s.flac");
    let (engine, _events) = Engine::new(Box::new(NullOutput::new(1.0))).unwrap();
    engine.load("a", &file).unwrap();
    engine.load("b", &file).unwrap();
    expect(2, "two songs");

    std::thread::sleep(Duration::from_millis(500));
    let before = naps();
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(naps(), before, "a song that waits does not wake up");

    engine.play("a");
    for place in [2.0, 0.5, 1.5, 0.1] {
        engine.seek("a", place);
        std::thread::sleep(Duration::from_millis(20));
    }
    while !engine.state("a").ready {
        std::thread::sleep(Duration::from_millis(2));
    }
    expect(2, "after seeking");
    engine.unload("a");
    expect(1, "one unloaded");
    engine.load("b", &file).unwrap();
    expect(1, "one loaded in place of another");
    engine.unload("b");
    expect(0, "all unloaded");
    engine.load("a", &file).unwrap();
    engine.play("a");
    expect(1, "playing");
    drop(engine);
    expect(0, "the engine is gone");
}
