//! GET /api/album-art/{filename}: the original file, or a small cached cover.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use image::{DynamicImage, GenericImageView, ImageFormat, Rgb, RgbImage, Rgba, RgbaImage};
use std::io::Cursor;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock};
use tokio::sync::Mutex;
use tower::ServiceExt;

use aurora_server::AppState;

// The data dir is read once per process, so every test shares this one and
// uses its own file names.
static DATA: LazyLock<tempfile::TempDir> = LazyLock::new(|| {
    let dir = tempfile::tempdir().unwrap();
    #[expect(clippy::disallowed_methods, reason = "the server reads it from there")]
    // SAFETY: runs once, before any code in this binary reads the variable.
    unsafe { std::env::set_var("AURORA_DATA_DIR", dir.path()) };
    std::fs::create_dir_all(dir.path().join("album-art")).unwrap();
    dir
});

fn art(name: &str) -> PathBuf {
    DATA.path().join("album-art").join(name)
}

fn encoded(image: DynamicImage, format: ImageFormat) -> Vec<u8> {
    let mut out = Cursor::new(Vec::new());
    image.write_to(&mut out, format).unwrap();
    out.into_inner()
}

fn opaque(width: u32, height: u32) -> DynamicImage {
    RgbImage::from_fn(width, height, |x, y| Rgb([x as u8, y as u8, 90])).into()
}

fn put(name: &str, bytes: &[u8]) {
    LazyLock::force(&DATA);
    std::fs::write(art(name), bytes).unwrap();
}

struct Reply {
    status: StatusCode,
    content_type: String,
    body: Vec<u8>,
}

async fn get(uri: &str) -> Reply {
    LazyLock::force(&DATA);
    let app = aurora_server::build_router(Arc::new(AppState {
        conn: Mutex::new(aurora_core::db::open_memory().unwrap()),
        db_path: None,
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    }));
    let r = app
        .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = r.status();
    let content_type = r
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let body = r.into_body().collect().await.unwrap().to_bytes().to_vec();
    Reply { status, content_type, body }
}

fn dimensions(bytes: &[u8]) -> (u32, u32) {
    image::load_from_memory(bytes).unwrap().dimensions()
}

#[tokio::test]
async fn both_sizes_fit_the_box_and_are_cached_as_jpeg() {
    put("wide.png", &encoded(opaque(1000, 500), ImageFormat::Png));
    for (size, expected) in [("160", (160, 80)), ("480", (480, 240))] {
        let r = get(&format!("/api/album-art/wide.png?size={size}")).await;
        assert_eq!(r.status, StatusCode::OK);
        assert_eq!(r.content_type, "image/jpeg");
        assert_eq!(dimensions(&r.body), expected);
        let cache = DATA.path().join("cache/art").join(size);
        let files: Vec<_> = std::fs::read_dir(&cache)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with("wide.png."))
            .collect();
        assert_eq!(files.len(), 1);
        assert_eq!(std::fs::read(files[0].path()).unwrap(), r.body);
    }
}

#[tokio::test]
async fn a_small_cover_is_not_enlarged() {
    put("small.jpg", &encoded(opaque(100, 60), ImageFormat::Jpeg));
    let r = get("/api/album-art/small.jpg?size=480").await;
    assert_eq!(dimensions(&r.body), (100, 60));
}

#[tokio::test]
async fn transparency_stays_png() {
    let clear = RgbaImage::from_pixel(300, 300, Rgba([10, 20, 30, 40]));
    put("clear.png", &encoded(clear.into(), ImageFormat::Png));
    let r = get("/api/album-art/clear.png?size=160").await;
    assert_eq!(r.content_type, "image/png");
    assert_eq!(image::load_from_memory(&r.body).unwrap().get_pixel(0, 0)[3], 40);
    // An alpha channel with nothing see-through becomes JPEG.
    let solid = RgbaImage::from_pixel(300, 300, Rgba([10, 20, 30, 255]));
    put("solid.png", &encoded(solid.into(), ImageFormat::Png));
    let r = get("/api/album-art/solid.png?size=160").await;
    assert_eq!(r.content_type, "image/jpeg");
}

#[tokio::test]
async fn a_replaced_source_is_resized_again() {
    put("swap.png", &encoded(opaque(400, 400), ImageFormat::Png));
    assert_eq!(dimensions(&get("/api/album-art/swap.png?size=160").await.body), (160, 160));
    put("swap.png", &encoded(opaque(400, 200), ImageFormat::Png));
    assert_eq!(dimensions(&get("/api/album-art/swap.png?size=160").await.body), (160, 80));
}

#[tokio::test]
async fn other_sizes_are_400() {
    put("any.png", &encoded(opaque(10, 10), ImageFormat::Png));
    for size in ["100", "0", "", "abc", "1600"] {
        let r = get(&format!("/api/album-art/any.png?size={size}")).await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "size={size}");
    }
}

#[tokio::test]
async fn traversal_is_still_blocked() {
    LazyLock::force(&DATA);
    std::fs::write(DATA.path().join("secret.png"), encoded(opaque(10, 10), ImageFormat::Png)).unwrap();
    for uri in [
        "/api/album-art/..%2Fsecret.png",
        "/api/album-art/..%2Fsecret.png?size=160",
        "/api/album-art/..?size=160",
        "/api/album-art/%2E%2E?size=480",
        "/api/album-art/missing.png?size=160",
    ] {
        assert_eq!(get(uri).await.status, StatusCode::NOT_FOUND, "{uri}");
    }
}

#[tokio::test]
async fn without_size_the_original_bytes_are_served() {
    let original = encoded(opaque(600, 600), ImageFormat::Png);
    put("orig.png", &original);
    let r = get("/api/album-art/orig.png").await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.content_type, "image/png");
    assert_eq!(r.body, original);
}

#[tokio::test]
async fn an_unreadable_image_is_served_as_it_is() {
    put("broken.jpg", b"not an image");
    let r = get("/api/album-art/broken.jpg?size=160").await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.content_type, "image/jpeg");
    assert_eq!(r.body, b"not an image");
}
