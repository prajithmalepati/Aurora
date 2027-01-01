//! Words in another language's letters, and words the listener chooses. Only a local stand-in for LRCLIB is ever asked.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tokio::sync::Mutex;
use tower::ServiceExt;
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

use aurora_server::AppState;

// the address is one for the whole process: one test at a time sets it
static ONE: Mutex<()> = Mutex::const_new(());

const TELUGU: &str = "[00:01.00] వాన కురిసింది నిన్న రాత్రి\n[00:05.00] ఇల్లు తడిసింది";
const HINDI: &str = "[00:01.00] कल रात बारिश हुई थी\n[00:05.00] घर भीग गया सारा";

struct World {
    app: axum::Router,
    lrclib: MockServer,
}

/// A song of YouTube in a list, and what LRCLIB has under its film's name.
async fn world(list: &str, words: &str) -> World {
    let lrclib = MockServer::start().await;
    #[expect(clippy::disallowed_methods, reason = "the server reads it from there")]
    // SAFETY: Rust's reads of the environment are locked, and one test at a time sets this variable.
    unsafe { std::env::set_var("AURORA_LRCLIB_URL", lrclib.uri()) };
    let hits = json!([{
        "id": 7, "trackName": "Vaana (From \"Illu\")", "artistName": "Mira Vale", "albumName": "Hits", "duration": 200.0,
        "syncedLyrics": words, "plainLyrics": "-",
    }, {
        "id": 8, "trackName": "Vaana", "artistName": "Mira Vale", "albumName": "Illu", "duration": 260.0, "syncedLyrics": TELUGU, "plainLyrics": "-",
    }]);
    Mock::given(path("/api/search")).respond_with(ResponseTemplate::new(200).set_body_json(&hits)).mount(&lrclib).await;
    Mock::given(path("/api/get/8")).respond_with(ResponseTemplate::new(200).set_body_json(&hits[1])).mount(&lrclib).await;
    let conn = aurora_core::db::open_memory().unwrap();
    conn.execute_batch(&format!(
        "INSERT INTO songs (id, title, artist, album, duration, source, external_id, created_at, updated_at) \
         VALUES (1, 'Vaana', 'Mira Vale', 'Illu', 200, 'addon:aurora.youtube', 'aaaaaaaaaa1', 'x', 'x');
         INSERT INTO playlists (id, name, created_at, updated_at) VALUES (1, '{list}', 'x', 'x');
         INSERT INTO playlist_songs (playlist_id, song_id, position, added_at) VALUES (1, 1, 0, 'x');"
    ))
    .unwrap();
    let state = Arc::new(AppState {
        conn: Mutex::new(conn),
        db_path: None,
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    });
    World { app: aurora_server::build_router(state), lrclib }
}

impl World {
    async fn ask(&self, how: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
        let request = Request::builder().method(how).uri(uri).header("content-type", "application/json");
        let answer = self.app.clone().oneshot(request.body(body.map_or(Body::empty(), |b| Body::from(b.to_string()))).unwrap()).await.unwrap();
        let status = answer.status();
        let bytes = answer.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null)["data"].clone())
    }

    async fn words(&self) -> Value {
        self.ask("GET", "/api/songs/1/lyrics?online=1", None).await.1
    }

    async fn choose(&self, choice: Value) -> Value {
        self.ask("PUT", "/api/songs/1/lyrics/choice", Some(choice)).await.1
    }
}

#[tokio::test]
async fn words_all_in_another_languages_letters_wait_for_a_yes() {
    let _one = ONE.lock().await;
    let w = world("telugu", HINDI).await;
    for _ in 0..2 {
        let held = w.words().await;
        assert_eq!((&held["source"], &held["language"]), (&json!("lrclib_other"), &json!("hindi")));
    }
    assert_eq!(w.lrclib.received_requests().await.unwrap().len(), 2, "it is remembered");
    let said_yes = w.choose(json!("others")).await;
    assert_eq!((&said_yes["source"], &said_yes["language"]), (&json!("chosen"), &Value::Null));
    assert_eq!(w.words().await["source"], "chosen");
}

#[tokio::test]
async fn a_song_in_two_languages_has_its_words() {
    let _one = ONE.lock().await;
    let w = world("telugu", &format!("{HINDI}\n{TELUGU}")).await;
    assert_eq!(w.words().await["source"], "lrclib");
}

#[tokio::test]
async fn without_a_word_about_its_language_every_song_has_what_was_found() {
    let _one = ONE.lock().await;
    let w = world("Road", HINDI).await;
    assert_eq!(w.words().await["source"], "lrclib");
}

#[tokio::test]
async fn the_listener_finds_the_words_and_they_stay() {
    let _one = ONE.lock().await;
    let w = world("Road", HINDI).await;
    w.words().await;
    let (_, found) = w.ask("GET", "/api/songs/1/lyrics/search", None).await;
    assert_eq!(found["q"], "vaana illu");
    assert_eq!(found["hits"].as_array().unwrap().iter().map(|h| h["id"].as_i64().unwrap()).collect::<Vec<_>>(), [7, 8], "as long as the song first");
    assert_eq!(found["hits"][1]["first"][0], "వాన కురిసింది నిన్న రాత్రి");
    assert_eq!(w.choose(json!({ "hit": 8 })).await["source"], "chosen");
    assert_eq!(w.words().await["synced"][0]["line"], "వాన కురిసింది నిన్న రాత్రి");
    // no lookup of Aurora's own replaces them, also not without one
    assert_eq!(w.ask("GET", "/api/songs/1/lyrics", None).await.1["source"], "chosen");

    let typed = w.choose(json!({ "text": "[00:02.00]one\n[00:03.00]two" })).await;
    assert_eq!((&typed["source"], &typed["synced"][1]["t_ms"]), (&json!("typed"), &json!(3000)));
    assert_eq!(w.choose(json!({ "text": "no times" })).await["plain"], "no times");

    assert_eq!(w.choose(json!("nothing")).await["source"], "refused");
    let none = w.words().await;
    assert_eq!((&none["source"], &none["synced"], &none["plain"]), (&json!("refused"), &Value::Null, &Value::Null));

    w.ask("DELETE", "/api/songs/1/lyrics/choice", None).await;
    assert_eq!(w.words().await["source"], "lrclib");
}

#[tokio::test]
async fn a_search_goes_by_the_listeners_words_and_says_when_it_cannot() {
    let _one = ONE.lock().await;
    let w = world("Road", HINDI).await;
    w.lrclib.reset().await;
    Mock::given(method("GET")).and(path("/api/search")).and(query_param("q", "rain")).respond_with(ResponseTemplate::new(200).set_body_json(json!([]))).mount(&w.lrclib).await;
    let (status, found) = w.ask("GET", "/api/songs/1/lyrics/search?q=%20rain", None).await;
    assert_eq!((status, &found["hits"]), (StatusCode::OK, &json!([])));
    w.lrclib.reset().await;
    Mock::given(path("/api/search")).respond_with(ResponseTemplate::new(500)).mount(&w.lrclib).await;
    assert_eq!(w.ask("GET", "/api/songs/1/lyrics/search?q=rain", None).await.0, StatusCode::BAD_GATEWAY);
    assert_eq!(w.ask("GET", "/api/songs/2/lyrics/search", None).await.0, StatusCode::NOT_FOUND);
    assert_eq!(w.ask("PUT", "/api/songs/1/lyrics/choice", Some(json!({ "text": "  " }))).await.0, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn words_that_come_too_early_are_set_right_until_there_are_others() {
    let _one = ONE.lock().await;
    let w = world("Telugu evenings", TELUGU).await;
    assert_eq!(w.words().await["shift_ms"], 0);
    assert_eq!(w.ask("PUT", "/api/songs/1/lyrics/shift", Some(json!({"ms": -1500}))).await.0, StatusCode::OK);
    assert_eq!(w.words().await["shift_ms"], -1500);
    assert_eq!(w.ask("PUT", "/api/songs/9/lyrics/shift", Some(json!({"ms": 1}))).await.0, StatusCode::NOT_FOUND);
    assert_eq!(w.choose(json!({"hit": 8})).await["shift_ms"], 0);
    assert_eq!(w.words().await["shift_ms"], 0);
}
