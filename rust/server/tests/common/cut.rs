//! A server whose connection breaks off, which wiremock cannot do.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

/// Answers the first request with `first`, and every later one with the start of
/// an answer. `sized`: the broken one says how long it would have been.
pub(crate) async fn cutting(status: &'static str, first: String, then: &'static str, sized: bool) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        let mut whole = Some(first);
        loop {
            let Ok((mut socket, _)) = listener.accept().await else { return };
            let mut asked = Vec::new();
            while !complete(&asked) {
                let mut some = [0; 4096];
                match socket.read(&mut some).await {
                    Ok(n) if n > 0 => asked.extend_from_slice(&some[..n]),
                    _ => break,
                }
            }
            let (body, length) = match whole.take() {
                Some(body) => (body.clone(), Some(body.len())),
                None => (then.to_string(), sized.then_some(100_000)),
            };
            let length = length.map_or(String::new(), |n| format!("Content-Length: {n}\r\n"));
            let answer = format!("HTTP/1.1 {status}\r\n{length}Connection: close\r\n\r\n{body}");
            let _ = socket.write_all(answer.as_bytes()).await;
            let _ = socket.shutdown().await;
        }
    });
    address
}

/// Whether the request is here with its body.
fn complete(asked: &[u8]) -> bool {
    let text = String::from_utf8_lossy(asked).to_ascii_lowercase();
    let Some((head, body)) = text.split_once("\r\n\r\n") else { return false };
    let length = head.lines().find_map(|l| l.strip_prefix("content-length:")).and_then(|n| n.trim().parse().ok());
    body.len() >= length.unwrap_or(0)
}
