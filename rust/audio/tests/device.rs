//! Opens the real default output device. Run by hand: `cargo test -p aurora_audio
//! --features device --test device -- --ignored`. Silent: volume 0.
#![cfg(feature = "device")]

use aurora_audio::{CpalOutput, Engine};
use std::path::PathBuf;
use std::time::Duration;

#[test]
#[ignore = "needs a real audio device"]
fn default_device_plays_at_volume_zero_for_200ms() {
    let (engine, _events) = Engine::new(Box::new(CpalOutput)).expect("default output device");
    assert_eq!(engine.output_name(), "cpal");
    let file = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/tone_16_44.flac");
    engine.set_volume("d", 0.0);
    engine.load("d", &file).unwrap();
    engine.play("d");
    std::thread::sleep(Duration::from_millis(200));
    assert!(engine.position("d") > 0.0);
    engine.unload("d");
}
