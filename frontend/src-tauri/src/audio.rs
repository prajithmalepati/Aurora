//! Tauri commands over the native playback engine.
//!
//! The engine is created when the first song is loaded. The webview only
//! ever names a song by id; the file path is resolved here, from the sidecar,
//! and checked before the engine sees it.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use aurora_audio::{AudioError, BANDS, DeviceWatch, Engine, Event, Gains, MAX_GAIN, Reason};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::SidecarState;

const EVENT_NAME: &str = "aurora-audio";
const DEVICE_LOST: &str = "aurora-device-lost";
const WATCH_EVERY: Duration = Duration::from_millis(250);

#[derive(Default)]
pub struct AudioState {
    engine: Mutex<Option<Arc<Engine>>>,
    /// Serialises engine creation so the engine's lock is never held while the
    /// output device opens.
    creating: Mutex<()>,
    /// Voice ids the webview has loaded and not yet unloaded, so a reloaded
    /// webview (which forgets its ids) can have them all unloaded.
    voices: Mutex<HashSet<String>>,
    /// Kept here so that an engine made later starts with it. Held while it is
    /// handed over, so that the newest setting is the one that stays.
    equalizer: Mutex<Option<Gains>>,
    /// Raised with every start and stop of the watch over the sound device; a watch of an earlier
    /// number ends.
    watch: Arc<AtomicU64>,
}

impl AudioState {
    fn track_voice(&self, voice: &str) {
        self.voices.lock().unwrap_or_else(|e| e.into_inner()).insert(voice.to_string());
    }

    fn untrack_voice(&self, voice: &str) {
        self.voices.lock().unwrap_or_else(|e| e.into_inner()).remove(voice);
    }

    /// Forget every tracked voice, calling `unload` on each.
    fn reset_voices(&self, unload: impl Fn(&str)) {
        let all = std::mem::take(&mut *self.voices.lock().unwrap_or_else(|e| e.into_inner()));
        for voice in all {
            unload(&voice);
        }
    }

    fn current(&self) -> Option<Arc<Engine>> {
        self.engine.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn running(&self, tell: impl Fn(&Engine)) {
        if let Some(engine) = self.current() {
            tell(&engine);
        }
    }

    /// Never creates the engine: one made later takes the setting from here.
    fn set_equalizer(&self, gains: Option<Gains>) {
        let mut kept = self.equalizer.lock().unwrap_or_else(|e| e.into_inner());
        *kept = gains;
        self.running(|engine| engine.set_equalizer(gains));
    }

    /// The engine's thread is gone (a crash). Forgets it, so that the next song gets a new one, and
    /// returns what the webview has to hear: none of its voices sounds any more.
    fn engine_is_over(&self) -> Vec<Event> {
        let over = self.engine.lock().unwrap_or_else(|e| e.into_inner()).take();
        drop(over);
        let voices = std::mem::take(&mut *self.voices.lock().unwrap_or_else(|e| e.into_inner()));
        let error = AudioError::Closed;
        voices
            .into_iter()
            .map(|voice| Event::PlayError { voice, reason: error.reason(), message: error.to_string() })
            .collect()
    }

    fn engine(&self, app: &AppHandle) -> Result<Arc<Engine>, String> {
        if let Some(engine) = self.current() {
            return Ok(engine);
        }
        let _creating = self.creating.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(engine) = self.current() {
            return Ok(engine);
        }
        let (engine, events) = Engine::new(aurora_audio::from_env()).map_err(|e| format!("audio engine: {e}"))?;
        let engine = Arc::new(engine);
        *self.engine.lock().unwrap_or_else(|e| e.into_inner()) = Some(engine.clone());
        engine.set_equalizer(*self.equalizer.lock().unwrap_or_else(|e| e.into_inner()));
        let app = app.clone();
        let spawned = std::thread::Builder::new()
            .name("aurora-audio-events".into())
            .spawn(move || {
                for event in events {
                    let _ = app.emit(EVENT_NAME, event);
                }
                for event in app.state::<AudioState>().engine_is_over() {
                    let _ = app.emit(EVENT_NAME, event);
                }
            });
        if let Err(e) = spawned {
            self.engine_is_over();
            return Err(format!("audio event thread: {e}"));
        }
        Ok(engine)
    }
}

/// Resolve the song, then hand the load to the engine. Returns only after
/// `load_nowait` has been enqueued, so any command sent afterwards is ordered
/// behind the load on the engine's single channel.
fn enqueue_load(
    engine: &Engine,
    voice: &str,
    resolve: impl FnOnce() -> Result<PathBuf, String>,
) -> Result<(), String> {
    let path = resolve()?;
    engine.load_nowait(voice, &path);
    Ok(())
}

/// `data.file_path` of a `GET /api/songs/{id}` body.
pub fn parse_song_path(body: &str) -> Result<PathBuf, String> {
    let value: serde_json::Value =
        serde_json::from_str(body).map_err(|_| "unreadable song response".to_string())?;
    let path = value
        .pointer("/data/file_path")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "song has no local file".to_string())?;
    Ok(PathBuf::from(path))
}

/// Ask the sidecar for the song's file and validate it. Errors never carry a
/// full path.
pub fn resolve_song_path(port: u16, token: &str, id: i64) -> Result<PathBuf, String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| "http client".to_string())?;
    let resp = client
        .get(format!("http://127.0.0.1:{port}/api/songs/{id}"))
        .header("X-Aurora-Token", token)
        .send()
        .map_err(|_| "sidecar unreachable".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("sidecar returned {}", resp.status().as_u16()));
    }
    let body = resp.text().map_err(|_| "unreadable song response".to_string())?;
    let path = parse_song_path(&body)?;
    aurora_audio::validate_audio_path(&path).map_err(|e| match e {
        AudioError::InvalidPath(_) => format!("{}: not a playable audio file", file_name(&path)),
        other => format!("{}: {other}", file_name(&path)),
    })
}

fn file_name(p: &Path) -> String {
    p.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".into())
}

fn load_error(app: &AppHandle, voice: &str, reason: Reason, message: String) {
    let _ = app.emit(
        EVENT_NAME,
        Event::LoadError {
            voice: voice.to_string(),
            reason,
            message,
        },
    );
}

#[derive(Serialize)]
pub struct VoiceStateDto {
    position: f64,
    duration: f64,
    volume: f32,
    playing: bool,
    loaded: bool,
}

#[tauri::command]
pub async fn audio_load(
    app: AppHandle,
    audio: State<'_, AudioState>,
    voice: String,
    song_id: i64,
) -> Result<(), String> {
    let engine = match audio.engine(&app) {
        Ok(e) => e,
        Err(msg) => {
            load_error(&app, &voice, Reason::Engine, msg.clone());
            return Err(msg);
        }
    };
    audio.track_voice(&voice);
    let (port, token) = {
        let sidecar = app.state::<SidecarState>();
        let port = *sidecar.port.lock().unwrap_or_else(|e| e.into_inner());
        let token = sidecar.token.lock().unwrap_or_else(|e| e.into_inner()).clone();
        (port, token)
    };
    // Blocking HTTP runs off the async runtime and the main thread, but the
    // command only returns once the load is enqueued (see `enqueue_load`).
    let (asked, voice_name) = (engine.clone(), voice.clone());
    let result = tauri::async_runtime::spawn_blocking(move || {
        enqueue_load(&asked, &voice_name, || resolve_song_path(port, &token, song_id))
    })
    .await
    .map_err(|e| format!("load task: {e}"))
    .and_then(|r| r);
    if let Err(msg) = result {
        load_error(&app, &voice, Reason::File, msg);
    } else if engine.is_over() {
        load_error(&app, &voice, Reason::Engine, AudioError::Closed.to_string());
    }
    Ok(())
}

/// The only command that answers when there is no engine: the others have nothing to do then, and
/// making one for them would open the sound device.
#[tauri::command]
pub async fn audio_play(audio: State<'_, AudioState>, voice: String) -> Result<(), String> {
    let engine = audio.current().ok_or_else(|| AudioError::Closed.to_string())?;
    engine.play(&voice);
    Ok(())
}

#[tauri::command]
pub async fn audio_pause(audio: State<'_, AudioState>, voice: String) -> Result<(), String> {
    audio.running(|engine| engine.pause(&voice));
    Ok(())
}

#[tauri::command]
pub async fn audio_stop(audio: State<'_, AudioState>, voice: String) -> Result<(), String> {
    audio.running(|engine| engine.stop(&voice));
    Ok(())
}

#[tauri::command]
pub async fn audio_unload(audio: State<'_, AudioState>, voice: String) -> Result<(), String> {
    audio.untrack_voice(&voice);
    audio.running(|engine| engine.unload(&voice));
    Ok(())
}

/// Unload every voice this shell has loaded. Called when the webview starts
/// afresh and no longer holds the ids of voices still playing here.
#[tauri::command]
pub async fn audio_reset(audio: State<'_, AudioState>) -> Result<(), String> {
    audio.reset_voices(|voice| audio.running(|engine| engine.unload(voice)));
    Ok(())
}

#[tauri::command]
pub async fn audio_seek(
    audio: State<'_, AudioState>,
    voice: String,
    secs: f64,
) -> Result<(), String> {
    audio.running(|engine| engine.seek(&voice, secs));
    Ok(())
}

#[tauri::command]
pub async fn audio_set_volume(
    audio: State<'_, AudioState>,
    voice: String,
    volume: f32,
) -> Result<(), String> {
    audio.running(|engine| engine.set_volume(&voice, volume));
    Ok(())
}

#[tauri::command]
pub async fn audio_fade(
    audio: State<'_, AudioState>,
    voice: String,
    from: f32,
    to: f32,
    ms: u32,
) -> Result<(), String> {
    audio.running(|engine| engine.fade(&voice, from, to, ms));
    Ok(())
}

/// `None` is off; otherwise every band has to be there and in range.
fn checked_gains(gains: Option<Vec<f32>>) -> Result<Option<Gains>, String> {
    let Some(gains) = gains else { return Ok(None) };
    let gains = Gains::try_from(gains).map_err(|g| format!("{} equalizer bands instead of {BANDS}", g.len()))?;
    if gains.iter().any(|g| !g.is_finite() || g.abs() > MAX_GAIN) {
        return Err(format!("equalizer bands go from -{MAX_GAIN} to {MAX_GAIN} dB"));
    }
    Ok(Some(gains))
}

#[tauri::command]
pub async fn audio_set_equalizer(audio: State<'_, AudioState>, gains: Option<Vec<f32>>) -> Result<(), String> {
    audio.set_equalizer(checked_gains(gains)?);
    Ok(())
}

/// Watches the sound device while a song plays, whichever engine plays it: the web view goes on
/// over the speakers when the headphones are gone, and does not say so.
#[tauri::command]
pub async fn audio_watch_device(app: AppHandle, audio: State<'_, AudioState>, on: bool) -> Result<(), String> {
    let number = audio.watch.fetch_add(1, Ordering::SeqCst) + 1;
    if !on {
        return Ok(());
    }
    let watch = audio.watch.clone();
    std::thread::Builder::new()
        .name("aurora-device-watch".into())
        .spawn(move || {
            let mut device = DeviceWatch::new(aurora_audio::from_env().into());
            while watch.load(Ordering::SeqCst) == number {
                if device.is_lost() {
                    let _ = app.emit(DEVICE_LOST, ());
                }
                std::thread::sleep(WATCH_EVERY);
            }
        })
        .map(|_| ())
        .map_err(|e| format!("device watch: {e}"))
}

#[tauri::command]
pub async fn audio_state(
    audio: State<'_, AudioState>,
    voice: String,
) -> Result<VoiceStateDto, String> {
    let engine = audio.current().ok_or_else(|| AudioError::Closed.to_string())?;
    let s = engine.state(&voice);
    Ok(VoiceStateDto {
        position: s.position,
        duration: s.duration,
        volume: s.volume,
        playing: s.playing,
        loaded: s.loaded,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn voices_are_tracked_and_reset_unloads_all() {
        let audio = AudioState::default();
        audio.track_voice("a");
        audio.track_voice("b");
        audio.track_voice("a");
        audio.untrack_voice("b");
        audio.track_voice("c");
        let unloaded = Mutex::new(Vec::new());
        audio.reset_voices(|v| unloaded.lock().unwrap().push(v.to_string()));
        let mut got = unloaded.into_inner().unwrap();
        got.sort();
        assert_eq!(got, vec!["a".to_string(), "c".to_string()]);
        // a second reset has nothing left to unload
        let again = Mutex::new(0);
        audio.reset_voices(|_| *again.lock().unwrap() += 1);
        assert_eq!(*again.lock().unwrap(), 0);
    }

    #[test]
    fn equalizer_values_are_checked_and_kept_for_a_later_engine() {
        assert_eq!(checked_gains(None), Ok(None));
        assert_eq!(checked_gains(Some(vec![12.0; BANDS])), Ok(Some([12.0; BANDS])));
        for wrong in [vec![], vec![0.0; BANDS - 1], vec![0.0; BANDS + 1], vec![12.1; BANDS], vec![f32::NAN; BANDS]] {
            assert!(checked_gains(Some(wrong.clone())).is_err(), "{wrong:?}");
        }
        let audio = AudioState::default();
        audio.set_equalizer(Some([3.0; BANDS]));
        assert_eq!(*audio.equalizer.lock().unwrap(), Some([3.0; BANDS]));
        assert!(audio.current().is_none(), "no engine is made for it");
    }

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(tag: &str) -> Self {
            let p = std::env::temp_dir().join(format!("aurora-audio-{tag}-{}", std::process::id()));
            std::fs::create_dir_all(&p).unwrap();
            TempDir(p)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// One-shot HTTP server; returns the port and a handle yielding the
    /// request text.
    fn serve(status: &str, body: &str) -> (u16, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let reply = format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let h = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let mut buf = [0u8; 4096];
            let n = s.read(&mut buf).unwrap();
            s.write_all(reply.as_bytes()).unwrap();
            String::from_utf8_lossy(&buf[..n]).into_owned()
        });
        (port, h)
    }

    #[test]
    fn parses_file_path() {
        let p = parse_song_path(r#"{"data":{"file_path":"/m/a.flac"}}"#).unwrap();
        assert_eq!(p, PathBuf::from("/m/a.flac"));
    }

    #[test]
    fn rejects_missing_null_or_garbage() {
        for body in [
            r#"{"data":{"file_path":null}}"#,
            r#"{"data":{"file_path":""}}"#,
            r#"{"data":{}}"#,
            "not json",
        ] {
            assert!(parse_song_path(body).is_err(), "{body}");
        }
    }

    #[test]
    fn resolves_existing_file_with_token_header() {
        let dir = TempDir::new("ok");
        let f = dir.path().join("t.flac");
        std::fs::write(&f, b"x").unwrap();
        let body = serde_json::json!({"data": {"file_path": f}}).to_string();
        let (port, h) = serve("200 OK", &body);
        let got = resolve_song_path(port, "secret", 7).unwrap();
        assert_eq!(got, std::fs::canonicalize(&f).unwrap());
        let req = h.join().unwrap().to_lowercase();
        assert!(req.starts_with("get /api/songs/7 "), "{req}");
        assert!(req.contains("x-aurora-token: secret"), "{req}");
    }

    #[test]
    fn sidecar_error_status_fails() {
        let (port, _h) = serve("404 Not Found", "{}");
        assert!(resolve_song_path(port, "t", 1).unwrap_err().contains("404"));
    }

    #[test]
    fn bad_extension_error_has_no_directory() {
        let dir = TempDir::new("ext");
        let f = dir.path().join("note.txt");
        std::fs::write(&f, b"x").unwrap();
        let body = serde_json::json!({"data": {"file_path": f}}).to_string();
        let (port, _h) = serve("200 OK", &body);
        let err = resolve_song_path(port, "t", 1).unwrap_err();
        assert!(err.contains("note.txt"));
        assert!(!err.contains(dir.path().to_str().unwrap()), "{err}");
    }

    #[test]
    fn missing_file_error_has_no_directory() {
        let body = r#"{"data":{"file_path":"/nonexistent-dir-xyz/a.flac"}}"#;
        let (port, _h) = serve("200 OK", body);
        let err = resolve_song_path(port, "t", 1).unwrap_err();
        assert!(!err.contains("nonexistent-dir-xyz"), "{err}");
    }

    #[test]
    fn unreachable_sidecar_fails() {
        let port = {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap().port()
        };
        assert!(resolve_song_path(port, "t", 1).is_err());
    }

    #[test]
    fn an_engine_that_is_over_is_forgotten_and_every_voice_hears_of_it() {
        let audio = AudioState::default();
        let (engine, _events) = Engine::new(Box::new(aurora_audio::NullOutput::new(1.0))).unwrap();
        *audio.engine.lock().unwrap() = Some(Arc::new(engine));
        audio.track_voice("a");
        audio.track_voice("b");
        let mut told: Vec<String> = audio
            .engine_is_over()
            .into_iter()
            .map(|event| match event {
                Event::PlayError { voice, reason: Reason::Engine, .. } => voice,
                other => panic!("{other:?}"),
            })
            .collect();
        told.sort();
        assert_eq!(told, ["a", "b"]);
        assert!(audio.current().is_none(), "the next song gets a new one");
        assert!(audio.engine_is_over().is_empty(), "once");
    }

    #[test]
    fn events_have_the_names_the_window_expects() {
        let json = |event| serde_json::to_value::<Event>(event).unwrap();
        assert_eq!(
            json(Event::DeviceLost { voice: "a".into(), at_play: true, message: "m".into() }),
            serde_json::json!({"type": "devicelost", "voice": "a", "at_play": true, "message": "m"})
        );
        assert_eq!(
            json(Event::PlayError { voice: "a".into(), reason: Reason::Device, message: "m".into() }),
            serde_json::json!({"type": "playerror", "voice": "a", "reason": "device", "message": "m"})
        );
    }

    #[test]
    fn play_right_after_a_slow_load_still_plays() {
        use aurora_audio::NullOutput;
        let dir = TempDir::new("race");
        let wav = dir.path().join("t.wav");
        let mut data = Vec::new();
        let n: u32 = 44100;
        data.extend_from_slice(b"RIFF");
        data.extend_from_slice(&(36 + n * 2).to_le_bytes());
        data.extend_from_slice(b"WAVEfmt ");
        data.extend_from_slice(&16u32.to_le_bytes());
        data.extend_from_slice(&1u16.to_le_bytes());
        data.extend_from_slice(&1u16.to_le_bytes());
        data.extend_from_slice(&44100u32.to_le_bytes());
        data.extend_from_slice(&(44100u32 * 2).to_le_bytes());
        data.extend_from_slice(&2u16.to_le_bytes());
        data.extend_from_slice(&16u16.to_le_bytes());
        data.extend_from_slice(b"data");
        data.extend_from_slice(&(n * 2).to_le_bytes());
        data.extend(std::iter::repeat_n(0u8, (n * 2) as usize));
        std::fs::write(&wav, data).unwrap();

        let (engine, events) = Engine::new(Box::new(NullOutput::new(1.0))).unwrap();
        enqueue_load(&engine, "v", || {
            std::thread::sleep(Duration::from_millis(300));
            aurora_audio::validate_audio_path(&wav).map_err(|e| e.to_string())
        })
        .unwrap();
        engine.set_volume("v", 0.0);
        engine.play("v");
        let mut kinds = Vec::new();
        for ev in events.iter() {
            match ev {
                Event::Play { .. } => {
                    kinds.push("play");
                    break;
                }
                Event::LoadError { .. } | Event::PlayError { .. } => panic!("{ev:?}"),
                Event::Load { .. } => kinds.push("load"),
                _ => {}
            }
        }
        assert_eq!(kinds, ["load", "play"]);
    }

    /// Cross-check against a real scratch sidecar:
    /// `AURORA_XCHECK_PORT=8026 AURORA_XCHECK_TOKEN=t cargo test xcheck -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn xcheck_real_sidecar_into_null_engine() {
        use aurora_audio::{Engine, NullOutput};
        let port: u16 = std::env::var("AURORA_XCHECK_PORT").unwrap().parse().unwrap();
        let token = std::env::var("AURORA_XCHECK_TOKEN").unwrap();
        let path = resolve_song_path(port, &token, 1).unwrap();
        let (engine, events) = Engine::new(Box::new(NullOutput::new(1.0))).unwrap();
        engine.load_nowait("v", &path);
        engine.play("v");
        engine.seek("v", 0.0);
        let mut seen = Vec::new();
        for ev in events {
            let end = matches!(ev, Event::End { .. });
            println!("{}", serde_json::to_string(&ev).unwrap());
            seen.push(ev);
            if end {
                break;
            }
        }
        assert!(matches!(seen.last(), Some(Event::End { .. })));
    }
}
