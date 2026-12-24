//! A file of the user's cloud storage, wherever the storage passes it on to.

use aurora_core::subsonic::Error;
use aurora_core::webdav::{Client, Got, refusal};

use crate::routes::addons::{AddonState, fetch_public};

/// The file or its range: 200, 206, 416, or a 429 or 503 to wait for.
pub async fn file(
    addons: &AddonState,
    client: &Client,
    path: &str,
    range: Option<&str>,
) -> Result<reqwest::Response, Error> {
    let asked = async {
        match client.get(path, range).await? {
            Got::Answer(resp) => Ok(resp),
            Got::Elsewhere(url) => fetch_public(addons, url.as_str(), range)
                .await
                .ok_or(Error::Unreachable("the address it sends the file on to cannot be used")),
        }
    };
    let resp = tokio::time::timeout(client.limits().first_byte, asked)
        .await
        .map_err(|_| Error::Unreachable("it did not answer in time"))??;
    match resp.status().as_u16() {
        200 | 206 | 416 | 429 | 503 => Ok(resp),
        403 => Err(Error::Server(403)),
        other => Err(refusal(other)),
    }
}

#[cfg(test)]
mod tests {
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;

    const AUTH: &str = "Basic ZGVtbzpyaWdodCBob3JzZQ==";

    async fn redirecting(to: &str) -> MockServer {
        let server = MockServer::start().await;
        Mock::given(method("GET")).and(path("/a.mp3")).and(header("Authorization", AUTH))
            .respond_with(ResponseTemplate::new(302).insert_header("Location", to))
            .mount(&server).await;
        server
    }

    #[tokio::test]
    async fn the_typed_host_on_another_port_gets_the_range_and_no_login() {
        let cdn = MockServer::start().await;
        Mock::given(method("GET")).and(path("/signed")).and(header("Range", "bytes=1-2"))
            .respond_with(ResponseTemplate::new(206).set_body_string("bc"))
            .mount(&cdn).await;
        let server = redirecting(&format!("{}/signed?sig=x", cdn.uri())).await;
        let client = Client::new(&server.uri(), "demo", "right horse").unwrap();
        let resp = file(&AddonState::new(), &client, "a.mp3", Some("bytes=1-2")).await.unwrap();
        assert_eq!(resp.text().await.unwrap(), "bc");
        let seen = cdn.received_requests().await.unwrap();
        assert!(seen.iter().all(|r| !r.headers.contains_key("authorization")), "the login stayed behind");
    }

    #[tokio::test]
    async fn another_host_passes_the_add_on_rules_or_is_not_asked() {
        let cdn = MockServer::start().await;
        // the same mock, named as another host: plain http and loopback
        let elsewhere = format!("http://localhost:{}/signed?sig=x", cdn.address().port());
        let server = redirecting(&elsewhere).await;
        let client = Client::new(&server.uri(), "demo", "right horse").unwrap();
        let e = file(&AddonState::new(), &client, "a.mp3", None).await.unwrap_err();
        let said = format!("{e} {e:?}");
        assert!(matches!(e, Error::Unreachable(_)) && !said.contains("sig=x"), "{said}");
        assert!(cdn.received_requests().await.unwrap().is_empty());

        let private = redirecting("https://192.168.0.1/signed").await;
        let client = Client::new(&private.uri(), "demo", "right horse").unwrap();
        assert!(file(&AddonState::new(), &client, "a.mp3", None).await.is_err());
    }
}
