//! How long a song takes from Play to sound, and how far it is after a second.
use aurora_audio::{Engine, NullOutput};
use std::time::{Duration, Instant};

fn main() {
    let song = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/seek_3s.flac");
    for round in 0..8 {
        let (engine, _events) = Engine::new(Box::new(NullOutput::new(1.0))).expect("an engine");
        let at = Instant::now();
        engine.load("a", &song).expect("a song");
        let loaded = at.elapsed();
        let at = Instant::now();
        engine.play("a");
        while engine.position("a") < 0.001 && at.elapsed() < Duration::from_secs(2) {
            std::thread::sleep(Duration::from_micros(200));
        }
        let sounds = at.elapsed();
        std::thread::sleep(Duration::from_secs(1).saturating_sub(at.elapsed()));
        println!("{round}: loaded {loaded:?}, sounds after {sounds:?}, at 1 s: {:.3} s", engine.position("a"));
    }
}
