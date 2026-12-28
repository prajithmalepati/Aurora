//! A long scan must not block other writers: the scan commits in batches and
//! extracts metadata outside any write transaction.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use axum::body::Body;
use axum::http::{Request, StatusCode};
use serde_json::Value;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;
use tower::ServiceExt;

use aurora_server::AppState;

/// Small valid WAV (~0.2 s) whose first sample differs per file.
fn tiny_wav(n: u32) -> Vec<u8> {
    let sr: u32 = 8000;
    let samples: u32 = 1600;
    let data_size = samples * 2;
    let mut w = Vec::new();
    w.extend_from_slice(b"RIFF");
    w.extend_from_slice(&(36 + data_size).to_le_bytes());
    w.extend_from_slice(b"WAVEfmt ");
    w.extend_from_slice(&16u32.to_le_bytes());
    w.extend_from_slice(&1u16.to_le_bytes());
    w.extend_from_slice(&1u16.to_le_bytes());
    w.extend_from_slice(&sr.to_le_bytes());
    w.extend_from_slice(&(sr * 2).to_le_bytes());
    w.extend_from_slice(&2u16.to_le_bytes());
    w.extend_from_slice(&16u16.to_le_bytes());
    w.extend_from_slice(b"data");
    w.extend_from_slice(&data_size.to_le_bytes());
    for i in 0..samples {
        let v = if i == 0 { (n % 30000) as i16 } else { ((i % 50) as i16) * 100 };
        w.extend_from_slice(&v.to_le_bytes());
    }
    w
}

fn json_req(method: &str, uri: &str, body: Value) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn tag_write_and_play_succeed_during_scan() {
    let data = tempfile::tempdir().unwrap();
    let db_path = data.path().join("aurora.db");
    let conn = aurora_core::db::open_and_migrate(&db_path).unwrap();
    conn.execute(
        "INSERT INTO songs (id, title, artist, album, duration, file_path, file_format, source, created_at, updated_at) \
         VALUES (1,'Pre','Pre','Pre',240,'/nonexistent/pre.mp3','mp3','manual','2025-01-01T00:00:00Z','2025-01-01T00:00:00Z')",
        [],
    )
    .unwrap();
    let state = Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: Some(db_path.clone()),
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    });
    let app = aurora_server::build_router(state);

    let music = tempfile::tempdir().unwrap();
    for i in 0..2500u32 {
        std::fs::write(music.path().join(format!("track_{i:04}.wav")), tiny_wav(i)).unwrap();
    }

    // POST /api/scan opens its own connection (db_path is Some).
    let scan_app = app.clone();
    let folder = music.path().to_string_lossy().to_string();
    let scan = tokio::spawn(async move {
        scan_app
            .oneshot(json_req("POST", "/api/scan", serde_json::json!({"folder_path": folder})))
            .await
            .unwrap()
            .status()
    });

    // Let the scan get going, then write while it is still running.
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!scan.is_finished(), "scan finished too early to prove anything");

    let t0 = Instant::now();
    let tag = app
        .clone()
        .oneshot(json_req("POST", "/api/songs/1/tags", serde_json::json!({"tag_names": ["live"]})))
        .await
        .unwrap();
    let tag_status = tag.status();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    let played = app
        .clone()
        .oneshot(json_req(
            "POST",
            "/api/songs/1/played",
            serde_json::json!({"started_at": now - 60, "listened_ms": 240000}),
        ))
        .await
        .unwrap();
    let play_status = played.status();
    let elapsed = t0.elapsed();
    let still_running = !scan.is_finished();

    assert_eq!(tag_status, StatusCode::OK);
    assert_eq!(play_status, StatusCode::OK);
    // held for the whole scan, the writes would end after it
    assert!(still_running, "the scan ended before the writes did, after {elapsed:?}");
    // two waits for one batch each; a slow disk needs over a second for that
    assert!(elapsed < Duration::from_secs(3), "writes waited {elapsed:?} behind the scan");

    assert_eq!(scan.await.unwrap(), StatusCode::OK);
}
