//! Central path resolution for Aurora's data directory.
//!
//! Resolution order for the data directory:
//!   1. `AURORA_DATA_DIR` environment variable (if set)
//!   2. Platform-appropriate default
//!
//! All persistent data (database, album art, playlist images) lives here,
//! decoupled from the source tree for packaging compatibility.
//!
//! Test builds (unit tests, and integration tests through the `test-utils`
//! feature) stay in the temporary directory: they get a directory of their own
//! there, and take a path from the environment only when it lies below it.
//!
//! The same folders as those of the Python backend, so an old library is found.

use std::path::{Component, PathBuf};
use std::sync::LazyLock;

const TEST_BUILD: bool = cfg!(any(test, feature = "test-utils"));

/// A path given in the environment; unset and empty are `None`.
pub fn env_path(name: &str) -> Option<PathBuf> {
    let path = PathBuf::from(std::env::var(name).ok().filter(|v| !v.is_empty())?);
    let temporary = path.starts_with(std::env::temp_dir())
        && !path.components().any(|c| c == Component::ParentDir);
    if TEST_BUILD && !temporary {
        eprintln!("test build: ignoring {name}, it is not below the temporary directory");
        return None;
    }
    Some(path)
}

fn default_data_dir() -> PathBuf {
    if TEST_BUILD {
        std::env::temp_dir().join(format!("aurora-test-{}", std::process::id()))
    } else {
        platform_data_dir()
    }
}

/// Resolve the Aurora data directory.
///
/// 1. `AURORA_DATA_DIR` env var (if set and non-empty)
/// 2. The platform's default, see `platform_data_dir`
pub static DATA_DIR: LazyLock<PathBuf> =
    LazyLock::new(|| env_path("AURORA_DATA_DIR").unwrap_or_else(default_data_dir));

/// Album art directory: `DATA_DIR/album-art`.
pub static ALBUM_ART_DIR: LazyLock<PathBuf> = LazyLock::new(|| DATA_DIR.join("album-art"));

/// Database path: `DATA_DIR/aurora.db`.
pub static DB_PATH: LazyLock<PathBuf> = LazyLock::new(|| DATA_DIR.join("aurora.db"));

/// Playlist images directory: `DATA_DIR/playlist-images`.
pub static PLAYLIST_IMAGES_DIR: LazyLock<PathBuf> =
    LazyLock::new(|| DATA_DIR.join("playlist-images"));

/// Playlist images directory, read on every call: `AURORA_PLAYLIST_IMAGES_DIR`
/// when set (tests point it at a temp dir so they never touch a real
/// library), else `PLAYLIST_IMAGES_DIR`.
pub fn playlist_images_dir() -> PathBuf {
    env_path("AURORA_PLAYLIST_IMAGES_DIR").unwrap_or_else(|| PLAYLIST_IMAGES_DIR.clone())
}

/// Linux: `$XDG_DATA_HOME/Aurora` or `~/.local/share/Aurora`; macOS: `~/Library/Application Support/Aurora`;
/// Windows: `%LOCALAPPDATA%\Aurora\Aurora`, author and name of the app.
fn platform_data_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            return PathBuf::from(local).join("Aurora").join("Aurora");
        }
        // Fallback: Roaming (dirs::data_dir())
        dirs::data_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("Aurora")
            .join("Aurora")
    }
    #[cfg(not(target_os = "windows"))]
    {
        dirs::data_dir()
            .unwrap_or_else(|| PathBuf::from("/tmp"))
            .join("Aurora")
    }
}

// ── Path normalization helpers ─────────────────────────────────────────
// Windows `fs::canonicalize` returns extended-length paths prefixed with
// `\\?\` (or `\\.\`).  These prefixes survive `.to_string_lossy()` and
// confuse path-splitting code that expects `D:\...` or `/...`.
// Strip them once at the boundary so downstream code sees clean paths.

/// Strip the Windows extended-length prefix (`\\?\` or `\\.\`) from a path
/// string.  Returns the input unchanged on non-Windows paths.
///
/// ```
/// use aurora_core::paths::strip_verbatim_prefix;
/// assert_eq!(strip_verbatim_prefix(r"\\?\D:\Music\OP"), r"D:\Music\OP");
/// assert_eq!(strip_verbatim_prefix(r"\\.\UNC\server\share"), r"\\server\share");
/// assert_eq!(strip_verbatim_prefix(r"\\?\UNC\server\share\x"), r"\\server\share\x");
/// assert_eq!(strip_verbatim_prefix("/home/user/Music"), "/home/user/Music");
/// assert_eq!(strip_verbatim_prefix("D:\\Music\\OP"), "D:\\Music\\OP");
/// ```
pub fn strip_verbatim_prefix(path: &str) -> String {
    if let Some(rest) = path
        .strip_prefix(r"\\?\UNC\")
        .or_else(|| path.strip_prefix(r"\\.\UNC\"))
    {
        format!(r"\\{rest}")
    } else if path.starts_with(r"\\?\") || path.starts_with(r"\\.\") {
        path[4..].to_string()
    } else {
        path.to_string()
    }
}

/// Normalize path separators to forward slashes and strip any Windows
/// extended-length prefix.  Safe to call on any platform.
///
/// ```
/// use aurora_core::paths::normalize_path;
/// assert_eq!(normalize_path(r"\\?\D:\Music\OP"), "D:/Music/OP");
/// assert_eq!(normalize_path(r"D:\Music\OP"), "D:/Music/OP");
/// assert_eq!(normalize_path("/home/user/Music"), "/home/user/Music");
/// ```
pub fn normalize_path(path: &str) -> String {
    strip_verbatim_prefix(path).replace('\\', "/")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_album_art_dir_suffix() {
        // Must end with "album-art" (hyphen, not underscore)
        let art_dir = ALBUM_ART_DIR.clone();
        assert!(
            art_dir.ends_with("album-art"),
            "Expected suffix 'album-art', got: {:?}",
            art_dir
        );
    }

    #[test]
    fn test_db_path_suffix() {
        let db = DB_PATH.clone();
        assert!(db.ends_with("aurora.db"));
    }

    #[test]
    fn a_test_takes_no_path_outside_the_temporary_directory_from_the_environment() {
        let temp = std::env::temp_dir();
        for (value, taken) in [
            (temp.join("lib"), true),
            (PathBuf::from("/home/someone/.local/share/Aurora"), false),
            (temp.join("../home/someone"), false),
        ] {
            #[expect(clippy::disallowed_methods, reason = "what is tested is the environment")]
            // SAFETY: only this test reads or writes this variable
            unsafe { std::env::set_var("AURORA_PROBE_DIR", &value) };
            assert_eq!(env_path("AURORA_PROBE_DIR"), taken.then_some(value));
        }
        // SAFETY: as above
        unsafe { std::env::remove_var("AURORA_PROBE_DIR") };
    }

    #[test]
    fn test_strip_verbatim_prefix_unc() {
        assert_eq!(strip_verbatim_prefix(r"\\?\D:\Music\OP"), r"D:\Music\OP");
        assert_eq!(
            strip_verbatim_prefix(r"\\.\UNC\server\share"),
            r"\\server\share"
        );
        assert_eq!(
            strip_verbatim_prefix(r"\\?\UNC\server\share\x.mp3"),
            r"\\server\share\x.mp3"
        );
    }

    #[test]
    fn test_strip_verbatim_prefix_passthrough() {
        assert_eq!(
            strip_verbatim_prefix("/home/user/Music"),
            "/home/user/Music"
        );
        assert_eq!(strip_verbatim_prefix("D:\\Music\\OP"), "D:\\Music\\OP");
        assert_eq!(strip_verbatim_prefix(""), "");
    }

    #[test]
    fn test_normalize_path_windows_verbatim() {
        assert_eq!(normalize_path(r"\\?\D:\Music\OP"), "D:/Music/OP");
        assert_eq!(normalize_path(r"\\?\C:\"), "C:/");
    }

    #[test]
    fn test_normalize_path_backslash() {
        assert_eq!(normalize_path(r"D:\Music\OP"), "D:/Music/OP");
        assert_eq!(normalize_path(r"C:\Users\test"), "C:/Users/test");
    }

    #[test]
    fn test_normalize_path_unix_passthrough() {
        assert_eq!(normalize_path("/home/user/Music"), "/home/user/Music");
    }

    #[test]
    fn test_normalize_path_empty() {
        assert_eq!(normalize_path(""), "");
    }

    #[test]
    fn playlist_images_dir_honours_the_override() {
        let tmp = std::env::temp_dir().join("aurora-images-override-test");
        #[expect(clippy::disallowed_methods, reason = "what is tested is the environment")]
        // SAFETY: only this test reads or writes this variable
        unsafe { std::env::set_var("AURORA_PLAYLIST_IMAGES_DIR", &tmp) };
        assert_eq!(super::playlist_images_dir(), tmp);
        // SAFETY: as above
        unsafe { std::env::remove_var("AURORA_PLAYLIST_IMAGES_DIR") };
        assert_eq!(super::playlist_images_dir(), *super::PLAYLIST_IMAGES_DIR);
    }
}
