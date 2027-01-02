//! Looking for a newer Aurora and loading it. The window may not ask the
//! updater itself: it would go around the listener's proxy, and it cannot be
//! given one, as the address holds a password.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::Manager;
use tauri_plugin_updater::UpdaterExt;

use crate::{SidecarState, lock, own_server};

/// What the updater's own script makes an `Update` of.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Found {
    rid: tauri::ResourceId,
    current_version: String,
    version: String,
    raw_json: Value,
}

/// The file with the proxy, as the server names its place. The last answer
/// counts while there is no server.
fn secrets_file(app: &tauri::AppHandle) -> Option<PathBuf> {
    let state = app.state::<SidecarState>();
    let (port, token) = (*lock(&state.port), lock(&state.token).clone());
    let ask = || -> Option<PathBuf> {
        let client = own_server().timeout(Duration::from_secs(5)).build().ok()?;
        let url = format!("http://127.0.0.1:{port}/api/health");
        let answer = client.get(url).header("X-Aurora-Token", token).send().ok()?.text().ok()?;
        let health: Value = serde_json::from_str(&answer).ok()?;
        Some(Path::new(health.get("db_path")?.as_str()?).parent()?.join("secrets.json"))
    };
    let mut kept = lock(&state.secrets);
    if let Some(file) = ask() {
        *kept = Some(file);
    }
    kept.clone()
}

/// The proxy in `file`; an error when it cannot be told whether there is one.
/// The server writes it in the form the clients take, `aurora_core::proxy`.
fn proxy_in(file: &Path) -> Result<Option<String>, ()> {
    let text = match std::fs::read_to_string(file) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(()),
    };
    let all: Value = serde_json::from_str(&text).map_err(drop)?;
    match all.as_object().ok_or(())?.get("proxy") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(address)) if is_understood(address) => Ok(Some(address.clone())),
        Some(_) => Err(()),
    }
}

/// A client goes around a proxy whose address it cannot read, without a word. This is how it reads it.
fn is_understood(address: &str) -> bool {
    address.parse::<tauri::http::Uri>().is_ok_and(|uri| {
        uri.host().is_some_and(|h| !h.is_empty()) && matches!(uri.scheme_str(), Some("socks5h" | "http" | "https"))
    })
}

/// Windows, when it judges a certificate, asks the issuer about it over the
/// internet, and knows nothing of this proxy. So it is judged here: by the roots
/// Mozilla trusts and those this computer does.
#[cfg(windows)]
fn roots() -> Vec<reqwest::Certificate> {
    static ROOTS: std::sync::OnceLock<Vec<reqwest::Certificate>> = std::sync::OnceLock::new();
    let roots = ROOTS.get_or_init(|| {
        let own = rustls_native_certs::load_native_certs().certs;
        let mut readable = rustls::RootCertStore::empty();
        let all = webpki_root_certs::TLS_SERVER_ROOT_CERTS.iter().chain(&own);
        // one that cannot be read would keep the client from being built
        all.filter(|root| readable.add((*root).clone()).is_ok())
            .filter_map(|root| reqwest::Certificate::from_der(root).ok())
            .collect()
    });
    roots.clone()
}

/// Read anew for each request, so that a change of the setting holds at once.
fn through(builder: reqwest::ClientBuilder, file: &Path) -> reqwest::ClientBuilder {
    // nobody can listen on port 0: the request fails
    let nowhere = || reqwest::Proxy::all("http://127.0.0.1:0").expect("a fixed address");
    let proxy = match proxy_in(file) {
        Ok(None) => return builder,
        Ok(Some(address)) => reqwest::Proxy::all(address).unwrap_or_else(|_| nowhere()),
        Err(()) => nowhere(),
    };
    #[cfg(windows)]
    let builder = builder.tls_certs_only(roots());
    builder.proxy(proxy)
}

#[tauri::command]
pub(crate) async fn look_for_update(webview: tauri::Webview) -> Result<Option<Found>, String> {
    let app = webview.app_handle().clone();
    let file = tauri::async_runtime::spawn_blocking(move || secrets_file(&app)).await.map_err(|e| e.to_string())?;
    let file = file.ok_or("whether there is a proxy is not known")?;
    let updater = webview.updater_builder().timeout(Duration::from_secs(20)).configure_client(move |builder| through(builder, &file));
    let update = updater.build().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())?;
    Ok(update.map(|update| Found {
        current_version: update.current_version.clone(),
        version: update.version.clone(),
        raw_json: update.raw_json.clone(),
        rid: webview.resources_table().add(update),
    }))
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::TcpListener;

    use super::*;

    /// A folder of its own, gone at the end.
    struct Dir(PathBuf);

    impl Dir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("aurora-update-{name}-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn file(&self, text: &str) -> PathBuf {
            let file = self.0.join("secrets.json");
            std::fs::write(&file, text).unwrap();
            file
        }
    }

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_file_that_cannot_be_read_is_not_the_same_as_no_proxy() {
        let dir = Dir::new("file");
        assert_eq!(proxy_in(&dir.0.join("none.json")), Ok(None));
        assert_eq!(proxy_in(&dir.file(r#"{"connections": {}}"#)), Ok(None));
        let kept = "socks5h://me:p%2541%20%C3%9F@127.0.0.1:9050";
        assert_eq!(proxy_in(&dir.file(&format!(r#"{{"proxy": "{kept}"}}"#))), Ok(Some(kept.to_string())));
        for broken in ["", "{ not json", "[]", r#"{"proxy": 5}"#, r#"{"proxy": ""}"#, r#"{"proxy": "nas:1"}"#, r#"{"proxy": "http://a b:1"}"#] {
            assert_eq!(proxy_in(&dir.file(broken)), Err(()), "{broken}");
        }
    }

    /// What the updater hands to `through`.
    #[expect(clippy::disallowed_methods, reason = "the updater makes its client itself")]
    fn updaters() -> reqwest::ClientBuilder {
        reqwest::ClientBuilder::new()
    }

    /// Asks for an update's address by way of the file; what the proxy heard first.
    fn asked(dir: &Dir, scheme: &str) -> Vec<u8> {
        let proxy = TcpListener::bind("127.0.0.1:0").unwrap();
        let file = dir.file(&format!(r#"{{"proxy": "{scheme}://{}"}}"#, proxy.local_addr().unwrap()));
        let heard = std::thread::spawn(move || {
            let (mut stream, _) = proxy.accept().unwrap();
            let mut bytes = vec![0; 512];
            let n = stream.read(&mut bytes).unwrap();
            if bytes[0] == 5 {
                stream.write_all(&[5, 0]).unwrap();
                let n = stream.read(&mut bytes).unwrap();
                return bytes[..n].to_vec();
            }
            bytes[..n].to_vec()
        });
        let client = through(updaters(), &file).build().unwrap();
        let answer = tauri::async_runtime::block_on(client.get("https://updates.example/latest.json").send());
        assert!(answer.is_err());
        heard.join().unwrap()
    }

    #[test]
    fn the_updater_asks_the_proxy_and_leaves_the_name_to_it() {
        let dir = Dir::new("asks");
        assert!(asked(&dir, "http").starts_with(b"CONNECT updates.example:443 "));
        let socks = asked(&dir, "socks5h");
        assert!(socks.windows(15).any(|w| w == b"updates.example"), "{socks:?}");
    }

    #[test]
    fn without_a_readable_setting_nothing_is_asked() {
        let dir = Dir::new("nowhere");
        let target = TcpListener::bind("127.0.0.1:0").unwrap();
        target.set_nonblocking(true).unwrap();
        let client = through(updaters(), &dir.file("{ not json")).build().unwrap();
        let url = format!("http://{}/latest.json", target.local_addr().unwrap());
        assert!(tauri::async_runtime::block_on(client.get(url).send()).is_err());
        assert!(target.accept().is_err(), "somebody came");
    }
}
