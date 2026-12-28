//! The cover of a playlist: a new one takes the place of the old one whole, or not at all.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

mod common;

use std::io::Cursor;
use std::sync::{Arc, LazyLock};

use aurora_server::AppState;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::{Answer, app_with, get, send};
use image::{DynamicImage, ImageFormat, Rgb, RgbImage};

// One folder for every test of this file, so each has a playlist id of its own.
static COVERS: LazyLock<tempfile::TempDir> = LazyLock::new(|| {
    let dir = tempfile::tempdir().unwrap();
    #[expect(clippy::disallowed_methods, reason = "the server reads it from there")]
    // SAFETY: runs once, before any code in this binary reads the variable.
    unsafe { std::env::set_var("AURORA_PLAYLIST_IMAGES_DIR", dir.path()) };
    dir
});

async fn with_playlist(id: i64) -> (axum::Router, Arc<AppState>, tempfile::TempDir) {
    LazyLock::force(&COVERS);
    let (app, state, dir) = app_with(None);
    state
        .conn
        .lock()
        .await
        .execute("INSERT INTO playlists (id, name, created_at, updated_at) VALUES (?1, 'P', 'n', 'n')", [id])
        .unwrap();
    (app, state, dir)
}

fn png(width: u32, height: u32, color: [u8; 3]) -> Vec<u8> {
    let mut out = Cursor::new(Vec::new());
    DynamicImage::from(RgbImage::from_pixel(width, height, Rgb(color))).write_to(&mut out, ImageFormat::Png).unwrap();
    out.into_inner()
}

async fn put(app: &axum::Router, id: i64, kind: &str, picture: &[u8]) -> Answer {
    let mut body = format!(
        "--b\r\nContent-Disposition: form-data; name=\"file\"; filename=\"c\"\r\nContent-Type: {kind}\r\n\r\n"
    )
    .into_bytes();
    body.extend_from_slice(picture);
    body.extend_from_slice(b"\r\n--b--\r\n");
    let request = Request::put(format!("/api/playlists/{id}/image"))
        .header("content-type", "multipart/form-data; boundary=b")
        .body(Body::from(body))
        .unwrap();
    send(app, request).await
}

/// The picture the playlist shows.
async fn shown(app: &axum::Router, id: i64) -> Vec<u8> {
    let playlist = get(app, &format!("/api/playlists/{id}")).await.json();
    let cover = get(app, playlist["data"]["image_url"].as_str().expect("a cover")).await;
    assert_eq!(cover.status, StatusCode::OK);
    cover.body
}

fn files(id: i64) -> Vec<String> {
    let names = std::fs::read_dir(COVERS.path()).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap());
    names.filter(|n| n.starts_with(&format!("{id}."))).collect()
}

#[tokio::test]
async fn a_new_cover_takes_the_place_of_the_old_one() {
    let (app, _state, _dir) = with_playlist(1).await;
    assert_eq!(put(&app, 1, "image/png", &png(4, 4, [200, 0, 0])).await.status, StatusCode::OK);
    let red = shown(&app, 1).await;
    assert_eq!(put(&app, 1, "image/png", &png(4, 4, [0, 0, 200])).await.status, StatusCode::OK);
    assert_ne!(shown(&app, 1).await, red);
    assert_eq!(put(&app, 1, "image/jpeg", &png(4, 4, [0, 200, 0])).await.status, StatusCode::OK);
    assert_eq!(files(1), ["1.jpg"]);
    shown(&app, 1).await;
}

#[tokio::test]
async fn a_cover_that_cannot_be_noted_down_leaves_the_old_one() {
    let (app, state, _dir) = with_playlist(2).await;
    put(&app, 2, "image/png", &png(4, 4, [200, 0, 0])).await;
    let red = shown(&app, 2).await;
    state
        .conn
        .lock()
        .await
        .execute_batch("CREATE TRIGGER no_room BEFORE UPDATE ON playlists BEGIN SELECT RAISE(ABORT, 'full'); END")
        .unwrap();
    for kind in ["image/jpeg", "image/png"] {
        let answer = put(&app, 2, kind, &png(4, 4, [0, 0, 200])).await;
        assert_eq!(answer.status, StatusCode::INTERNAL_SERVER_ERROR, "{kind}");
        assert_eq!(shown(&app, 2).await, red, "{kind}");
        assert!(!files(2).contains(&"2.jpg".to_string()), "{kind}");
    }
}

#[tokio::test]
async fn a_cover_that_cannot_be_written_leaves_the_old_one() {
    let (app, _state, _dir) = with_playlist(3).await;
    put(&app, 3, "image/jpeg", &png(4, 4, [200, 0, 0])).await;
    let red = shown(&app, 3).await;
    // no JPEG is that wide
    let answer = put(&app, 3, "image/jpeg", &png(70_000, 1, [0, 0, 200])).await;
    assert_eq!(answer.status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(shown(&app, 3).await, red);
}

#[tokio::test]
async fn a_deleted_playlist_takes_its_cover_along() {
    let (app, _state, _dir) = with_playlist(4).await;
    put(&app, 4, "image/png", &png(4, 4, [200, 0, 0])).await;
    assert_eq!(files(4), ["4.png"]);
    let request = Request::delete("/api/playlists/4").body(Body::empty()).unwrap();
    assert_eq!(send(&app, request).await.status, StatusCode::OK);
    assert!(files(4).is_empty());
}
