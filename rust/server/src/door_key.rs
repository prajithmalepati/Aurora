//! What the doors for other programs on this computer share: each has a key of
//! its own, kept in a private file only while the door is open, and lets in
//! nothing that a web page could send.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use axum::http::{HeaderMap, StatusCode, header};
use serde_json::json;

use aurora_core::scrobble::secrets::write_private;

use crate::routes::addons::is_loopback_host_header;

pub(crate) struct DoorKey {
    file: Option<PathBuf>,
    port: u16,
    /// `Some` while the door is open.
    key: Mutex<Option<String>>,
}

impl DoorKey {
    pub(crate) fn new(file: Option<PathBuf>, port: u16) -> Self {
        DoorKey { file, port, key: Mutex::default() }
    }

    /// The key of another door, in a file beside this one's.
    pub(crate) fn beside(&self, name: &str) -> Self {
        Self::new(self.file.as_ref().map(|f| f.with_file_name(name)), self.port)
    }

    fn lock(&self) -> MutexGuard<'_, Option<String>> {
        self.key.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A door that is open already keeps its key.
    pub(crate) fn open(&self) -> std::io::Result<()> {
        let mut held = self.lock();
        if held.is_none() {
            let mut bytes = [0u8; 32];
            getrandom::fill(&mut bytes).map_err(std::io::Error::other)?;
            let key: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
            self.write(&key)?;
            *held = Some(key);
        }
        Ok(())
    }

    /// The file goes and the key is forgotten.
    pub(crate) fn close(&self) {
        let mut held = self.lock();
        *held = None;
        if let Some(file) = &self.file {
            let _ = std::fs::remove_file(file);
        }
    }

    fn write(&self, key: &str) -> std::io::Result<()> {
        let file: &Path = self.file.as_ref().ok_or_else(|| std::io::Error::other("there is no data folder"))?;
        let tmp = file.with_extension("json.tmp");
        let _ = std::fs::remove_file(&tmp);
        write_private(&tmp, json!({"port": self.port, "key": key}).to_string().as_bytes())?;
        std::fs::rename(&tmp, file)
    }

    /// Why a request may not come in, if it may not. Its key stands in the header `name`.
    pub(crate) fn refuses(&self, headers: &HeaderMap, name: &str) -> Option<StatusCode> {
        // a browser says where a request comes from; a program has no reason to
        if headers.contains_key(header::ORIGIN) {
            return Some(StatusCode::FORBIDDEN);
        }
        // a web page whose name was made to point at this computer still asks for that name
        let host = headers.get(header::HOST).and_then(|v| v.to_str().ok());
        if !host.is_some_and(is_loopback_host_header) {
            return Some(StatusCode::FORBIDDEN);
        }
        let key = headers.get(name).and_then(|v| v.to_str().ok());
        (!key.is_some_and(|k| self.opens(k))).then_some(StatusCode::UNAUTHORIZED)
    }

    /// Whether this is the key of the door as it is open now.
    pub(crate) fn opens(&self, key: &str) -> bool {
        self.lock().as_deref().is_some_and(|ours| crate::constant_time_eq(ours, key))
    }
}
