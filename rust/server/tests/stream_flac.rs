//! What web engines refuse in a FLAC is left out of the stream, not out of the
//! file: an ID3v2 tag in front, and PICTURE blocks (an empty mime type in one
//! makes Chromium call the whole file unsupported).
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use axum::body::Body;
use axum::http::{Request, Response, StatusCode, header};
use http_body_util::BodyExt;
use std::path::Path;
use std::sync::Arc;
use tokio::sync::Mutex;
use tower::ServiceExt;

use aurora_server::AppState;

/// An ID3v2.4 tag of `body` bytes, with a footer if `footer`.
fn id3(body: usize, footer: bool) -> Vec<u8> {
    let size = [21, 14, 7, 0].map(|shift| (body >> shift) as u8 & 0x7f);
    let mut tag = b"ID3\x04\x00".to_vec();
    tag.push(if footer { 0x10 } else { 0 });
    tag.extend(size);
    tag.resize(10 + body, 0);
    if footer {
        tag.extend(b"3DI\x04\x00\x10");
        tag.extend(size);
    }
    tag
}

fn flac() -> Vec<u8> {
    let mut bytes = b"fLaC".to_vec();
    bytes.extend((0..600u32).map(|i| i as u8));
    bytes
}

/// A router over a library with one song, the file `name` holding `bytes`.
fn app_with(dir: &Path, name: &str, bytes: &[u8]) -> axum::Router {
    let path = dir.join(name);
    std::fs::write(&path, bytes).unwrap();
    let file = std::fs::File::options().write(true).open(&path).unwrap();
    file.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000)).unwrap();
    let conn = aurora_core::db::open_memory().unwrap();
    conn.execute(
        "INSERT INTO songs (id, title, artist, file_path, created_at, updated_at)
         VALUES (1, 't', 'a', ?1, '', '')",
        [path.to_str().unwrap()],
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

async fn get(app: &axum::Router, range: Option<&str>) -> (Response<()>, Vec<u8>) {
    let mut req = Request::builder().uri("/api/songs/1/stream");
    if let Some(range) = range {
        req = req.header(header::RANGE, range);
    }
    let response = app.clone().oneshot(req.body(Body::empty()).unwrap()).await.unwrap();
    let (parts, body) = response.into_parts();
    let bytes = body.collect().await.unwrap().to_bytes().to_vec();
    (Response::from_parts(parts, ()), bytes)
}

fn value(response: &Response<()>, name: header::HeaderName) -> &str {
    response.headers()[name].to_str().unwrap()
}

#[tokio::test]
async fn the_tag_in_front_of_a_flac_is_left_out() {
    let dir = tempfile::tempdir().unwrap();
    let plain = app_with(dir.path(), "plain.flac", &flac());
    let etag = value(&get(&plain, None).await.0, header::ETAG).to_string();

    // one big tag (what browsers choke on), a footer, two tags in a row
    let two = [id3(20, false), id3(30, false)].concat();
    for tag in [id3(3_000_000, false), id3(100, true), two] {
        let app = app_with(dir.path(), "tagged.flac", &[tag, flac()].concat());

        let (response, body) = get(&app, None).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(value(&response, header::CONTENT_LENGTH), "604");
        assert_eq!(value(&response, header::ETAG), etag);
        assert_eq!(body, flac());

        let (response, body) = get(&app, Some("bytes=0-3")).await;
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(value(&response, header::CONTENT_RANGE), "bytes 0-3/604");
        assert_eq!(body, b"fLaC");

        let (_, body) = get(&app, Some("bytes=600-")).await;
        assert_eq!(body, &flac()[600..]);
        let (_, body) = get(&app, Some("bytes=-5")).await;
        assert_eq!(body, &flac()[599..]);

        let (response, _) = get(&app, Some("bytes=604-")).await;
        assert_eq!(response.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(value(&response, header::CONTENT_RANGE), "*/604");
    }
}

#[tokio::test]
async fn other_files_with_a_tag_are_sent_whole() {
    let dir = tempfile::tempdir().unwrap();
    let mp3 = [id3(50, false), flac()].concat();
    let not_flac = [id3(50, false), b"junk".to_vec()].concat();
    let cut_off = id3(50, false)[..8].to_vec();
    for (name, bytes) in [("a.mp3", mp3), ("b.flac", not_flac), ("c.flac", cut_off)] {
        let app = app_with(dir.path(), name, &bytes);
        assert_eq!(get(&app, None).await.1, bytes, "{name}");
    }
}

/// `fLaC`, then blocks of (type, body length), the last flagged, then "audio".
fn with_blocks(blocks: &[(u8, usize)]) -> Vec<u8> {
    let mut bytes = b"fLaC".to_vec();
    for (i, &(kind, len)) in blocks.iter().enumerate() {
        let last = if i + 1 == blocks.len() { 0x80 } else { 0 };
        bytes.push(last | kind);
        bytes.extend(&(len as u32).to_be_bytes()[1..]);
        bytes.extend(std::iter::repeat_n(kind, len));
    }
    bytes.extend((0..200u32).map(|i| i as u8));
    bytes
}

/// STREAMINFO, a picture, a comment and, last, another picture.
const PICTURED: [(u8, usize); 4] = [(0, 34), (6, 100_000), (4, 40), (6, 8)];

/// What should be sent: the pictures' headers say padding, all else unchanged.
fn padded() -> Vec<u8> {
    let mut bytes = with_blocks(&PICTURED);
    // the headers of the second and the fourth block
    for (at, header) in [(42, 0x01), (42 + 4 + 100_000 + 44, 0x81)] {
        bytes[at] = header;
    }
    bytes
}

#[tokio::test]
async fn picture_blocks_are_sent_as_padding() {
    let dir = tempfile::tempdir().unwrap();
    let file = with_blocks(&PICTURED);
    let app = app_with(dir.path(), "a.flac", &file);
    let (second, last) = (42, 42 + 4 + 100_000 + 44);
    assert_eq!((file[second], file[last]), (0x06, 0x86));

    let (response, body) = get(&app, None).await;
    assert_eq!(value(&response, header::CONTENT_LENGTH), file.len().to_string());
    assert_eq!((body[second], body[last]), (0x01, 0x81));
    assert_eq!(body, padded());

    // ranges that hold only part of the headers, or start in a later chunk
    for (from, to) in [(0, 41), (42, 42), (40, 44), (second + 1, last), (last - 2, last + 1)] {
        let (response, body) = get(&app, Some(&format!("bytes={from}-{to}"))).await;
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(body, &padded()[from..=to], "{from}-{to}");
    }

    // a cached copy of the file as it is must not be taken for this one
    let whole = app_with(dir.path(), "b.flac", &padded());
    let (as_on_disk, _) = get(&whole, None).await;
    assert_ne!(value(&response, header::ETAG), value(&as_on_disk, header::ETAG));
    assert_eq!(std::fs::read(dir.path().join("a.flac")).unwrap(), file, "the file is never written");
}

#[tokio::test]
async fn pictures_behind_a_tag_are_found_too() {
    let dir = tempfile::tempdir().unwrap();
    let bytes = [id3(500, false), with_blocks(&PICTURED)].concat();
    let app = app_with(dir.path(), "a.flac", &bytes);
    assert_eq!(get(&app, None).await.1, padded());
    let (_, body) = get(&app, Some("bytes=42-43")).await;
    assert_eq!(body, &padded()[42..=43]);
}

#[tokio::test]
async fn damaged_block_lengths_end_the_walk() {
    let dir = tempfile::tempdir().unwrap();
    // a picture said to be longer than the file, one cut off in its header,
    // and a run of empty blocks with no last one
    let mut overlong = with_blocks(&[(0, 34), (6, 10)]);
    overlong[43..46].copy_from_slice(&[0xff, 0xff, 0xff]);
    let cut_off = with_blocks(&[(0, 34)])[..6].to_vec();
    let mut endless = b"fLaC".to_vec();
    endless.resize(4 + 4 * 100_000, 0);
    for (name, bytes) in [("a.flac", overlong), ("b.flac", cut_off), ("c.flac", endless)] {
        let app = app_with(dir.path(), name, &bytes);
        assert_eq!(get(&app, None).await.1, bytes, "{name}");
    }
}
