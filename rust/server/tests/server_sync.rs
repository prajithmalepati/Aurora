//! Syncing a user's server. Only a local wiremock server is contacted.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

#[path = "common/cut.rs"]
mod cut;

use std::time::{Duration, Instant};

use aurora_core::db::servers::{self, Gone};
use aurora_core::music::Music;
use aurora_core::rusqlite::Connection;
use aurora_core::subsonic::{Client, Credential, Error};
use aurora_server::server_sync::{Claim, Failure, Outcome, run};
use serde_json::{Value, json};
use tokio::sync::Mutex;
use wiremock::matchers::{path, query_param};
use wiremock::{Mock, MockServer, Request, ResponseTemplate};

fn ok(mut body: Value) -> ResponseTemplate {
    let mut r = json!({"status": "ok", "version": "1.16.1"});
    r.as_object_mut().unwrap().append(body.as_object_mut().unwrap());
    ResponseTemplate::new(200).set_body_json(json!({"subsonic-response": r}))
}

fn song(id: usize, title: &str) -> Value {
    json!({"id": id.to_string(), "title": title, "artist": "A", "album": "Al", "duration": 100,
           "suffix": "flac", "coverArt": format!("c{id}")})
}

fn page(ids: std::ops::Range<usize>) -> ResponseTemplate {
    let list: Vec<Value> = ids.map(|i| song(i, &format!("Song {i}"))).collect();
    ok(json!({"searchResult3": {"song": list}}))
}

async fn at(server: &MockServer, offset: usize, answer: ResponseTemplate) {
    Mock::given(path("/rest/search3"))
        .and(query_param("songOffset", offset.to_string()))
        .respond_with(answer)
        .mount(server)
        .await;
}

struct Fixture {
    server: MockServer,
    db: Mutex<Connection>,
    client: Music,
    id: i64,
}

async fn fixture() -> Fixture {
    let server = MockServer::start().await;
    let conn = aurora_core::db::open_memory().unwrap();
    let id = servers::insert(&conn, "subsonic", "S", &server.uri(), "demo").unwrap();
    let cred = Credential::Password { username: "demo".into(), password: "pw-SECRET-77".into() };
    let client = Client::new(&server.uri(), cred).unwrap().into();
    Fixture { server, db: Mutex::new(conn), client, id }
}

impl Fixture {
    async fn sync(&self) -> Result<Outcome, Failure> {
        run(&self.db, &self.client, self.id, Gone::HoldBack, |_| {}, std::future::pending()).await
    }

    async fn count(&self, sql: &str) -> i64 {
        self.db.lock().await.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    async fn record(&self) -> servers::Server {
        servers::get(&*self.db.lock().await, self.id).unwrap().unwrap()
    }
}

const MISSING: &str = "SELECT COUNT(*) FROM songs WHERE missing_since IS NOT NULL";
const SONGS: &str = "SELECT COUNT(*) FROM songs";

#[tokio::test]
async fn songs_are_added_changed_and_marked_missing_but_never_deleted() {
    let f = fixture().await;
    at(&f.server, 0, page(1..4)).await;
    at(&f.server, 3, page(0..0)).await;
    let first = f.sync().await.unwrap();
    assert_eq!((first.counts.added, first.missing, first.complete), (3, 0, true));
    assert!(f.record().await.last_sync_at.is_some());

    f.server.reset().await;
    at(&f.server, 0, ok(json!({"searchResult3": {"song": [song(1, "Song 1"), song(2, "Renamed")]}}))).await;
    at(&f.server, 2, page(0..0)).await;
    let second = f.sync().await.unwrap();
    assert_eq!((second.counts.updated, second.counts.unchanged, second.missing), (1, 1, 1));
    assert_eq!(f.count(SONGS).await, 3);
    assert_eq!(f.count(MISSING).await, 1);
}

#[tokio::test]
async fn a_pass_gives_waiting_rows_their_songs() {
    use aurora_core::db::queries::{ImportSong, import_playlist};
    let f = fixture().await;
    let line = |title: &str, isrc: Option<&str>| ImportSong {
        title: title.into(),
        artist: "A".into(),
        isrc: isrc.map(Into::into),
        ..ImportSong::default()
    };
    let lines = [line("Song 2", None), line("Other name", Some("USABC1100001")), line("Song 9", None)];
    import_playlist(&*f.db.lock().await, "P", None, None, None, None, None, &lines).unwrap();
    let mut named = song(3, "Song 3");
    named["isrc"] = json!(["USABC1100001"]);
    at(&f.server, 0, ok(json!({"searchResult3": {"song": [song(2, "Song 2"), named]}}))).await;
    at(&f.server, 2, page(0..0)).await;
    f.sync().await.unwrap();
    let places = "SELECT GROUP_CONCAT(external_id * 10 + position, '') + 0 FROM \
                  (SELECT external_id, position FROM playlist_songs JOIN songs ON songs.id = song_id ORDER BY position)";
    assert_eq!(f.count(places).await, 2031);
    assert_eq!(f.count("SELECT position FROM playlist_missing").await, 2);
}

/// Forty songs under other ids, as a server set up anew gives them.
fn renamed() -> ResponseTemplate {
    let list: Vec<Value> = (1..41).map(|i| {
        let mut s = song(i, &format!("Song {i}"));
        s["id"] = json!(format!("n{i}"));
        s
    }).collect();
    ok(json!({"searchResult3": {"song": list}}))
}

const IN_PLAYLIST: &str = "SELECT COUNT(*) FROM playlist_songs p JOIN songs s ON s.id = p.song_id \
     WHERE s.id = 7 AND s.external_id = 'n7' AND s.missing_since IS NULL";

async fn forty_in_a_playlist() -> Fixture {
    let f = fixture().await;
    at(&f.server, 0, page(1..41)).await;
    at(&f.server, 40, page(0..0)).await;
    f.sync().await.unwrap();
    f.db.lock().await.execute_batch(
        "INSERT INTO playlists (name, created_at, updated_at) VALUES ('P', 'x', 'x');
         INSERT INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (1, 7, 0, 'x')",
    ).unwrap();
    f.server.reset().await;
    f
}

#[tokio::test]
async fn a_server_that_gives_new_ids_keeps_its_songs() {
    let f = forty_in_a_playlist().await;
    at(&f.server, 0, renamed()).await;
    at(&f.server, 40, page(0..0)).await;
    let out = f.sync().await.unwrap();
    assert_eq!((out.counts.added, out.missing, out.held_back, out.complete), (0, 0, 0, true));
    assert_eq!((f.count(SONGS).await, f.count(MISSING).await, f.count(IN_PLAYLIST).await), (40, 0, 1));
}

#[tokio::test]
async fn new_ids_are_followed_after_a_pass_that_broke_off() {
    let f = forty_in_a_playlist().await;
    at(&f.server, 0, renamed()).await;
    at(&f.server, 40, ResponseTemplate::new(500)).await;
    f.sync().await.unwrap_err();
    assert_eq!((f.count(SONGS).await, f.count(MISSING).await, f.count(IN_PLAYLIST).await), (80, 0, 0));

    f.server.reset().await;
    at(&f.server, 0, renamed()).await;
    at(&f.server, 40, page(50..51)).await;
    at(&f.server, 41, page(0..0)).await;
    let out = f.sync().await.unwrap();
    assert_eq!((out.counts.added, out.missing, out.held_back), (1, 0, 0), "only the one that is new");
    assert_eq!((f.count(SONGS).await, f.count(MISSING).await, f.count(IN_PLAYLIST).await), (41, 0, 1));
}

#[tokio::test]
async fn a_failed_pass_marks_nothing_missing_and_records_why() {
    let f = fixture().await;
    at(&f.server, 0, page(1..4)).await;
    at(&f.server, 3, page(0..0)).await;
    f.sync().await.unwrap();

    f.server.reset().await;
    at(&f.server, 0, page(4..6)).await;
    // The answer echoes the request, token and all.
    Mock::given(path("/rest/search3"))
        .and(query_param("songOffset", "2"))
        .respond_with(|req: &Request| {
            ResponseTemplate::new(200).set_body_json(json!({"subsonic-response": {
                "status": "failed", "error": {"code": 0, "message": req.url.as_str()}}}))
        })
        .mount(&f.server)
        .await;
    assert_eq!(f.sync().await, Err(Failure::Remote(Error::Server(0))));
    assert_eq!(f.count(MISSING).await, 0);
    assert_eq!(f.count(SONGS).await, 5, "what was finished stays");
    assert_eq!(f.record().await.last_error.as_deref(), Some("The server reported an error (code 0)"));
}

#[tokio::test]
async fn an_incomplete_pass_marks_nothing_missing() {
    let f = fixture().await;
    at(&f.server, 0, page(1..3)).await;
    at(&f.server, 2, page(0..0)).await;
    f.sync().await.unwrap();

    f.server.reset().await;
    at(&f.server, 0, page(0..0)).await;
    Mock::given(path("/rest/getAlbumList2"))
        .and(query_param("offset", "0"))
        .respond_with(ok(json!({"albumList2": {"album": [{"id": "gone"}]}})))
        .mount(&f.server)
        .await;
    Mock::given(path("/rest/getAlbumList2"))
        .and(query_param("offset", "1"))
        .respond_with(ok(json!({"albumList2": {}})))
        .mount(&f.server)
        .await;
    Mock::given(path("/rest/getAlbum"))
        .respond_with(ok(json!({"status": "failed", "error": {"code": 70}})))
        .mount(&f.server)
        .await;
    let out = f.sync().await.unwrap();
    assert_eq!((out.complete, out.missing), (false, 0));
    assert_eq!(f.count(MISSING).await, 0);
}

#[tokio::test]
async fn an_incomplete_pass_does_not_count_as_read() {
    let f = fixture().await;
    f.db.lock().await.execute_batch("UPDATE servers SET last_sync_at = 'before', last_error = 'x'").unwrap();
    at(&f.server, 0, page(0..0)).await;
    Mock::given(path("/rest/getAlbumList2"))
        .and(query_param("offset", "0"))
        .respond_with(ok(json!({"albumList2": {"album": [{"id": "gone"}]}})))
        .mount(&f.server)
        .await;
    Mock::given(path("/rest/getAlbumList2"))
        .respond_with(ok(json!({"albumList2": {}})))
        .mount(&f.server)
        .await;
    Mock::given(path("/rest/getAlbum"))
        .respond_with(ok(json!({"status": "failed", "error": {"code": 70}})))
        .mount(&f.server)
        .await;
    assert!(!f.sync().await.unwrap().complete);
    let s = f.record().await;
    assert_eq!((s.last_sync_at.as_deref(), s.last_error), (Some("before"), None));
}

#[tokio::test]
async fn cancel_stops_a_waiting_pass_and_the_library_stays_usable() {
    let f = fixture().await;
    at(&f.server, 0, page(1..3)).await;
    at(&f.server, 2, page(3..4).set_delay(Duration::from_secs(20))).await;
    f.db.lock()
        .await
        .execute_batch(&format!(
            "INSERT INTO songs (title, artist, source, external_id, created_at, updated_at)
             VALUES ('old', 'A', 'server:{}', 'zz', 'x', 'x')",
            f.id
        ))
        .unwrap();
    let started = Instant::now();
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    let pass = run(&f.db, &f.client, f.id, Gone::HoldBack, |_| {}, async move {
        let _ = rx.await;
    });
    let user = async {
        tokio::time::sleep(Duration::from_millis(500)).await;
        // The first batch is written and the database is free again.
        let n = tokio::time::timeout(Duration::from_millis(200), f.count(SONGS)).await.unwrap();
        tx.send(()).unwrap();
        n
    };
    let (out, during) = tokio::join!(pass, user);
    assert_eq!(during, 3);
    assert_eq!(out, Err(Failure::Cancelled));
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_eq!(f.count(MISSING).await, 0);
    assert_eq!(f.record().await.last_error.as_deref(), Some("The sync was cancelled"));
}

#[tokio::test]
async fn twenty_thousand_songs_in_under_thirty_seconds() {
    let f = fixture().await;
    for p in 0..40 {
        at(&f.server, p * 500, page(p * 500..(p + 1) * 500)).await;
    }
    at(&f.server, 20_000, page(0..0)).await;
    let started = Instant::now();
    assert_eq!(f.sync().await.unwrap().counts.added, 20_000);
    let first = started.elapsed();
    assert_eq!(f.sync().await.unwrap().counts.unchanged, 20_000);
    let second = started.elapsed() - first;
    eprintln!("20000 songs: first pass {first:?}, second {second:?}");
    assert!(first < Duration::from_secs(30) && second < Duration::from_secs(30));
}

#[test]
fn one_pass_per_server_at_a_time() {
    let db = std::path::Path::new("/nowhere/claims.db");
    let first = Claim::take(db, 1).unwrap();
    assert!(Claim::take(db, 1).is_none());
    assert!(Claim::held(db, 1));
    assert!(Claim::take(db, 2).is_some());
    drop(first);
    assert!(!Claim::held(db, 1));
    assert!(Claim::take(db, 1).is_some());
}

#[tokio::test]
async fn a_pass_ended_by_a_bad_answer_marks_nothing_missing() {
    let f = fixture().await;
    at(&f.server, 0, page(1..3)).await;
    at(&f.server, 2, page(0..0)).await;
    f.sync().await.unwrap();

    f.server.reset().await;
    at(&f.server, 0, page(3..4)).await;
    let long = json!({"id": "x".repeat(513), "title": "t"});
    at(&f.server, 1, ok(json!({"searchResult3": {"song": [long]}}))).await;
    assert_eq!(f.sync().await, Err(Failure::Remote(Error::NotSubsonic("it gave an id that is too long"))));
    assert_eq!(f.count(MISSING).await, 0);
}

/// An unmounted music drive or a database being rebuilt answers successfully
/// with nothing.
#[tokio::test]
async fn an_empty_server_marks_nothing_missing() {
    let f = fixture().await;
    at(&f.server, 0, page(1..3)).await;
    at(&f.server, 2, page(0..0)).await;
    f.sync().await.unwrap();

    f.server.reset().await;
    at(&f.server, 0, page(0..0)).await;
    Mock::given(path("/rest/getAlbumList2"))
        .respond_with(ok(json!({"albumList2": {}})))
        .mount(&f.server)
        .await;
    let out = f.sync().await.unwrap();
    assert_eq!((out.complete, out.missing), (false, 0));
    assert_eq!(f.count(MISSING).await, 0);
}

#[tokio::test]
async fn an_empty_server_and_an_empty_library_are_a_complete_pass() {
    let f = fixture().await;
    at(&f.server, 0, page(0..0)).await;
    Mock::given(path("/rest/getAlbumList2"))
        .respond_with(ok(json!({"albumList2": {}})))
        .mount(&f.server)
        .await;
    assert!(f.sync().await.unwrap().complete);
}

/// Two songs of five came before the answer that ends the pass.
#[tokio::test]
async fn a_refusal_or_a_strange_page_in_mid_pass_marks_nothing_missing() {
    let f = fixture().await;
    at(&f.server, 0, page(1..6)).await;
    at(&f.server, 5, page(0..0)).await;
    f.sync().await.unwrap();
    let login = ResponseTemplate::new(200).set_body_raw("<html><form>Sign in</form></html>", "text/html");
    let answers = [
        ("401", ResponseTemplate::new(401), "wrong_credentials"),
        ("403", ResponseTemplate::new(403), "wrong_credentials"),
        ("500", ResponseTemplate::new(500), "server_error"),
        ("a login page", login, "not_subsonic"),
    ];
    for (name, answer, kind) in answers {
        f.server.reset().await;
        at(&f.server, 0, page(1..3)).await;
        at(&f.server, 2, answer).await;
        assert_eq!(f.sync().await.unwrap_err().kind(), kind, "{name}");
        assert_eq!((f.count(MISSING).await, f.count(SONGS).await), (0, 5), "{name}");
    }
}

#[tokio::test]
async fn a_connection_cut_in_mid_pass_marks_nothing_missing() {
    let f = fixture().await;
    at(&f.server, 0, page(1..6)).await;
    at(&f.server, 5, page(0..0)).await;
    f.sync().await.unwrap();
    let first = json!({"subsonic-response": {"status": "ok", "version": "1.16.1",
        "searchResult3": {"song": [song(1, "Song 1"), song(2, "Song 2")]}}});
    for sized in [true, false] {
        let address = cut::cutting("200 OK", first.to_string(), "{\"subsonic-response\": {\"status\": \"ok\"", sized).await;
        let cred = Credential::Password { username: "demo".into(), password: "pw-SECRET-77".into() };
        let client = Client::new(&address, cred).unwrap().into();
        let out = run(&f.db, &client, f.id, Gone::HoldBack, |_| {}, std::future::pending()).await;
        assert!(matches!(out, Err(Failure::Remote(_))), "{out:?}");
        assert_eq!((f.count(MISSING).await, f.count(SONGS).await), (0, 5));
    }
}
