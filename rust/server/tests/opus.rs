//! An Opus song already in the library gets its levels when asked for, and its
//! peaks and gain with them.
//! Needs ffmpeg.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::Value;
use std::sync::Arc;
use tokio::sync::Mutex;
use tower::ServiceExt;

use aurora_server::AppState;

async fn get(app: &axum::Router, uri: &str) -> Value {
    let request = Request::get(uri).body(Body::empty()).unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK, "{uri}");
    serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap()
}

#[tokio::test]
async fn peaks_levels_and_gain_of_an_opus_song_from_before() {
    let dir = tempfile::tempdir().unwrap();
    // SAFETY: the only test in this binary, before anything reads the variable.
    unsafe { std::env::set_var("AURORA_DATA_DIR", dir.path()) };
    let song = dir.path().join("a.opus");
    let done = std::process::Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=duration=1", "-c:a", "libopus"])
        .args(["-metadata", "R128_TRACK_GAIN=-2560"])
        .arg(&song)
        .status()
        .unwrap();
    assert!(done.success());

    let conn = aurora_core::db::open_memory().unwrap();
    conn.execute(
        "INSERT INTO songs (id, title, artist, file_path, file_format, source, created_at, updated_at) \
         VALUES (1,'T','A',?1,'opus','local_scan','2025','2025')",
        [song.to_str().unwrap()],
    )
    .unwrap();
    let state = Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: None,
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    });
    let app = aurora_server::build_router(state.clone());

    // asking for the song decodes nothing
    let body = get(&app, "/api/songs/1").await;
    assert!(body["data"]["waveform_peaks"].is_null());

    // the levels, which playing it asks for, bring the peaks along
    let body = get(&app, "/api/songs/1/levels").await;
    assert_eq!(body["data"]["frames"], 25);
    let body = get(&app, "/api/songs/1").await;
    assert_eq!(body["data"]["waveform_peaks"].as_array().map(Vec::len), Some(1000));
    let (peaks, gain): (Option<String>, Option<f64>) = state
        .conn
        .lock()
        .await
        .query_row("SELECT waveform_peaks, replaygain_track_gain FROM songs WHERE id=1", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    assert!(peaks.is_some());
    assert_eq!(gain, Some(-5.0));
}
