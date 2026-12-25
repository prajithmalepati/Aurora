//! Details a person corrects, and they stay.
//!
//! `songs.user_edits` is NULL, or a JSON object whose keys are the fields the
//! person changed and whose values are what the file or the music server says
//! for them. A later write from a file or a server leaves those columns alone
//! and only notes what it would have said, which is also how a moved file is
//! still known by its own tags. Nothing here writes into a music file.

use std::collections::BTreeMap;

use rusqlite::types::Value;
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params_from_iter};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value as Json};

use super::lyrics::forget_looked_up;
use super::queries::chrono_now;
use crate::scanner::ScannedMetadata;

/// The fields a person can change. Each is a column of `songs`.
pub const FIELDS: [&str; 8] =
    ["title", "artist", "album", "album_artist", "year", "genre", "track_number", "disc_number"];

/// Columns that only say the artist again: they go where the artist goes.
const ARTIST_LISTS: [&str; 2] = ["artists", "featured_artists"];

/// The field that decides about `column`, if a person can change it.
fn field_of(column: &str) -> Option<&'static str> {
    let column = if ARTIST_LISTS.contains(&column) { "artist" } else { column };
    FIELDS.into_iter().find(|f| *f == column)
}

/// The SQL for what `column` becomes when a file or a server says `value`:
/// what a person typed stays.
pub(crate) fn kept(column: &str, value: &str) -> String {
    match field_of(column) {
        Some(field) => format!(
            "CASE WHEN json_type(user_edits, '$.{field}') IS NULL THEN {value} ELSE {column} END"
        ),
        None => value.to_string(),
    }
}

/// The SQL for the new `user_edits` after such a write, from (column, value)
/// pairs: only fields already there take the new value.
pub(crate) fn file_says<'a>(pairs: impl IntoIterator<Item = (&'a str, &'a str)>) -> String {
    let parts: String = pairs
        .into_iter()
        .filter(|(column, _)| FIELDS.contains(column))
        .map(|(column, value)| format!(", '$.{column}', {value}"))
        .collect();
    format!("json_replace(user_edits{parts})")
}

/// The SQL for what the file says in `column`, whatever the person typed.
pub(crate) fn said(column: &str) -> String {
    format!(
        "CASE WHEN json_type(user_edits, '$.{column}') IS NULL THEN {column} \
         ELSE json_extract(user_edits, '$.{column}') END"
    )
}

/// A better copy takes the place of a song: what was typed goes with it.
pub(crate) fn carry_over(conn: &Connection, old_id: i64, new_id: i64) -> rusqlite::Result<()> {
    let columns: Vec<&str> = FIELDS.into_iter().chain(ARTIST_LISTS).collect();
    let sets: Vec<String> = columns
        .iter()
        .map(|c| {
            let field = field_of(c).unwrap_or(c);
            format!(
                "{c} = CASE WHEN json_type(o.user_edits, '$.{field}') IS NULL THEN songs.{c} ELSE o.{c} END"
            )
        })
        .collect();
    let new_words: String = FIELDS.iter().map(|f| format!(", '$.{f}', songs.{f}")).collect();
    let sql = format!(
        "UPDATE songs SET {}, user_edits = json_replace(o.user_edits{new_words}) \
         FROM (SELECT * FROM songs WHERE id = ?1) AS o \
         WHERE songs.id = ?2 AND o.user_edits IS NOT NULL",
        sets.join(", ")
    );
    conn.execute(&sql, [old_id, new_id])?;
    Ok(())
}

/// What was typed for a song goes to another row of the same song, where nothing was typed in that field.
pub(super) fn add_missing(conn: &Connection, old_id: i64, new_id: i64) -> Result<(), EditError> {
    let old = Row::read(conn, old_id)?;
    let was_typed = old.marks();
    if was_typed.is_empty() {
        return Ok(());
    }
    let new = Row::read(conn, new_id)?;
    let mut marks = new.marks();
    let mut columns: Vec<(&str, Value)> = Vec::new();
    for field in FIELDS.into_iter().filter(|f| was_typed.contains_key(*f)) {
        if marks.contains_key(field) {
            continue;
        }
        marks.insert(field.to_string(), to_json(&new.words[field]));
        let also = ARTIST_LISTS.into_iter().filter(|_| field == "artist");
        columns.extend(std::iter::once(field).chain(also).map(|c| (c, old.words[c].clone())));
    }
    if !columns.is_empty() {
        write(conn, new_id, &columns, Some(Json::Object(marks).to_string()), &chrono_now())?;
    }
    Ok(())
}

#[derive(Debug)]
pub enum EditError {
    /// One of the songs is not in the library; nothing was changed.
    NotFound,
    Invalid(&'static str),
    Db(rusqlite::Error),
}

impl From<rusqlite::Error> for EditError {
    fn from(e: rusqlite::Error) -> Self {
        EditError::Db(e)
    }
}

impl std::fmt::Display for EditError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            EditError::NotFound => f.write_str("Song not found"),
            EditError::Invalid(what) => f.write_str(what),
            EditError::Db(e) => write!(f, "{e}"),
        }
    }
}

impl std::error::Error for EditError {}

/// A song's changed columns and marks as they were, for Undo.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Before {
    pub id: i64,
    pub values: BTreeMap<String, Json>,
    pub user_edits: Option<String>,
}

const LIMIT: i64 = 9999;

/// The words lyrics are asked for by.
const ASKED_BY: [&str; 4] = ["title", "artist", "album", "album_artist"];

/// One field as typed. Empty clears it, except title and artist.
fn typed(field: &str, value: &Json) -> Result<Value, EditError> {
    let empty = value.is_null() || value.as_str().is_some_and(|s| s.trim().is_empty());
    match field {
        "title" | "artist" => value
            .as_str()
            .filter(|_| !empty)
            .map(|s| Value::Text(s.trim().to_string()))
            .ok_or(EditError::Invalid("Title and artist cannot be empty")),
        _ if empty => Ok(Value::Null),
        "year" | "track_number" | "disc_number" => value
            .as_i64()
            .filter(|n| (1..=LIMIT).contains(n))
            .map(Value::Integer)
            .ok_or(EditError::Invalid("Year, track and disc are numbers from 1 to 9999")),
        _ => value
            .as_str()
            .map(|s| Value::Text(s.trim().to_string()))
            .ok_or(EditError::Invalid("This field takes text")),
    }
}

fn to_json(value: &Value) -> Json {
    match value {
        Value::Integer(n) => Json::from(*n),
        Value::Real(n) => Json::from(*n),
        Value::Text(s) => Json::from(s.as_str()),
        Value::Null | Value::Blob(_) => Json::Null,
    }
}

fn from_json(value: &Json) -> Result<Value, EditError> {
    match value {
        Json::Null => Ok(Value::Null),
        Json::String(s) => Ok(Value::Text(s.clone())),
        Json::Number(n) => n
            .as_i64()
            .map(Value::Integer)
            .or_else(|| n.as_f64().map(Value::Real))
            .ok_or(EditError::Invalid("Not a number")),
        _ => Err(EditError::Invalid("Not a value of a song")),
    }
}

/// The word columns and marks of one song.
struct Row {
    words: BTreeMap<&'static str, Value>,
    edits: Option<String>,
}

impl Row {
    fn read(conn: &Connection, id: i64) -> Result<Row, EditError> {
        let columns: Vec<&'static str> = FIELDS.into_iter().chain(ARTIST_LISTS).collect();
        let sql = format!("SELECT {}, user_edits FROM songs WHERE id = ?1", columns.join(", "));
        conn.query_row(&sql, [id], |r| {
            let mut words = BTreeMap::new();
            for (i, column) in columns.iter().enumerate() {
                words.insert(*column, r.get::<_, Value>(i)?);
            }
            Ok(Row { words, edits: r.get(columns.len())? })
        })
        .optional()?
        .ok_or(EditError::NotFound)
    }

    /// The typed fields, each with what the file or the server says.
    fn marks(&self) -> Map<String, Json> {
        self.edits.as_deref().and_then(|e| serde_json::from_str(e).ok()).unwrap_or_default()
    }

    fn before(&self, id: i64, columns: impl IntoIterator<Item = &'static str>) -> Before {
        let values = columns
            .into_iter()
            .filter_map(|c| Some((c.to_string(), to_json(self.words.get(c)?))))
            .collect();
        Before { id, values, user_edits: self.edits.clone() }
    }
}

/// Whether writing `columns` gives the song other words to ask for lyrics by.
fn renames(conn: &Connection, id: i64, columns: &[(&str, Value)]) -> rusqlite::Result<bool> {
    let asked: Vec<&(&str, Value)> = columns.iter().filter(|(c, _)| ASKED_BY.contains(c)).collect();
    if asked.is_empty() {
        return Ok(false);
    }
    let differs: Vec<String> = asked.iter().map(|(c, _)| format!("{c} IS NOT ?")).collect();
    let sql = format!("SELECT EXISTS(SELECT 1 FROM songs WHERE id = ? AND ({}))", differs.join(" OR "));
    let values = std::iter::once(Value::Integer(id)).chain(asked.iter().map(|(_, v)| v.clone()));
    conn.query_row(&sql, params_from_iter(values), |r| r.get(0))
}

/// Write columns and marks of one song. Column names come from this module only.
fn write(
    conn: &Connection,
    id: i64,
    columns: &[(&str, Value)],
    edits: Option<String>,
    now: &str,
) -> rusqlite::Result<()> {
    if renames(conn, id, columns)? {
        forget_looked_up(conn, id)?;
    }
    let sets: String = columns.iter().map(|(c, _)| format!("{c} = ?, ")).collect();
    let mut values: Vec<Value> = columns.iter().map(|(_, v)| v.clone()).collect();
    values.push(edits.map_or(Value::Null, Value::Text));
    values.push(Value::Text(now.to_string()));
    values.push(Value::Integer(id));
    let sql = format!("UPDATE songs SET {sets}user_edits = ?, updated_at = ? WHERE id = ?");
    conn.execute(&sql, params_from_iter(values))?;
    Ok(())
}

fn write_tx(conn: &Connection) -> rusqlite::Result<Transaction<'_>> {
    Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
}

/// Change these fields of these songs, all or nothing, and mark what changed.
/// Returns what Undo needs, for the songs that did change.
pub fn edit(conn: &Connection, ids: &[i64], fields: &Map<String, Json>) -> Result<Vec<Before>, EditError> {
    let mut wanted = Vec::new();
    for (name, value) in fields {
        let field = FIELDS.into_iter().find(|f| f == name).ok_or(EditError::Invalid("Unknown field"))?;
        wanted.push((field, typed(field, value)?));
    }
    let tx = write_tx(conn)?;
    let now = chrono_now();
    let mut before = Vec::new();
    for &id in ids {
        let row = Row::read(&tx, id)?;
        let mut changes: Vec<(&'static str, Value)> = wanted
            .iter()
            .filter(|(field, new)| {
                let old = row.words.get(field);
                let old_is_empty = matches!(old, Some(Value::Text(s)) if s.is_empty());
                old != Some(new) && !(old_is_empty && *new == Value::Null)
            })
            .cloned()
            .collect();
        if changes.is_empty() {
            continue;
        }
        let mut marks = row.marks();
        for (field, _) in &changes {
            let file = row.words.get(field).map_or(Json::Null, to_json);
            marks.entry(*field).or_insert(file);
        }
        if changes.iter().any(|(field, _)| *field == "artist") {
            changes.extend(ARTIST_LISTS.map(|list| (list, Value::Null)));
        }
        before.push(row.before(id, changes.iter().map(|(c, _)| *c)));
        write(&tx, id, &changes, Some(Json::Object(marks).to_string()), &now)?;
    }
    tx.commit()?;
    Ok(before)
}

/// Undo of [`edit`] and [`take_file`]: the old values and the old marks.
/// Songs that have left the library are skipped. Returns the ids put back.
pub fn restore(conn: &Connection, before: &[Before]) -> Result<Vec<i64>, EditError> {
    let tx = write_tx(conn)?;
    let now = chrono_now();
    let mut done = Vec::new();
    for song in before {
        let mut columns = Vec::new();
        for (name, value) in &song.values {
            let column = FIELDS
                .into_iter()
                .chain(ARTIST_LISTS)
                .find(|c| c == name)
                .ok_or(EditError::Invalid("Unknown field"))?;
            let value = from_json(value)?;
            if matches!(column, "title" | "artist") && !matches!(&value, Value::Text(s) if !s.is_empty()) {
                return Err(EditError::Invalid("Title and artist cannot be empty"));
            }
            columns.push((column, value));
        }
        if let Some(marks) = &song.user_edits {
            let marks: Map<String, Json> =
                serde_json::from_str(marks).map_err(|_| EditError::Invalid("Not a list of fields"))?;
            if !marks.keys().all(|k| FIELDS.contains(&k.as_str())) {
                return Err(EditError::Invalid("Unknown field"));
            }
        }
        match Row::read(&tx, song.id) {
            Ok(_) => {}
            Err(EditError::NotFound) => continue,
            Err(e) => return Err(e),
        }
        write(&tx, song.id, &columns, song.user_edits.clone(), &now)?;
        done.push(song.id);
    }
    tx.commit()?;
    Ok(done)
}

/// Read a file's words for [`take_file`]: tags only, no audio decoded.
pub fn read_file(path: &str) -> Option<ScannedMetadata> {
    crate::scanner::read_metadata(path, false)
}

/// Forget what was typed. The words of `file` take the place of the typed ones;
/// without it (a server's song) those noted in the marks do, and only the
/// artist lists wait for the next sync.
pub fn take_file(conn: &Connection, id: i64, file: Option<&ScannedMetadata>) -> Result<Before, EditError> {
    let tx = write_tx(conn)?;
    let row = Row::read(&tx, id)?;
    let noted = || {
        let marks = row.marks();
        FIELDS.into_iter().filter_map(|f| Some((f, from_json(marks.get(f)?).ok()?))).collect()
    };
    let columns: Vec<(&'static str, Value)> = file.map_or_else(noted, |m| {
        let text = |v: &Option<String>| v.clone().map_or(Value::Null, Value::Text);
        let int = |v: Option<i64>| v.map_or(Value::Null, Value::Integer);
        let list = |v: Option<&Vec<String>>| {
            v.and_then(|l| serde_json::to_string(l).ok()).map_or(Value::Null, Value::Text)
        };
        vec![
            ("title", Value::Text(m.title.clone())),
            ("artist", Value::Text(m.artist.clone())),
            ("artists", list(Some(&m.artists))),
            ("featured_artists", list(m.featured_artists.as_ref())),
            ("album", text(&m.album)),
            ("album_artist", text(&m.album_artist)),
            ("year", int(m.year)),
            ("genre", text(&m.genre)),
            ("track_number", int(m.track_number)),
            ("disc_number", int(m.disc_number)),
        ]
    });
    let before = row.before(id, columns.iter().map(|(c, _)| *c));
    write(&tx, id, &columns, None, &chrono_now())?;
    if file.is_none() {
        // a file in cloud storage is read only once: ask for its artist lists again
        tx.execute(
            "UPDATE songs SET metadata_version = 0 WHERE id = ?1 AND source IN \
             (SELECT 'server:' || id FROM servers WHERE kind = 'webdav')",
            [id],
        )?;
    }
    tx.commit()?;
    Ok(before)
}
