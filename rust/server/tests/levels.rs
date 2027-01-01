//! GET /api/songs/{id}/levels: contract shape, disk cache, 404s; and /waveform, which is made when first asked for.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};
use tokio::sync::Mutex;
use tower::ServiceExt;

use aurora_server::AppState;

// The data dir is read once per process, so every test shares this one and
// uses its own song id.
static DATA: LazyLock<tempfile::TempDir> = LazyLock::new(|| {
    let dir = tempfile::tempdir().unwrap();
    #[expect(clippy::disallowed_methods, reason = "the server reads it from there")]
    // SAFETY: runs once, before any code in this binary reads the variable.
    unsafe { std::env::set_var("AURORA_DATA_DIR", dir.path()) };
    dir
});

fn cache_dir() -> PathBuf {
    DATA.path().join("cache/levels")
}

/// Cache files written for one song.
fn cached(song_id: i64) -> Vec<PathBuf> {
    let prefix = format!("{song_id}-");
    std::fs::read_dir(cache_dir())
        .map(|dir| {
            dir.flatten()
                .filter(|e| e.file_name().to_string_lossy().starts_with(&prefix))
                .map(|e| e.path())
                .collect()
        })
        .unwrap_or_default()
}

/// Mono 16-bit 8 kHz WAV holding a 440 Hz tone.
fn write_tone(path: &Path, seconds: u32) {
    let samples = 8000 * seconds;
    let mut out = b"RIFF".to_vec();
    out.extend_from_slice(&(36 + samples * 2).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    for v in [16u32, 0x0001_0001, 8000, 16000, 0x0010_0002] {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(samples * 2).to_le_bytes());
    for i in 0..samples {
        let v = (std::f64::consts::TAU * 440.0 * f64::from(i) / 8000.0).sin();
        out.extend_from_slice(&((v * 16000.0) as i16).to_le_bytes());
    }
    std::fs::write(path, out).unwrap();
}

/// An app whose library holds one song pointing at `file_path`.
fn app_with_song(song_id: i64, file_path: Option<&Path>) -> axum::Router {
    LazyLock::force(&DATA);
    let conn = aurora_core::db::open_memory().unwrap();
    conn.execute(
        "INSERT INTO songs (id, title, artist, file_path, source, created_at, updated_at) \
         VALUES (?1,'T','A',?2,'manual','2025','2025')",
        aurora_core::rusqlite::params![song_id, file_path.map(|p| p.to_str().unwrap())],
    )
    .unwrap();
    aurora_server::build_router(Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: None,
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    }))
}

async fn get(app: &axum::Router, song_id: i64) -> (StatusCode, Value) {
    ask(app, format!("/api/songs/{song_id}/levels")).await
}

async fn ask(app: &axum::Router, uri: String) -> (StatusCode, Value) {
    let r = app
        .clone()
        .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let st = r.status();
    let b = r.into_body().collect().await.unwrap().to_bytes();
    (st, serde_json::from_slice(&b).unwrap_or(Value::Null))
}

fn decoded(v: &Value) -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(v["data"]["levels"].as_str().unwrap())
        .unwrap()
}

#[tokio::test]
async fn returns_the_contract_shape() {
    let dir = tempfile::tempdir().unwrap();
    let audio = dir.path().join("a.wav");
    write_tone(&audio, 2);
    let (st, v) = get(&app_with_song(1, Some(&audio)), 1).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["message"], "ok");
    assert_eq!(v["data"]["hz"], 25);
    assert_eq!(v["data"]["frames"], 50);
    assert_eq!(decoded(&v).len(), 150);
}

#[tokio::test]
async fn second_request_is_served_from_the_cache() {
    let dir = tempfile::tempdir().unwrap();
    let audio = dir.path().join("a.wav");
    write_tone(&audio, 1);
    let app = app_with_song(2, Some(&audio));
    get(&app, 2).await;
    let files = cached(2);
    assert_eq!(files.len(), 1);
    // A marker only the cache could return.
    std::fs::write(&files[0], [1, 2, 3]).unwrap();
    let (_, v) = get(&app, 2).await;
    assert_eq!(v["data"]["frames"], 1);
    assert_eq!(decoded(&v), [1, 2, 3]);
}

#[tokio::test]
async fn a_changed_file_gets_a_new_result() {
    let dir = tempfile::tempdir().unwrap();
    let audio = dir.path().join("a.wav");
    write_tone(&audio, 1);
    let app = app_with_song(3, Some(&audio));
    assert_eq!(get(&app, 3).await.1["data"]["frames"], 25);
    write_tone(&audio, 2);
    assert_eq!(get(&app, 3).await.1["data"]["frames"], 50);
}

#[tokio::test]
async fn simultaneous_requests_agree_and_leave_one_file() {
    let dir = tempfile::tempdir().unwrap();
    let audio = dir.path().join("a.wav");
    write_tone(&audio, 5);
    let app = app_with_song(4, Some(&audio));
    let (a, b) = tokio::join!(get(&app, 4), get(&app, 4));
    assert_eq!(a.0, StatusCode::OK);
    assert_eq!(a, b);
    assert_eq!(decoded(&a.1).len(), 125 * 3);
    let files = cached(4);
    assert_eq!(files.len(), 1, "{files:?}");
    assert_eq!(std::fs::read(&files[0]).unwrap(), decoded(&a.1));
}

#[tokio::test]
async fn no_data_is_404() {
    let dir = tempfile::tempdir().unwrap();
    let junk = dir.path().join("junk.mp3");
    std::fs::write(&junk, b"not audio").unwrap();
    let not_audio_name = dir.path().join("notes.txt");
    write_tone(&not_audio_name, 1);
    let cases: [(i64, Option<PathBuf>); 4] = [
        (10, None),
        (11, Some(dir.path().join("gone.flac"))),
        (12, Some(junk)),
        (13, Some(not_audio_name)),
    ];
    for (id, path) in cases {
        let (st, v) = get(&app_with_song(id, path.as_deref()), id).await;
        assert_eq!(st, StatusCode::NOT_FOUND, "song {id}");
        assert!(v["detail"].is_string(), "song {id}: {v}");
        assert!(cached(id).is_empty());
    }
    let (st, _) = get(&app_with_song(14, None), 999).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_good_request_still_works_after_a_failed_one() {
    let dir = tempfile::tempdir().unwrap();
    let bad = dir.path().join("bad.wav");
    write_tone(&bad, 1);
    let mut bytes = std::fs::read(&bad).unwrap();
    bytes[24..28].copy_from_slice(&0u32.to_le_bytes()); // sample rate 0
    std::fs::write(&bad, bytes).unwrap();
    assert_eq!(get(&app_with_song(20, Some(&bad)), 20).await.0, StatusCode::NOT_FOUND);

    let good = dir.path().join("good.wav");
    write_tone(&good, 1);
    let app = app_with_song(21, Some(&good));
    let next = tokio::time::timeout(std::time::Duration::from_secs(10), get(&app, 21)).await;
    assert_eq!(next.expect("request hung").0, StatusCode::OK);
}

#[tokio::test]
async fn a_waveform_is_made_when_asked_for_and_then_kept() {
    let dir = tempfile::tempdir().unwrap();
    let audio = dir.path().join("a.wav");
    write_tone(&audio, 2);
    let app = app_with_song(60, Some(&audio));
    let waveform = || ask(&app, "/api/songs/60/waveform".into());

    let (st, first) = waveform().await;
    assert_eq!(st, StatusCode::OK);
    let bars = first["data"].as_array().unwrap();
    assert_eq!(bars.len(), 1000);
    assert!((bars[500].as_f64().unwrap() - 0.488).abs() < 0.02, "{}", bars[500]);

    std::fs::remove_file(&audio).unwrap();
    assert_eq!(waveform().await, (StatusCode::OK, first));
}

#[tokio::test]
async fn a_song_without_a_file_has_an_empty_waveform_and_an_unknown_song_none() {
    let app = app_with_song(61, None);
    let (st, v) = ask(&app, "/api/songs/61/waveform".into()).await;
    assert_eq!((st, &v["data"]), (StatusCode::OK, &serde_json::json!([])));
    assert_eq!(ask(&app, "/api/songs/62/waveform".into()).await.0, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn the_spectrum_of_a_file_has_a_picture_and_a_verdict() {
    use base64::Engine;
    let dir = tempfile::tempdir().unwrap();
    let audio = dir.path().join("a.wav");
    write_tone(&audio, 4);
    let (st, v) = ask(&app_with_song(70, Some(&audio)), "/api/songs/70/spectrum".into()).await;
    let found = &v["data"];
    // one low tone says nothing of the high pitches
    assert_eq!((st, &found["verdict"], &found["edge_hz"]), (StatusCode::OK, &"unclear".into(), &Value::Null));
    let picture = base64::engine::general_purpose::STANDARD.decode(found["picture"].as_str().unwrap()).unwrap();
    assert!(picture.len() > 256 && picture.len() % found["rows"].as_u64().unwrap() as usize == 0);

    std::fs::write(&audio, b"RIFF and no sound").unwrap();
    assert_eq!(ask(&app_with_song(71, Some(&audio)), "/api/songs/71/spectrum".into()).await.0, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(ask(&app_with_song(72, None), "/api/songs/72/spectrum".into()).await.0, StatusCode::NOT_FOUND);
}
