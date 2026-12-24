//! Plays each file through the configured output and prints one JSON line per
//! file. Silent by default (`--volume 0`).
//!
//! usage: probe [--volume V] [--max-seconds S] [--speed X] FILE...
//!   --volume       0..1, default 0
//!   --max-seconds  stop after this much audio, default 1, 0 = whole file
//!   --speed        real-time multiple for the null output, default 50
//! `AURORA_AUDIO_OUTPUT=null` (or building without `device`) selects the null output.

use aurora_audio::{Engine, Event, NullOutput, Output, probe_file};
use serde_json::json;
use std::path::Path;
use std::time::{Duration, Instant};

fn main() {
    let mut volume = 0.0f32;
    let mut max_seconds = 1.0f64;
    let mut speed = 50.0f64;
    let mut files = Vec::new();
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        let mut num = |name: &str| -> f64 {
            args.next().and_then(|v| v.parse().ok()).unwrap_or_else(|| {
                eprintln!("{name} needs a number");
                std::process::exit(2)
            })
        };
        match a.as_str() {
            "--volume" => volume = num("--volume") as f32,
            "--max-seconds" => max_seconds = num("--max-seconds"),
            "--speed" => speed = num("--speed"),
            _ => files.push(a),
        }
    }

    let use_device = cfg!(feature = "device")
        && !std::env::var("AURORA_AUDIO_OUTPUT").is_ok_and(|v| v.eq_ignore_ascii_case("null"));
    let output: Box<dyn Output> = if use_device {
        <dyn Output>::from_env()
    } else {
        Box::new(NullOutput::new(speed))
    };
    let (engine, events) = match Engine::new(output) {
        Ok(x) => x,
        Err(e) => {
            println!(
                "{}",
                json!({"file": null, "output": null, "result": "error", "error": e.to_string()})
            );
            std::process::exit(1);
        }
    };

    for file in &files {
        let path = Path::new(file);
        let info = probe_file(path).ok();
        let loaded = engine.load("probe", path);
        let (result, error) = match loaded {
            Err(e) => ("error", Some(e.to_string())),
            Ok(duration) => {
                engine.set_volume("probe", volume);
                engine.play("probe");
                let limit = if max_seconds > 0.0 {
                    max_seconds.min(duration)
                } else {
                    duration
                };
                let deadline = Instant::now() + Duration::from_secs_f64(limit + 10.0);
                let mut outcome = ("error", Some("timed out".to_string()));
                while Instant::now() < deadline {
                    match events.recv_timeout(Duration::from_millis(5)) {
                        Ok(Event::End { .. }) => {
                            outcome = ("ok", None);
                            break;
                        }
                        Ok(Event::PlayError { message, .. }) => {
                            outcome = ("error", Some(message));
                            break;
                        }
                        Ok(Event::DeviceLost { message, .. }) => {
                            outcome = ("error", Some(message));
                            break;
                        }
                        _ => {}
                    }
                    if engine.position("probe") >= limit {
                        outcome = ("ok", None);
                        break;
                    }
                }
                outcome
            }
        };
        engine.unload("probe");
        println!(
            "{}",
            json!({
                "file": file,
                "codec": info.as_ref().map(|i| i.codec.clone()),
                "sample_rate": info.as_ref().map(|i| i.sample_rate),
                "bit_depth": info.as_ref().and_then(|i| i.bit_depth),
                "channels": info.as_ref().map(|i| i.channels),
                "duration_s": info.as_ref().map(|i| i.duration_secs),
                "output": engine.output_name(),
                "result": result,
                "error": error,
            })
        );
    }
}
