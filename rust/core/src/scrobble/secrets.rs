//! Provider credentials: `secrets.json` next to the database file.
//! Mode 0600 on Unix. Never logged, never returned by an endpoint.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};

/// One provider connection. No `Debug`: the credential must not be printable.
#[derive(Serialize, Deserialize, Clone)]
pub struct Connection {
    /// ListenBrainz user token or Last.fm session key.
    pub credential: String,
    pub user_name: Option<String>,
    /// false after the provider rejected the credential (401/403, bad session).
    pub valid: bool,
    pub last_success_at: Option<i64>,
    /// The user's own ListenBrainz server, which this was entered for; never used for another.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
}

/// The sign-in for one of the user's music servers. No `Debug`, as above.
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Eq)]
pub struct ServerSecret {
    /// The address this was entered for; it is never used for another.
    pub base_url: String,
    /// `secret` is an API key, otherwise a password.
    pub api_key: bool,
    pub secret: String,
    /// The other address the same server was found at; as with `base_url`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub second_url: Option<String>,
    /// Set for Jellyfin, whose `secret` is the token it gave for the password.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jellyfin: Option<JellyfinSignIn>,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct JellyfinSignIn {
    /// By which the server is known at another address.
    pub server_id: String,
    /// The random name Aurora has there.
    pub device: String,
}

/// A header the user gave one add-on. No `Debug`, as above.
#[derive(Serialize, Deserialize, Clone)]
pub struct AddonKey {
    /// The address this was entered for; it is never sent to another.
    pub base_url: String,
    pub name: String,
    pub value: String,
}

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct Secrets {
    #[serde(default)]
    pub connections: HashMap<String, Connection>,
    /// Whose plays wait, by queue: one is kept for each ListenBrainz server while another is signed in to.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub waiting_for: HashMap<String, String>,
    /// By server id.
    #[serde(default)]
    pub servers: HashMap<String, ServerSecret>,
    /// By add-on id.
    #[serde(default)]
    pub addons: HashMap<String, AddonKey>,
    /// Where lyrics are looked up instead of lrclib.net. Not secret; it is kept with the other addresses.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lyrics_url: Option<String>,
    /// The way out, with its name and password in it, see [`crate::proxy`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proxy: Option<String>,
}

static LOCK: Mutex<()> = Mutex::new(());
static WARNED: AtomicBool = AtomicBool::new(false);

pub fn path_for(db_path: &Path) -> PathBuf {
    db_path.parent().unwrap_or_else(|| Path::new(".")).join("secrets.json")
}

/// A missing file is an empty store; any other read or parse failure is an error,
/// so that a later `update` can never overwrite an unreadable file with an empty one.
fn read(path: &Path) -> std::io::Result<Secrets> {
    match std::fs::read_to_string(path) {
        Ok(s) => serde_json::from_str(&s).map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidData, "secrets.json is not valid")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Secrets::default()),
        Err(e) => Err(e),
    }
}

/// Read-only view; an unreadable store reads as empty (logged once, no contents).
pub fn load(path: &Path) -> Secrets {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read(path).unwrap_or_else(|e| {
        if !WARNED.swap(true, Ordering::Relaxed) {
            eprintln!("scrobble: cannot read the credential store: {}", e.kind());
        }
        Secrets::default()
    })
}

/// The proxy. Here an unreadable store is an error, as it may name one.
pub fn proxy(path: &Path) -> std::io::Result<Option<String>> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read(path).map(|s| s.proxy)
}

/// Read-modify-write under a process-wide lock; fails if the store is unreadable.
/// Written via a fresh 0600 temp file, fsynced, then renamed.
pub fn update<R>(path: &Path, f: impl FnOnce(&mut Secrets) -> R) -> std::io::Result<R> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut s = read(path)?;
    let r = f(&mut s);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    let _ = std::fs::remove_file(&tmp);
    write_private(&tmp, serde_json::to_string(&s)?.as_bytes())?;
    std::fs::rename(&tmp, path)?;
    Ok(r)
}

/// A new file that only the user can read.
#[cfg(unix)]
pub fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)?;
    f.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    f.write_all(bytes)?;
    f.sync_all()
}

#[cfg(not(unix))]
pub fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(path)?;
    f.write_all(bytes)?;
    f.sync_all()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_store_from_before_servers_keeps_its_connections() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("secrets.json");
        let old = r#"{"connections":{"lastfm":{"credential":"sk","user_name":"u","valid":true,"last_success_at":5}}}"#;
        std::fs::write(&p, old).unwrap();
        update(&p, |s| {
            let secret = ServerSecret { base_url: "http://h".into(), api_key: false, secret: "pw".into(), ..ServerSecret::default() };
            s.servers.insert("1".into(), secret);
        })
        .unwrap();
        let s = load(&p);
        assert_eq!(s.connections["lastfm"].credential, "sk");
        assert_eq!(s.servers["1"].secret, "pw");
    }

    #[test]
    fn unreadable_store_is_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("secrets.json");
        std::fs::write(&p, "{ not json").unwrap();
        assert!(update(&p, |s| s.connections.clear()).is_err());
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "{ not json");
        std::fs::remove_file(&p).unwrap();
        assert!(update(&p, |_| ()).is_ok());
    }
}
