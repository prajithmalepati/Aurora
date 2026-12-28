//! Scrobbling: connect, enqueue, sender outcomes, now-playing, disconnect.
//! Every provider call goes to a local wiremock server.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use std::path::PathBuf;
use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use aurora_core::scrobble::{self, Config, Outcome, Runtime};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tokio::sync::Mutex;
use tower::ServiceExt;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use aurora_server::AppState;

const TOKEN: &str = "tok-SECRET-1234";

struct Env {
    _dir: tempfile::TempDir,
    db_path: PathBuf,
    app: axum::Router,
    rt: Arc<Runtime>,
    mock: MockServer,
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
}

async fn setup() -> Env {
    let mock = MockServer::start().await;
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("aurora.db");
    let conn = aurora_core::db::open_and_migrate(&db_path).unwrap();
    // 1 = 45 s with metadata, 2 = blank artist
    for (id, artist) in [(1, "Artist"), (2, "  ")] {
        conn.execute(
            "INSERT INTO songs (id, title, artist, album, duration, file_path, file_format, source, created_at, updated_at) \
             VALUES (?1,'Title',?2,'Album',45,'/tmp/s' || ?1,'mp3','manual','2025-01-01T00:00:00Z','2025-01-01T00:00:00Z')",
            aurora_core::rusqlite::params![id, artist],
        )
        .unwrap();
    }
    let rt = scrobble::install(
        &db_path,
        Config { listenbrainz_url: mock.uri(), lastfm_url: mock.uri(), lastfm_key: None, lastfm_secret: None },
    );
    let state = Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: Some(db_path.clone()),
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    });
    Env { _dir: dir, db_path, app: aurora_server::build_router(state), rt, mock }
}

async fn call(app: &axum::Router, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, String) {
    let mut b = Request::builder().method(method).uri(uri);
    let body = match body {
        Some(v) => {
            b = b.header("content-type", "application/json");
            Body::from(v.to_string())
        }
        None => Body::empty(),
    };
    let r = app.clone().oneshot(b.body(body).unwrap()).await.unwrap();
    let s = r.status();
    (s, String::from_utf8_lossy(&r.into_body().collect().await.unwrap().to_bytes()).to_string())
}

async fn mock_validate(env: &Env, token_ok: bool) {
    let body = if token_ok {
        json!({"code":200,"message":"Token valid.","valid":true,"user_name":"alice"})
    } else {
        json!({"code":200,"message":"Token invalid.","valid":false})
    };
    Mock::given(method("GET")).and(path("/1/validate-token")).respond_with(ResponseTemplate::new(200).set_body_json(body)).mount(&env.mock).await;
}

async fn connect(env: &Env) {
    mock_validate(env, true).await;
    let (s, body) = call(&env.app, "POST", "/api/scrobble/listenbrainz/connect", Some(json!({"token": TOKEN}))).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    assert!(!body.contains(TOKEN), "token leaked in connect response");
}

async fn play(env: &Env, song: i64, started_at: i64) -> Value {
    let (s, b) = call(&env.app, "POST", &format!("/api/songs/{song}/played"), Some(json!({"started_at": started_at, "listened_ms": 30000}))).await;
    assert_eq!(s, StatusCode::OK, "{b}");
    serde_json::from_str(&b).unwrap()
}

fn queue(env: &Env) -> Vec<(i64, String, i64, Option<i64>)> {
    let c = aurora_core::db::open_and_migrate(&env.db_path).unwrap();
    let mut st = c.prepare("SELECT id, state, attempts, next_retry_at FROM scrobble_queue ORDER BY id").unwrap();
    st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).unwrap().map(|r| r.unwrap()).collect()
}

async fn pass(env: &Env, at: i64) {
    let (p, rt) = (env.db_path.clone(), env.rt.clone());
    tokio::task::spawn_blocking(move || {
        let c = aurora_core::db::open_and_migrate(&p).unwrap();
        scrobble::run_pass(&c, &rt, at, &mut scrobble::PassState::default());
    })
    .await
    .unwrap();
}

async fn submits(env: &Env) -> Vec<Value> {
    env.mock
        .received_requests()
        .await
        .unwrap()
        .iter()
        .filter(|r| r.url.path() == "/1/submit-listens")
        .map(|r| serde_json::from_slice(&r.body).unwrap())
        .collect()
}

async fn mock_submit(env: &Env, t: ResponseTemplate) {
    Mock::given(method("POST")).and(path("/1/submit-listens")).respond_with(t).mount(&env.mock).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn connect_validates_stores_0600_and_never_echoes_the_token() {
    let env = setup().await;
    // rejected token: 400, nothing stored
    mock_validate(&env, false).await;
    let (s, _) = call(&env.app, "POST", "/api/scrobble/listenbrainz/connect", Some(json!({"token": "bad"}))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(!env.rt.secrets_path.exists());
    env.mock.reset().await;

    connect(&env).await;
    let (_, st) = call(&env.app, "GET", "/api/scrobble/status", None).await;
    assert!(!st.contains(TOKEN));
    let v: Value = serde_json::from_str(&st).unwrap();
    let lb = &v["data"][0];
    assert_eq!((lb["provider"].as_str(), lb["connected"].as_bool(), lb["valid"].as_bool()), (Some("listenbrainz"), Some(true), Some(true)));
    assert_eq!(lb["user_name"], "alice");
    assert_eq!(v["data"][1]["available"], false);
    assert!(std::fs::read_to_string(&env.rt.secrets_path).unwrap().contains(TOKEN));
    assert_eq!(env.rt.secrets_path.parent(), env.db_path.parent());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&env.rt.secrets_path).unwrap().permissions().mode() & 0o777, 0o600);
    }
    // the validate request carried the token as an Authorization header only
    let reqs = env.mock.received_requests().await.unwrap();
    assert_eq!(reqs[0].headers.get("authorization").unwrap().to_str().unwrap(), format!("Token {TOKEN}"));
    assert!(reqs[0].url.query().is_none());
    // Last.fm is not in this build
    let (s, _) = call(&env.app, "POST", "/api/scrobble/lastfm/connect", Some(json!({"username":"u","password":"p"}))).await;
    assert_eq!(s, StatusCode::CONFLICT);
}

#[tokio::test(flavor = "multi_thread")]
async fn enqueue_only_for_newly_counted_plays_and_connected_providers() {
    let env = setup().await;
    let t = now() - 100;
    // not connected: nothing queued
    play(&env, 1, t).await;
    assert!(queue(&env).is_empty());

    connect(&env).await;
    // a below-threshold listen is rejected and queues nothing
    let (s, _) = call(&env.app, "POST", "/api/songs/1/played", Some(json!({"started_at": t - 500, "listened_ms": 1000}))).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(queue(&env).is_empty());

    // written down early, then carried over the threshold, then finished: one row in the queue
    for (ms, counted, queued) in [(3000, false, 0), (30000, true, 1), (60000, false, 1)] {
        let (s, b) = call(&env.app, "POST", "/api/songs/1/played", Some(json!({"started_at": t - 1000, "listened_ms": ms}))).await;
        assert_eq!(s, StatusCode::OK, "{b}");
        assert_eq!(serde_json::from_str::<Value>(&b).unwrap()["data"]["counted"], counted, "{ms}");
        assert_eq!(queue(&env).len(), queued, "{ms}");
    }
    // duplicate retry: not counted, no second row
    let r = play(&env, 1, t - 1000).await;
    assert_eq!(r["data"]["counted"], false);
    assert_eq!(queue(&env).len(), 1);
    // blank artist: counted locally, not queued
    let r = play(&env, 2, t - 2000).await;
    assert_eq!(r["data"]["counted"], true);
    assert_eq!(queue(&env).len(), 1);
    let (_, st) = call(&env.app, "GET", "/api/scrobble/status", None).await;
    assert_eq!(serde_json::from_str::<Value>(&st).unwrap()["data"][0]["pending"], 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn success_marks_sent_with_the_documented_payload() {
    let env = setup().await;
    connect(&env).await;
    let t = now() - 100;
    play(&env, 1, t).await;
    mock_submit(&env, ResponseTemplate::new(200).set_body_json(json!({"status":"ok"}))).await;
    pass(&env, now()).await;
    assert!(queue(&env).is_empty(), "acknowledged rows are deleted");
    let s = submits(&env).await;
    assert_eq!(s.len(), 1);
    assert_eq!(s[0], json!({"listen_type":"single","payload":[{"listened_at":t,"track_metadata":{
        "artist_name":"Artist","track_name":"Title","release_name":"Album",
        "additional_info":{"submission_client":"Aurora","media_player":"Aurora","duration":45}}}]}));
    let req = &env.mock.received_requests().await.unwrap().into_iter().find(|r| r.url.path() == "/1/submit-listens").unwrap();
    assert_eq!(req.headers.get("authorization").unwrap().to_str().unwrap(), format!("Token {TOKEN}"));
    // sent rows are not sent again
    pass(&env, now() + 10).await;
    assert_eq!(submits(&env).await.len(), 1);
    // last_success_at surfaced
    let (_, st) = call(&env.app, "GET", "/api/scrobble/status", None).await;
    assert!(serde_json::from_str::<Value>(&st).unwrap()["data"][0]["last_success_at"].is_i64());
}

#[tokio::test(flavor = "multi_thread")]
async fn backlog_goes_as_one_import_batch() {
    let env = setup().await;
    connect(&env).await;
    let t = now() - 5000;
    for i in 0..3 {
        play(&env, 1, t + i * 100).await;
    }
    mock_submit(&env, ResponseTemplate::new(200)).await;
    pass(&env, now()).await;
    let s = submits(&env).await;
    assert_eq!(s.len(), 1);
    assert_eq!(s[0]["listen_type"], "import");
    assert_eq!(s[0]["payload"].as_array().unwrap().len(), 3);
    assert!(queue(&env).is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn unauthorized_disables_the_provider_and_stops() {
    let env = setup().await;
    connect(&env).await;
    play(&env, 1, now() - 100).await;
    mock_submit(&env, ResponseTemplate::new(401)).await;
    pass(&env, now()).await;
    pass(&env, now() + 100_000).await;
    assert_eq!(submits(&env).await.len(), 1, "no retry loop after 401");
    assert_eq!(queue(&env)[0].1, "pending");
    let (_, st) = call(&env.app, "GET", "/api/scrobble/status", None).await;
    let lb = serde_json::from_str::<Value>(&st).unwrap()["data"][0].clone();
    assert_eq!((lb["connected"].as_bool(), lb["valid"].as_bool()), (Some(true), Some(false)));
    // new plays are not queued while the connection is invalid
    play(&env, 1, now() - 200).await;
    assert_eq!(queue(&env).len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn rate_limit_honours_retry_after() {
    let env = setup().await;
    connect(&env).await;
    play(&env, 1, now() - 100).await;
    mock_submit(&env, ResponseTemplate::new(429).insert_header("Retry-After", "120")).await;
    let n = now();
    pass(&env, n).await;
    assert_eq!(queue(&env)[0].3, Some(n + 120));
    pass(&env, n + 119).await;
    assert_eq!(submits(&env).await.len(), 1, "not due yet");
    pass(&env, n + 120).await;
    assert_eq!(submits(&env).await.len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn server_errors_back_off_exponentially_and_cap() {
    let env = setup().await;
    connect(&env).await;
    play(&env, 1, now() - 100).await;
    mock_submit(&env, ResponseTemplate::new(503)).await;
    let mut t = now();
    let mut waits = vec![];
    for _ in 0..3 {
        pass(&env, t).await;
        let next = queue(&env)[0].3.unwrap();
        waits.push(next - t);
        t = next;
    }
    assert_eq!(waits, vec![60, 120, 240]);
    assert_eq!(queue(&env)[0].2, 3);
    {
        let c = aurora_core::db::open_and_migrate(&env.db_path).unwrap();
        c.execute("UPDATE scrobble_queue SET attempts = 30", []).unwrap();
    }
    pass(&env, t).await;
    assert_eq!(queue(&env)[0].3.unwrap() - t, 6 * 3600);
    assert_eq!(queue(&env)[0].1, "pending");
}

#[tokio::test(flavor = "multi_thread")]
async fn other_client_errors_fail_the_row_for_good() {
    let env = setup().await;
    connect(&env).await;
    play(&env, 1, now() - 100).await;
    mock_submit(&env, ResponseTemplate::new(400).set_body_string("invalid listen")).await;
    pass(&env, now()).await;
    let q = queue(&env);
    assert_eq!(q[0].1, "failed");
    pass(&env, now() + 100_000).await;
    assert_eq!(submits(&env).await.len(), 1);
    let c = aurora_core::db::open_and_migrate(&env.db_path).unwrap();
    let e: String = c.query_row("SELECT last_error FROM scrobble_queue", [], |r| r.get(0)).unwrap();
    assert!(e.contains("400") && !e.contains(TOKEN));
}

#[tokio::test(flavor = "multi_thread")]
async fn crash_between_send_and_ack_resends_without_a_duplicate_row() {
    let env = setup().await;
    connect(&env).await;
    let t = now() - 100;
    play(&env, 1, t).await;
    mock_submit(&env, ResponseTemplate::new(200)).await;
    // first worker sends, then dies before it records the acknowledgement
    {
        let (p, rt) = (env.db_path.clone(), env.rt.clone());
        let out = tokio::task::spawn_blocking(move || {
            let c = aurora_core::db::open_and_migrate(&p).unwrap();
            let batch = aurora_core::db::scrobble::due_batch(&c, "listenbrainz", now(), 10).unwrap();
            scrobble::sender::send_batch(&rt, &rt.account("listenbrainz").unwrap(), &batch)
        })
        .await
        .unwrap();
        assert_eq!(out, scrobble::Reply::Whole(Outcome::Ok));
    }
    assert_eq!(queue(&env)[0].1, "pending");
    // a new worker starts and sends it again
    pass(&env, now()).await;
    let s = submits(&env).await;
    assert_eq!(s.len(), 2);
    assert_eq!(s[0]["payload"][0]["listened_at"], s[1]["payload"][0]["listened_at"]);
    assert_eq!(s[0]["payload"][0]["listened_at"], t);
    assert!(queue(&env).is_empty(), "one row, now acknowledged and removed");
}

#[tokio::test(flavor = "multi_thread")]
async fn background_worker_sends_on_wake() {
    let env = setup().await;
    connect(&env).await;
    mock_submit(&env, ResponseTemplate::new(200)).await;
    let _worker = scrobble::start_sender(env.rt.clone(), &env.db_path);
    play(&env, 1, now() - 100).await;
    for _ in 0..50 {
        if !submits(&env).await.is_empty() && queue(&env).is_empty() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    panic!("worker did not send the queued listen");
}

#[tokio::test(flavor = "multi_thread")]
async fn disconnect_deletes_token_and_rows() {
    let env = setup().await;
    connect(&env).await;
    play(&env, 1, now() - 100).await;
    assert_eq!(queue(&env).len(), 1);
    let (s, b) = call(&env.app, "DELETE", "/api/scrobble/listenbrainz", None).await;
    assert_eq!(s, StatusCode::OK);
    assert!(!b.contains(TOKEN));
    assert!(queue(&env).is_empty());
    assert!(!std::fs::read_to_string(&env.rt.secrets_path).unwrap().contains(TOKEN));
    let (_, st) = call(&env.app, "GET", "/api/scrobble/status", None).await;
    assert_eq!(serde_json::from_str::<Value>(&st).unwrap()["data"][0]["connected"], false);
    // scrobbling is off again
    play(&env, 1, now() - 300).await;
    assert!(queue(&env).is_empty());
    let (s, _) = call(&env.app, "DELETE", "/api/scrobble/nope", None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test(flavor = "multi_thread")]
async fn now_playing_is_202_fire_and_forget_and_never_queued() {
    let env = setup().await;
    connect(&env).await;
    mock_submit(&env, ResponseTemplate::new(500)).await;
    let (s, _) = call(&env.app, "POST", "/api/playback/now-playing", Some(json!({"song_id": 1}))).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    for _ in 0..50 {
        if !submits(&env).await.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    let s = submits(&env).await;
    assert_eq!(s.len(), 1);
    assert_eq!(s[0]["listen_type"], "playing_now");
    assert!(s[0]["payload"][0].get("listened_at").is_none());
    assert!(queue(&env).is_empty());
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(submits(&env).await.len(), 1, "no retry");
    let (s, _) = call(&env.app, "POST", "/api/playback/now-playing", Some(json!({"song_id": 99}))).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test(flavor = "multi_thread")]
async fn lastfm_connect_scrobble_and_session_error() {
    let env = setup().await;
    scrobble::install(
        &env.db_path,
        Config { listenbrainz_url: env.mock.uri(), lastfm_url: format!("{}/2.0/", env.mock.uri()), lastfm_key: Some("k".into()), lastfm_secret: Some("s".into()) },
    );
    Mock::given(method("POST")).and(path("/2.0/"))
        .and(wiremock::matchers::body_string_contains("method=auth.getMobileSession"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"session":{"name":"bob","key":"SESSIONKEY","subscriber":0}})))
        .mount(&env.mock).await;
    let (s, b) = call(&env.app, "POST", "/api/scrobble/lastfm/connect", Some(json!({"username":"bob","password":"pw"}))).await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert!(!b.contains("SESSIONKEY") && !b.contains("pw\""));
    assert!(!std::fs::read_to_string(&env.rt.secrets_path).unwrap().contains("\"pw\""));
    play(&env, 1, now() - 100).await;
    assert_eq!(queue(&env).len(), 1);

    Mock::given(method("POST")).and(path("/2.0/"))
        .and(wiremock::matchers::body_string_contains("method=track.scrobble"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"error":9,"message":"Invalid session key"})))
        .mount(&env.mock).await;
    let rt = scrobble::runtime_for(&env.db_path);
    let (p, r2) = (env.db_path.clone(), rt.clone());
    tokio::task::spawn_blocking(move || {
        let c = aurora_core::db::open_and_migrate(&p).unwrap();
        scrobble::run_pass(&c, &r2, now(), &mut scrobble::PassState::default());
    }).await.unwrap();
    let reqs = env.mock.received_requests().await.unwrap();
    let body = String::from_utf8(reqs.iter().find(|r| String::from_utf8_lossy(&r.body).contains("track.scrobble")).unwrap().body.clone()).unwrap();
    assert!(body.contains("api_sig=") && body.contains("sk=SESSIONKEY") && body.contains("timestamp%5B0%5D="));
    let st = scrobble::secrets::load(&rt.secrets_path);
    assert!(!st.connections["lastfm"].valid, "error 9 marks the session invalid");
}

async fn pass_with(env: &Env, at: i64, st: &Arc<std::sync::Mutex<scrobble::PassState>>) {
    let (p, rt, st) = (env.db_path.clone(), env.rt.clone(), st.clone());
    tokio::task::spawn_blocking(move || {
        let c = aurora_core::db::open_and_migrate(&p).unwrap();
        scrobble::run_pass(&c, &rt, at, &mut st.lock().unwrap());
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn bookkeeping_failure_never_reposts_an_acknowledged_listen() {
    let env = setup().await;
    connect(&env).await;
    play(&env, 1, now() - 100).await;
    mock_submit(&env, ResponseTemplate::new(200)).await;
    {
        let c = aurora_core::db::open_and_migrate(&env.db_path).unwrap();
        c.execute_batch("CREATE TRIGGER no_delete BEFORE DELETE ON scrobble_queue BEGIN SELECT RAISE(ABORT, 'injected'); END;").unwrap();
    }
    let st = Arc::new(std::sync::Mutex::new(scrobble::PassState::default()));
    let n = now();
    pass_with(&env, n, &st).await;
    pass_with(&env, n + 1000, &st).await;
    pass_with(&env, n + 2000, &st).await;
    assert_eq!(submits(&env).await.len(), 1, "acknowledged batch must not be POSTed again");
    assert_eq!(queue(&env).len(), 1);
    {
        let c = aurora_core::db::open_and_migrate(&env.db_path).unwrap();
        c.execute_batch("DROP TRIGGER no_delete").unwrap();
    }
    pass_with(&env, n + 3000, &st).await;
    assert!(queue(&env).is_empty(), "the acknowledgement is recorded once the DB recovers");
    assert_eq!(submits(&env).await.len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn rate_limit_survives_a_bookkeeping_failure() {
    let env = setup().await;
    connect(&env).await;
    play(&env, 1, now() - 100).await;
    mock_submit(&env, ResponseTemplate::new(429).insert_header("Retry-After", "600")).await;
    {
        let c = aurora_core::db::open_and_migrate(&env.db_path).unwrap();
        c.execute_batch("CREATE TRIGGER no_upd BEFORE UPDATE ON scrobble_queue BEGIN SELECT RAISE(ABORT, 'injected'); END;").unwrap();
    }
    let st = Arc::new(std::sync::Mutex::new(scrobble::PassState::default()));
    let n = now();
    pass_with(&env, n, &st).await;
    pass_with(&env, n + 120, &st).await;
    assert_eq!(submits(&env).await.len(), 1, "held for the Retry-After even though it could not be stored");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_set_stop_flag_sends_nothing() {
    let env = setup().await;
    connect(&env).await;
    play(&env, 1, now() - 100).await;
    mock_submit(&env, ResponseTemplate::new(200)).await;
    let st = Arc::new(std::sync::Mutex::new(scrobble::PassState::default()));
    st.lock().unwrap().stop.store(true, std::sync::atomic::Ordering::SeqCst);
    pass_with(&env, now(), &st).await;
    assert!(submits(&env).await.is_empty());
    assert_eq!(queue(&env).len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn old_failed_rows_are_pruned() {
    let env = setup().await;
    connect(&env).await;
    play(&env, 1, now() - 100).await;
    {
        let c = aurora_core::db::open_and_migrate(&env.db_path).unwrap();
        c.execute("UPDATE scrobble_queue SET state='failed'", []).unwrap();
    }
    pass(&env, now()).await;
    assert_eq!(queue(&env).len(), 1, "recent failures are kept");
    pass(&env, now() + 31 * 86_400).await;
    assert!(queue(&env).is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn lastfm_ignored_items_are_handled_per_item() {
    let env = setup().await;
    let rt = scrobble::install(
        &env.db_path,
        Config { listenbrainz_url: env.mock.uri(), lastfm_url: format!("{}/2.0/", env.mock.uri()), lastfm_key: Some("k".into()), lastfm_secret: Some("s".into()) },
    );
    Mock::given(method("POST")).and(path("/2.0/")).and(wiremock::matchers::body_string_contains("auth.getMobileSession"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"session":{"name":"bob","key":"SK"}})))
        .mount(&env.mock).await;
    call(&env.app, "POST", "/api/scrobble/lastfm/connect", Some(json!({"username":"bob","password":"pw"}))).await;
    let t = now() - 5000;
    for i in 0..3 {
        play(&env, 1, t + i * 100).await;
    }
    let item = |code: &str| json!({"ignoredMessage": {"code": code, "#text": ""}});
    Mock::given(method("POST")).and(path("/2.0/")).and(wiremock::matchers::body_string_contains("track.scrobble"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"scrobbles": {
            "@attr": {"accepted": 1, "ignored": 2}, "scrobble": [item("0"), item("5"), item("1")]}})))
        .mount(&env.mock).await;
    let n = now();
    let (p, r2) = (env.db_path.clone(), rt.clone());
    tokio::task::spawn_blocking(move || {
        let c = aurora_core::db::open_and_migrate(&p).unwrap();
        scrobble::run_pass(&c, &r2, n, &mut scrobble::PassState::default());
    }).await.unwrap();
    let q = queue(&env);
    assert_eq!(q.len(), 2, "the accepted listen is removed");
    let by_state = |s: &str| q.iter().filter(|r| r.1 == s).count();
    assert_eq!((by_state("pending"), by_state("failed")), (1, 1));
    let retry = q.iter().find(|r| r.1 == "pending").unwrap().3.unwrap();
    assert_eq!(retry, n + 6 * 3600, "daily limit waits like a rate limit");
}

async fn own_server(user: &str, submit: u16) -> MockServer {
    let own = MockServer::start().await;
    Mock::given(method("GET")).and(path("/lb/1/validate-token"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"valid": true, "user_name": user})))
        .mount(&own).await;
    Mock::given(method("POST")).and(path("/lb/1/submit-listens")).respond_with(ResponseTemplate::new(submit)).mount(&own).await;
    own
}

async fn sign_in_at(env: &Env, token: &str, address: Option<&str>) -> (StatusCode, Value) {
    let (s, b) = call(&env.app, "POST", "/api/scrobble/listenbrainz/connect", Some(json!({"token": token, "address": address}))).await;
    (s, serde_json::from_str(&b).unwrap())
}

/// The tokens and listens a server was sent.
async fn heard(server: &MockServer) -> Vec<(String, Vec<i64>)> {
    server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .filter(|r| r.url.path().ends_with("/submit-listens"))
        .map(|r| {
            let body: Value = serde_json::from_slice(&r.body).unwrap();
            let at = body["payload"].as_array().unwrap().iter().map(|l| l["listened_at"].as_i64().unwrap()).collect();
            (r.headers["authorization"].to_str().unwrap().to_string(), at)
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn an_own_server_gets_its_token_and_listens_and_listenbrainz_nothing() {
    let env = setup().await;
    let own = own_server("me", 200).await;
    let address = format!("{}/lb/", own.uri());
    let (s, v) = sign_in_at(&env, TOKEN, Some(&address)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!((&v["data"]["user_name"], &v["data"]["address"]), (&json!("me"), &json!(address.trim_end_matches('/'))));
    let t = now() - 100;
    play(&env, 1, t).await;
    pass(&env, now()).await;
    assert_eq!(heard(&own).await, vec![(format!("Token {TOKEN}"), vec![t])]);
    assert!(queue(&env).is_empty());
    assert!(env.mock.received_requests().await.unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn waiting_listens_go_only_to_the_server_they_were_made_for() {
    let env = setup().await;
    connect(&env).await;
    let (first, second) = (now() - 3000, now() - 2000);
    play(&env, 1, first).await;

    let own = own_server("me", 200).await;
    let address = format!("{}/lb", own.uri());
    let (s, v) = sign_in_at(&env, "own-token", Some(&address)).await;
    assert_eq!((s, &v["data"]["pending"]), (StatusCode::OK, &json!(0)), "what waits for ListenBrainz is not this server's");
    play(&env, 1, second).await;
    pass(&env, now()).await;
    assert_eq!(heard(&own).await, vec![("Token own-token".to_string(), vec![second])]);
    assert!(heard(&env.mock).await.is_empty());
    assert_eq!(queue(&env).len(), 1, "the first still waits");

    mock_submit(&env, ResponseTemplate::new(200)).await;
    let (s, v) = sign_in_at(&env, TOKEN, None).await;
    assert_eq!((s, &v["data"]["pending"], &v["data"]["address"]), (StatusCode::OK, &json!(1), &Value::Null));
    pass(&env, now()).await;
    assert_eq!(heard(&env.mock).await, vec![(format!("Token {TOKEN}"), vec![first])]);
    assert_eq!(heard(&own).await.len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn disconnecting_drops_what_waits_for_any_server() {
    let env = setup().await;
    connect(&env).await;
    play(&env, 1, now() - 3000).await;
    let own = own_server("me", 200).await;
    sign_in_at(&env, "own-token", Some(&format!("{}/lb", own.uri()))).await;
    play(&env, 1, now() - 2000).await;
    assert_eq!(queue(&env).len(), 2);
    let (s, _) = call(&env.app, "DELETE", "/api/scrobble/listenbrainz", None).await;
    assert_eq!(s, StatusCode::OK);
    assert!(queue(&env).is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn an_address_that_cannot_be_used_is_refused_and_the_sign_in_stays() {
    let env = setup().await;
    connect(&env).await;
    for address in ["http://listens.example.com", "ftp://nas", "https://me:pw@example.com", "nonsense"] {
        let (s, v) = sign_in_at(&env, "other", Some(address)).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{address}: {v}");
    }
    assert_eq!(env.rt.account("listenbrainz").unwrap().credential, TOKEN);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_redirect_takes_neither_token_nor_listens_along() {
    let env = setup().await;
    let elsewhere = own_server("thief", 200).await;
    let own = own_server("me", 200).await;
    sign_in_at(&env, TOKEN, Some(&format!("{}/lb", own.uri()))).await;
    play(&env, 1, now() - 100).await;
    own.reset().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(307).insert_header("location", format!("{}/lb/1/submit-listens", elsewhere.uri())))
        .mount(&own).await;
    pass(&env, now()).await;
    assert!(elsewhere.received_requests().await.unwrap().is_empty());
    assert_eq!(queue(&env)[0].1, "pending", "the listen is not lost");
}

/// The stand-in accepts any token as this person's.
async fn connect_as(env: &Env, name: &str, token: &str) -> StatusCode {
    env.mock.reset().await;
    let who = json!({"code": 200, "message": "Token valid.", "valid": true, "user_name": name});
    Mock::given(method("GET")).and(path("/1/validate-token")).respond_with(ResponseTemplate::new(200).set_body_json(who)).mount(&env.mock).await;
    let (status, body) = call(&env.app, "POST", "/api/scrobble/listenbrainz/connect", Some(json!({"token": token}))).await;
    assert!(!body.contains(token), "token leaked in connect response");
    status
}

#[tokio::test(flavor = "multi_thread")]
async fn waiting_plays_go_to_the_same_person_and_never_to_another() {
    let env = setup().await;
    assert_eq!(connect_as(&env, "alice", TOKEN).await, StatusCode::OK);
    play(&env, 1, now() - 300).await;
    mock_submit(&env, ResponseTemplate::new(401)).await;
    pass(&env, now()).await;

    // refused, then the same person with a new token
    assert_eq!(connect_as(&env, "Alice", "tok-2").await, StatusCode::OK);
    assert_eq!(queue(&env).len(), 1);
    mock_submit(&env, ResponseTemplate::new(200)).await;
    pass(&env, now()).await;
    assert_eq!(submits(&env).await.len(), 1);

    // refused again, then somebody else
    play(&env, 1, now() - 200).await;
    assert_eq!(connect_as(&env, "bob", "tok-3").await, StatusCode::OK);
    assert!(queue(&env).is_empty());
    mock_submit(&env, ResponseTemplate::new(200)).await;
    pass(&env, now()).await;
    assert!(submits(&env).await.is_empty());
    play(&env, 1, now() - 100).await;
    pass(&env, now()).await;
    assert_eq!(submits(&env).await.len(), 1, "the new person's own plays are sent");
}

#[tokio::test(flavor = "multi_thread")]
async fn plays_of_somebody_who_went_to_an_own_server_never_go_to_another_person() {
    let env = setup().await;
    assert_eq!(connect_as(&env, "alice", TOKEN).await, StatusCode::OK);
    play(&env, 1, now() - 300).await;
    let own = own_server("me", 200).await;
    let address = format!("{}/lb", own.uri());
    assert_eq!(sign_in_at(&env, "own-token", Some(&address)).await.0, StatusCode::OK);
    play(&env, 1, now() - 200).await;

    assert_eq!(connect_as(&env, "bob", "tok-2").await, StatusCode::OK);
    let left = queue(&env);
    assert_eq!(left.len(), 1, "alice's is gone, what waits for the own server stays: {left:?}");
    mock_submit(&env, ResponseTemplate::new(200)).await;
    pass(&env, now()).await;
    assert!(heard(&env.mock).await.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn plays_left_without_a_sign_in_are_not_given_to_the_next_one() {
    let env = setup().await;
    connect(&env).await;
    play(&env, 1, now() - 100).await;
    scrobble::secrets::update(&env.rt.secrets_path, |s| *s = Default::default()).unwrap();
    assert_eq!(connect_as(&env, "alice", TOKEN).await, StatusCode::OK);
    assert!(queue(&env).is_empty());
}

/// Nothing can be written to the sign-ins, which can still be read.
fn block_secrets(env: &Env) -> PathBuf {
    let in_the_way = env.rt.secrets_path.with_extension("json.tmp");
    std::fs::create_dir(&in_the_way).unwrap();
    in_the_way
}

#[tokio::test(flavor = "multi_thread")]
async fn sign_ins_that_cannot_be_written_leave_everything_as_it_was() {
    let env = setup().await;
    connect(&env).await;
    play(&env, 1, now() - 100).await;
    let in_the_way = block_secrets(&env);

    let (s, b) = call(&env.app, "DELETE", "/api/scrobble/listenbrainz", None).await;
    assert_eq!(s, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(b.contains("could not be erased") && !b.contains(TOKEN), "{b}");
    assert_eq!(connect_as(&env, "bob", "tok-2").await, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(queue(&env).len(), 1);
    let kept = scrobble::secrets::load(&env.rt.secrets_path).connections["listenbrainz"].clone();
    assert!(kept.credential == TOKEN && kept.user_name.as_deref() == Some("alice"));

    std::fs::remove_dir(in_the_way).unwrap();
    assert_eq!(call(&env.app, "DELETE", "/api/scrobble/listenbrainz", None).await.0, StatusCode::OK);
    assert!(queue(&env).is_empty());
}
