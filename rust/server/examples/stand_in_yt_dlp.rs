//! In place of yt-dlp in tests: it goes nowhere, and answers from the files beside it.
//!
//! `songs.json`: the entries it knows, as yt-dlp lists them, each with the `url` of its sound, the one of its `opus` if it
//! has that too, in how many seconds it `opens_in` if not at once and, if a label gave it, the `isrc` it is found by. `mode`, if it is there:
//! `offline`, `old`, `refused`, `long` for an answer without an end, `slow` for one that takes a second, `slower` for eight, or `stuck`, where a
//! child of it writes into `alive` until it is ended. What it was asked is added to `asked`, a list a line.
//!
//! The mix of a song is the song and then all others it knows.
//!
//! Under another name and asked to `install` something, it is winget: it puts itself beside it under the name of
//! what it installs, unless the mode is `refused`, and it adds what it was asked to `installed`.

use std::io::{Read, Write};
use std::path::Path;
use std::time::Duration;

use serde_json::{Value, json};

fn main() -> anyhow::Result<()> {
    let program = std::env::current_exe()?;
    let here = program.parent().unwrap_or(Path::new("."));
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mode = std::fs::read_to_string(here.join("mode")).unwrap_or_default();
    if args.last().is_some_and(|last| last == "--version") {
        println!("1.2.3");
        return Ok(());
    }

    if args == ["child"] {
        // longer than any test waits
        for _ in 0..600 {
            std::fs::OpenOptions::new().create(true).append(true).open(here.join("alive"))?.write_all(b".")?;
            std::thread::sleep(Duration::from_millis(50));
        }
        return Ok(());
    }
    if args.first().is_some_and(|first| first == "install") {
        let asked = format!("{}\n", args.join(" "));
        std::fs::OpenOptions::new().create(true).append(true).open(here.join("installed"))?.write_all(asked.as_bytes())?;
        // long enough to be seen
        std::thread::sleep(Duration::from_millis(600));
        if mode.trim() == "refused" {
            std::process::exit(1);
        }
        let name = if args.iter().any(|a| a == "yt-dlp.yt-dlp") { "stand_in_yt_dlp" } else { "deno" };
        std::fs::copy(&program, here.join(format!("{name}{}", std::env::consts::EXE_SUFFIX)))?;
        return Ok(());
    }
    let mut config = String::new();
    if args.iter().any(|a| a == "--config-locations") {
        std::io::stdin().read_to_string(&mut config)?;
    }
    let secrets = std::env::vars().filter(|(name, _)| name.starts_with("AURORA_")).count();
    let asked = json!({"args": args, "config": config, "secrets": secrets});
    std::fs::OpenOptions::new().create(true).append(true).open(here.join("asked"))?.write_all(format!("{asked}\n").as_bytes())?;

    match mode.trim() {
        "offline" => fail("Unable to download API page: Failed to resolve 'www.youtube.com' (caused by TransportError)"),
        "old" => fail("[youtube] Unable to extract the player; please report this issue. Confirm you are on the latest version"),
        "refused" => fail("[youtube:search] Unable to download API page: HTTP Error 429: Too Many Requests"),
        "slow" => std::thread::sleep(Duration::from_secs(1)),
        "slower" => std::thread::sleep(Duration::from_secs(8)),
        "long" => loop {
            std::io::stdout().write_all(&[b' '; 65536])?;
        },
        "stuck" => {
            // as a small program that starts the real one, and is gone before it
            std::process::Command::new(&program).arg("child").spawn()?;
            return Ok(());
        }
        _ => {}
    }

    let songs: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(here.join("songs.json"))?)?;
    let what = args.last().map(String::as_str).unwrap_or_default();
    if let Some((_, words)) = what.strip_prefix("ytsearch").and_then(|rest| rest.split_once(':')) {
        let words = words.to_lowercase();
        let named = |s: &Value| {
            let text = |key: &str| s[key].as_str().unwrap_or("");
            format!("{} {} \"{}\"", text("title"), text("channel"), text("isrc")).to_lowercase()
        };
        let found: Vec<&Value> = songs.iter().filter(|s| words.split_whitespace().all(|w| named(s).contains(w))).collect();
        println!("{}", json!({"_type": "playlist", "entries": found}));
        return Ok(());
    }
    if let Some((_, id)) = what.split_once("&list=RDAMVM") {
        // the song itself, then all others
        let (mut mix, others): (Vec<&Value>, Vec<&Value>) = songs.iter().partition(|s| s["id"] == id);
        if mix.is_empty() {
            println!("{}", json!({"id": id}));
        } else {
            mix.extend(others);
            println!("{}", json!({"_type": "playlist", "entries": mix}));
        }
        return Ok(());
    }
    let id = what.strip_prefix("https://www.youtube.com/watch?v=").unwrap_or_default();
    match songs.iter().find(|s| s["id"] == id && s["url"].is_string()) {
        Some(song) => {
            let wants_opus = args.iter().any(|a| a.starts_with("bestaudio[acodec=opus]/"));
            let (url, ext) = if wants_opus && song["opus"].is_string() { (&song["opus"], "webm") } else { (&song["url"], "m4a") };
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_secs();
            let opens = song["opens_in"].as_u64().map(|seconds| now + seconds);
            println!("{}", json!({
                "url": url, "ext": ext, "live_status": "not_live", "available_at": opens,
                "channel": song["channel"], "artists": song["artists"], "description": song["description"],
            }));
        }
        None => fail("[youtube] Video unavailable. This video has been removed by the uploader"),
    }
    Ok(())
}

fn fail(why: &str) {
    eprintln!("WARNING: something else\nERROR: {why}");
    std::process::exit(1);
}
