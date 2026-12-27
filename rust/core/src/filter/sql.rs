//! Compile a filter AST into a parameterized SQL `WHERE` clause.
//!
//! The clause is written against the aliases used by `queries::filter_songs`:
//! `s` = songs, `ae` = aurora_ext (LEFT JOINed). User values are never
//! interpolated into the SQL text; they travel in the parameter vector.
//!
//! Tag and playlist-name atoms reproduce `build_tag_set` exactly: the set a
//! song matches against is built with the same splitting, trimming and
//! Unicode lowercasing, via two scalar functions registered on the
//! connection (`register_functions`).

use std::collections::HashMap;

use rusqlite::functions::FunctionFlags;
use rusqlite::types::Value;
use rusqlite::Connection;

use super::{AgoUnit, Cmp, Expr, Field, FieldTerm, FieldValue};
use crate::serializer;

/// A compiled predicate: SQL text with `?` placeholders plus their values,
/// in placeholder order.
#[derive(Debug, Clone, PartialEq)]
pub struct Compiled {
    pub where_sql: String,
    pub params: Vec<Value>,
}

/// Compile `expr` into a `WHERE` fragment. Songs flagged missing never match,
/// whatever the expression says.
pub fn compile(expr: &Expr, quoted_tags: &HashMap<String, String>) -> Compiled {
    let mut params = Vec::new();
    let body = emit(expr, quoted_tags, &mut params);
    Compiled {
        where_sql: format!("s.missing_since IS NULL AND ({body})"),
        params,
    }
}

fn emit(expr: &Expr, qt: &HashMap<String, String>, params: &mut Vec<Value>) -> String {
    match expr {
        Expr::Tag(name) => {
            let needle = match qt.get(name) {
                Some(resolved) => resolved.clone(),
                None => name.to_lowercase(),
            };
            // The in-memory tag set never holds an empty string or a comma
            // (names are split on commas), so such atoms match nothing.
            if needle.is_empty() || needle.contains(',') {
                return "0".to_string();
            }
            params.push(Value::Text(needle.clone()));
            params.push(Value::Text(needle));
            // Uncorrelated subqueries: SQLite evaluates each once and probes
            // the result, instead of scanning per song.
            // The name functions run once per tag / playlist, not per song row.
            "(s.id IN (SELECT st2.song_id FROM song_tags st2 WHERE st2.tag_id IN \
             (SELECT t2.id FROM tags t2 WHERE aurora_tag_has(t2.name, ?))) \
             OR s.id IN (SELECT ps2.song_id FROM playlist_songs ps2 WHERE ps2.playlist_id IN \
             (SELECT p2.id FROM playlists p2 WHERE aurora_playlist_has(p2.id, p2.name, ?))))"
                .to_string()
        }
        Expr::Field(term) => emit_field(term, params),
        Expr::Not(inner) => format!("NOT ({})", emit(inner, qt, params)),
        Expr::And(a, b) => format!("({} AND {})", emit(a, qt, params), emit(b, qt, params)),
        Expr::Or(a, b) => format!("({} OR {})", emit(a, qt, params), emit(b, qt, params)),
    }
}

fn column(field: Field) -> &'static str {
    match field {
        Field::Played => "COALESCE(ae.play_count, 0)",
        Field::LastPlayed => "ae.last_played_at",
        Field::Added => "s.created_at",
        Field::Duration => "s.duration",
        Field::Bitrate => "s.bitrate",
        Field::SampleRate => "s.sample_rate",
        Field::BitDepth => "s.bit_depth",
        Field::Format => "s.file_format",
        Field::Artist => "s.artist",
        Field::AlbumArtist => "s.album_artist",
        // the name shown is a part of what the file says, so this finds a song by either
        Field::Album => "COALESCE(s.album_tag, s.album)",
        Field::Title => "s.title",
        Field::Genre => "s.genre",
        Field::Year => "s.year",
        Field::Track => "s.track_number",
        Field::TagCount => "(SELECT COUNT(*) FROM song_tags stc WHERE stc.song_id = s.id)",
    }
}

fn op(cmp: Cmp) -> &'static str {
    match cmp {
        Cmp::Gt => ">",
        Cmp::Ge => ">=",
        Cmp::Lt => "<",
        Cmp::Le => "<=",
        Cmp::Eq => "=",
    }
}

/// Field predicates are wrapped in `COALESCE(.., 0)` so a NULL column makes
/// the predicate false rather than unknown; that keeps `NOT genre:rock`
/// matching songs that have no genre.
fn emit_field(term: &FieldTerm, params: &mut Vec<Value>) -> String {
    let col = column(term.field);
    let sql = match &term.value {
        FieldValue::Num(cmp, n) => {
            params.push(Value::Integer(*n));
            format!("{col} {} ?", op(*cmp))
        }
        FieldValue::Range(lo, hi) => {
            params.push(Value::Integer(*lo));
            params.push(Value::Integer(*hi));
            format!("{col} BETWEEN ? AND ?")
        }
        FieldValue::Ago(cmp, n, unit) => {
            // Dates are compared as instants, never as strings: stored values
            // mix `+00:00` and `Z` suffixes and microsecond precision.
            // `<30d` = newer than 30 days ago, so the instant comparison flips.
            let flipped = match cmp {
                Cmp::Lt => ">",
                Cmp::Le => ">=",
                Cmp::Gt => "<",
                Cmp::Ge => "<=",
                Cmp::Eq => "=",
            };
            let modifier = match unit {
                AgoUnit::Days => format!("-{n} days"),
                AgoUnit::Weeks => format!("-{} days", u64::from(*n) * 7),
                AgoUnit::Months => format!("-{n} months"),
                AgoUnit::Years => format!("-{n} years"),
            };
            params.push(Value::Text(modifier));
            format!("julianday({col}) {flipped} julianday('now', ?)")
        }
        FieldValue::Never => format!("julianday({col}) IS NULL"),
        FieldValue::Text(text) => {
            params.push(Value::Text(text.to_lowercase()));
            format!("instr(aurora_lower({col}), ?) > 0")
        }
    };
    format!("COALESCE({sql}, 0)")
}

/// Register the scalar functions the compiled SQL calls. The `db` openers do
/// this once per connection; the call is a no-op when the functions are
/// already there, because redefining a function expires every prepared
/// statement on the connection. Connections opened some other way still get
/// them on the first filter call.
pub fn register_functions(conn: &Connection) -> rusqlite::Result<()> {
    let present: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_function_list WHERE name = 'aurora_playlist_has')",
        [],
        |r| r.get(0),
    )?;
    if present {
        return Ok(());
    }
    let flags = FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC;

    // SQLite's LOWER() only folds ASCII; tag matching folds with Unicode rules.
    conn.create_scalar_function("aurora_lower", 1, flags, |ctx| {
        Ok(match ctx.get_raw(0) {
            rusqlite::types::ValueRef::Text(t) => {
                Some(String::from_utf8_lossy(t).to_lowercase())
            }
            rusqlite::types::ValueRef::Integer(i) => Some(i.to_string()),
            rusqlite::types::ValueRef::Real(f) => Some(f.to_string()),
            _ => None,
        })
    })?;

    // The album a song is shown under, by what its file or server says.
    conn.create_scalar_function("aurora_album", 1, flags, |ctx| {
        // never an error, which would keep the library from opening
        let said = ctx.get_raw(0).as_str().ok();
        Ok(said.map(|name| crate::album_name::shown(name).to_string()))
    })?;

    // Does this tag name contribute `needle` to a song's tag set? A name is
    // split on commas and each piece trimmed + lowercased, as build_tag_set.
    conn.create_scalar_function("aurora_tag_has", 2, flags, |ctx| {
        let name: String = ctx.get(0)?;
        let needle: String = ctx.get(1)?;
        Ok(name
            .split(',')
            .any(|piece| piece.trim().to_lowercase() == needle))
    })?;

    // Same for a playlist: its `id:name` GROUP_CONCAT item goes through the
    // song serializer's playlist-ref parsing and then build_tag_set's rules.
    conn.create_scalar_function("aurora_playlist_has", 3, flags, |ctx| {
        let id: i64 = ctx.get(0)?;
        let name: String = ctx.get(1)?;
        let needle: String = ctx.get(2)?;
        let item = format!("{id}:{name}");
        let hit = serializer::parse_playlist_refs(Some(&item))
            .iter()
            .filter_map(|r| r.get("name").and_then(|n| n.as_str()))
            .any(|n| n.trim().to_lowercase() == needle);
        Ok(hit)
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::filter::parse;

    fn compiled(q: &str) -> Compiled {
        let (e, qt) = parse(q).unwrap();
        compile(&e, &qt)
    }

    #[test]
    fn tag_atom_shape_and_params() {
        let c = compiled("Rock");
        assert!(c.where_sql.starts_with("s.missing_since IS NULL AND ("));
        assert!(c.where_sql.contains("aurora_tag_has(t2.name, ?)"));
        assert!(c.where_sql.contains("aurora_playlist_has(p2.id, p2.name, ?)"));
        assert_eq!(
            c.params,
            vec![Value::Text("rock".into()), Value::Text("rock".into())]
        );
    }

    #[test]
    fn values_never_reach_sql_text() {
        let c = compiled("artist:\"x'; DROP TABLE songs; --\"");
        assert!(!c.where_sql.contains("DROP"));
        assert_eq!(c.params, vec![Value::Text("x'; drop table songs; --".into())]);
    }

    #[test]
    fn comma_or_empty_atom_is_constant_false() {
        assert!(compiled("\"a,b\"").where_sql.contains("(0)"));
        assert!(compiled("\" \"").where_sql.contains("(0)"));
    }

    #[test]
    fn field_shapes() {
        let c = compiled("played:>5 AND NOT genre:rock");
        assert!(c.where_sql.contains("COALESCE(COALESCE(ae.play_count, 0) > ?, 0)"));
        assert!(c.where_sql.contains("NOT (COALESCE(instr(aurora_lower(s.genre), ?) > 0, 0))"));
        assert_eq!(c.params, vec![Value::Integer(5), Value::Text("rock".into())]);

        let c = compiled("year:2000..2010");
        assert!(c.where_sql.contains("s.year BETWEEN ? AND ?"));
        assert_eq!(c.params, vec![Value::Integer(2000), Value::Integer(2010)]);

        let c = compiled("last_played:<30d");
        assert!(c.where_sql.contains("julianday(ae.last_played_at) > julianday('now', ?)"));
        assert_eq!(c.params, vec![Value::Text("-30 days".into())]);

        let c = compiled("added:>2w");
        assert!(c.where_sql.contains("julianday(s.created_at) < julianday('now', ?)"));
        assert_eq!(c.params, vec![Value::Text("-14 days".into())]);

        let c = compiled("last_played:never");
        assert!(c.where_sql.contains("julianday(ae.last_played_at) IS NULL"));
        assert!(c.params.is_empty());
    }
}
