pub mod addons;
/// A generated library of any size, for the measurements and tests of very large libraries.
#[cfg(any(test, feature = "test-utils"))]
pub mod big_library;
pub mod db;
pub mod filter;
pub mod lyrics;
pub mod models;
pub mod paths;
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
