//! A list that cannot be read is an error, never an empty list.

mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::{app_with, get, send};
use serde_json::json;

#[tokio::test]
async fn a_library_that_cannot_be_read_is_not_an_empty_one() {
    let (app, state, _dir) = app_with(None);
    for uri in ["/api/songs", "/api/tags", "/api/playlists"] {
        let answer = get(&app, uri).await;
        assert_eq!((answer.status, &answer.json()["data"]), (StatusCode::OK, &json!([])), "{uri}");
    }
    // tags are read for the songs there are, so there has to be one
    state
        .conn
        .lock()
        .await
        .execute_batch(
            "INSERT INTO songs (title, artist, created_at, updated_at) VALUES ('t', 'a', 'n', 'n');
             DROP TABLE song_tags; DROP TABLE playlist_songs;",
        )
        .unwrap();
    for uri in ["/api/songs", "/api/tags", "/api/playlists"] {
        let answer = get(&app, uri).await;
        assert_eq!(answer.status, StatusCode::INTERNAL_SERVER_ERROR, "{uri}");
        assert!(answer.json()["detail"].is_string(), "{uri}");
    }
}

#[tokio::test]
async fn a_changed_playlist_is_not_called_missing_when_the_list_cannot_be_read() {
    let (app, state, _dir) = app_with(None);
    // the name of the second is no text
    state
        .conn
        .lock()
        .await
        .execute_batch(
            "INSERT INTO playlists (id, name, created_at, updated_at) VALUES (1, 'One', 'n', 'n'), (2, x'00', 'n', 'n')",
        )
        .unwrap();
    let request = Request::put("/api/playlists/1")
        .header("content-type", "application/json")
        .body(Body::from(json!({"name": "First"}).to_string()))
        .unwrap();
    assert_eq!(send(&app, request).await.status, StatusCode::INTERNAL_SERVER_ERROR);
}
