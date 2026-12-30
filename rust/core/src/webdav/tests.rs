use std::sync::Arc;
use std::time::{Duration, Instant};

use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::walk::Walk;
use super::{Client, Entry, Limits};
use crate::subsonic::Error;

/// base64 of `demo:right horse`
const AUTH: &str = "Basic ZGVtbzpyaWdodCBob3JzZQ==";

fn quick() -> Limits {
    Limits { gap: Duration::from_millis(1), ..Limits::default() }
}

fn client(url: &str) -> Client {
    Client::with_limits(url, "demo", "right horse", quick()).unwrap()
}

/// One `<response>` with the given prefix.
fn entry(p: &str, href: &str, dir: bool, size: u64) -> String {
    let kind = if dir { format!("<{p}collection/>") } else { String::new() };
    format!(
        "<{p}response><{p}href>{href}</{p}href><{p}propstat><{p}prop><{p}resourcetype>{kind}</{p}resourcetype>\
         <{p}getcontentlength>{size}</{p}getcontentlength><{p}getetag>\"e{size}\"</{p}getetag></{p}prop>\
         <{p}status>HTTP/1.1 200 OK</{p}status></{p}propstat>\
         <{p}propstat><{p}prop><{p}getlastmodified/></{p}prop><{p}status>HTTP/1.1 404 Not Found</{p}status></{p}propstat></{p}response>"
    )
}

fn multistatus(p: &str, responses: &[String]) -> ResponseTemplate {
    let ns = if p.is_empty() { "xmlns=\"DAV:\"".to_string() } else { format!("xmlns:{}=\"DAV:\"", p.trim_end_matches(':')) };
    let body = format!("<?xml version=\"1.0\"?><{p}multistatus {ns}>{}</{p}multistatus>", responses.concat());
    ResponseTemplate::new(207).set_body_raw(body, "application/xml")
}

async fn folder(server: &MockServer, at: &str, answer: ResponseTemplate) {
    Mock::given(method("PROPFIND")).and(path(at)).and(header("Depth", "1")).and(header("Authorization", AUTH))
        .respond_with(answer).mount(server).await;
}

fn files(entries: &[Entry]) -> Vec<(&str, &str, bool)> {
    entries.iter().map(|e| (e.path.as_str(), e.name.as_str(), e.dir)).collect()
}

#[tokio::test]
async fn names_of_every_kind_and_every_prefix_are_read() {
    for p in ["D:", "d:", ""] {
        let server = MockServer::start().await;
        let listing = [
            entry(p, "/dav/", true, 0),
            entry(p, "/dav/A%20%23%201%25/", true, 0),
            entry(p, "/dav/%E3%81%82&amp;b.flac", false, 7),
            // a full address, unencoded space, another host
            entry(p, "http://elsewhere.invalid/dav/c d.mp3", false, 9),
            entry(p, "/other/x.mp3", false, 1),
            entry(p, "/dav/deeper/x.mp3", false, 1),
        ];
        folder(&server, "/dav/", multistatus(p, &listing)).await;
        let got = client(&format!("{}/dav", server.uri())).connect().await.unwrap();
        assert_eq!(
            files(&got),
            [("A%20%23%201%25", "A # 1%", true), ("%E3%81%82%26b.flac", "あ&b.flac", false), ("c%20d.mp3", "c d.mp3", false)],
            "prefix {p:?}"
        );
        assert_eq!((got[1].size, got[1].stamp.as_str()), (Some(7), "\"e7\""));
    }
}

#[tokio::test]
async fn a_path_with_odd_characters_is_asked_for_as_it_was_given() {
    let server = MockServer::start().await;
    folder(&server, "/A%20%23%201%25/", multistatus("D:", &[entry("D:", "/A%20%23%201%25/", true, 0), entry("D:", "/A%20%23%201%25/t.mp3", false, 1)])).await;
    let got = client(&server.uri()).list("A%20%23%201%25").await.unwrap();
    assert_eq!(files(&got), [("A%20%23%201%25/t.mp3", "t.mp3", false)]);
}

#[tokio::test]
async fn document_types_entities_and_other_answers_are_refused() {
    let bad = [
        "<?xml version=\"1.0\"?><!DOCTYPE m [<!ENTITY a \"aaaa\">]><D:multistatus xmlns:D=\"DAV:\"/>",
        "<D:multistatus xmlns:D=\"DAV:\"><D:response><D:href>&own;</D:href></D:response></D:multistatus>",
        "<html></html>",
        "<D:multistatus xmlns:D=\"DAV:\"><D:response>",
    ];
    for body in bad {
        let server = MockServer::start().await;
        folder(&server, "/", ResponseTemplate::new(207).set_body_string(body)).await;
        let got = client(&server.uri()).connect().await;
        assert!(matches!(got, Err(Error::NotWebdav(_))), "{body}: {got:?}");
    }
}

#[tokio::test]
async fn refusals_are_told_apart_and_carry_nothing_secret() {
    for (status, want) in [
        (401, Error::Auth("Wrong user name or password")),
        (403, Error::Auth("The server refused the sign-in")),
        (404, Error::NotWebdav("there is no folder at this address")),
        (200, Error::NotWebdav("it did not answer like it")),
        (500, Error::Server(500)),
    ] {
        let server = MockServer::start().await;
        folder(&server, "/", ResponseTemplate::new(status)).await;
        assert_eq!(client(&server.uri()).connect().await.unwrap_err(), want, "{status}");
    }
    let c = client("http://127.0.0.1:1");
    let e = c.connect().await.unwrap_err();
    let said = format!("{e} {e:?} {c:?}");
    assert!(matches!(e, Error::Unreachable(_)) && !said.contains("horse"), "{said}");
}

#[tokio::test]
async fn too_large_and_slow_answers_end() {
    let server = MockServer::start().await;
    folder(&server, "/", ResponseTemplate::new(207).set_body_string("x".repeat(100))).await;
    let small = Limits { listing_bytes: 10, ..quick() };
    let c = Client::with_limits(&server.uri(), "demo", "right horse", small).unwrap();
    assert_eq!(c.connect().await.unwrap_err(), Error::NotWebdav("the answer is too large"));

    let slow = MockServer::start().await;
    folder(&slow, "/", multistatus("D:", &[]).set_delay(Duration::from_secs(5))).await;
    let limits = Limits { timeout: Duration::from_millis(200), ..quick() };
    let c = Client::with_limits(&slow.uri(), "demo", "right horse", limits).unwrap();
    assert_eq!(c.connect().await.unwrap_err(), Error::Unreachable("it did not answer in time"));
}

#[tokio::test]
async fn a_busy_server_is_given_the_time_it_asks_for() {
    let server = MockServer::start().await;
    Mock::given(method("PROPFIND")).respond_with(ResponseTemplate::new(429).insert_header("Retry-After", "1"))
        .up_to_n_times(1).with_priority(1).mount(&server).await;
    folder(&server, "/", multistatus("D:", &[])).await;
    let start = Instant::now();
    assert!(client(&server.uri()).connect().await.unwrap().is_empty());
    assert!(start.elapsed() >= Duration::from_secs(1));

    let always = MockServer::start().await;
    Mock::given(method("PROPFIND")).respond_with(ResponseTemplate::new(503).insert_header("Retry-After", "0"))
        .mount(&always).await;
    let e = client(&always.uri()).connect().await.unwrap_err();
    assert_eq!(e, Error::Unreachable("it says it is not available right now"));
    assert_eq!(always.received_requests().await.unwrap().len(), 6);
}

#[tokio::test]
async fn the_walk_reads_every_folder_once_at_four_a_second() {
    let server = MockServer::start().await;
    let mut root = vec![entry("D:", "/", true, 0), entry("D:", "/a.mp3", false, 1)];
    for i in 0..4 {
        root.push(entry("D:", &format!("/f{i}/"), true, 0));
        let inside = [entry("D:", &format!("/f{i}/"), true, 0), entry("D:", &format!("/f{i}/t.mp3"), false, 1)];
        folder(&server, &format!("/f{i}/"), multistatus("D:", &inside)).await;
    }
    root.push(entry("D:", "/closed/", true, 0));
    folder(&server, "/closed/", ResponseTemplate::new(403)).await;
    folder(&server, "/", multistatus("D:", &root)).await;

    let start = Instant::now();
    let client = Client::new(&server.uri(), "demo", "right horse").unwrap();
    let mut walk = Walk::new(Arc::new(client));
    let mut seen = Vec::new();
    while let Some(found) = walk.next().await.unwrap() {
        seen.extend(found.into_iter().map(|e| e.path));
    }
    seen.sort();
    assert_eq!(seen, ["a.mp3", "f0/t.mp3", "f1/t.mp3", "f2/t.mp3", "f3/t.mp3"]);
    assert!(!walk.complete());
    // six requests, a quarter of a second apart
    assert!(start.elapsed() >= Duration::from_millis(1250), "{:?}", start.elapsed());
    assert_eq!(server.received_requests().await.unwrap().len(), 6);
}

#[tokio::test]
async fn folders_that_cannot_be_read_do_not_cost_the_others() {
    let server = MockServer::start().await;
    let away = ResponseTemplate::new(503).insert_header("Retry-After", "0");
    let closed = [("off", away), ("broken", ResponseTemplate::new(500)), ("large", ResponseTemplate::new(207).set_body_string("x".repeat(9000)))];
    let mut root = vec![entry("D:", "/", true, 0)];
    for (name, answer) in closed {
        root.push(entry("D:", &format!("/{name}/"), true, 0));
        folder(&server, &format!("/{name}/"), answer).await;
    }
    root.push(entry("D:", "/open/", true, 0));
    let inside = [entry("D:", "/open/", true, 0), entry("D:", "/open/t.mp3", false, 1)];
    folder(&server, "/open/", multistatus("D:", &inside)).await;
    folder(&server, "/", multistatus("D:", &root)).await;

    let limits = Limits { listing_bytes: 8000, ..quick() };
    let c = Client::with_limits(&server.uri(), "demo", "right horse", limits).unwrap();
    let mut walk = Walk::new(Arc::new(c));
    assert_eq!(files(&walk.next().await.unwrap().unwrap()), [("open/t.mp3", "t.mp3", false)]);
    assert!(walk.next().await.unwrap().is_none());
    assert!(!walk.complete(), "what was in them may still be there");
}

#[tokio::test]
async fn a_storage_that_answers_for_no_folder_or_refuses_the_pace_ends_the_walk() {
    for (status, asked) in [(500, 7), (429, 100)] {
        let server = MockServer::start().await;
        let folders = (0..50).map(|i| entry("D:", &format!("/f{i}/"), true, 0));
        let root: Vec<_> = std::iter::once(entry("D:", "/", true, 0)).chain(folders).collect();
        folder(&server, "/", multistatus("D:", &root)).await;
        Mock::given(method("PROPFIND")).respond_with(ResponseTemplate::new(status).insert_header("Retry-After", "0"))
            .with_priority(9).mount(&server).await;
        let mut walk = Walk::new(Arc::new(client(&server.uri())));
        assert!(walk.next().await.is_err(), "{status}");
        let got = server.received_requests().await.unwrap().len();
        assert!(got <= asked + 3, "{status}: {got} asked");
    }
}
