pub mod addons;
pub mod album_name;
/// A generated library of any size, for the measurements and tests of very large libraries.
#[cfg(any(test, feature = "test-utils"))]
pub mod big_library;
pub mod csv_list;
pub mod db;
pub mod filter;
pub mod home_address;
pub mod jellyfin;
pub mod lyrics;
pub mod m3u;
pub mod models;
pub mod music;
pub mod paths;
pub mod proxy;
pub mod recording;
pub mod scanner;
pub mod scrobble;
pub mod serializer;
pub mod subsonic;
pub mod webdav;

// Re-export rusqlite so server can reference the Connection type
// without adding rusqlite as a direct dependency.
pub use rusqlite;

/// Lower-case hexadecimal, two digits a byte.
pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
