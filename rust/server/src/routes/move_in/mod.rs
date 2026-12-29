//! Playlists from other services: looked at first, by a link or in Spotify's own download. What is found goes back to
//! the window as lists in Aurora's own JSON, and each comes in by [`super::import_playlist`], as a file does.

mod download;
mod services;

use std::sync::Arc;
use std::time::Duration;

use aurora_core::csv_list::Entry;
use aurora_core::db::brought_in;
use aurora_core::db::queries::{self, ImportSong};
use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{DefaultBodyLimit, Multipart, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{envelope, lyrics};
use crate::AppState;

/// Routes owned by this module, merged into the API router.
pub(crate) fn router() -> axum::Router<Arc<AppState>> {
    axum::Router::new()
        .route("/api/playlists/look/link", post(look_link))
        .route(
            "/api/playlists/look/files",
            // Spotify's account data, a year of listening included
            post(look_files).layer(DefaultBodyLimit::max(64 * 1024 * 1024)),
        )
        .route("/api/playlists/import/undo", post(undo))
}

/// What to answer instead of a list, in words for the window.
#[derive(Debug, PartialEq)]
struct Refusal(StatusCode, String);

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "detail": self.1 }))).into_response()
    }
}

/// The service shows only the first songs of the list.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Cut {
    first: usize,
    /// The length of the whole list, where the service tells it.
    of: Option<usize>,
}

#[derive(Debug)]
struct Found {
    name: String,
    songs: Vec<Entry>,
    cut: Option<Cut>,
}

/// A text of someone else's page: one line, of a length a name can have.
fn word(value: &Value) -> String {
    let text = value.as_str().unwrap_or_default();
    let line: String = text.chars().take(500).map(|c| if c.is_control() || c == '\u{a0}' { ' ' } else { c }).collect();
    line.trim().to_string()
}

#[derive(Deserialize)]
struct Pasted {
    url: String,
}

/// POST /api/playlists/look/link: the public playlist a link leads to. Nothing is saved.
async fn look_link(State(state): State<Arc<AppState>>, form: Result<Json<Pasted>, JsonRejection>) -> Response {
    let Ok(Json(form)) = form else {
        return envelope::bad_request("The request body is not what this expects").into_response();
    };
    let found = async {
        let link = services::Link::read(&form.url)?;
        let client = lyrics::client(Duration::from_secs(30))
            .ok_or_else(|| Refusal(StatusCode::INTERNAL_SERVER_ERROR, "The list could not be asked for.".into()))?;
        let found = services::fetch(&client, link.service.address(), &link).await?;
        if found.songs.is_empty() {
            return Err(Refusal(StatusCode::BAD_REQUEST, "This playlist has no songs.".into()));
        }
        Ok((link.service.name(), found))
    };
    match found.await {
        Ok((service, found)) => shown(&state, service, vec![found]).await,
        Err(refusal) => refusal.into_response(),
    }
}

/// POST /api/playlists/look/files: the ZIP of Spotify's download, or files out of it. Nothing is saved.
async fn look_files(State(state): State<Arc<AppState>>, mut multipart: Multipart) -> Response {
    let mut files = Vec::new();
    loop {
        let field = match multipart.next_field().await {
            Ok(Some(field)) => field,
            Ok(None) => break,
            Err(e) => return Refusal(e.status(), "The file could not be read.".into()).into_response(),
        };
        let name = field.file_name().unwrap_or_default().to_string();
        match field.bytes().await {
            Ok(bytes) => files.push((name, bytes.to_vec())),
            Err(e) => {
                let why = "This file is too large to read. Unpack it and choose its Playlist files.";
                return Refusal(e.status(), why.into()).into_response();
            }
        }
    }
    // unpacking takes a moment
    match tokio::task::spawn_blocking(move || download::read(files)).await {
        Ok(Ok(lists)) => shown(&state, "Spotify", lists).await,
        Ok(Err(refusal)) => refusal.into_response(),
        Err(_) => Refusal(StatusCode::INTERNAL_SERVER_ERROR, "The file could not be read.".into()).into_response(),
    }
}

#[derive(Deserialize)]
struct BroughtIn {
    lists: Vec<Made>,
}

/// A playlist and the stamp the import answered with.
#[derive(Deserialize)]
struct Made {
    id: i64,
    stamp: String,
}

/// POST /api/playlists/import/undo: takes away the playlists that still are as they came in.
async fn undo(State(state): State<Arc<AppState>>, form: Result<Json<BroughtIn>, JsonRejection>) -> Response {
    let Ok(Json(form)) = form else {
        return envelope::bad_request("The request body is not what this expects").into_response();
    };
    let lists: Vec<(i64, String)> = form.lists.into_iter().map(|made| (made.id, made.stamp)).collect();
    let conn = state.conn.lock().await;
    match brought_in::take_back(&conn, &lists) {
        Ok(done) => envelope::ok(json!(done), "ok").into_response(),
        Err(e) => Refusal(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// The lists, and how much of each the library has already.
async fn shown(state: &AppState, service: &str, lists: Vec<Found>) -> Response {
    let wanted: Vec<Vec<ImportSong>> =
        lists.iter().map(|list| list.songs.iter().cloned().map(ImportSong::from).collect()).collect();
    let looked = {
        let conn = state.conn.lock().await;
        queries::look_at_lists(&conn, &wanted).and_then(|here| {
            let names = lists.iter().map(|list| queries::playlist_named(&conn, &list.name)).collect::<Result<Vec<_>, _>>()?;
            Ok((here, names))
        })
    };
    let (here, taken) = match looked {
        Ok(looked) => looked,
        Err(e) => return Refusal(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let lists: Vec<Value> = lists
        .iter()
        .zip(here)
        .zip(taken)
        .map(|((list, here), taken)| {
            let songs: Vec<Value> = list
                .songs
                .iter()
                .map(|s| {
                    json!({"title": s.title, "artist": s.artist, "album": s.album, "duration": s.duration, "isrc": s.isrc})
                })
                .collect();
            json!({
                "name": list.name,
                "songs": songs,
                "here": here,
                "name_taken": taken,
                "cut": list.cut.map(|cut| json!({"first": cut.first, "of": cut.of})),
            })
        })
        .collect();
    envelope::ok(json!({ "service": service, "lists": lists }), "ok").into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use tokio::sync::Mutex;
    use tower::ServiceExt;

    fn app() -> axum::Router {
        let conn = aurora_core::db::open_memory().unwrap();
        conn.execute(
            "INSERT INTO songs (id, title, artist, album, duration, file_path, source, created_at, updated_at) \
             VALUES (1, 'Low Tide', 'Mira Vale', 'Harbor', 200, '/m/1.flac', 'manual', 'x', 'x')",
            [],
        )
        .unwrap();
        crate::build_router(Arc::new(AppState {
            conn: Mutex::new(conn),
            db_path: None,
            addon_state: Arc::new(crate::routes::addons::AddonState::new()),
            watcher_handle: None,
            aurora_token: None,
            readers: Default::default(),
        }))
    }

    async fn call(app: &axum::Router, method: &str, uri: &str, kind: &str, body: Vec<u8>) -> (StatusCode, Value) {
        let request = Request::builder().method(method).uri(uri).header("content-type", kind).body(Body::from(body)).unwrap();
        let answer = app.clone().oneshot(request).await.unwrap();
        let status = answer.status();
        let bytes = answer.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or_default())
    }

    async fn send(app: &axum::Router, uri: &str, name: &str, file: &[u8]) -> (StatusCode, Value) {
        let head = format!("--b\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n\r\n");
        let body = [head.as_bytes(), file, b"\r\n--b--\r\n"].concat();
        call(app, "POST", uri, "multipart/form-data; boundary=b", body).await
    }

    #[tokio::test]
    async fn a_download_is_looked_at_and_then_comes_in_like_a_file() {
        let app = app();
        let song = |title: &str| json!({"artist": "Mira Vale", "album": "Harbor", "track": title, "uri": "x"});
        let library = json!({"tracks": [song("Low Tide"), song("Paper Boats")]}).to_string();
        let zip = download::tests::zip(&[("Spotify Account Data/YourLibrary.json", library.as_bytes())]);

        let look = async || {
            let (status, answer) = send(&app, "/api/playlists/look/files", "my_spotify_data.zip", &zip).await;
            assert_eq!(status, 200, "{answer}");
            answer["data"]["lists"][0].clone()
        };
        let list = look().await;
        assert_eq!((&list["name"], &list["here"]), (&json!("Liked on Spotify"), &json!(1)));
        assert_eq!((&list["name_taken"], &list["cut"]), (&json!(false), &Value::Null));
        let (_, all) = call(&app, "GET", "/api/playlists", "application/json", Vec::new()).await;
        assert_eq!(all["data"], json!([]), "looking saves nothing");

        // the same list twice: the second gets a number
        let file = json!({"playlist": {"name": list["name"]}, "songs": list["songs"]}).to_string();
        for name in ["Liked on Spotify", "Liked on Spotify (1)"] {
            let (status, done) = send(&app, "/api/playlists/import", "list.json", file.as_bytes()).await;
            assert_eq!(status, 200, "{done}");
            assert_eq!(done["data"]["name"], name);
            assert_eq!(done["data"]["matched_count"], 1);
            assert_eq!(done["data"]["unmatched_paths"], json!(["Mira Vale - Paper Boats"]));
        }
        assert_eq!(look().await["name_taken"], true);

        let (_, done) = send(&app, "/api/playlists/import", "list.json", file.as_bytes()).await;
        let made = json!({"lists": [{"id": done["data"]["playlist_id"], "stamp": done["data"]["stamp"]}]}).to_string();
        let (status, undone) = call(&app, "POST", "/api/playlists/import/undo", "application/json", made.into_bytes()).await;
        assert_eq!((status, &undone["data"]), (StatusCode::OK, &json!({"removed": [done["data"]["playlist_id"]], "kept": []})));
        let (_, left) = call(&app, "GET", "/api/playlists", "application/json", Vec::new()).await;
        assert_eq!(left["data"].as_array().map(Vec::len), Some(2));
    }

    #[tokio::test]
    async fn a_link_to_somewhere_else_is_refused() {
        let app = app();
        for (body, detail) in [
            (json!({"url": "http://127.0.0.1:1/playlist/1"}), "This is not a link to a playlist on Spotify, Deezer, Apple Music or YouTube."),
            (json!({}), "The request body is not what this expects"),
        ] {
            let body = body.to_string().into_bytes();
            let (status, answer) = call(&app, "POST", "/api/playlists/look/link", "application/json", body).await;
            assert_eq!((status, &answer["detail"]), (StatusCode::BAD_REQUEST, &json!(detail)));
        }
    }

    #[test]
    fn a_name_is_one_line_of_plain_text() {
        assert_eq!(word(&json!(" A\nB\u{0}<i>\u{a0}C ")), "A B <i> C");
        assert_eq!(word(&json!("é".repeat(600))).chars().count(), 500);
        assert_eq!(word(&json!(7)), "");
    }
}
