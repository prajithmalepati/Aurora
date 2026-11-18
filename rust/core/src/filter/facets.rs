//! Distinct-value counts for the facet endpoint.

use anyhow::{bail, Result};
use rusqlite::types::ValueRef;
use rusqlite::Connection;
use serde_json::{json, Value};

/// The facetable fields and the `songs` column each reads.
fn facet_column(field: &str) -> Option<&'static str> {
    match field {
        "genre" => Some("genre"),
        "artist" => Some("artist"),
        "albumartist" => Some("album_artist"),
        "album" => Some("album"),
        "format" => Some("file_format"),
        "year" => Some("year"),
        _ => None,
    }
}

/// Distinct values of `field` with song counts, most common first, ties by
/// value. NULL/empty values and songs flagged missing are excluded.
/// Errors if `field` is not a facetable field.
pub fn facet_values(conn: &Connection, field: &str) -> Result<Vec<Value>> {
    let Some(col) = facet_column(field) else {
        bail!("Unknown facet field");
    };
    // `col` comes from the closed match above, never from the caller.
    let sql = format!(
        "SELECT {col}, COUNT(*) AS n FROM songs \
         WHERE {col} IS NOT NULL AND {col} != '' AND missing_since IS NULL \
         GROUP BY {col} ORDER BY n DESC, {col} ASC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |row| {
        let value = match row.get_ref(0)? {
            ValueRef::Integer(i) => json!(i),
            ValueRef::Real(f) => json!(f),
            ValueRef::Text(t) => json!(String::from_utf8_lossy(t)),
            _ => Value::Null,
        };
        Ok(json!({ "value": value, "count": row.get::<_, i64>(1)? }))
    })?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

/// Whether `field` names a facetable field.
pub fn is_facet_field(field: &str) -> bool {
    facet_column(field).is_some()
}
