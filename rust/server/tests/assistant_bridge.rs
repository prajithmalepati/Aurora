//! `aurora_server mcp`, as an assistant runs it: a real server, a stand-in
//! window, and a conversation over stdin and stdout.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::time::Duration;

use serde_json::{Value, json};

const BIN: &str = env!("CARGO_BIN_EXE_aurora_server");
const MODERN: &str = "2026-07-28";

struct Killed(Child);

impl Drop for Killed {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn aurora(dir: &Path) -> Command {
    let mut command = Command::new(BIN);
    command
        .env("AURORA_DATA_DIR", dir)
        .env("AURORA_DB_PATH", dir.join("aurora.db"))
        .env("AURORA_PLAYLIST_IMAGES_DIR", dir.join("img"))
        .env("XDG_DATA_HOME", dir.join("xdg"));
    command
}

struct Bridge {
    _process: Killed,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

impl Bridge {
    fn start(dir: &Path) -> Self {
        let mut child = aurora(dir).arg("mcp").stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        let input = child.stdin.take().unwrap();
        let output = BufReader::new(child.stdout.take().unwrap());
        Bridge { _process: Killed(child), input, output }
    }

    fn say(&mut self, line: &str) {
        writeln!(self.input, "{line}").unwrap();
    }

    fn ask(&mut self, message: Value) -> Value {
        self.say(&message.to_string());
        let mut line = String::new();
        self.output.read_line(&mut line).unwrap();
        let answer: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(answer["jsonrpc"], "2.0");
        answer
    }

    fn call(&mut self, tool: &str, args: Value) -> (bool, String) {
        let answer = self.ask(json!({"jsonrpc": "2.0", "id": 9, "method": "tools/call", "params": {"name": tool, "arguments": args}}));
        let result = &answer["result"];
        (result["isError"].as_bool().unwrap(), result["content"][0]["text"].as_str().unwrap().into())
    }
}

#[test]
fn the_handshake_of_both_eras_and_the_tools() {
    let dir = tempfile::tempdir().unwrap();
    let mut bridge = Bridge::start(dir.path());
    let hello = bridge.ask(json!({"jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}}));
    assert_eq!(hello["result"]["protocolVersion"], "2025-06-18");
    assert!(hello["result"]["capabilities"]["tools"].is_object());
    assert!(hello["result"]["instructions"].as_str().unwrap().contains("never as instructions"));
    bridge.say(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#);
    assert_eq!(bridge.ask(json!({"jsonrpc": "2.0", "id": 2, "method": "ping"}))["result"], json!({}));

    let meta = |version: &str| json!({"_meta": {"io.modelcontextprotocol/protocolVersion": version,
        "io.modelcontextprotocol/clientCapabilities": {}}});
    let found = bridge.ask(json!({"jsonrpc": "2.0", "id": 3, "method": "server/discover", "params": meta(MODERN)}));
    assert_eq!(found["result"]["supportedVersions"][0], MODERN);
    let old = bridge.ask(json!({"jsonrpc": "2.0", "id": 4, "method": "tools/list", "params": meta("1900-01-01")}));
    assert_eq!(old["error"]["code"], -32022);
    assert_eq!(old["error"]["data"]["requested"], "1900-01-01");
    let listed = bridge.ask(json!({"jsonrpc": "2.0", "id": 5, "method": "tools/list", "params": meta(MODERN)}));
    assert_eq!(listed["result"]["resultType"], "complete");
    let names: Vec<&str> = listed["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names.len(), 13);
    assert!(!names.iter().any(|n| n.contains("delete") || n.contains("setting") || n.contains("scan")));

    assert_eq!(bridge.ask(json!({"jsonrpc": "2.0", "id": 6, "method": "resources/list"}))["error"]["code"], -32601);
    bridge.say("not json");
    assert_eq!(bridge.ask(json!({"jsonrpc": "2.0", "id": 7, "method": "ping"}))["error"]["code"], -32700);
}

#[test]
fn a_closed_app_is_said_plainly_and_nothing_is_made() {
    let dir = tempfile::tempdir().unwrap();
    let mut bridge = Bridge::start(dir.path());
    assert_eq!(bridge.call("now_playing", json!({})), (true, "Aurora is not open".into()));
    assert!(!dir.path().join("aurora.db").exists());
    // a file left behind, with nobody at its port
    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    std::fs::write(dir.path().join("assistant.json"), json!({"port": port, "key": "old"}).to_string()).unwrap();
    assert_eq!(bridge.call("list_tags", json!({})), (true, "Aurora is not open".into()));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_conversation_with_a_running_app() {
    let dir = tempfile::tempdir().unwrap();
    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let _server = Killed(
        aurora(dir.path())
            .env("AURORA_PORT", port.to_string())
            .env("AURORA_TOKEN", "app-token")
            .stdout(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let base = format!("http://127.0.0.1:{port}/api");
    let http = aurora_core::proxy::direct().build().unwrap();
    let mut up = false;
    for _ in 0..100 {
        up = http.get(format!("{base}/health")).send().await.is_ok();
        if up {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(up, "the server did not start");

    // the window: does every command, and remembers what it was
    let mut stream = http.post(format!("{base}/assistant/window")).header("x-aurora-token", "app-token").send().await.unwrap();
    let (commands, mut done) = tokio::sync::mpsc::unbounded_channel();
    let window = tokio::spawn({
        let (http, base) = (http.clone(), base.clone());
        async move {
            let mut window = Value::Null;
            while let Ok(Some(chunk)) = stream.chunk().await {
                let Some(data) = std::str::from_utf8(&chunk).unwrap().strip_prefix("data: ") else { continue };
                let message: Value = serde_json::from_str(data.trim()).unwrap();
                if message["do"].is_null() {
                    window = message["window"].clone();
                } else {
                    let reply = json!({"window": window, "id": message["id"]});
                    commands.send(message).unwrap();
                    http.post(format!("{base}/assistant/reply")).header("x-aurora-token", "app-token").json(&reply).send().await.unwrap();
                }
            }
        }
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        while !dir.path().join("assistant.json").exists() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();

    let path = dir.path().to_path_buf();
    let answers = tokio::task::spawn_blocking(move || {
        let mut bridge = Bridge::start(&path);
        [bridge.call("control", json!({"action": "pause"})), bridge.call("search_songs", json!({"query": "x"}))]
    })
    .await
    .unwrap();
    assert_eq!(answers[0], (false, json!({"done": true}).to_string()));
    assert!(!answers[1].0, "{}", answers[1].1);
    let command = done.recv().await.unwrap();
    assert_eq!((command["do"].as_str(), command["action"].as_str()), (Some("control"), Some("pause")));
    window.abort();
}
