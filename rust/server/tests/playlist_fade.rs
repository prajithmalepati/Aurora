//! PUT /api/playlists/{id}: the fade and the colour of a playlist, and what a
//! save that does not speak of them leaves alone.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use std::sync::Arc;
use tokio::sync::Mutex;
use tower::ServiceExt;

use aurora_server::AppState;

fn app() -> axum::Router {
    aurora_server::build_router(Arc::new(AppState {
        conn: Mutex::new(aurora_core::db::open_memory().unwrap()),
        db_path: None,
        readers: Default::default(),
        addon_state: Arc::new(aurora_server::routes::addons::AddonState::new()),
        watcher_handle: None,
        aurora_token: None,
    }))
}

async fn call(app: &axum::Router, method: &str, uri: &str, body: Value) -> (StatusCode, Value) {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(if body.is_null() { String::new() } else { body.to_string() }))
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

fn fade(playlist: &Value) -> [Value; 3] {
    ["crossfade_enabled", "crossfade_duration_s", "crossfade_curve"].map(|k| playlist[k].clone())
}

#[tokio::test]
async fn own_fade_is_kept_until_it_is_spoken_of_again() {
    let app = app();
    let (_, made) = call(&app, "POST", "/api/playlists", json!({"name": "Road", "color": "#5eead4"})).await;
    let uri = format!("/api/playlists/{}", made["data"]["id"]);

    let own = json!({"crossfade_enabled": 1, "crossfade_duration_s": 7, "crossfade_curve": "lagged"});
    let (status, _) = call(&app, "PUT", &uri, own).await;
    assert_eq!(status, StatusCode::OK);
    let kept = [json!(1), json!(7), json!("lagged")];

    let (_, renamed) = call(&app, "PUT", &uri, json!({"name": "Road 2", "color": ""})).await;
    assert_eq!(fade(&renamed["data"]), kept);
    assert_eq!(renamed["data"]["color"], Value::Null, "an empty colour is none");
    let (_, detail) = call(&app, "GET", &uri, Value::Null).await;
    assert_eq!(fade(&detail["data"]), kept);

    let (status, _) = call(&app, "PUT", &uri, json!({"crossfade_curve": "zigzag"})).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    let back = json!({"crossfade_enabled": null, "crossfade_duration_s": null, "crossfade_curve": null});
    let (_, settings) = call(&app, "PUT", &uri, back).await;
    assert_eq!(fade(&settings["data"]), [Value::Null, Value::Null, Value::Null]);
}

#[tokio::test]
async fn a_smart_playlists_colour_can_be_taken_away() {
    let app = app();
    let (_, made) = call(
        &app,
        "POST",
        "/api/smart-playlists",
        json!({"name": "New", "color": "#5eead4", "emoji": "x", "query": "year:2000"}),
    )
    .await;
    let uri = format!("/api/smart-playlists/{}", made["data"]["id"]);
    let (_, renamed) = call(&app, "PUT", &uri, json!({"name": "Newer"})).await;
    assert_eq!(renamed["data"]["color"], "#5eead4");
    let (status, cleared) = call(&app, "PUT", &uri, json!({"color": null})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((&cleared["data"]["color"], &cleared["data"]["emoji"]), (&Value::Null, &json!("x")));
}
