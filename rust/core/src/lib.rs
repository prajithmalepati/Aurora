pub mod addons;
pub mod db;
pub mod filter;
pub mod lyrics;
pub mod models;
pub mod paths;
pub mod scanner;
pub mod scrobble;
pub mod serializer;
pub mod subsonic;

// Re-export rusqlite so server can reference the Connection type
// without adding rusqlite as a direct dependency.
pub use rusqlite;
